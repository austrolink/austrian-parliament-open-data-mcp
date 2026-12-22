import { addDays, viennaDate } from "../api/cache.js";
import {
  getJsonRecord,
  getOfficialHtml,
  toOfficialUrl,
} from "../api/parliament-api.js";
import {
  asRecord,
  nestedRecords,
  stringValue,
  stripHtml,
} from "../shared/values.js";
import type { SiteSearchHit, SiteSearchOptions } from "./site-search.js";
import { searchWebsite } from "./site-search.js";
import { createTranscriptPassageReader } from "./transcripts.js";

/** A procedure turn is a point of order, a call to order, or a report. */
export type TurnKind = "speech" | "chair" | "vote" | "procedure";

/** Labels of turns that are not a speech of a named person. */
const PROCEDURE_LABEL =
  /^(?:Wortmeldung(?:en)? zur Geschäftsbehandlung|Ordnungsruf|Zuweisung|Mitteilung|Einlauf|Berichterstatter(?:in)?\b)/u;
/** Agenda parts where the presiding officer speaks under their own name. */
const CHAIR_DEBATE =
  /^(?:Präsidium|Sitzungsunterbrechung|Fortsetzung der Sitzung|Mandatsverzicht|Angelobung|Vertretung von Mitgliedern der Bundesregierung|Einlauf|Zuweisung|Verlesung)/u;

function turnKind(
  label: string,
  debate: string,
  club: string | undefined,
): TurnKind {
  if (label === "Präsidium") return "chair";
  if (/Abstimmung/u.test(label)) return "vote";
  if (PROCEDURE_LABEL.test(label)) return "procedure";
  if (club === undefined && CHAIR_DEBATE.test(debate)) return "chair";
  return "speech";
}

export interface TimelineTurn {
  debate: string;
  start: string;
  epochSeconds: number;
  speaker: string;
  club: string | undefined;
  personId: string | undefined;
  kind: TurnKind;
  /** The speech continues after an interruption ("fortsetzend"). */
  continued: boolean;
  transcriptPath: string | undefined;
  /** Seconds until the next turn of the sitting, an approximation. */
  seconds: number | undefined;
}

/**
 * Splits a timeline label such as "Kurt Egger (ÖVP) (72/M)" or
 * "Peter Schmiedlechner (FPÖ) (fortsetzend)": the first bracket that is
 * not a question number or a continuation note is the club.
 */
export function parseTurnLabel(label: string): {
  speaker: string;
  club: string | undefined;
  continued: boolean;
} {
  const notes = [...label.matchAll(/\(([^()]+)\)/gu)].map((match) =>
    (match[1] ?? "").trim(),
  );
  const club = notes.find(
    (note) => !/^\d+\/M(?:-BR)?$/iu.test(note) && !/fortsetz/iu.test(note),
  );
  return {
    speaker: label.replace(/\s*\([^()]+\)/gu, "").trim(),
    club: club === undefined ? undefined : normalizeClub(club),
    continued: notes.some((note) => /fortsetz/iu.test(note)),
  };
}

const CLUB_NAMES: Record<string, string> = {
  övp: "ÖVP",
  spö: "SPÖ",
  fpö: "FPÖ",
  neos: "NEOS",
  grüne: "Grüne",
  grünen: "Grüne",
  freiheitlichen: "FPÖ",
};
const CLUB_TOKEN =
  /(?<!\p{L})(ÖVP|SPÖ|FPÖ|NEOS|Grünen?|GRÜNEN?|Freiheitlichen)(?!\p{L})/gu;
/** A turn that ends after this time is likely a break, not a speech. */
const MAX_TURN_SECONDS = 2 * 60 * 60;

/** "Grünen" → "Grüne"; Federal Council labels such as "ÖVP/NÖ" → "ÖVP". */
export function normalizeClub(value: string): string {
  const club = value.split("/")[0]?.trim() ?? value;
  return CLUB_NAMES[club.toLocaleLowerCase("de-AT")] ?? club;
}

function clubsIn(text: string): string[] {
  return [
    ...new Set([...text.matchAll(CLUB_TOKEN)].map((match) => match[1] ?? "")),
  ]
    .filter(Boolean)
    .map(normalizeClub);
}

/** Reads the speaker timeline of a sitting from its media library page. */
export function extractTimeline(payload: unknown): TimelineTurn[] {
  const content = asRecord(asRecord(payload)?.content);
  const debates = asRecord(content?.mediumdata)?.debatten;
  if (!Array.isArray(debates)) return [];
  const turns = debates.flatMap((rawDebate) => {
    const debate = asRecord(rawDebate);
    const speakers = Array.isArray(debate?.redner) ? debate.redner : [];
    return speakers.flatMap((rawSpeaker) => {
      const speaker = asRecord(rawSpeaker);
      const label = stringValue(speaker?.name);
      const epochSeconds = Number(speaker?.ts);
      const start = stringValue(speaker?.time);
      if (
        label === undefined ||
        start === undefined ||
        !Number.isFinite(epochSeconds)
      ) {
        return [];
      }
      const parsed = parseTurnLabel(label);
      const transcript = stringValue(speaker?.protokoll);
      const personId =
        speaker?.pad_intern === undefined || speaker.pad_intern === null
          ? undefined
          : String(speaker.pad_intern);
      return [
        {
          debate: stringValue(debate?.content) ?? "",
          start,
          epochSeconds,
          speaker: parsed.speaker,
          club: parsed.club,
          personId,
          kind: turnKind(
            label,
            stringValue(debate?.content) ?? "",
            parsed.club,
          ),
          continued: parsed.continued,
          transcriptPath:
            transcript !== undefined && transcript.startsWith("/dokument/")
              ? transcript
              : undefined,
          seconds: undefined as number | undefined,
        },
      ];
    });
  });
  turns.sort((left, right) => left.epochSeconds - right.epochSeconds);
  for (const [index, turn] of turns.entries()) {
    const next = turns[index + 1];
    if (next === undefined) continue;
    const seconds = next.epochSeconds - turn.epochSeconds;
    turn.seconds =
      seconds > 0 && seconds <= MAX_TURN_SECONDS ? seconds : undefined;
  }
  return turns;
}

/** The media library page of a sitting, for example XXVIII/NRSITZ/101. */
export async function getSessionTimeline(
  sessionKey: string,
  date: string,
): Promise<TimelineTurn[]> {
  try {
    return extractTimeline(
      await getJsonRecord(`/aktuelles/mediathek/${sessionKey}`, {
        referenceDate: date,
      }),
    );
  } catch (error) {
    // Older sittings have no media library page.
    if (error instanceof Error && /HTTP 404/u.test(error.message)) return [];
    throw error;
  }
}

export interface Interjection {
  person: string | undefined;
  club: string | undefined;
  wording: string | undefined;
}

export interface SpeechReactions {
  applause: Record<string, number>;
  interjections: Interjection[];
  laughter: number;
}

const ROLE_WORD =
  /^(?:Abgeordnete[nr]?|Bundesr(?:at|ätin|äte)|Bundesminister(?:in)?|Staatssekretär(?:in)?)\s+/u;

/** One or two capitalized name words before a club in brackets. */
const PERSON_WITH_CLUB =
  /(\p{Lu}[\p{L}'-]+(?:\s+\p{Lu}[\p{L}'-]+)?)\s*\[([^\]]+)\]/gu;

/**
 * Reads applause, interjections, and laughter from the notes in brackets of
 * a speech transcript, for example "(Beifall bei der FPÖ. – Abg. Shetty
 * [NEOS]: …)". Current transcripts give the club of a member in brackets.
 */
export function parseReactions(text: string): SpeechReactions {
  const applause: Record<string, number> = {};
  const interjections: Interjection[] = [];
  let laughter = 0;
  for (const note of text.matchAll(/\(([^()]{2,800})\)/gu)) {
    for (const rawPart of (note[1] ?? "").split(/\s+[–—-]\s+/u)) {
      const part = rawPart.trim().replace(/\.$/u, "");
      if (/^Beifall\b/u.test(part)) {
        for (const club of clubsIn(part)) {
          applause[club] = (applause[club] ?? 0) + 1;
        }
      } else if (/^Heiterkeit\b/u.test(part)) {
        laughter += 1;
      } else if (
        /^(?:Neuerliche[rn]?\s+|Weitere[r]?\s+|Lebhafte\s+)?(?:Zwischenrufe?|Rufe?)\b/u.test(
          part,
        )
      ) {
        const head = part.split(":")[0] ?? part;
        const wording = part.includes(":")
          ? part.slice(part.indexOf(":") + 1).trim() || undefined
          : undefined;
        const persons = [...head.matchAll(PERSON_WITH_CLUB)];
        if (persons.length > 0) {
          for (const person of persons) {
            interjections.push({
              person: person[1]?.replace(ROLE_WORD, "").trim(),
              club: normalizeClub(person[2] ?? ""),
              wording,
            });
          }
        } else {
          const clubs = clubsIn(head);
          if (clubs.length === 0) {
            interjections.push({ person: undefined, club: undefined, wording });
          }
          for (const club of clubs) {
            interjections.push({ person: undefined, club, wording });
          }
        }
      } else if (/^Abg\.\s/u.test(part) && part.includes(":")) {
        const head = part.slice(0, part.indexOf(":"));
        const withClub = /^Abg\.\s+(.+?)\s*\[([^\]]+)\]\s*$/u.exec(head);
        interjections.push({
          person: (withClub?.[1] ?? head.replace(/^Abg\.\s+/u, "")).trim(),
          club:
            withClub?.[2] === undefined
              ? undefined
              : normalizeClub(withClub[2]),
          wording: part.slice(part.indexOf(":") + 1).trim() || undefined,
        });
      } else if (/^Zwischenbemerkung\s+von\s+/u.test(part)) {
        interjections.push({
          person: part.replace(/^Zwischenbemerkung\s+von\s+/u, "").trim(),
          club: undefined,
          wording: undefined,
        });
      }
    }
  }
  return { applause, interjections, laughter };
}

/** Reads the transcript of one turn; current turns have their own document. */
export async function getTurnTranscript(path: string): Promise<string> {
  const [documentPath = path, fragment] = path.split("#");
  const html = await getOfficialHtml(documentPath);
  return createTranscriptPassageReader(html, { speechOnly: true })(fragment);
}

export type SpecialDebateKind =
  | "current_hour"
  | "europe_hour"
  | "question_time"
  | "urgent_inquiry"
  | "urgent_motion"
  | "short_debate"
  | "statement"
  | "other";

export interface SpecialDebate {
  kind: SpecialDebateKind;
  title: string;
  topic: string | undefined;
  club: string | undefined;
  description: string | undefined;
  url: string | undefined;
}

function specialKind(title: string): SpecialDebateKind {
  if (/Europastunde/iu.test(title)) return "europe_hour";
  if (/Aktuelle Stunde/iu.test(title)) return "current_hour";
  if (/Fragestunde/iu.test(title)) return "question_time";
  if (/Dringliche\s+Anfrage/iu.test(title)) return "urgent_inquiry";
  if (/Dringliche[rn]?\s+Antrag/iu.test(title)) return "urgent_motion";
  if (/Kurze\s+Debatte/iu.test(title)) return "short_debate";
  if (/Erklärung/iu.test(title)) return "statement";
  return "other";
}

const REQUESTING_CLUB =
  /(?<!\p{L})(?:Die|die|Den|den|(?:Wunsch|Verlangen|Initiative)\s+der)\s+(FPÖ|ÖVP|SPÖ|NEOS|Grünen|Freiheitlichen|Sozialdemokrat(?:en|innen)|Volkspartei)(?!\p{L})/u;

/** The special debates of a sitting, such as the current hour. */
export function extractSpecialDebates(payload: unknown): SpecialDebate[] {
  const groups =
    nestedRecords(payload).find((record) =>
      Array.isArray(record.specialactivities),
    )?.specialactivities ?? [];
  if (!Array.isArray(groups)) return [];
  return groups.flatMap((rawGroup) => {
    const activities = asRecord(rawGroup)?.activities;
    return (Array.isArray(activities) ? activities : []).flatMap(
      (rawActivity) => {
        const activity = asRecord(rawActivity);
        const title = stringValue(activity?.title);
        if (title === undefined) return [];
        const description = [activity?.text1, activity?.text2]
          .map((value) => stripHtml(stringValue(value) ?? ""))
          .filter(Boolean)
          .join(" ")
          .replace(/\s+/gu, " ");
        const club = REQUESTING_CLUB.exec(description)?.[1];
        return [
          {
            kind: specialKind(title),
            title,
            topic: /[„"“]([^"“”]{3,300})["“”]/u.exec(description)?.[1]?.trim(),
            club:
              club === undefined
                ? undefined
                : /^Sozialdemokrat/u.test(club)
                  ? "SPÖ"
                  : club === "Volkspartei"
                    ? "ÖVP"
                    : normalizeClub(club),
            description: description || undefined,
            url: toOfficialUrl(activity?.link),
          },
        ];
      },
    );
  });
}

export interface TermHistory {
  total: number;
  earliest: SiteSearchHit[];
  window: { start: string; end: string } | undefined;
  decades: Array<{ decade: string; count: number }>;
}

export const TERM_HISTORY_START = "1918-01-01";
/** The search narrows the period until it is at most this many days. */
const EARLIEST_WINDOW_DAYS = 45;
/** The earliest documents come from one page of this many hits. */
const EARLIEST_PAGE_SIZE = 50;

function daysBetween(start: string, end: string): number {
  return Math.round((Date.parse(end) - Date.parse(start)) / 86_400_000);
}

/**
 * Finds the earliest documents that contain a term: the website search has
 * no date sort, so the search halves the period while it still has hits.
 */
export async function getTermHistory(
  options: Omit<SiteSearchOptions, "startDate" | "endDate">,
  withDecades: boolean,
): Promise<TermHistory> {
  const today = viennaDate();
  const count = async (startDate: string, endDate: string) =>
    (await searchWebsite({ ...options, startDate, endDate }, 1, 1)).total;
  const decadeRanges: Array<{ decade: string; start: string; end: string }> =
    [];
  for (
    let year = Number(TERM_HISTORY_START.slice(0, 4)) - 8;
    year <= Number(today.slice(0, 4));
    year += 10
  ) {
    const end = `${year + 9}-12-31`;
    decadeRanges.push({
      decade: `${year}er`,
      start: `${Math.max(year, 1918)}-01-01`,
      end: end < today ? end : today,
    });
  }
  const [total, decades] = await Promise.all([
    count(TERM_HISTORY_START, today),
    withDecades
      ? Promise.all(
          decadeRanges.map(async (range) => ({
            ...range,
            count: await count(range.start, range.end),
          })),
        )
      : Promise.resolve([]),
  ]);
  if (total === 0) return { total, earliest: [], window: undefined, decades };

  // The search halves the period that holds the earliest hit. One page must
  // hold all hits of the last period, because the hits have no date order.
  const firstDecade = decades.find((decade) => decade.count > 0);
  let low = firstDecade?.start ?? TERM_HISTORY_START;
  let high = firstDecade?.end ?? today;
  let hitsInWindow = firstDecade?.count ?? total;
  while (
    daysBetween(low, high) > EARLIEST_WINDOW_DAYS ||
    (hitsInWindow > EARLIEST_PAGE_SIZE && low < high)
  ) {
    const middle = addDays(low, Math.floor(daysBetween(low, high) / 2));
    const firstHalf = await count(low, middle);
    if (firstHalf > 0) {
      high = middle;
      hitsInWindow = firstHalf;
    } else {
      low = addDays(middle, 1);
    }
  }
  const { hits } = await searchWebsite(
    { ...options, startDate: low, endDate: high },
    1,
    EARLIEST_PAGE_SIZE,
  );
  return {
    total,
    earliest: hits
      .sort((left, right) => (left.date ?? "").localeCompare(right.date ?? ""))
      .slice(0, 5),
    window: { start: low, end: high },
    decades: decades
      .filter((decade) => decade.count > 0)
      .map(({ decade, count: hits }) => ({ decade, count: hits })),
  };
}
