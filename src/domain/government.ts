import type { FilterResult } from "../api/parliament-api.js";
import {
  getColumnValue,
  searchFilter,
  toOfficialUrl,
} from "../api/parliament-api.js";
import { MAX_PROTOCOL_RESPONSE_BYTES } from "../shared/constants.js";
import { officialDate } from "../shared/dates.js";
import {
  normalizeSearchText,
  stringValue,
  stripHtml,
} from "../shared/values.js";

const GOVERNMENT_LIST_ID = 1717;

export interface GovernmentRole {
  personId: string;
  name: string;
  function: string;
  ministry: string | undefined;
  party: string | undefined;
  government: string;
  start: string | undefined;
  end: string | undefined;
  url: string | undefined;
  /** A chancellor, B vice-chancellor, C minister, D state secretary, E entrusted with a ministry. */
  rank: string | undefined;
  governmentStart: string | undefined;
  /** The role belongs to the current government. */
  current: boolean;
}

const MONTHS = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
];

/** Reads a date such as "Mon Mar 03 01:00:00 CET 2025" (Vienna time). */
export function javaDate(value: unknown): string | undefined {
  const match = /^\w{3} (\w{3}) (\d{2}) [\d:]+ \w+ (\d{4})$/u.exec(
    typeof value === "string" ? value.trim() : "",
  );
  const month = MONTHS.indexOf(match?.[1] ?? "") + 1;
  return match === null || month === 0
    ? undefined
    : `${match[3]}-${String(month).padStart(2, "0")}-${match[2]}`;
}

export function extractGovernmentRoles(result: FilterResult): GovernmentRole[] {
  return result.rows.flatMap((row) => {
    const personId = String(getColumnValue(result, row, "pad_intern") ?? "");
    const name = stringValue(getColumnValue(result, row, "NAME"));
    if (!/^\d+$/u.test(personId) || name === undefined) return [];
    const functionText = stringValue(getColumnValue(result, row, "FUNKTIONK"));
    return [
      {
        personId,
        name: stripHtml(name),
        function: stripHtml(functionText?.split(/<br\s*\/?>/iu)[0] ?? "")
          .replace(/\s+/gu, " ")
          .trim(),
        ministry: stringValue(getColumnValue(result, row, "RESSORT")),
        party: stringValue(getColumnValue(result, row, "PART_CODE")),
        government: (
          stringValue(getColumnValue(result, row, "REGIERUNG")) ?? ""
        ).trim(),
        start: officialDate(getColumnValue(result, row, "FUNKSTART")),
        end: officialDate(getColumnValue(result, row, "FUNKEND")),
        url: toOfficialUrl(getColumnValue(result, row, "PHREF")),
        rank: stringValue(getColumnValue(result, row, "FUNKTION_RNR")),
        governmentStart: javaDate(getColumnValue(result, row, "REGSTART")),
        current: getColumnValue(result, row, "REG_AKT") === "aktuell",
      },
    ];
  });
}

/** All members of all federal governments since 1918, with their terms. */
export async function getGovernmentRoles(): Promise<GovernmentRole[]> {
  const result = await searchFilter(
    GOVERNMENT_LIST_ID,
    {},
    MAX_PROTOCOL_RESPONSE_BYTES,
  );
  if (result.count > result.rows.length) {
    throw new Error(
      "The Parliament returned an incomplete list of government members.",
    );
  }
  return extractGovernmentRoles(result);
}

/** All roles of a person on a date; a person can hold several at once. */
export function rolesAt(
  roles: GovernmentRole[],
  personId: string,
  date: string | undefined,
): GovernmentRole[] {
  return roles.filter(
    (role) =>
      role.personId === personId &&
      (date === undefined ||
        ((role.start === undefined || role.start <= date) &&
          (role.end === undefined || role.end >= date))),
  );
}

export function roleAt(
  roles: GovernmentRole[],
  personId: string,
  date: string | undefined,
): GovernmentRole | undefined {
  const candidates = roles.filter((role) => role.personId === personId);
  if (date === undefined) return candidates[0];
  return (
    candidates.find(
      (role) =>
        (role.start === undefined || role.start <= date) &&
        (role.end === undefined || role.end >= date),
    ) ?? undefined
  );
}

/** Government roles whose holder or ministry contains all the given words. */
export function findGovernmentRoles(
  roles: GovernmentRole[],
  query: string,
): GovernmentRole[] {
  const terms = normalizeSearchText(query).split(/\s+/u).filter(Boolean);
  return roles.filter((role) => {
    const text = normalizeSearchText(
      `${role.name} ${role.function} ${role.ministry ?? ""}`,
    );
    return terms.every((term) => text.includes(term));
  });
}
