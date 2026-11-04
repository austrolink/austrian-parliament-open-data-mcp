import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { toOfficialUrl } from "../api/parliament-api.js";
import type { SpeechReactions, TimelineTurn } from "../domain/debate.js";
import {
  getSessionTimeline,
  getTurnTranscript,
  parseReactions,
} from "../domain/debate.js";
import { getSessionTargets, sessionKey } from "../domain/sessions.js";
import { TRANSCRIPT_CONCURRENCY } from "../shared/constants.js";
import { validateDateRange } from "../shared/dates.js";
import {
  markdownCell,
  markdownLink,
  markdownTable,
} from "../shared/markdown.js";
import {
  mapWithConcurrency,
  matchNames,
  textResult,
} from "../shared/values.js";

const MAX_REACTION_TRANSCRIPTS = 250;
/** Without a debate filter, a sitting can have about 200 speeches. */
const MAX_UNFILTERED_TRANSCRIPTS = 100;
const CLUB_ORDER = ["ÖVP", "SPÖ", "FPÖ", "NEOS", "Grüne"];
/** The timeline gives no club for members of the government and guests. */
const NO_CLUB = "ohne Klub (Regierung u. a.)";

interface AnalyzedSpeech {
  turn: TimelineTurn;
  session: string;
  reactions: SpeechReactions | undefined;
}

function minutes(seconds: number): number {
  return Math.round(seconds / 6) / 10;
}

function clubOf(turn: TimelineTurn): string {
  return turn.club ?? NO_CLUB;
}

function sortedClubs(clubs: Iterable<string>): string[] {
  return [...new Set(clubs)].sort(
    (left, right) =>
      (CLUB_ORDER.indexOf(left) + 1 || 99) -
        (CLUB_ORDER.indexOf(right) + 1 || 99) ||
      left.localeCompare(right, "de-AT"),
  );
}

function increment(map: Map<string, number>, key: string, by = 1): void {
  map.set(key, (map.get(key) ?? 0) + by);
}

function topEntries(map: Map<string, number>, limit: number) {
  return [...map.entries()]
    .sort(
      (left, right) => right[1] - left[1] || left[0].localeCompare(right[0]),
    )
    .slice(0, limit);
}

export function registerDebateTool(server: McpServer): void {
  server.registerTool(
    "analyze_parliament_debate",
    {
      title: "Analyze a plenary debate",
      description:
        "Analyze the debates of a National Council or Federal Council sitting on a date: speakers, approximate " +
        "speaking time from the official video timeline, and from the transcripts the applause by club (who " +
        "applauds whom), interjections (Zwischenrufe) by person and club, and laughter. Filter by words in the debate " +
        "title, for example Aktuelle Stunde or a topic. The timeline exists for recent sittings. Show displayMarkdown " +
        "directly in the chat answer.",
      inputSchema: {
        date: z.string().describe("Sitting date (YYYY-MM-DD)."),
        chamber: z
          .enum(["national_council", "federal_council"])
          .default("national_council"),
        debate: z
          .string()
          .min(2)
          .max(120)
          .optional()
          .describe("Words in the debate title, for example Aktuelle Stunde."),
        include_reactions: z
          .boolean()
          .default(true)
          .describe("Read the transcripts for applause and interjections."),
        max_speeches: z.number().int().min(0).max(60).default(25),
      },
      annotations: {
        readOnlyHint: true,
        openWorldHint: true,
        destructiveHint: false,
      },
    },
    async ({ date, chamber, debate, include_reactions, max_speeches }) => {
      validateDateRange(date, date);
      const targets = await getSessionTargets(date, date, chamber);
      if (targets.length === 0) {
        throw new Error(`No sitting was found for ${date}.`);
      }
      const timelines = await Promise.all(
        targets.map(async (target) => ({
          session: target.citation,
          url: target.url,
          turns: await getSessionTimeline(
            sessionKey(target.path) ?? "",
            target.date,
          ),
        })),
      );
      const allTurns = timelines.flatMap((timeline) =>
        timeline.turns.map((turn) => ({ turn, session: timeline.session })),
      );
      if (allTurns.length === 0) {
        throw new Error(
          `The media library has no speaker timeline for the sitting on ${date}. It exists for recent sittings.`,
        );
      }
      const titles =
        debate === undefined
          ? undefined
          : new Set(
              matchNames(
                allTurns.map(({ turn }) => turn.debate),
                debate,
              ),
            );
      const selected = allTurns.filter(
        ({ turn }) => titles === undefined || titles.has(turn.debate),
      );
      if (selected.length === 0) {
        const titles = [...new Set(allTurns.map(({ turn }) => turn.debate))];
        throw new Error(
          `No debate matches "${debate ?? ""}". Debates: ${titles.slice(0, 30).join("; ")}.`,
        );
      }
      const speeches = selected.filter(({ turn }) => turn.kind === "speech");
      const transcriptLimit =
        debate === undefined
          ? MAX_UNFILTERED_TRANSCRIPTS
          : MAX_REACTION_TRANSCRIPTS;
      const withTranscript = speeches.filter(
        ({ turn }) => turn.transcriptPath !== undefined,
      );
      const readable = include_reactions
        ? withTranscript.slice(0, transcriptLimit)
        : [];
      const reactionResults = await mapWithConcurrency(
        readable,
        TRANSCRIPT_CONCURRENCY,
        async ({ turn }) => {
          try {
            return parseReactions(
              await getTurnTranscript(turn.transcriptPath ?? ""),
            );
          } catch {
            return undefined;
          }
        },
        "Transcripts",
      );
      const reactionsByTurn = new Map(
        readable.map(({ turn }, index) => [turn, reactionResults[index]]),
      );
      const analyzed: AnalyzedSpeech[] = speeches.map(({ turn, session }) => ({
        turn,
        session,
        reactions: reactionsByTurn.get(turn),
      }));

      const debates = new Map<string, { turns: number; seconds: number }>();
      for (const { turn } of selected) {
        const entry = debates.get(turn.debate) ?? { turns: 0, seconds: 0 };
        if (turn.kind === "speech") entry.turns += 1;
        entry.seconds += turn.seconds ?? 0;
        debates.set(turn.debate, entry);
      }
      const clubTime = new Map<string, number>();
      const clubSpeeches = new Map<string, number>();
      const interjectors = new Map<string, number>();
      const interjectionsByClub = new Map<string, number>();
      const applause = new Map<string, Map<string, number>>();
      let interjectionCount = 0;
      let applauseCount = 0;
      let laughter = 0;
      for (const { turn, reactions } of analyzed) {
        const club = clubOf(turn);
        if (!turn.continued) increment(clubSpeeches, club);
        increment(clubTime, club, turn.seconds ?? 0);
        if (reactions === undefined) continue;
        laughter += reactions.laughter;
        for (const interjection of reactions.interjections) {
          interjectionCount += 1;
          if (interjection.club !== undefined) {
            increment(interjectionsByClub, interjection.club);
          }
          if (interjection.person !== undefined) {
            increment(
              interjectors,
              interjection.club === undefined
                ? interjection.person
                : `${interjection.person} [${interjection.club}]`,
            );
          }
        }
        const row = applause.get(club) ?? new Map<string, number>();
        for (const [applaudingClub, count] of Object.entries(
          reactions.applause,
        )) {
          applauseCount += count;
          increment(row, applaudingClub, count);
        }
        applause.set(club, row);
      }

      const readCount = reactionResults.filter(Boolean).length;
      const clubs = sortedClubs([
        ...clubSpeeches.keys(),
        ...[...applause.values()].flatMap((row) => [...row.keys()]),
      ]);
      const applauseClubs = sortedClubs(
        [...applause.values()].flatMap((row) => [...row.keys()]),
      );
      const lines = [
        `### Debatte ${date}${debate === undefined ? "" : ` – ${markdownCell(debate)}`}`,
        "",
        `${timelines.map((timeline) => markdownLink(timeline.session, timeline.url)).join(", ")}: ${analyzed.length} Reden` +
          (include_reactions
            ? `; ${interjectionCount} Zwischenrufe, ${applauseCount}-mal Beifall, ${laughter}-mal Heiterkeit (aus ${readCount}${withTranscript.length > readable.length ? ` von ${withTranscript.length}` : ""} Protokollen${withTranscript.length > readable.length ? "; für alle Reden einen Debattentitel angeben" : ""})`
            : "") +
          ".",
        "",
        "#### Redezeit nach Klub (Näherung)",
        "",
        markdownTable(
          ["Klub", "Reden", "Minuten"],
          ["---", "---:", "---:"],
          sortedClubs(clubSpeeches.keys()).map((club) => [
            markdownCell(club),
            String(clubSpeeches.get(club) ?? 0),
            minutes(clubTime.get(club) ?? 0).toLocaleString("de-AT"),
          ]),
        ),
      ];
      if (include_reactions && interjectors.size > 0) {
        lines.push(
          "",
          "#### Zwischenrufe nach Person",
          "",
          markdownTable(
            ["Person", "Zwischenrufe"],
            ["---", "---:"],
            topEntries(interjectors, 10).map(([person, count]) => [
              markdownCell(person),
              String(count),
            ]),
          ),
        );
      }
      if (include_reactions && applauseClubs.length > 0) {
        lines.push(
          "",
          "#### Beifall: Zeile = Klub der Rede, Spalte = applaudierender Klub",
          "",
          markdownTable(
            ["Rede von", ...applauseClubs],
            ["---", ...applauseClubs.map(() => "---:")],
            clubs
              .filter((club) => (clubSpeeches.get(club) ?? 0) > 0)
              .map((club) => [
                markdownCell(club),
                ...applauseClubs.map((applaudingClub) =>
                  String(applause.get(club)?.get(applaudingClub) ?? 0),
                ),
              ]),
          ),
        );
      }
      if (max_speeches > 0) {
        lines.push(
          "",
          `#### Reden${analyzed.length > max_speeches ? ` (erste ${max_speeches} von ${analyzed.length})` : ""}`,
          "",
          markdownTable(
            ["Zeit", "Debatte", "Redner:in", "Min.", "Beifall", "Zwischenrufe"],
            ["---", "---", "---", "---:", "---", "---:"],
            analyzed.slice(0, max_speeches).map(({ turn, reactions }) => [
              turn.start.slice(11, 16),
              markdownCell(turn.debate),
              markdownLink(
                `${turn.speaker}${turn.club === undefined ? "" : ` (${turn.club})`}`,
                toOfficialUrl(turn.transcriptPath),
              ),
              turn.seconds === undefined
                ? "–"
                : minutes(turn.seconds).toLocaleString("de-AT"),
              reactions === undefined
                ? "–"
                : markdownCell(
                    Object.entries(reactions.applause)
                      .map(([club, count]) => `${club} ${count}`)
                      .join(", ") || "–",
                  ),
              reactions === undefined
                ? "–"
                : String(reactions.interjections.length),
            ]),
          ),
        );
      }

      return textResult({
        sessions: timelines.map((timeline) => ({
          session: timeline.session,
          url: timeline.url,
          turns: timeline.turns.length,
        })),
        debates: [...debates.entries()].map(([title, entry]) => ({
          title,
          speeches: entry.turns,
          minutes: minutes(entry.seconds),
        })),
        speeches: analyzed.length,
        transcriptsRead: readCount,
        ...(include_reactions && withTranscript.length > readable.length
          ? {
              transcriptsNotRead: withTranscript.length - readable.length,
              limitNote:
                "Without a debate filter, the tool reads the first 100 speech transcripts. Set debate to analyze one debate completely.",
            }
          : {}),
        interjections: interjectionCount,
        interjectionsByClub: Object.fromEntries(
          topEntries(interjectionsByClub, 20),
        ),
        topInterjectors: topEntries(interjectors, 10).map(
          ([person, count]) => ({ person, count }),
        ),
        applause: Object.fromEntries(
          [...applause.entries()].map(([club, row]) => [
            club,
            Object.fromEntries(row),
          ]),
        ),
        laughter,
        note:
          "Speaking time is the time from the start of a turn to the next turn in the official video timeline, " +
          "including interruptions; it is an approximation. Reactions come from the notes in the transcripts " +
          "(for example 'Beifall bei der FPÖ'); a note can name several clubs. " +
          "Club-level shouts (Rufe bei der …) count as interjections of the club.",
        displayMarkdown: lines.join("\n"),
      });
    },
  );
}
