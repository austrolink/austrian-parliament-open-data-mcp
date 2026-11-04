import type { FilterResult } from "../api/parliament-api.js";
import {
  getColumnValueByFieldName,
  searchFilter,
  toOfficialUrl,
} from "../api/parliament-api.js";
import { MAX_PROTOCOL_RESPONSE_BYTES } from "../shared/constants.js";
import { apiDateRange, officialDate } from "../shared/dates.js";
import { stringArrayValue, stringValue } from "../shared/values.js";

export type InquiryChamber = "national_council" | "federal_council";

export interface Inquiry {
  number: string;
  date: string | undefined;
  title: string;
  parties: string[];
  personIds: string[];
  status: "answered" | "open" | "urgent";
  deadline: string | undefined;
  answer: string | undefined;
  answerUrl: string | undefined;
  url: string | undefined;
}

// Answers by ministers (AB, AB-BR) and by the President (ABPR).
const ANSWERED =
  /\s+-\s+beantwortet durch (\d+\/AB(?:PR|-BR)?(?:\/\d{4})?)\s*$/u;
const DEADLINE =
  /\s+-\s+Frist für die Beantwortung (\d{1,2}\.\d{1,2}\.\d{4})\s*$/u;
const URGENT = /\s+-\s+Dringliche Anfrage\s*$/u;
const PARTY_SUFFIX = /\s*\(([^()]*)\)\s*$/u;

function answerPath(answer: string, legislativePeriod: string | undefined) {
  const federalCouncil = /^(\d+)\/AB-BR/u.exec(answer);
  if (federalCouncil?.[1] !== undefined) {
    return `/gegenstand/BR/AB-BR/${federalCouncil[1]}`;
  }
  const match = /^(\d+)\/(AB(?:PR)?)(?:\/\d{4})?$/u.exec(answer);
  return match?.[1] === undefined ||
    match[2] === undefined ||
    legislativePeriod === undefined
    ? undefined
    : `/gegenstand/${legislativePeriod}/${match[2]}/${match[1]}`;
}

function paddedDate(value: string): string | undefined {
  const [day, month, year] = value.split(".");
  return day === undefined || month === undefined || year === undefined
    ? undefined
    : `${year}-${month.padStart(2, "0")}-${day.padStart(2, "0")}`;
}

export function extractInquiries(result: FilterResult): Inquiry[] {
  return result.rows.flatMap((row) => {
    const field = (name: string) =>
      getColumnValueByFieldName(result, row, name);
    const number = stringValue(field("ZITATION"));
    const path = stringValue(field("PFAD"));
    if (number === undefined || path === undefined) return [];
    const withoutParty = path.replace(PARTY_SUFFIX, "");
    const answer = ANSWERED.exec(withoutParty)?.[1];
    const deadline = DEADLINE.exec(withoutParty)?.[1];
    const urgent = URGENT.test(withoutParty);
    const title = withoutParty
      .replace(ANSWERED, "")
      .replace(DEADLINE, "")
      .replace(URGENT, "")
      .trim();
    const answerLink =
      answer === undefined
        ? undefined
        : answerPath(answer, stringValue(field("GP_CODE")));
    return [
      {
        number,
        date: officialDate(field("DATUM")),
        title,
        parties: stringArrayValue(field("FRAK_CODE")),
        personIds: stringArrayValue(field("PAD_INTERN")),
        status: urgent
          ? "urgent"
          : answer !== undefined || field("STATUS") === "5"
            ? "answered"
            : "open",
        deadline: deadline === undefined ? undefined : paddedDate(deadline),
        answer,
        answerUrl:
          answerLink === undefined ? undefined : toOfficialUrl(answerLink),
        url: toOfficialUrl(field("HIS_URL")),
      },
    ];
  });
}

export async function getInquiries(options: {
  startDate: string;
  endDate: string;
  chamber: InquiryChamber;
  personId?: string | undefined;
  party?: string | undefined;
}): Promise<Inquiry[]> {
  const filters: Record<string, string[]> = {
    DOKTYP: options.chamber === "federal_council" ? ["J-BR"] : ["J", "JPR"],
    DATUM_VON: apiDateRange(options.startDate, options.endDate),
  };
  if (options.personId !== undefined) filters.PAD_INTERN = [options.personId];
  if (options.party !== undefined) filters.FRAK_CODE = [options.party];
  const result = await searchFilter(101, filters, MAX_PROTOCOL_RESPONSE_BYTES);
  if (result.count > result.rows.length) {
    throw new Error(
      "The Parliament returned an incomplete inquiry list. Narrow the date range.",
    );
  }
  return extractInquiries(result);
}

/** Dates of answers, to compute how long each answer took. */
export async function getAnswerDates(
  startDate: string,
  endDate: string,
  chamber: InquiryChamber,
): Promise<Map<string, string>> {
  const result = await searchFilter(
    101,
    {
      DOKTYP: chamber === "federal_council" ? ["AB-BR"] : ["AB", "ABPR"],
      DATUM_VON: apiDateRange(startDate, endDate),
    },
    MAX_PROTOCOL_RESPONSE_BYTES,
  );
  const dates = new Map<string, string>();
  for (const row of result.rows) {
    const number = stringValue(
      getColumnValueByFieldName(result, row, "ZITATION"),
    );
    const date = officialDate(getColumnValueByFieldName(result, row, "DATUM"));
    if (number !== undefined && date !== undefined) dates.set(number, date);
  }
  return dates;
}
