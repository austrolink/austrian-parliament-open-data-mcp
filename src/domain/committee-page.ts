import type { FilterResult } from "../api/parliament-api.js";
import {
  getColumnValue,
  getJsonRecord,
  searchFilter,
  toOfficialUrl,
} from "../api/parliament-api.js";
import { MAX_PROTOCOL_RESPONSE_BYTES } from "../shared/constants.js";
import { officialDate } from "../shared/dates.js";
import {
  asRecord,
  normalizeSearchText,
  stringValue,
  stripHtml,
} from "../shared/values.js";
import { pageRecord } from "./sessions.js";
import type { ParsedStage } from "./votes.js";
import { parseDecisionStage } from "./votes.js";

const COMMITTEE_LIST_ID = 2008;

export interface CommitteeEntry {
  name: string;
  path: string;
  citation: string | undefined;
}

export interface CommitteeDecision extends ParsedStage {
  agendaItem: string | undefined;
  record: string | undefined;
  title: string | undefined;
  recordUrl: string | undefined;
}

export interface CommitteeMeeting {
  number: number | undefined;
  date: string | undefined;
  agendaUrl: string | undefined;
  decisions: CommitteeDecision[];
}

export interface CommitteePage {
  name: string | undefined;
  citation: string | undefined;
  url: string | undefined;
  officers: Array<{ role: string; name: string; url: string | undefined }>;
  meetings: CommitteeMeeting[];
  plannedMeetings: Array<{ number: number | undefined; date: string }>;
  pastMeetings: Array<{ number: number | undefined; date: string }>;
  reports: Array<{
    date: string | undefined;
    title: string;
    record: string | undefined;
    url: string | undefined;
  }>;
  pressReleases: Array<{
    date: string | undefined;
    title: string;
    url: string | undefined;
  }>;
  pendingItems: Array<{
    status: string;
    record: string | undefined;
    title: string;
    party: string | undefined;
    url: string | undefined;
  }>;
}

export function extractCommitteeList(result: FilterResult): CommitteeEntry[] {
  return result.rows.flatMap((row) => {
    const name = stringValue(getColumnValue(result, row, "TITLE"));
    const link = stringValue(getColumnValue(result, row, "LINK"));
    if (name === undefined || link === undefined) return [];
    const path = toOfficialUrl(link);
    return path === undefined
      ? []
      : [
          {
            name: stripHtml(name),
            path: new URL(path).pathname,
            citation: /\/ausschuss\/[^/]+\/([^/]+)\//u.exec(link)?.[1],
          },
        ];
  });
}

export async function getCommittees(
  chamber: "national_council" | "federal_council",
  legislativePeriod: string,
): Promise<CommitteeEntry[]> {
  const result = await searchFilter(
    COMMITTEE_LIST_ID,
    chamber === "national_council"
      ? { GP_CODE: [legislativePeriod] }
      : { GREMIUM: ["BR"], AKTIV: ["J"] },
    MAX_PROTOCOL_RESPONSE_BYTES,
  );
  return extractCommitteeList(result);
}

/**
 * Searchable form of a committee name. Elided compounds such as
 * "Land- und Forstwirtschaft" also yield "Landwirtschaft".
 */
function searchableName(name: string): string {
  const normalized = normalizeSearchText(name);
  const expansions: string[] = [];
  for (const match of normalized.matchAll(/(\p{L}+)-\s+und\s+(\p{L}+)/gu)) {
    const [, first = "", second = ""] = match;
    for (let index = 1; index < second.length - 3; index += 1) {
      expansions.push(first + second.slice(index));
    }
  }
  return [normalized, ...expansions].join(" ");
}

/** Committees whose name or code contains all words of the query. */
export function matchCommittees(
  committees: CommitteeEntry[],
  query: string,
): CommitteeEntry[] {
  // Prefer the main committee over its subcommittees, then shorter names.
  const mainFirst = (entries: CommitteeEntry[]) =>
    [...entries].sort(
      (left, right) =>
        Number(/unterausschuss/iu.test(left.name)) -
          Number(/unterausschuss/iu.test(right.name)) ||
        left.name.length - right.name.length,
    );
  const code = query.trim().toUpperCase();
  const exact = committees.filter((committee) => committee.citation === code);
  if (exact.length > 0) return mainFirst(exact);
  const terms = normalizeSearchText(query)
    .split(/\s+/u)
    .filter(Boolean)
    // "Landwirtschaftsausschuss" names the committee for Landwirtschaft.
    .map((term) =>
      /.{4,}s?ausschuss$/u.test(term)
        ? term.replace(/s?ausschuss$/u, "")
        : term,
    );
  const matches = committees
    .filter((committee) => {
      const name = searchableName(committee.name);
      return terms.every((term) => name.includes(term));
    })
    .sort((left, right) => left.name.length - right.name.length);
  // Prefer the main committee over its subcommittees.
  const main = matches.filter(
    (committee) => !/unterausschuss/iu.test(committee.name),
  );
  return main.length > 0 ? main : matches;
}

function documentLink(agenda: unknown, type: string): string | undefined {
  if (!Array.isArray(agenda)) return undefined;
  for (const entry of agenda) {
    const documents = asRecord(entry)?.documents;
    if (!Array.isArray(documents)) continue;
    for (const document of documents) {
      const record = asRecord(document);
      if (record?.type === type) return toOfficialUrl(record.link);
    }
  }
  return undefined;
}

export function extractCommitteePage(
  payload: unknown,
  path: string,
  today: string,
): CommitteePage {
  const page = pageRecord(payload);
  const meetings: CommitteeMeeting[] = [];
  for (const rawMeeting of Array.isArray(page?.resolutions)
    ? page.resolutions
    : []) {
    const meeting = asRecord(rawMeeting);
    if (meeting === undefined) continue;
    const decisions: CommitteeDecision[] = [];
    for (const rawTop of Array.isArray(meeting.tops) ? meeting.tops : []) {
      const top = asRecord(rawTop);
      for (const rawMaterial of Array.isArray(top?.materials)
        ? top.materials
        : []) {
        const material = asRecord(rawMaterial);
        for (const rawStage of Array.isArray(material?.stages)
          ? material.stages
          : []) {
          const html = stringValue(asRecord(rawStage)?.text);
          if (html === undefined) continue;
          decisions.push({
            ...parseDecisionStage(html),
            agendaItem: stringValue(top?.top),
            record: stringValue(material?.zitation),
            title: stringValue(material?.text),
            recordUrl: toOfficialUrl(material?.url),
          });
        }
      }
    }
    meetings.push({
      number:
        typeof meeting.sitzung_id === "number" ? meeting.sitzung_id : undefined,
      date: officialDate(meeting.date),
      agendaUrl:
        documentLink(meeting.agenda, "HTML") ??
        documentLink(meeting.agenda, "PDF"),
      decisions,
    });
  }

  const plannedMeetings: CommitteePage["plannedMeetings"] = [];
  const pastMeetings: CommitteePage["pastMeetings"] = [];
  for (const rawPhase of Array.isArray(page?.phase) ? page.phase : []) {
    const stages = asRecord(rawPhase)?.stages;
    for (const rawStage of Array.isArray(stages) ? stages : []) {
      const stage = asRecord(rawStage);
      const date = officialDate(stage?.date);
      if (date === undefined) continue;
      const meeting = {
        number:
          typeof stage?.sitzung_id === "number" ? stage.sitzung_id : undefined,
        date,
      };
      (date < today ? pastMeetings : plannedMeetings).push(meeting);
    }
  }
  const reports: CommitteePage["reports"] = [];
  for (const rawGroup of Array.isArray(page?.reports) ? page.reports : []) {
    const group = asRecord(rawGroup);
    for (const rawEntry of Array.isArray(group?.entries) ? group.entries : []) {
      const entry = asRecord(rawEntry);
      const title = stringValue(entry?.text);
      if (title === undefined) continue;
      reports.push({
        date: officialDate(entry?.datum),
        title,
        record: stringValue(entry?.zitation),
        url: toOfficialUrl(entry?.url),
      });
    }
  }

  const pendingItems: CommitteePage["pendingItems"] = [];
  for (const rawGroup of Array.isArray(page?.negotiationitems)
    ? page.negotiationitems
    : []) {
    const group = asRecord(rawGroup);
    for (const rawEntry of Array.isArray(group?.entries) ? group.entries : []) {
      const entry = asRecord(rawEntry);
      const title = stringValue(entry?.text);
      if (title === undefined) continue;
      pendingItems.push({
        status: stringValue(group?.heading) ?? "",
        record: stringValue(entry?.zitation),
        title,
        party: stringValue(entry?.fraktion),
        url: toOfficialUrl(entry?.url),
      });
    }
  }

  return {
    name: stringValue(page?.title),
    citation: stringValue(page?.zitation),
    url: toOfficialUrl(path),
    officers: (Array.isArray(page?.names) ? page.names : []).flatMap(
      (rawName) => {
        const name = asRecord(rawName);
        const role = stringValue(name?.funktext);
        const person = stringValue(name?.name);
        return role === undefined || person === undefined
          ? []
          : [{ role, name: person, url: toOfficialUrl(name?.url) }];
      },
    ),
    meetings: meetings.sort((left, right) =>
      String(right.date ?? "").localeCompare(String(left.date ?? "")),
    ),
    plannedMeetings: plannedMeetings.sort((left, right) =>
      left.date.localeCompare(right.date),
    ),
    pastMeetings: pastMeetings.sort((left, right) =>
      right.date.localeCompare(left.date),
    ),
    reports,
    pressReleases: (Array.isArray(page?.correspondence)
      ? page.correspondence
      : []
    )
      .flatMap((rawRelease) => {
        const release = asRecord(rawRelease);
        const title = stringValue(release?.title);
        return title === undefined
          ? []
          : [
              {
                date: officialDate(release?.date),
                title,
                url: toOfficialUrl(release?.url),
              },
            ];
      })
      .sort((left, right) =>
        String(right.date ?? "").localeCompare(String(left.date ?? "")),
      ),
    pendingItems,
  };
}

export async function getCommitteePage(
  path: string,
  today: string,
): Promise<CommitteePage> {
  return extractCommitteePage(await getJsonRecord(path), path, today);
}

/**
 * The committee decision on a report sent to the plenary is a step in the
 * record of the report, dated on the day of the meeting.
 */
export async function getReportDecisions(
  report: CommitteePage["reports"][number],
  meetingDate: string,
): Promise<CommitteeDecision[]> {
  if (report.url === undefined) return [];
  const page = pageRecord(
    await getJsonRecord(new URL(report.url).pathname, {
      referenceDate: meetingDate,
    }),
  );
  const decisions: CommitteeDecision[] = [];
  for (const rawStage of Array.isArray(page?.stages) ? page.stages : []) {
    const stage = asRecord(rawStage);
    const html = stringValue(stage?.text);
    if (html === undefined || officialDate(stage?.date) !== meetingDate) {
      continue;
    }
    const parsed = parseDecisionStage(html);
    if (!parsed.committeeLink && parsed.committee === undefined) continue;
    // A report step without votes is not a decision.
    if (
      parsed.inFavor.length === 0 &&
      parsed.against.length === 0 &&
      !parsed.unanimous &&
      parsed.outcome === undefined
    ) {
      continue;
    }
    decisions.push({
      ...parsed,
      agendaItem: undefined,
      record: report.record,
      title: report.title,
      recordUrl: report.url,
    });
  }
  return decisions;
}
