import type { FilterResult } from "../api/parliament-api.js";
import {
  getColumnValue,
  getColumnValueByFieldName,
  getJsonRecord,
  getOfficialHtml,
  searchFilter,
  toOfficialUrl,
} from "../api/parliament-api.js";
import { MAX_PROTOCOL_RESPONSE_BYTES } from "../shared/constants.js";
import { officialDate } from "../shared/dates.js";
import {
  asRecord,
  stringArrayValue,
  stringValue,
  stripHtml,
} from "../shared/values.js";
import { pageRecord } from "./sessions.js";

export type ParticipationKind =
  "citizens_initiative" | "petition" | "popular_initiative";

export interface ParticipationItem {
  kind: ParticipationKind;
  number: string;
  title: string;
  legislativePeriod: string | undefined;
  date: string | undefined;
  path: string | undefined;
  /** Online supports of an initiative or petition. */
  supports: number | undefined;
  statements: number | undefined;
  /** Participations in the last 30 days, as the website shows them. */
  trend: number | undefined;
  open: boolean | undefined;
  topics: string[];
}

export interface ParticipationRecord {
  status: string | undefined;
  sponsor: string | undefined;
  lastStep: { date: string | undefined; text: string } | undefined;
  documentPath: string | undefined;
}

export interface PopularInitiativeResult {
  eligibleVoters: number;
  entries: number;
  percent: number;
}

const PARTICIPATION_LIST_ID = 143;
const RECORDS_LIST_ID = 101;
const KIND_BY_TYPE: Record<string, ParticipationKind> = {
  BI: "citizens_initiative",
  PET: "petition",
};

function count(value: unknown): number | undefined {
  const number = typeof value === "number" ? value : Number(value);
  return Number.isFinite(number) && value !== null && value !== ""
    ? number
    : undefined;
}

function recordPathOf(value: unknown): string | undefined {
  const url = toOfficialUrl(value);
  return url === undefined ? undefined : new URL(url).pathname;
}

export function extractParticipation(
  result: FilterResult,
): ParticipationItem[] {
  return result.rows.flatMap((row) => {
    const type = stringValue(getColumnValueByFieldName(result, row, "DOKTYP"));
    const kind = type === undefined ? undefined : KIND_BY_TYPE[type];
    const number = stringValue(getColumnValue(result, row, "Nr."));
    const subject = stringValue(getColumnValue(result, row, "Betreff"));
    if (kind === undefined || number === undefined || subject === undefined) {
      return [];
    }
    const active = getColumnValueByFieldName(result, row, "AKTIV");
    return [
      {
        kind,
        number,
        title: subject.replace(/\s*\(\d+\/(?:BI|PET)\)$/u, ""),
        legislativePeriod: stringValue(
          getColumnValueByFieldName(result, row, "GP_CODE"),
        ),
        date: officialDate(getColumnValue(result, row, "Datum")),
        path: recordPathOf(getColumnValue(result, row, "b")),
        supports: count(getColumnValue(result, row, "Unterstützungen")),
        statements: count(getColumnValue(result, row, "Stellungnahmen")),
        trend: count(getColumnValue(result, row, "Trend")),
        open: active === "J" ? true : active === "N" ? false : undefined,
        topics: stringArrayValue(getColumnValue(result, row, "THEMEN")),
      },
    ];
  });
}

/** Citizens' initiatives and petitions with their online supports. */
export async function getParticipation(
  types: Array<"BI" | "PET">,
  legislativePeriod: string | undefined,
): Promise<ParticipationItem[]> {
  const filters: Record<string, string[]> = { DOKTYP: types };
  if (legislativePeriod !== undefined) filters.GP_CODE = [legislativePeriod];
  const result = await searchFilter(
    PARTICIPATION_LIST_ID,
    filters,
    MAX_PROTOCOL_RESPONSE_BYTES,
  );
  if (result.count > result.rows.length) {
    throw new Error(
      "The Parliament returned an incomplete list of initiatives. Try again later.",
    );
  }
  return extractParticipation(result);
}

export function extractPopularInitiatives(
  result: FilterResult,
): ParticipationItem[] {
  return result.rows.flatMap((row) => {
    const number = stringValue(
      getColumnValueByFieldName(result, row, "ZITATION"),
    );
    const title = stringValue(getColumnValueByFieldName(result, row, "PFAD"));
    if (number === undefined || title === undefined) return [];
    return [
      {
        kind: "popular_initiative" as const,
        number,
        // Initiatives that a new National Council takes over carry this note.
        title: title.replace(/\s+-\s+Verhandlungsgegenstand gem\..*$/u, ""),
        legislativePeriod: stringValue(
          getColumnValueByFieldName(result, row, "GP_CODE"),
        ),
        date: officialDate(getColumnValueByFieldName(result, row, "DATUM")),
        path: recordPathOf(getColumnValueByFieldName(result, row, "HIS_URL")),
        supports: undefined,
        statements: undefined,
        trend: undefined,
        open: undefined,
        topics: stringArrayValue(
          getColumnValueByFieldName(result, row, "THEMEN"),
        ),
      },
    ];
  });
}

/** Popular initiatives (Volksbegehren) that reached the National Council. */
export async function getPopularInitiatives(
  legislativePeriod: string | undefined,
): Promise<ParticipationItem[]> {
  const filters: Record<string, string[]> = { DOKTYP: ["VOLKBG"] };
  if (legislativePeriod !== undefined) filters.GP_CODE = [legislativePeriod];
  const result = await searchFilter(
    RECORDS_LIST_ID,
    filters,
    MAX_PROTOCOL_RESPONSE_BYTES,
  );
  if (result.count > result.rows.length) {
    throw new Error(
      "The Parliament returned an incomplete list of popular initiatives. Try again later.",
    );
  }
  return extractPopularInitiatives(result);
}

export function extractParticipationRecord(
  payload: unknown,
): ParticipationRecord {
  const page = pageRecord(payload);
  const names = Array.isArray(page?.names) ? page.names.map(asRecord) : [];
  const sponsor = names.find((name) =>
    /Erstunterzeich|überreicht/iu.test(stringValue(name?.funktext) ?? ""),
  );
  const sponsorName = stringValue(sponsor?.name);
  const party = stringValue(sponsor?.frak_code);
  const stages = (Array.isArray(page?.phase) ? page.phase : []).flatMap(
    (phase) => {
      const list = asRecord(phase)?.stages;
      return Array.isArray(list) ? list : [];
    },
  );
  const last = stages
    .map(asRecord)
    .map((stage) => ({
      date: officialDate(stage?.date),
      text: stripHtml(stringValue(stage?.text) ?? "").replace(/\s+/gu, " "),
    }))
    .filter((stage) => stage.text !== "" && stage.date !== undefined)
    .sort((left, right) => (left.date ?? "").localeCompare(right.date ?? ""))
    .at(-1);
  const status = stringValue(asRecord(page?.status)?.description);
  const documentPath = (Array.isArray(page?.documents) ? page.documents : [])
    .flatMap((group) => {
      const documents = asRecord(group)?.documents;
      return Array.isArray(documents) ? documents : [];
    })
    .map((document) => stringValue(asRecord(document)?.link))
    .find((link) => link?.endsWith(".html") === true);
  return {
    status:
      status === undefined
        ? undefined
        : stripHtml(status.replace(/<br\s*\/?>/giu, "; ")).replace(
            /\s+/gu,
            " ",
          ),
    sponsor:
      sponsorName === undefined
        ? undefined
        : party === undefined
          ? sponsorName
          : `${sponsorName} (${party})`,
    lastStep: last,
    documentPath,
  };
}

export async function getParticipationRecord(
  path: string,
): Promise<ParticipationRecord> {
  return extractParticipationRecord(await getJsonRecord(path));
}

function integer(value: string): number {
  return Number(value.replace(/[\s.,]/gu, ""));
}

/**
 * Reads the result of the Federal Electoral Board from the text of a popular
 * initiative: the row for all of Austria with eligible voters, valid entries,
 * and the percentage.
 */
export function parsePopularInitiativeResult(
  html: string,
): PopularInitiativeResult | undefined {
  const text = stripHtml(html.replace(/<[^>]+>/gu, " "))
    .replace(/\u00a0/gu, " ")
    .replace(/\s+/gu, " ");
  const pattern =
    /Österreich (\d{1,2}[ .,]\d{3}[ .]\d{3}) (\d{1,3}(?:[ .]\d{3}){1,2}) (\d{1,2},\d{1,2})/gu;
  for (const match of text.matchAll(pattern)) {
    const eligibleVoters = integer(match[1] ?? "");
    const entries = integer(match[2] ?? "");
    const percent = Number((match[3] ?? "").replace(",", "."));
    // The percentage must agree with the two numbers.
    if (Math.abs((entries / eligibleVoters) * 100 - percent) < 0.06) {
      return { eligibleVoters, entries, percent };
    }
  }
  return undefined;
}

export async function getPopularInitiativeResult(
  documentPath: string,
): Promise<PopularInitiativeResult | undefined> {
  return parsePopularInitiativeResult(await getOfficialHtml(documentPath));
}
