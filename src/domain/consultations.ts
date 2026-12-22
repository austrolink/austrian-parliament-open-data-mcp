import type { FilterResult } from "../api/parliament-api.js";
import {
  getColumnValue,
  getJsonRecord,
  searchFilter,
  toOfficialUrl,
} from "../api/parliament-api.js";
import { addDays } from "../api/cache.js";
import {
  MAX_PROTOCOL_RESPONSE_BYTES,
  SESSION_DETAIL_CONCURRENCY,
} from "../shared/constants.js";
import { officialDate } from "../shared/dates.js";
import {
  asRecord,
  mapWithConcurrency,
  normalizeSearchText,
  stringArrayValue,
  stringValue,
  stripHtml,
} from "../shared/values.js";
import { pageRecord } from "./sessions.js";

const CONSULTATIONS_LIST_ID = 143;
const STATEMENTS_LIST_ID = 142;
const RECORD_PATH =
  /^\/gegenstand\/([IVXLCDM]+|BR)\/([A-Z]{1,8})\/(\d{1,6})\/?$/u;
const RECORD_CITATION = /^(\d{1,6})\/([A-Z]{1,8})$/u;
const REVIEW_DEADLINE =
  /Begutachtungsfrist\D{0,5}(\d{1,2})\.(\d{1,2})\.(\d{4})/u;

export interface Consultation {
  number: string;
  title: string;
  path: string | undefined;
  received: string | undefined;
  open: boolean;
  statements: number | undefined;
  ministryCode: string | undefined;
  topics: string[];
}

export interface RecordReference {
  legislativePeriod: string;
  type: string;
  number: string;
  path: string;
}

export interface ConsultationRecord {
  path: string;
  url: string | undefined;
  citation: string | undefined;
  title: string | undefined;
  type: string | undefined;
  received: string | undefined;
  reviewDeadline: string | undefined;
  submittedBy: string | undefined;
  ministry: string | undefined;
  statementFilters: Record<string, string[]> | undefined;
}

export interface Statement {
  number: string;
  citation: string;
  sortNumber: number;
  date: string | undefined;
  sender: string;
  isPublic: boolean;
  url: string | undefined;
  /** Online supports (Unterstützungen) of the statement. */
  supports: number;
}

/** Accepts a record path such as /gegenstand/XXVIII/ME/137 or 137/ME. */
export function parseRecordReference(
  value: string,
  legislativePeriod: string,
): RecordReference | undefined {
  const trimmed = value.trim();
  const path = RECORD_PATH.exec(trimmed);
  if (
    path?.[1] !== undefined &&
    path[2] !== undefined &&
    path[3] !== undefined
  ) {
    const number = String(Number(path[3]));
    return {
      legislativePeriod: path[1],
      type: path[2],
      number,
      path: `/gegenstand/${path[1]}/${path[2]}/${number}`,
    };
  }
  const citation = RECORD_CITATION.exec(trimmed.toUpperCase());
  if (citation?.[1] === undefined || citation[2] === undefined) {
    return undefined;
  }
  const number = String(Number(citation[1]));
  return {
    legislativePeriod,
    type: citation[2],
    number,
    path: `/gegenstand/${legislativePeriod}/${citation[2]}/${number}`,
  };
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
}

export function extractConsultations(result: FilterResult): Consultation[] {
  return result.rows.flatMap((row) => {
    const number = stringValue(getColumnValue(result, row, "Nr."));
    const subject = stringValue(getColumnValue(result, row, "Betreff"));
    if (number === undefined || subject === undefined) return [];
    const statements = getColumnValue(result, row, "Stellungnahmen");
    const path = toOfficialUrl(getColumnValue(result, row, "b"));
    return [
      {
        number,
        title: subject.replace(
          new RegExp(`\\s*\\(${escapeRegExp(number)}\\)$`, "u"),
          "",
        ),
        path: path === undefined ? undefined : new URL(path).pathname,
        received: officialDate(getColumnValue(result, row, "Datum")),
        open: getColumnValue(result, row, "AKTIV") === "J",
        statements: typeof statements === "number" ? statements : undefined,
        ministryCode: stringValue(getColumnValue(result, row, "MIN")),
        topics: stringArrayValue(getColumnValue(result, row, "THEMEN")),
      },
    ];
  });
}

/** Ministerial drafts in review (Begutachtung) of legislative periods. */
export async function getConsultations(
  legislativePeriods: string | string[],
  status: "open" | "closed" | "all",
): Promise<Consultation[]> {
  const filters: Record<string, string[]> = {
    GP_CODE: [legislativePeriods].flat(),
    DOKTYP: ["MEG"],
  };
  if (status !== "all") filters.AKTIV = [status === "open" ? "J" : "N"];
  const result = await searchFilter(
    CONSULTATIONS_LIST_ID,
    filters,
    MAX_PROTOCOL_RESPONSE_BYTES,
  );
  if (result.count > result.rows.length) {
    throw new Error(
      "The Parliament returned an incomplete list of consultations. Try again later.",
    );
  }
  return extractConsultations(result);
}

function reviewDeadline(stages: unknown): string | undefined {
  if (!Array.isArray(stages)) return undefined;
  for (const stage of stages) {
    const match = REVIEW_DEADLINE.exec(
      stringValue(asRecord(stage)?.text) ?? "",
    );
    if (
      match?.[1] !== undefined &&
      match[2] !== undefined &&
      match[3] !== undefined
    ) {
      return `${match[3]}-${match[2].padStart(2, "0")}-${match[1].padStart(2, "0")}`;
    }
  }
  return undefined;
}

function statementFilters(
  statements: unknown,
): Record<string, string[]> | undefined {
  const definition = asRecord(
    asRecord(asRecord(asRecord(statements)?.filter)?.data)?.definition,
  );
  if (definition?.listeId !== STATEMENTS_LIST_ID) return undefined;
  const parameters =
    asRecord(definition.fixedParams) ?? asRecord(definition.params);
  if (parameters === undefined) return undefined;
  const filters: Record<string, string[]> = {};
  for (const [key, value] of Object.entries(parameters)) {
    if (!/^[A-Z_]{1,40}$/u.test(key) || !Array.isArray(value)) continue;
    filters[key] = value.map((item) => String(item));
  }
  return Object.keys(filters).length === 0 ? undefined : filters;
}

export function extractConsultationRecord(
  payload: unknown,
  path: string,
): ConsultationRecord {
  const page = pageRecord(payload);
  const sender = Array.isArray(page?.names)
    ? page.names
        .map(asRecord)
        .find((name) => stringValue(name?.funktext) === "Übermittelt von")
    : undefined;
  return {
    path,
    url: toOfficialUrl(path),
    citation: stringValue(page?.zitation),
    title: stringValue(page?.title),
    type: stringValue(page?.type),
    received: officialDate(page?.einlangen),
    reviewDeadline: reviewDeadline(page?.stages),
    submittedBy: stringValue(sender?.name),
    ministry: stringValue(sender?.ltext),
    statementFilters: statementFilters(page?.statements),
  };
}

export async function getConsultationRecord(
  path: string,
): Promise<ConsultationRecord> {
  return extractConsultationRecord(await getJsonRecord(path), path);
}

export function extractStatements(result: FilterResult): Statement[] {
  return result.rows
    .flatMap((row) => {
      const citation = stringValue(getColumnValue(result, row, "Nr"));
      if (citation === undefined) return [];
      const from = stringValue(getColumnValue(result, row, "Von")) ?? "";
      const link = /href\s*=\s*["']([^"']+)["']/u.exec(from)?.[1];
      const url = link === undefined ? undefined : toOfficialUrl(link);
      const number = citation.split("-")[0] ?? citation;
      return [
        {
          number,
          citation,
          sortNumber: Number.parseInt(number, 10) || 0,
          date: officialDate(getColumnValue(result, row, "DATUM")),
          sender: stripHtml(from)
            .replace(
              new RegExp(`\\s*\\(${escapeRegExp(citation)}\\)\\s*$`, "u"),
              "",
            )
            .trim(),
          isPublic: url !== undefined,
          url,
          supports: Number(getColumnValue(result, row, "Unterstützungen")) || 0,
        },
      ];
    })
    .sort((left, right) => left.sortNumber - right.sortNumber);
}

export async function getStatements(
  record: ConsultationRecord,
  reference: RecordReference,
): Promise<Statement[]> {
  const result = await searchFilter(
    STATEMENTS_LIST_ID,
    record.statementFilters ?? {
      BEZUG_GP_CODE: [reference.legislativePeriod],
      BEZUG_ITYP: [reference.type],
      BEZUG_INR: [reference.number],
    },
    MAX_PROTOCOL_RESPONSE_BYTES,
  );
  if (result.count > result.rows.length) {
    throw new Error(
      "The Parliament returned an incomplete list of statements. Try again later.",
    );
  }
  return extractStatements(result);
}

/** A review period rarely lasts longer; earlier drafts cannot end in the range. */
export const MAX_REVIEW_PERIOD_DAYS = 180;
export const MAX_DEADLINE_LOOKUPS = 60;

export interface ConsultationWithDeadline {
  consultation: Consultation;
  reviewDeadline: string | undefined;
}

/**
 * Drafts that match the title words, with the end of their review period.
 * With a deadline range, the end of the review period of every candidate
 * is read from its record; otherwise only for the returned drafts.
 */
export async function findConsultations(options: {
  legislativePeriod: string | string[];
  status: "open" | "closed" | "all";
  terms: string[];
  /** Words in one of the topics, for example "Klima". */
  topic?: string | undefined;
  /** Ministry code, for example BMJ. */
  ministry?: string | undefined;
  deadlineFrom?: string | undefined;
  deadlineTo?: string | undefined;
  maxResults: number;
  truncateLookups?: boolean;
}): Promise<{ matched: number; items: ConsultationWithDeadline[] }> {
  const { deadlineFrom, deadlineTo } = options;
  const topicTerms = normalizeSearchText(options.topic ?? "")
    .split(/\s+/u)
    .filter(Boolean);
  const ministry = normalizeSearchText(options.ministry ?? "");
  const consultations = (
    await getConsultations(options.legislativePeriod, options.status)
  )
    .filter((consultation) =>
      options.terms.every((term) =>
        normalizeSearchText(
          `${consultation.title} ${consultation.number} ${consultation.ministryCode ?? ""}`,
        ).includes(term),
      ),
    )
    .filter(
      (consultation) =>
        (ministry === "" ||
          normalizeSearchText(consultation.ministryCode ?? "") === ministry) &&
        (topicTerms.length === 0 ||
          consultation.topics.some((topic) =>
            topicTerms.every((term) =>
              normalizeSearchText(topic).includes(term),
            ),
          )),
    )
    .filter(
      (consultation) =>
        consultation.received === undefined ||
        ((deadlineTo === undefined || consultation.received <= deadlineTo) &&
          (deadlineFrom === undefined ||
            consultation.received >=
              addDays(deadlineFrom, -MAX_REVIEW_PERIOD_DAYS))),
    )
    .sort((left, right) =>
      String(right.received ?? "").localeCompare(String(left.received ?? "")),
    );
  const filterByDeadline =
    deadlineFrom !== undefined || deadlineTo !== undefined;
  if (
    filterByDeadline &&
    consultations.length > MAX_DEADLINE_LOOKUPS &&
    options.truncateLookups !== true
  ) {
    throw new Error(
      `More than ${MAX_DEADLINE_LOOKUPS} drafts can match the deadline range. Add title words or narrow the range.`,
    );
  }
  const candidates = filterByDeadline
    ? consultations.slice(0, MAX_DEADLINE_LOOKUPS)
    : consultations.slice(0, options.maxResults);
  const withDeadlines = await mapWithConcurrency(
    candidates,
    SESSION_DETAIL_CONCURRENCY,
    async (consultation) => ({
      consultation,
      reviewDeadline:
        consultation.path === undefined
          ? undefined
          : (await getConsultationRecord(consultation.path)).reviewDeadline,
    }),
    "Consultation records",
  );
  const items = withDeadlines.filter(
    ({ reviewDeadline }) =>
      !filterByDeadline ||
      (reviewDeadline !== undefined &&
        (deadlineFrom === undefined || reviewDeadline >= deadlineFrom) &&
        (deadlineTo === undefined || reviewDeadline <= deadlineTo)),
  );
  return {
    matched: filterByDeadline ? items.length : consultations.length,
    items,
  };
}
