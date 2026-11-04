import type { FilterResult } from "../api/parliament-api.js";
import {
  getColumnValueByFieldName,
  isJsonRecordCached,
  searchFilter,
  toOfficialUrl,
} from "../api/parliament-api.js";
import { requestRateLimiter } from "../api/rate-limit.js";
import { throwIfCancelled } from "../api/request-context.js";
import { MAX_PROTOCOL_RESPONSE_BYTES } from "../shared/constants.js";
import { apiDateRange, officialDate } from "../shared/dates.js";
import { stringValue } from "../shared/values.js";
import type { SessionTarget } from "./sessions.js";
import {
  compareSessionTargets,
  sessionKey,
  sessionTarget,
} from "./sessions.js";

async function getPersonRecordResult(
  personId: string,
  startDate: string,
  endDate: string,
): Promise<FilterResult> {
  if (!/^\d+$/u.test(personId)) {
    throw new Error("A valid parliamentary person ID is required.");
  }
  const result = await searchFilter(
    101,
    {
      PAD_INTERN: [personId],
      DATUM_VON: apiDateRange(startDate, endDate),
    },
    MAX_PROTOCOL_RESPONSE_BYTES,
  );
  if (result.count > result.rows.length) {
    throw new Error(
      "The Parliament returned an incomplete formal record list for this person.",
    );
  }
  return result;
}

export async function getPersonFormalRecords(
  personId: string,
  startDate: string,
  endDate: string,
): Promise<Array<Record<string, unknown>>> {
  const result = await getPersonRecordResult(personId, startDate, endDate);
  return result.rows.map((row) => ({
    date: officialDate(getColumnValueByFieldName(result, row, "DATUM")),
    recordNumber: stringValue(
      getColumnValueByFieldName(result, row, "ZITATION"),
    ),
    documentType: stringValue(
      getColumnValueByFieldName(result, row, "DOKTYP_LANG"),
    ),
    title: stringValue(getColumnValueByFieldName(result, row, "PFAD")),
    recordUrl: toOfficialUrl(getColumnValueByFieldName(result, row, "HIS_URL")),
  }));
}

export interface PersonSpeechReference {
  sessionKey: string;
  sessionPath: string;
  chamberType: string;
  date: string;
  topic: string | undefined;
  transcriptUrl: string | undefined;
  videoUrl: string | undefined;
}

export function extractPersonSpeechReferences(
  result: FilterResult,
): PersonSpeechReference[] {
  const columnIndex = (name: string) =>
    result.header.findIndex(
      (column) => column.label === name || column.fieldName === name,
    );
  const sessionIndex = columnIndex("SITZUNG");
  const topicIndex = columnIndex("Rede");
  const dateIndex = columnIndex("fromDate");

  return result.rows.flatMap((row) => {
    const sessionMarkup = row[sessionIndex];
    const sessionHref =
      typeof sessionMarkup === "string"
        ? /href=["'](\/sitzung\/[^"']+)["']/u.exec(sessionMarkup)?.[1]
        : undefined;
    const key = sessionHref === undefined ? undefined : sessionKey(sessionHref);
    const date = officialDate(row[dateIndex]);
    const chamberType = key?.split("/")[1];
    if (key === undefined || date === undefined || chamberType === undefined) {
      return [];
    }
    const links = row
      .filter((cell): cell is string => typeof cell === "string")
      .flatMap((cell) =>
        [...cell.matchAll(/href=["']([^"']+)["']/gu)].map((match) =>
          (match[1] ?? "").replace(/&amp;/gu, "&"),
        ),
      );
    return [
      {
        sessionKey: key,
        sessionPath: `/gegenstand/${key}`,
        chamberType,
        date,
        topic: stringValue(row[topicIndex]),
        transcriptUrl: toOfficialUrl(
          links.find((link) => link.startsWith("/dokument/")),
        ),
        videoUrl: toOfficialUrl(
          links.find((link) => link.startsWith("/aktuelles/mediathek/")),
        ),
      },
    ];
  });
}

export async function getPersonSpeechReferences(
  personId: string,
): Promise<PersonSpeechReference[]> {
  if (!/^\d+$/u.test(personId)) {
    throw new Error("A valid parliamentary person ID is required.");
  }
  const result = await searchFilter(
    251,
    { PAD_INTERN: [personId] },
    MAX_PROTOCOL_RESPONSE_BYTES,
  );
  if (result.count > result.rows.length) {
    throw new Error(
      "The Parliament returned an incomplete speech list for this person.",
    );
  }
  return extractPersonSpeechReferences(result);
}

type Chamber = "national_council" | "federal_council" | "all";

/**
 * Keeps sittings in which the person spoke or has a formal record, such as a
 * call to order, a procedural statement, or an oral question.
 */
export function selectPersonActivitySessions(
  targets: SessionTarget[],
  speechReferences: PersonSpeechReference[],
  recordResult: FilterResult,
  startDate: string,
  endDate: string,
  chamber: Chamber,
): { targets: SessionTarget[]; speechesInRange: number } {
  const chamberTypeMatches = (chamberType: string) =>
    chamber === "all" ||
    chamberType === (chamber === "national_council" ? "NRSITZ" : "BRSITZ");
  const speeches = speechReferences.filter(
    (speech) =>
      speech.date >= startDate &&
      speech.date <= endDate &&
      chamberTypeMatches(speech.chamberType),
  );
  const speechSessionKeys = new Set(
    speeches.map((speech) => speech.sessionKey),
  );
  const recordDays = new Set<string>();
  for (const row of recordResult.rows) {
    const date = officialDate(
      getColumnValueByFieldName(recordResult, row, "DATUM"),
    );
    if (date === undefined) continue;
    const chamberCode = stringValue(
      getColumnValueByFieldName(recordResult, row, "NRBR"),
    );
    const chamberTypes =
      chamberCode === "NR"
        ? ["NRSITZ"]
        : chamberCode === "BR"
          ? ["BRSITZ"]
          : ["NRSITZ", "BRSITZ"];
    for (const chamberType of chamberTypes) {
      recordDays.add(`${chamberType}|${date}`);
    }
  }

  const selected = new Map<string, SessionTarget>();
  for (const target of targets) {
    const key = sessionKey(target.path) ?? target.path;
    const chamberType = target.citation.split("/")[1] ?? "";
    if (
      speechSessionKeys.has(key) ||
      recordDays.has(`${chamberType}|${target.date}`)
    ) {
      selected.set(key, target);
    }
  }
  // Include sittings that the protocol index does not list yet.
  for (const speech of speeches) {
    if (selected.has(speech.sessionKey)) continue;
    const target = sessionTarget(speech.sessionPath, speech.date);
    if (target !== undefined) selected.set(speech.sessionKey, target);
  }

  return {
    targets: [...selected.values()].sort(compareSessionTargets),
    speechesInRange: speeches.length,
  };
}

interface SessionSelection {
  strategy: "person_activity" | "all_sessions";
  targets: SessionTarget[];
  sessionsInRange: number;
  note?: string;
}

interface PersonActivity {
  speechReferences: PersonSpeechReference[];
  recordResult: FilterResult;
}

// Loading every sitting is faster than waiting for the slow formal-record
// list while the sittings fit in the API's request burst. When earlier
// searches have used the burst, the person's sittings need fewer requests.
const FULL_SCAN_SESSION_LIMIT = 80;

function fitsRequestBurst(targets: SessionTarget[]): boolean {
  const available = requestRateLimiter.availableTokens();
  if (available >= targets.length) return true;
  const uncached = targets.filter(
    (target) => !isJsonRecordCached(target.path),
  ).length;
  return uncached <= available;
}

export function requestPersonActivity(
  personRequest: Promise<{ personId: string } | undefined>,
  startDate: string,
  endDate: string,
  speechList?: Promise<PersonSpeechReference[]>,
): Promise<PersonActivity> {
  const request = personRequest.then((person) => {
    if (person === undefined) {
      throw new Error("The speaker did not match one parliamentary person.");
    }
    return loadPersonActivity(person.personId, startDate, endDate, speechList);
  });
  // Errors surface when the selection awaits the request.
  request.catch(() => undefined);
  return request;
}

export async function chooseSessions(
  targets: SessionTarget[],
  personRequest: Promise<{ personId: string } | undefined>,
  earlyActivity: Promise<PersonActivity> | undefined,
  startDate: string,
  endDate: string,
  chamber: Chamber,
  speechList?: Promise<PersonSpeechReference[]>,
): Promise<SessionSelection> {
  if (targets.length <= FULL_SCAN_SESSION_LIMIT && fitsRequestBurst(targets)) {
    return {
      strategy: "all_sessions",
      targets,
      sessionsInRange: targets.length,
    };
  }
  if ((await personRequest) === undefined) {
    return {
      strategy: "all_sessions",
      targets,
      sessionsInRange: targets.length,
      note: "The speaker did not match exactly one parliamentary person.",
    };
  }
  const selection = await selectSessionsForPerson(
    earlyActivity ??
      requestPersonActivity(personRequest, startDate, endDate, speechList),
    startDate,
    endDate,
    chamber,
    targets,
  );
  return selection.strategy === "person_activity" &&
    targets.length <= FULL_SCAN_SESSION_LIMIT
    ? {
        ...selection,
        note: "Earlier searches used the request burst, so only the person's sittings were loaded.",
      }
    : selection;
}

async function loadPersonActivity(
  personId: string,
  startDate: string,
  endDate: string,
  speechList?: Promise<PersonSpeechReference[]>,
): Promise<PersonActivity> {
  const [speechReferences, recordResult] = await Promise.all([
    speechList ?? getPersonSpeechReferences(personId),
    getPersonRecordResult(personId, startDate, endDate),
  ]);
  return { speechReferences, recordResult };
}

async function selectSessionsForPerson(
  activity: Promise<PersonActivity>,
  startDate: string,
  endDate: string,
  chamber: Chamber,
  targets: SessionTarget[],
): Promise<SessionSelection> {
  try {
    const { speechReferences, recordResult } = await activity;
    const selection = selectPersonActivitySessions(
      targets,
      speechReferences,
      recordResult,
      startDate,
      endDate,
      chamber,
    );
    return {
      strategy: "person_activity",
      targets: selection.targets,
      sessionsInRange: targets.length,
    };
  } catch (error) {
    throwIfCancelled();
    return {
      strategy: "all_sessions",
      targets,
      sessionsInRange: targets.length,
      note: `The person's official speech or record list was unavailable (${error instanceof Error ? error.message : String(error)}); all sessions in the range were checked.`,
    };
  }
}

export function sessionSelectionSummary(
  selection: SessionSelection,
): Record<string, unknown> {
  return {
    strategy: selection.strategy,
    sessionsInRange: selection.sessionsInRange,
    sessionsLoaded: selection.targets.length,
    ...(selection.note === undefined ? {} : { note: selection.note }),
    explanation:
      selection.strategy === "person_activity"
        ? "Loaded only sittings in which the person spoke or has an official record, such as a call to order, procedural statement, or oral question."
        : "Loaded every sitting in the range.",
  };
}
