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

export interface InvestigativeCommittee {
  name: string;
  title: string;
  legislativePeriod: string | undefined;
  path: string;
  active: boolean;
  established: string | undefined;
  ended: string | undefined;
}

export interface Hearing {
  person: string;
  published: string | undefined;
  record: string | undefined;
  url: string | undefined;
}

export interface InvestigationPage {
  title: string | undefined;
  subject: string | undefined;
  established: string | undefined;
  url: string | undefined;
  officers: Array<{ role: string; name: string }>;
  sittings: Array<{
    number: number | undefined;
    date: string;
    agendaUrl: string | undefined;
  }>;
  hearings: Hearing[];
  otherDocuments: Array<{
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
}

const COMMITTEE_LIST_ID = 2008;
const HEARING = /Befragung\s+(?:der|des)\s+Auskunftsperson(?:en)?\s+(.+)$/u;

export function extractInvestigativeCommittees(
  result: FilterResult,
): InvestigativeCommittee[] {
  return result.rows.flatMap((row) => {
    const title = stringValue(getColumnValue(result, row, "TITLE"));
    const link = stringValue(getColumnValue(result, row, "LINK"));
    const kind = stringValue(getColumnValue(result, row, "AUS_ART"));
    if (
      title === undefined ||
      link === undefined ||
      !(kind === "USA" || /Untersuchungsausschuss/u.test(title))
    ) {
      return [];
    }
    const url = toOfficialUrl(link);
    if (url === undefined) return [];
    const plain = stripHtml(title);
    return [
      {
        name: plain
          .replace(/\s+eingesetzt am .*$/u, "")
          .replace(/^"(.+)"$/u, "$1")
          .replace(/^Untersuchungsausschuss:\s*/u, "")
          .trim(),
        title: plain,
        legislativePeriod: stringValue(getColumnValue(result, row, "GP_CODE")),
        path: new URL(url).pathname,
        active: getColumnValue(result, row, "AKTIV") === "J",
        established: officialDate(getColumnValue(result, row, "AUS_VON")),
        // The list gives the end of the legislative period; the title gives the end of the committee.
        ended:
          officialDate(/beendet am (\d{2}\.\d{2}\.\d{4})/u.exec(plain)?.[1]) ??
          officialDate(getColumnValue(result, row, "AUS_BIS")),
      },
    ];
  });
}

/** Investigative committees of the National Council of all periods, newest first. */
export async function getInvestigativeCommittees(): Promise<
  InvestigativeCommittee[]
> {
  const result = await searchFilter(
    COMMITTEE_LIST_ID,
    { GREMIUM: ["NR"] },
    MAX_PROTOCOL_RESPONSE_BYTES,
  );
  return extractInvestigativeCommittees(result).sort((left, right) =>
    (right.established ?? "").localeCompare(left.established ?? ""),
  );
}

export function matchInvestigativeCommittees(
  committees: InvestigativeCommittee[],
  query: string,
): InvestigativeCommittee[] {
  const terms = normalizeSearchText(query)
    .split(/\s+/u)
    .filter(Boolean)
    .map((term) =>
      term.replace(/-?untersuchungsausschuss$|-?u-?ausschuss$/u, ""),
    )
    .filter(Boolean);
  return committees.filter((committee) => {
    const text = normalizeSearchText(
      `${committee.title} ${committee.legislativePeriod ?? ""}`,
    );
    return terms.every((term) => text.includes(term));
  });
}

export function extractInvestigationPage(
  payload: unknown,
  path: string,
): InvestigationPage {
  const page = pageRecord(payload);
  const officers = (Array.isArray(page?.names) ? page.names : []).flatMap(
    (rawName) => {
      const name = asRecord(rawName);
      const role = stringValue(name?.funktext);
      const person = stringValue(name?.name);
      return role === undefined || person === undefined
        ? []
        : [{ role, name: person }];
    },
  );
  const stages = (Array.isArray(page?.phase) ? page.phase : []).flatMap(
    (phase) => {
      const list = asRecord(phase)?.stages;
      return Array.isArray(list) ? list.map(asRecord) : [];
    },
  );
  const sittings = stages.flatMap((stage) => {
    const date = officialDate(stage?.date);
    const number = Number(stage?.sitzung_id);
    if (date === undefined || !Number.isInteger(number)) return [];
    const agenda = JSON.stringify(stage?.text_postfix ?? "").match(
      /\/dokument\/[^"]+?\/TO_[^"]+?\.html/u,
    )?.[0];
    return [{ number, date, agendaUrl: toOfficialUrl(agenda) }];
  });
  const hearings: Hearing[] = [];
  const otherDocuments: InvestigationPage["otherDocuments"] = [];
  for (const group of Array.isArray(page?.reports) ? page.reports : []) {
    const entries = asRecord(group)?.entries;
    for (const rawEntry of Array.isArray(entries) ? entries : []) {
      const entry = asRecord(rawEntry);
      const text = stripHtml(stringValue(entry?.text) ?? "").replace(
        /\s+/gu,
        " ",
      );
      if (text === "") continue;
      const item = {
        date: officialDate(entry?.datum),
        record: stringValue(entry?.zitation),
        url: toOfficialUrl(entry?.url),
      };
      const person = HEARING.exec(text)?.[1]?.trim();
      if (person === undefined) {
        otherDocuments.push({ ...item, title: text });
      } else {
        hearings.push({
          person,
          published: item.date,
          record: item.record,
          url: item.url,
        });
      }
    }
  }
  const pressReleases = (
    Array.isArray(page?.correspondence) ? page.correspondence : []
  ).flatMap((rawRelease) => {
    const release = asRecord(rawRelease);
    const title = stringValue(release?.title);
    return title === undefined
      ? []
      : [
          {
            date: officialDate(release?.date),
            title: stripHtml(title),
            url: toOfficialUrl(release?.url),
          },
        ];
  });
  return {
    title: stringValue(page?.title),
    subject: (() => {
      const description = stringValue(page?.description);
      return description === undefined
        ? undefined
        : stripHtml(description).replace(/\s+/gu, " ");
    })(),
    established: officialDate(page?.aus_von ?? page?.einlangen),
    url: toOfficialUrl(path),
    officers,
    sittings: sittings.sort((left, right) =>
      left.date.localeCompare(right.date),
    ),
    hearings,
    otherDocuments,
    pressReleases,
  };
}

export async function getInvestigationPage(
  path: string,
  referenceDate: string,
): Promise<InvestigationPage> {
  return extractInvestigationPage(
    await getJsonRecord(path, { referenceDate }),
    path,
  );
}
