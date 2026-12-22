import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { getJsonRecord } from "../api/parliament-api.js";
import { getSessionTimeline } from "../domain/debate.js";
import type { SessionTarget } from "../domain/sessions.js";
import { getSessionTargets, sessionKey } from "../domain/sessions.js";
import {
  extractSessionSpeechIdentities,
  rankSpeakersBySpeechCount,
} from "../domain/speeches.js";
import {
  END_DATE_TEXT,
  SESSION_DETAIL_CONCURRENCY,
  START_DATE_TEXT,
} from "../shared/constants.js";
import { validateDateRange } from "../shared/dates.js";
import {
  mapWithConcurrency,
  normalizeSearchText,
  textResult,
} from "../shared/values.js";

const MIN_TIMELINE_COVERAGE = 0.8;
const NO_CLUB = "ohne Klub (Regierung u. a.)";

/**
 * Sums the approximate speaking time of each speaker from the video
 * timelines. A sitting counts only if its timeline has at least 80 % of the
 * speech entries of the sitting record; older timelines are often partial.
 */
async function rankBySpeakingTime(
  targets: SessionTarget[],
  startDate: string,
  endDate: string,
  chamber: "national_council" | "federal_council",
  topPerClub: number,
): Promise<Record<string, unknown>> {
  const sessions = await mapWithConcurrency(
    targets,
    SESSION_DETAIL_CONCURRENCY,
    async (target) => {
      const [record, turns] = await Promise.all([
        getJsonRecord(target.path, { referenceDate: target.date }),
        getSessionTimeline(sessionKey(target.path) ?? "", target.date),
      ]);
      const entries = extractSessionSpeechIdentities(record).length;
      const speeches = turns.filter((turn) => turn.kind === "speech");
      const newSpeeches = speeches.filter((turn) => !turn.continued).length;
      return {
        target,
        entries,
        speeches,
        complete:
          newSpeeches > 0 && newSpeeches >= entries * MIN_TIMELINE_COVERAGE,
      };
    },
    "Session timelines",
  );
  const clubs = new Map<
    string,
    Map<string, { speaker: string; seconds: number; speeches: number }>
  >();
  let turnsWithoutDuration = 0;
  for (const session of sessions.filter((entry) => entry.complete)) {
    for (const turn of session.speeches) {
      if (turn.seconds === undefined) {
        turnsWithoutDuration += 1;
        continue;
      }
      const club = turn.club ?? NO_CLUB;
      const speakers = clubs.get(club) ?? new Map();
      const key = turn.personId ?? normalizeSearchText(turn.speaker);
      const entry = speakers.get(key) ?? {
        speaker: turn.speaker,
        seconds: 0,
        speeches: 0,
      };
      entry.seconds += turn.seconds;
      if (!turn.continued) entry.speeches += 1;
      speakers.set(key, entry);
      clubs.set(club, speakers);
    }
  }
  const minutes = (seconds: number) => Math.round(seconds / 6) / 10;
  return {
    source: "https://www.parlament.gv.at/aktuelles/mediathek/",
    period: { start: startDate, end: endDate },
    chamber:
      chamber === "national_council" ? "National Council" : "Federal Council",
    metric: "speaking_time",
    measure:
      "Minutes from the start of a turn to the next turn in the official video timeline. This is an approximation " +
      "that includes interruptions, not an official speaking time.",
    sessionsChecked: targets.length,
    sessionsWithTimeline: sessions.filter((entry) => entry.complete).length,
    sessionsWithoutCompleteTimeline: sessions
      .filter((entry) => !entry.complete)
      .slice(0, 20)
      .map((entry) => ({
        date: entry.target.date,
        session: entry.target.citation,
        timelineSpeeches: entry.speeches.length,
        speechEntries: entry.entries,
      })),
    turnsWithoutDuration,
    clubs: [...clubs.entries()]
      .map(([club, speakers]) => {
        const ordered = [...speakers.values()].sort(
          (left, right) =>
            right.seconds - left.seconds ||
            left.speaker.localeCompare(right.speaker, "de-AT"),
        );
        const cutoff = ordered[topPerClub - 1]?.seconds;
        return {
          club,
          minutes: minutes(
            ordered.reduce((total, speaker) => total + speaker.seconds, 0),
          ),
          speeches: ordered.reduce(
            (total, speaker) => total + speaker.speeches,
            0,
          ),
          topSpeakers: ordered
            .filter(
              (speaker, index) =>
                index < topPerClub || speaker.seconds === cutoff,
            )
            .map((speaker) => ({
              speaker: speaker.speaker,
              minutes: minutes(speaker.seconds),
              speeches: speaker.speeches,
            })),
        };
      })
      .sort((left, right) => left.club.localeCompare(right.club, "de-AT")),
  };
}

export function registerRankSpeakersTool(server: McpServer): void {
  server.registerTool(
    "rank_parliament_speakers",
    {
      title: "Rank plenary speakers by club",
      description:
        "Use for rankings of who spoke most: ranks National Council or Federal Council speakers per club over " +
        "up to 366 days by their number of speech entries or by approximate speaking time from the official " +
        "video timeline. Uses the club of each speech, including no club, includes ties at the cutoff, and " +
        "reports unclassified entries.",
      inputSchema: {
        start_date: z.string().describe(START_DATE_TEXT),
        end_date: z.string().describe(END_DATE_TEXT),
        chamber: z
          .enum(["national_council", "federal_council"])
          .default("national_council"),
        top_per_club: z
          .number()
          .int()
          .min(1)
          .max(20)
          .default(5)
          .describe("Number of top speakers per club."),
        metric: z
          .enum(["speech_entries", "speaking_time"])
          .default("speech_entries")
          .describe(
            "speaking_time uses the video timeline of recent sittings: the time until the next turn.",
          ),
      },
      annotations: {
        readOnlyHint: true,
        openWorldHint: true,
        destructiveHint: false,
      },
    },
    async ({ start_date, end_date, chamber, top_per_club, metric }) => {
      validateDateRange(start_date, end_date);
      const sessionTargets = await getSessionTargets(
        start_date,
        end_date,
        chamber,
      );
      if (metric === "speaking_time") {
        return textResult(
          await rankBySpeakingTime(
            sessionTargets,
            start_date,
            end_date,
            chamber,
            top_per_club,
          ),
        );
      }
      const sessionSpeechRecords = await mapWithConcurrency(
        sessionTargets,
        SESSION_DETAIL_CONCURRENCY,
        async ({ path, date }) =>
          extractSessionSpeechIdentities(
            await getJsonRecord(path, { referenceDate: date }),
          ),
        "Session records",
      );
      const allSpeechRecords = sessionSpeechRecords.flat();
      const clubs = new Map<
        string,
        Map<
          string,
          { speaker: string; personId: string | undefined; speechCount: number }
        >
      >();
      const unclassifiedExamples: Array<Record<string, unknown>> = [];
      let unclassifiedSpeechRecords = 0;

      for (const speech of allSpeechRecords) {
        // Members of the government count without a club, as in the
        // ranking by speaking time.
        const club = speech.government ? NO_CLUB : speech.club;
        if (speech.speaker === undefined || club === undefined) {
          unclassifiedSpeechRecords += 1;
          if (unclassifiedExamples.length < 20) {
            unclassifiedExamples.push({
              speaker: speech.speaker,
              club: speech.club,
              subject: speech.subject,
            });
          }
          continue;
        }
        const speakers = clubs.get(club) ?? new Map();
        const speakerKey =
          speech.personId ?? normalizeSearchText(speech.speaker);
        const countedSpeaker = speakers.get(speakerKey) ?? {
          speaker: speech.speaker,
          personId: speech.personId,
          speechCount: 0,
        };
        countedSpeaker.speechCount += 1;
        speakers.set(speakerKey, countedSpeaker);
        clubs.set(club, speakers);
      }

      const clubRankings = [...clubs.entries()]
        .map(([club, speakers]) => {
          const rankedSpeakers = [...speakers.values()];
          return {
            club,
            totalSpeechRecords: rankedSpeakers.reduce(
              (total, speaker) => total + speaker.speechCount,
              0,
            ),
            speakersCounted: rankedSpeakers.length,
            topSpeakers: rankSpeakersBySpeechCount(
              rankedSpeakers,
              top_per_club,
            ),
          };
        })
        .sort((left, right) => left.club.localeCompare(right.club, "de-AT"));
      const classifiedSpeechRecords =
        allSpeechRecords.length - unclassifiedSpeechRecords;

      return textResult({
        source:
          "https://www.parlament.gv.at/recherchieren/open-data/daten-und-lizenz/stenographische-protkolle/index.html",
        period: { start: start_date, end: end_date },
        chamber:
          chamber === "national_council"
            ? "National Council"
            : "Federal Council",
        countUnit: "One structured speech entry in a plenary-session record.",
        sessionsChecked: sessionTargets.length,
        totalSpeechRecords: allSpeechRecords.length,
        classifiedSpeechRecords,
        unclassifiedSpeechRecords,
        clubEvidenceBasis:
          "Official speech-reference titles or the party codes attached to speaker names; explicit no-club labels form a separate category.",
        clubs: clubRankings,
        unclassifiedExamples,
        mediaReviewed: false,
      });
    },
  );
}
