import { addDays, recordPlenaryDates, viennaDate } from "../api/cache.js";
import type { FilterResult } from "../api/parliament-api.js";
import {
  getColumnValue,
  searchFilter,
  searchPlenarySessions,
  toOfficialUrl,
} from "../api/parliament-api.js";
import {
  MAX_PROTOCOL_RESPONSE_BYTES,
  MAX_SESSIONS_PER_SEARCH,
} from "../shared/constants.js";
import { apiDateRange, officialDate } from "../shared/dates.js";
import { asRecord, stripHtml } from "../shared/values.js";

export type Chamber =
  "national_council" | "federal_council" | "federal_assembly";

export const CHAMBER_SESSION_TYPES: Readonly<Record<Chamber, string>> = {
  national_council: "NRSITZ",
  federal_council: "BRSITZ",
  federal_assembly: "BVSITZ",
};

export interface SessionTarget {
  path: string;
  url: string;
  date: string;
  citation: string;
  legislativePeriod: string | undefined;
}

export function sessionKey(path: string): string | undefined {
  const match =
    /^\/(?:sitzunghis|gegenstand|sitzung)\/([IVXLCDM]+|BR|BV)\/(NRSITZ|BRSITZ|BVSITZ)\/(\d+)(?:[/?#]|$)/u.exec(
      path,
    );
  return match === null ? undefined : `${match[1]}/${match[2]}/${match[3]}`;
}

/**
 * A speech row of a member of the government: the record names the
 * government bench as the role, or the name starts with a title such as
 * "BM" (Bundesminister) or "StS" (Staatssekretär).
 */
export function isGovernmentSpeech(
  speakerMarkup: unknown,
  role: unknown,
): boolean {
  if (typeof role === "string" && /Regierungsbank/iu.test(role)) return true;
  const speaker =
    typeof speakerMarkup === "string" ? stripHtml(speakerMarkup).trim() : "";
  return /^(?:BM|BMin|StS|StSin|BK|BKin|VK|VKin)\s/u.test(speaker);
}

export function sessionTarget(
  pathValue: unknown,
  dateValue: unknown,
): SessionTarget | undefined {
  if (typeof pathValue !== "string") return undefined;
  const match =
    /^\/(?:sitzunghis|gegenstand)\/([IVXLCDM]+|BR|BV)\/(NRSITZ|BRSITZ|BVSITZ)\/(\d+)$/u.exec(
      pathValue,
    );
  const date = officialDate(dateValue);
  if (match === null || date === undefined) return undefined;

  const [, legislativePeriod, chamberType, sessionNumber] = match;
  if (
    legislativePeriod === undefined ||
    chamberType === undefined ||
    sessionNumber === undefined
  ) {
    return undefined;
  }
  const sessionBasePath = date === viennaDate() ? "/sitzunghis" : "/gegenstand";
  const sessionPath = `${sessionBasePath}/${legislativePeriod}/${chamberType}/${sessionNumber}`;
  const url = toOfficialUrl(
    `/gegenstand/${legislativePeriod}/${chamberType}/${sessionNumber}`,
  );
  if (url === undefined) return undefined;

  return {
    path: sessionPath,
    url,
    date,
    citation: `${sessionNumber}/${chamberType}`,
    legislativePeriod,
  };
}

/**
 * Orders sittings from the newest. Sittings on the same day, such as the
 * budget sittings, follow by chamber and by descending number.
 */
export function compareSessionTargets(
  left: SessionTarget,
  right: SessionTarget,
): number {
  const [leftNumber = "", leftType = ""] = left.citation.split("/");
  const [rightNumber = "", rightType = ""] = right.citation.split("/");
  return (
    right.date.localeCompare(left.date) ||
    rightType.localeCompare(leftType) ||
    Number(rightNumber) - Number(leftNumber)
  );
}

let latestNationalCouncilPeriod: { period: string; date: string } | undefined;

// The first sittings of the National Council legislative periods, newest
// first. A period lasts until the next one starts. For the current period,
// the protocol index decides; these dates let a search start early.
const LEGISLATIVE_PERIOD_STARTS: Array<[string, string]> = [
  ["2024-10-24", "XXVIII"],
  ["2019-10-23", "XXVII"],
  ["2017-11-09", "XXVI"],
  ["2013-10-29", "XXV"],
  ["2008-10-28", "XXIV"],
  ["2006-10-30", "XXIII"],
  ["2002-12-20", "XXII"],
  ["1999-10-29", "XXI"],
  ["1996-01-15", "XX"],
  ["1994-11-07", "XIX"],
  ["1990-11-05", "XVIII"],
  ["1986-12-17", "XVII"],
  ["1983-05-19", "XVI"],
  ["1979-06-05", "XV"],
  ["1975-11-04", "XIV"],
  ["1971-11-04", "XIII"],
  ["1970-03-31", "XII"],
  ["1966-03-30", "XI"],
  ["1962-12-14", "X"],
  ["1959-06-09", "IX"],
  ["1956-06-08", "VIII"],
  ["1953-03-18", "VII"],
  ["1949-11-08", "VI"],
  ["1945-12-19", "V"],
  ["1930-12-02", "IV"],
  ["1927-05-18", "III"],
  ["1923-11-20", "II"],
  ["1920-11-10", "I"],
];

/**
 * The period of the newest sitting seen so far, unless the known start dates
 * name a newer period: a search of an older period must not change it.
 */
export function currentPeriodFrom(
  latest: { period: string; date: string } | undefined,
  today: string,
): string {
  const expected = LEGISLATIVE_PERIOD_STARTS.find(([start]) => start <= today);
  if (
    latest !== undefined &&
    (expected === undefined || latest.date >= expected[0])
  ) {
    return latest.period;
  }
  return expected?.[1] ?? latest?.period ?? "XXVIII";
}

export function currentLegislativePeriod(): string {
  return currentPeriodFrom(latestNationalCouncilPeriod, viennaDate());
}

/** The legislative periods that overlap a date range, oldest first. */
export function legislativePeriodsBetween(
  startDate: string,
  endDate: string,
): string[] {
  const periods = LEGISLATIVE_PERIOD_STARTS.filter(
    ([start], index) =>
      start <= endDate &&
      (index === 0 ||
        (LEGISLATIVE_PERIOD_STARTS[index - 1]?.[0] ?? "") > startDate),
  )
    .map(([, period]) => period)
    .reverse();
  // A period after the last known start comes from the protocol index.
  const latestKnown = LEGISLATIVE_PERIOD_STARTS[0]?.[0] ?? "";
  const current = currentLegislativePeriod();
  if (endDate >= latestKnown && !periods.includes(current)) {
    periods.push(current);
  }
  return periods;
}

export async function getSessionTargets(
  startDate: string,
  endDate: string,
  chamber: Chamber | "all",
  legislativePeriod?: string,
  maxSessions = MAX_SESSIONS_PER_SEARCH,
): Promise<SessionTarget[]> {
  const chamberTypes =
    chamber === "all"
      ? [
          CHAMBER_SESSION_TYPES.national_council,
          CHAMBER_SESSION_TYPES.federal_council,
        ]
      : [CHAMBER_SESSION_TYPES[chamber]];
  const protocolFilters: Record<string, string[]> = {
    DATUM: apiDateRange(startDate, endDate),
    NBVS: chamberTypes,
  };
  if (legislativePeriod !== undefined)
    protocolFilters.GP_CODE = [legislativePeriod];

  const today = viennaDate();
  const sessionDateIsInRange = (date: string) =>
    date >= startDate && date <= endDate;
  const matchesSearch = (target: SessionTarget, periodFiltered = false) =>
    sessionDateIsInRange(target.date) &&
    chamberTypes.some((type) => target.citation.endsWith(`/${type}`)) &&
    (legislativePeriod === undefined ||
      target.legislativePeriod === legislativePeriod ||
      // Federal Council and Federal Assembly paths name the body, not the
      // period. The server-side GP_CODE filter selects their period.
      (periodFiltered &&
        !/^[IVXLCDM]+$/u.test(target.legislativePeriod ?? "")));

  // The plenary-session index lists current sittings before the protocol
  // index does. Start it together with the protocol query when possible.
  const includesRecentDays =
    startDate <= today && endDate >= addDays(today, -1);
  const requestedPeriods = new Set<string>();
  const plenaryRequests: Array<Promise<FilterResult>> = [];
  const requestPlenaryIndex = (period: string | undefined) => {
    if (
      !includesRecentDays ||
      chamber === "federal_council" ||
      chamber === "federal_assembly" ||
      period === undefined ||
      !/^[IVXLCDM]+$/u.test(period) ||
      requestedPeriods.has(period)
    ) {
      return;
    }
    requestedPeriods.add(period);
    const request = searchPlenarySessions(
      { GP: [period] },
      MAX_PROTOCOL_RESPONSE_BYTES,
    );
    // Errors surface when the results are awaited below.
    request.catch(() => undefined);
    plenaryRequests.push(request);
  };
  requestPlenaryIndex(legislativePeriod);
  requestPlenaryIndex(currentLegislativePeriod());

  const protocolResult = await searchFilter(
    211,
    protocolFilters,
    MAX_PROTOCOL_RESPONSE_BYTES,
  );
  if (protocolResult.count > protocolResult.rows.length) {
    throw new Error(
      "The Parliament returned an incomplete session list. Narrow the date range and try again.",
    );
  }

  const targets = new Map<string, SessionTarget>();
  for (const row of protocolResult.rows) {
    const target = sessionTarget(
      getColumnValue(protocolResult, row, "uri"),
      getColumnValue(protocolResult, row, "Datum"),
    );
    if (target === undefined) {
      throw new Error(
        "The Parliament protocol search returned an invalid session record.",
      );
    }
    if (matchesSearch(target, true)) targets.set(target.path, target);
  }

  const latestTarget = [...targets.values()]
    .filter(
      (target) =>
        target.legislativePeriod !== undefined &&
        /^[IVXLCDM]+$/u.test(target.legislativePeriod),
    )
    .sort((left, right) => right.date.localeCompare(left.date))[0];
  if (
    latestTarget?.legislativePeriod !== undefined &&
    (latestNationalCouncilPeriod === undefined ||
      latestTarget.date >= latestNationalCouncilPeriod.date)
  ) {
    latestNationalCouncilPeriod = {
      period: latestTarget.legislativePeriod,
      date: latestTarget.date,
    };
  }
  requestPlenaryIndex(latestTarget?.legislativePeriod);

  for (const plenaryResult of await Promise.all(plenaryRequests)) {
    if (plenaryResult.count > plenaryResult.rows.length) {
      throw new Error(
        "The Parliament returned an incomplete plenary-session list. Narrow the date range and try again.",
      );
    }
    for (const row of plenaryResult.rows) {
      const target = sessionTarget(
        getColumnValue(plenaryResult, row, "pfad"),
        getColumnValue(plenaryResult, row, "Datum"),
      );
      if (target !== undefined && matchesSearch(target)) {
        targets.set(target.path, target);
      }
    }
  }

  const result = [...targets.values()].sort(compareSessionTargets);
  recordPlenaryDates(result.map((target) => target.date));
  if (result.length > maxSessions) {
    throw new Error(
      `This date range includes more than ${maxSessions} sessions. Narrow the date range and try again.`,
    );
  }
  return result;
}

export function pageRecord(
  payload: unknown,
): Record<string, unknown> | undefined {
  const root = asRecord(payload);
  const page = asRecord(root?.record) ?? root;
  const content = asRecord(page?.content);
  if (
    content !== undefined &&
    (Array.isArray(content.stages) ||
      Array.isArray(content.phase) ||
      Array.isArray(content.agenda) ||
      typeof content.zitation === "string")
  ) {
    return content;
  }
  return page;
}

export function sessionSections(payload: unknown): Record<string, unknown>[] {
  const page = pageRecord(payload);
  const content = page?.content;
  if (Array.isArray(content)) {
    return content.map(asRecord).filter((section) => section !== undefined);
  }
  const section = asRecord(content);
  if (section !== undefined) return [section];
  return Array.isArray(page?.stages) ? [page] : [];
}
