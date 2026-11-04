import type { FilterResult } from "../api/parliament-api.js";
import {
  getColumnValueByFieldName,
  getJsonRecord,
  searchFilter,
  toOfficialUrl,
} from "../api/parliament-api.js";
import {
  MAX_COMMITTEE_PAGES_PER_SEARCH,
  MAX_PROTOCOL_RESPONSE_BYTES,
  SESSION_DETAIL_CONCURRENCY,
} from "../shared/constants.js";
import {
  dateRangeWithin,
  dateRangesOverlap,
  officialDate,
} from "../shared/dates.js";
import {
  asRecord,
  getColumnByLabel,
  mapWithConcurrency,
  normalizeSearchText,
  stringValue,
  stripHtml,
} from "../shared/values.js";
import { pageRecord } from "./sessions.js";

function committeeName(value: string): string {
  // Open memberships end with "(start)", closed ones with "(start - end)".
  return value
    .replace(
      /\s*\(\d{2}\.\d{2}\.\d{4}(?:\s*-\s*(?:\d{2}\.\d{2}\.\d{4})?)?\)\s*$/u,
      "",
    )
    .trim();
}

function normalizeCommitteeName(value: string): string {
  return normalizeSearchText(
    committeeName(value).replace(
      /\s+(?:bis|seit)\s+\d{2}\.\d{2}\.\d{4}\s*$/u,
      "",
    ),
  );
}

export function extractCommitteeMemberships(
  result: FilterResult,
  startDate: string,
  endDate: string,
): Array<Record<string, unknown>> {
  return result.rows.flatMap((row) => {
    const displayName = stringValue(getColumnByLabel(result, row, "Ausschuss"));
    if (displayName === undefined) return [];

    const range =
      /\((\d{2}\.\d{2}\.\d{4})\s*-\s*(\d{2}\.\d{2}\.\d{4})?\)\s*$/u.exec(
        displayName,
      );
    const membershipStart =
      officialDate(getColumnValueByFieldName(result, row, "BEGINNDATUM_ISO")) ??
      officialDate(range?.[1]);
    const membershipEnd = officialDate(range?.[2]);
    if (!dateRangesOverlap(membershipStart, membershipEnd, startDate, endDate))
      return [];

    return [
      {
        chamber: stringValue(getColumnByLabel(result, row, "nrbr")),
        legislativePeriod: stringValue(
          getColumnValueByFieldName(result, row, "GP"),
        ),
        committee: committeeName(displayName),
        role: stringValue(getColumnValueByFieldName(result, row, "FUNKTION")),
        startDate: membershipStart,
        endDate: membershipEnd,
        membershipRecordUrl: toOfficialUrl(
          getColumnByLabel(result, row, "URL"),
        ),
      },
    ];
  });
}

function committeeDocumentLinks(
  value: unknown,
): Array<Record<string, unknown>> {
  const links: Array<Record<string, unknown>> = [];
  const visit = (item: unknown) => {
    if (Array.isArray(item)) {
      for (const child of item) visit(child);
      return;
    }
    const record = asRecord(item);
    if (record === undefined) return;

    if (Array.isArray(record.documents)) {
      for (const rawDocument of record.documents) {
        const document = asRecord(rawDocument);
        const url = toOfficialUrl(document?.link);
        if (url === undefined) continue;
        links.push({
          title: stringValue(record.title) ?? "Committee document",
          format: stringValue(document?.type),
          url,
        });
      }
    }
    for (const [key, child] of Object.entries(record)) {
      if (key !== "documents") visit(child);
    }
  };
  visit(value);
  return links.filter(
    (link, index) =>
      links.findIndex((candidate) => candidate.url === link.url) === index,
  );
}

export function extractCommitteeMeetings(
  payload: unknown,
  committeeUrl: string,
  startDate: string,
  endDate: string,
): Array<Record<string, unknown>> {
  const page = pageRecord(payload);
  const phases = Array.isArray(page?.phase) ? page.phase : [];
  const meetings: Array<Record<string, unknown>> = [];

  for (const rawPhase of phases) {
    const phase = asRecord(rawPhase);
    const stages = Array.isArray(phase?.stages) ? phase.stages : [];
    for (const rawStage of stages) {
      const stage = asRecord(rawStage);
      const date = officialDate(stage?.date);
      if (date === undefined || date < startDate || date > endDate) continue;

      const table = asRecord(stage?.stages);
      const data = asRecord(table?.data);
      const rows = Array.isArray(data?.rows) ? data.rows : [];
      const agendaItems = rows.flatMap((rawRow) => {
        if (!Array.isArray(rawRow) || typeof rawRow[1] !== "string") return [];
        const itemText = rawRow[1];
        const recordUrls = [...itemText.matchAll(/href=["']([^"']+)["']/giu)]
          .map((match) => toOfficialUrl(match[1]))
          .filter((url): url is string => url !== undefined);
        return [
          {
            item: typeof rawRow[0] === "string" ? rawRow[0] : undefined,
            title: stripHtml(itemText),
            recordUrls,
          },
        ];
      });

      meetings.push({
        date,
        session: stringValue(stage?.text),
        sessionId: stringValue(stage?.sitzung_id),
        agendaDocuments: committeeDocumentLinks(stage?.text_postfix),
        agendaItems,
        committeeUrl,
      });
    }
  }

  return meetings.sort((left, right) =>
    String(right.date).localeCompare(String(left.date)),
  );
}

export async function getCommitteeActivities(
  personId: string,
  startDate: string,
  endDate: string,
): Promise<{
  committeeMemberships: Array<Record<string, unknown>>;
  committeeMeetings: Array<Record<string, unknown>>;
}> {
  const membershipsResult = await searchFilter(
    250,
    { PAD_INTERN: [personId] },
    MAX_PROTOCOL_RESPONSE_BYTES,
  );
  if (membershipsResult.count > membershipsResult.rows.length) {
    throw new Error(
      "The Parliament returned an incomplete committee membership list.",
    );
  }
  const memberships = extractCommitteeMemberships(
    membershipsResult,
    startDate,
    endDate,
  );
  if (memberships.length === 0) {
    return { committeeMemberships: [], committeeMeetings: [] };
  }

  const groups = new Map<
    string,
    { chamber: string; period: string | undefined }
  >();
  for (const membership of memberships) {
    const chamber = stringValue(membership.chamber);
    if (chamber !== "NR" && chamber !== "BR") continue;
    const period = stringValue(membership.legislativePeriod);
    groups.set(`${chamber}\u0000${period ?? ""}`, { chamber, period });
  }

  const indexes = await mapWithConcurrency(
    [...groups.values()],
    SESSION_DETAIL_CONCURRENCY,
    async (group) => {
      const filters: Record<string, string[]> = { GREMIUM: [group.chamber] };
      if (group.chamber === "NR" && group.period !== undefined) {
        filters.GP_CODE = [group.period];
      }
      const result = await searchFilter(
        2008,
        filters,
        MAX_PROTOCOL_RESPONSE_BYTES,
      );
      if (result.count > result.rows.length) {
        throw new Error(
          "The Parliament returned an incomplete committee index.",
        );
      }
      return { ...group, result };
    },
  );

  const targets = new Map<
    string,
    { path: string; url: string; memberships: Array<Record<string, unknown>> }
  >();
  for (const membership of memberships) {
    const chamber = stringValue(membership.chamber);
    if (chamber === undefined) continue;
    const group = indexes.find(
      (item) =>
        item.chamber === chamber &&
        item.period === stringValue(membership.legislativePeriod),
    );
    if (group === undefined) continue;

    const name = stringValue(membership.committee);
    if (name === undefined) continue;
    for (const row of group.result.rows) {
      const title = stringValue(
        getColumnValueByFieldName(group.result, row, "TITLE"),
      );
      const path = stringValue(
        getColumnValueByFieldName(group.result, row, "LINK"),
      );
      if (
        title === undefined ||
        path === undefined ||
        normalizeCommitteeName(title) !== normalizeCommitteeName(name)
      ) {
        continue;
      }
      const url = toOfficialUrl(path);
      if (url === undefined) continue;
      const committeeStart = officialDate(
        getColumnValueByFieldName(group.result, row, "AUS_VON"),
      );
      const committeeEnd = officialDate(
        getColumnValueByFieldName(group.result, row, "AUS_BIS"),
      );
      if (
        !dateRangesOverlap(committeeStart, committeeEnd, startDate, endDate) ||
        !dateRangesOverlap(
          committeeStart,
          committeeEnd,
          stringValue(membership.startDate),
          stringValue(membership.endDate),
        )
      ) {
        continue;
      }
      const target = targets.get(path) ?? { path, url, memberships: [] };
      target.memberships.push(membership);
      targets.set(path, target);
    }
  }

  if (targets.size > MAX_COMMITTEE_PAGES_PER_SEARCH) {
    throw new Error(
      `This date range matches more than ${MAX_COMMITTEE_PAGES_PER_SEARCH} committee pages. Narrow the date range and try again.`,
    );
  }

  const committeeMemberships = memberships.map((membership) => ({
    ...membership,
  }));
  const membershipOutputs = new Map(
    memberships.map((membership, index) => [
      membership,
      committeeMemberships[index],
    ]),
  );
  const committeeMeetings: Array<Record<string, unknown>> = [];
  const targetDetails = await mapWithConcurrency(
    [...targets.values()],
    SESSION_DETAIL_CONCURRENCY,
    async (target) => ({
      ...target,
      record: await getJsonRecord(target.path),
    }),
  );

  for (const target of targetDetails) {
    for (const membership of target.memberships) {
      const effectiveRange = dateRangeWithin(
        startDate,
        endDate,
        stringValue(membership.startDate),
        stringValue(membership.endDate),
      );
      const membershipOutput = membershipOutputs.get(membership);
      if (membershipOutput !== undefined)
        membershipOutput.committeeUrl = target.url;
      if (effectiveRange === undefined) continue;

      for (const meeting of extractCommitteeMeetings(
        target.record,
        target.url,
        effectiveRange.start,
        effectiveRange.end,
      )) {
        committeeMeetings.push({
          committee: membership.committee,
          role: membership.role,
          ...meeting,
        });
      }
    }
  }

  const uniqueMeetings = new Map<string, Record<string, unknown>>();
  for (const meeting of committeeMeetings) {
    const key = `${meeting.committeeUrl}\u0000${meeting.date}\u0000${meeting.sessionId ?? meeting.session ?? ""}`;
    uniqueMeetings.set(key, meeting);
  }
  return {
    committeeMemberships,
    committeeMeetings: [...uniqueMeetings.values()].sort((left, right) =>
      String(right.date).localeCompare(String(left.date)),
    ),
  };
}
