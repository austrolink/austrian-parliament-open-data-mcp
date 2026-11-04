import type { FilterResult } from "../api/parliament-api.js";
import {
  getColumnValue,
  getColumnValueByFieldName,
  searchFilter,
  searchFormList,
  toOfficialUrl,
} from "../api/parliament-api.js";
import {
  MAX_PEOPLE_RESPONSE_BYTES,
  MAX_PROTOCOL_RESPONSE_BYTES,
} from "../shared/constants.js";
import { officialDate } from "../shared/dates.js";
import {
  asRecord,
  nestedRecords,
  personIdFromPath,
  stringValue,
  stripHtml,
} from "../shared/values.js";
import type { MemberChamber } from "./composition.js";
import type { GovernmentRole } from "./government.js";

export interface PresidentTerm {
  chamber: MemberChamber;
  office: string;
  /** 1 president or chair, 2 second president or deputy, 3 third president. */
  rank: number;
  name: string;
  personId: string | undefined;
  url: string | undefined;
  club: string | undefined;
  clubName: string | undefined;
  state: string | undefined;
  start: string | undefined;
  end: string | undefined;
}

export interface GovernmentSummary {
  name: string;
  start: string | undefined;
  /**
   * The last day in office: the start of the next government, or the end of
   * the last role when no government followed at once.
   */
  end: string | undefined;
  heads: string[];
  viceChancellors: string[];
  parties: Array<{ party: string; members: number }>;
  members: number;
  current: boolean;
}

export interface LegislativePeriod {
  period: string;
  firstSitting: string;
  lastSitting: string;
  sittings: number;
}

export interface SittingTimes {
  begin: string | undefined;
  end: string | undefined;
  /** Time in session, without interruptions. */
  minutes: number | undefined;
  /** Days on which the sitting met; a sitting can continue on the next days. */
  days: number;
  /** The end in minutes after midnight of the last sitting day; more than 1440 after midnight. */
  endOfDay: number | undefined;
}

const PRESIDENT_FORM = "WFW_003";
const PRESIDENT_FORM_FILTERS = {
  NRBR: ["NR"],
  "1PNR": ["1PNR"],
  "2PNR": ["2PNR"],
  "3PNR": ["3PNR"],
  R_WF: ["FR"],
  M: ["M"],
  W: ["W"],
};
const FEDERAL_COUNCIL_PRESIDENTS_LIST_ID = 10401;
const PROTOCOL_LIST_ID = 211;

/** "20241024" → "2024-10-24". */
function compactDate(value: unknown): string | undefined {
  const match = /^(\d{4})(\d{2})(\d{2})$/u.exec(String(value ?? "").trim());
  return match === null ? undefined : `${match[1]}-${match[2]}-${match[3]}`;
}

function tooltip(value: unknown): string | undefined {
  const title = /title\s*=\s*"([^"]+)"/u.exec(String(value ?? ""))?.[1];
  return title === undefined ? undefined : stripHtml(title);
}

export function extractNationalCouncilPresidents(
  result: FilterResult,
): PresidentTerm[] {
  return result.rows.flatMap((row) => {
    const name = stringValue(getColumnValue(result, row, "Name"));
    const office = stringValue(getColumnValue(result, row, "Funktion"));
    if (name === undefined || office === undefined) return [];
    const code = stringValue(getColumnValue(result, row, "mpol_code"));
    const link = getColumnValue(result, row, "link");
    const club = getColumnValue(result, row, "Klub");
    return [
      {
        chamber: "national_council" as const,
        office,
        rank: Number(/^(\d)/u.exec(code ?? "")?.[1] ?? 1),
        name,
        personId: personIdFromPath(link),
        url: toOfficialUrl(link),
        club: stripHtml(String(club ?? "")) || undefined,
        clubName: tooltip(club),
        state: undefined,
        start: compactDate(getColumnValue(result, row, "Amtszeit von")),
        end: compactDate(getColumnValue(result, row, "Amtszeit bis")),
      },
    ];
  });
}

export function extractFederalCouncilPresidents(
  result: FilterResult,
): PresidentTerm[] {
  return result.rows.flatMap((row) => {
    const name = stringValue(getColumnValue(result, row, "Name"));
    const office = stringValue(getColumnValue(result, row, "Funktion"));
    if (name === undefined || office === undefined) return [];
    const [start, end] = String(getColumnValue(result, row, "Amtszeit") ?? "")
      .split("-")
      .map((part) => officialDate(part.trim()));
    const kind = Number(getColumnValue(result, row, "funktionstyp_rnr"));
    const link = getColumnValue(result, row, "biografieLink");
    return [
      {
        chamber: "federal_council" as const,
        office,
        rank: kind === 2 || kind === 4 ? 2 : 1,
        name,
        personId: personIdFromPath(link),
        url: toOfficialUrl(link),
        club: stringValue(getColumnValue(result, row, "fraktionscode")),
        clubName: stringValue(getColumnValue(result, row, "Fraktion")),
        state: stringValue(getColumnValue(result, row, "Bundesland")),
        start,
        end,
      },
    ];
  });
}

/** The presidents of a chamber since 1920, newest first. */
export async function getPresidentTerms(
  chamber: MemberChamber,
): Promise<PresidentTerm[]> {
  const terms =
    chamber === "national_council"
      ? extractNationalCouncilPresidents(
          await searchFormList(
            PRESIDENT_FORM,
            PRESIDENT_FORM_FILTERS,
            MAX_PEOPLE_RESPONSE_BYTES,
          ),
        )
      : extractFederalCouncilPresidents(
          await searchFilter(
            FEDERAL_COUNCIL_PRESIDENTS_LIST_ID,
            {},
            MAX_PEOPLE_RESPONSE_BYTES,
          ),
        );
  return terms.sort(
    (left, right) =>
      (right.start ?? "").localeCompare(left.start ?? "") ||
      left.rank - right.rank,
  );
}

function inOffice(
  start: string | undefined,
  end: string | undefined,
  date: string,
): boolean {
  return (
    (start === undefined || start <= date) && (end === undefined || end >= date)
  );
}

export function termsAt(terms: PresidentTerm[], date: string): PresidentTerm[] {
  return terms.filter((term) => inOffice(term.start, term.end, date));
}

/** One entry for each government, oldest first. */
export function summarizeGovernments(
  roles: GovernmentRole[],
): GovernmentSummary[] {
  const groups = new Map<string, GovernmentRole[]>();
  for (const role of roles) {
    if (role.government === "") continue;
    groups.set(role.government, [...(groups.get(role.government) ?? []), role]);
  }
  const summaries = [...groups.entries()].map(([name, members]) => {
    const byStart = [...members].sort((left, right) =>
      (left.start ?? "").localeCompare(right.start ?? ""),
    );
    const names = (filter: (role: GovernmentRole) => boolean) => [
      ...new Set(byStart.filter(filter).map((role) => role.name)),
    ];
    const chancellors = names((role) => role.rank === "A");
    const partyMembers = new Map<string, Set<string>>();
    for (const role of members) {
      const party =
        role.party === undefined || role.party === "X"
          ? undefined
          : role.party === "OP"
            ? "parteilos"
            : role.party;
      if (party === undefined) continue;
      partyMembers.set(
        party,
        (partyMembers.get(party) ?? new Set()).add(role.personId),
      );
    }
    return {
      name,
      start:
        members.find((role) => role.governmentStart !== undefined)
          ?.governmentStart ?? byStart[0]?.start,
      end: undefined as string | undefined,
      heads:
        chancellors.length > 0
          ? chancellors
          : names(
              (role) => role.rank === "E" && /Vorsitz/u.test(role.function),
            ),
      viceChancellors: names((role) => role.rank === "B"),
      parties: [...partyMembers.entries()]
        .map(([party, people]) => ({ party, members: people.size }))
        .sort(
          (left, right) =>
            right.members - left.members ||
            left.party.localeCompare(right.party, "de-AT"),
        ),
      members: new Set(members.map((role) => role.personId)).size,
      current: members.some((role) => role.current),
    };
  });
  summaries.sort((left, right) =>
    (left.start ?? "").localeCompare(right.start ?? ""),
  );
  // A role that continues in later governments belongs to the first one, so
  // role ends only show a gap before the next government, as in March 1938.
  const lastRoleEnds = new Map<string, string>();
  for (const [name, members] of groups) {
    const ends = members.flatMap((role) =>
      role.end === undefined ? [] : [role.end],
    );
    if (ends.length === members.length && ends.length > 0) {
      lastRoleEnds.set(
        name,
        ends.reduce((latest, end) => (end > latest ? end : latest)),
      );
    }
  }
  for (const [index, summary] of summaries.entries()) {
    const next = summaries[index + 1]?.start;
    const lastRoleEnd = lastRoleEnds.get(summary.name);
    summary.end = summary.current
      ? undefined
      : lastRoleEnd !== undefined && (next === undefined || lastRoleEnd < next)
        ? lastRoleEnd
        : next;
  }
  return summaries;
}

export function governmentAt(
  governments: GovernmentSummary[],
  date: string,
): GovernmentSummary | undefined {
  return governments
    .filter(
      (government) =>
        government.start !== undefined &&
        government.start <= date &&
        (government.end === undefined || government.end >= date),
    )
    .at(-1);
}

export function extractLegislativePeriods(
  result: FilterResult,
): LegislativePeriod[] {
  const periods = new Map<string, LegislativePeriod>();
  for (const row of result.rows) {
    const period = stringValue(
      getColumnValueByFieldName(result, row, "GP_CODE"),
    );
    const date = officialDate(getColumnValueByFieldName(result, row, "DATUM"));
    if (period === undefined || date === undefined) continue;
    if (!/^[IVXLCDM]+$/u.test(period)) continue;
    const entry = periods.get(period) ?? {
      period,
      firstSitting: date,
      lastSitting: date,
      sittings: 0,
    };
    entry.sittings += 1;
    if (date < entry.firstSitting) entry.firstSitting = date;
    if (date > entry.lastSitting) entry.lastSitting = date;
    periods.set(period, entry);
  }
  return [...periods.values()].sort((left, right) =>
    left.firstSitting.localeCompare(right.firstSitting),
  );
}

/** The legislative periods of the National Council from its sittings. */
export async function getLegislativePeriods(): Promise<LegislativePeriod[]> {
  const result = await searchFilter(
    PROTOCOL_LIST_ID,
    { NBVS: ["NRSITZ"] },
    MAX_PROTOCOL_RESPONSE_BYTES,
  );
  if (result.count > result.rows.length) {
    throw new Error("The Parliament returned an incomplete list of sittings.");
  }
  return extractLegislativePeriods(result);
}

/** "14-10-2026 09:05:07" → minutes since the epoch, as Vienna wall time. */
function wallMinutes(timestamp: string): number | undefined {
  const match = /^(\d{2})-(\d{2})-(\d{4}) (\d{2}):(\d{2})/u.exec(timestamp);
  if (match === null) return undefined;
  return (
    Date.UTC(
      Number(match[3]),
      Number(match[2]) - 1,
      Number(match[1]),
      Number(match[4]),
      Number(match[5]),
    ) / 60_000
  );
}

function clockMinutes(value: string): number {
  const [hours = "0", minutes = "0"] = value.split(":");
  return Number(hours) * 60 + Number(minutes);
}

const DAY_MINUTES = 24 * 60;

/**
 * Reads the opening and the closing of a sitting from the timeline of its
 * record (from the XXVII legislative period, 2019). Interruptions, for
 * example overnight in a sitting of several days, do not count.
 */
export function extractSittingTimes(payload: unknown): SittingTimes {
  const progress = nestedRecords(payload).find((record) =>
    Array.isArray(record.progress),
  )?.progress;
  const entries = (Array.isArray(progress) ? progress : []).flatMap(
    (rawEntry) => {
      const entry = asRecord(rawEntry);
      const text = stringValue(entry?.text);
      const time = stringValue(entry?.time);
      return text === undefined || time === undefined
        ? []
        : [{ text, time, stamp: wallMinutes(stringValue(entry?.ts) ?? "") }];
    },
  );
  const first = entries.findIndex((entry) => entry.text === "Sitzungsbeginn");
  const last = entries.map((entry) => entry.text).lastIndexOf("Sitzungsende");
  const begin = entries[first];
  const end = entries[last];
  if (begin === undefined || end === undefined || last < first) {
    return {
      begin: begin?.time.slice(0, 5),
      end: end?.time.slice(0, 5),
      minutes: undefined,
      days: 1,
      endOfDay: undefined,
    };
  }
  const span = entries.slice(first, last + 1);
  const dated = span.every((entry) => entry.stamp !== undefined);
  const dayOf = (stamp: number | undefined) =>
    Math.floor((stamp ?? 0) / DAY_MINUTES);
  const resumes = (text: string) => /^Fortsetzung der Sitzung/u.test(text);
  let minutes = 0;
  let days = 1;
  let segment = begin;
  for (const [index, entry] of span.entries()) {
    const next = span[index + 1];
    if (next === undefined) break;
    if (/^Sitzungsunterbrechung/u.test(entry.text) || resumes(next.text)) {
      // Without dates, only "Fortsetzung der Sitzung" shows a later day.
      if (
        dated ? dayOf(next.stamp) > dayOf(segment.stamp) : resumes(next.text)
      ) {
        days += 1;
        segment = next;
      }
      continue;
    }
    minutes += dated
      ? Math.max(0, (next.stamp ?? 0) - (entry.stamp ?? 0))
      : // A later entry with an earlier time is after midnight.
        (clockMinutes(next.time) - clockMinutes(entry.time) + DAY_MINUTES) %
        DAY_MINUTES;
  }
  const endOfDay = dated
    ? (end.stamp ?? 0) - dayOf(segment.stamp) * DAY_MINUTES
    : clockMinutes(end.time) +
      (clockMinutes(end.time) < clockMinutes(segment.time) ? DAY_MINUTES : 0);
  return {
    begin: begin.time.slice(0, 5),
    end: end.time.slice(0, 5),
    minutes,
    days,
    endOfDay,
  };
}
