import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { toOfficialUrl } from "../api/parliament-api.js";
import { transcriptTime } from "../domain/contributions.js";
import {
  getChamberMemberIds,
  searchParliamentPeople,
} from "../domain/people.js";
import { getSessionTargets } from "../domain/sessions.js";
import {
  scanFailureFields,
  scanTranscripts,
  transcriptSelectionSummary,
} from "../domain/transcript-scan.js";
import {
  countWordOccurrences,
  excludeAttributedInterjections,
} from "../domain/transcripts.js";
import {
  END_DATE_TEXT,
  MAX_TRANSCRIPT_DOCUMENTS,
  MEDIA_REVIEW_NOTE,
  START_DATE_TEXT,
} from "../shared/constants.js";
import { validateDateRange } from "../shared/dates.js";
import { textResult } from "../shared/values.js";

export function registerCountWordOccurrencesTool(server: McpServer): void {
  server.registerTool(
    "count_parliament_speech_word_occurrences",
    {
      title: "Count a word in plenary speeches",
      description:
        "Use to count how often members said one word in the plenary speeches of the National Council or " +
        "Federal Council over up to 366 days (case-insensitive whole words). Returns totals per member and " +
        "each matching speech with date, session, time, count, and transcript link. Transcript text only; no " +
        "audio or video review.",
      inputSchema: {
        word: z
          .string()
          .min(1)
          .max(80)
          .refine((value) => !/[\s]/u.test(value))
          .describe("One word, for example Remigration."),
        start_date: z.string().describe(START_DATE_TEXT),
        end_date: z.string().describe(END_DATE_TEXT),
        chamber: z
          .enum(["national_council", "federal_council"])
          .default("national_council"),
        max_results: z
          .number()
          .int()
          .min(1)
          .max(100)
          .default(100)
          .describe("Maximum number of speakers, by count."),
      },
      annotations: {
        readOnlyHint: true,
        openWorldHint: true,
        destructiveHint: false,
      },
    },
    async ({ word, start_date, end_date, chamber, max_results }) => {
      validateDateRange(start_date, end_date);
      const [people, sessionTargets] = await Promise.all([
        searchParliamentPeople(),
        getSessionTargets(start_date, end_date, chamber),
      ]);
      const memberIds = getChamberMemberIds(people, chamber);
      const scan = await scanTranscripts({
        sessionTargets,
        startDate: start_date,
        endDate: end_date,
        prefilter: { terms: word, chamber },
        // A former member who speaks as a minister does not speak as a member.
        includeReference: (reference) =>
          memberIds.has(reference.personId) && !reference.government,
        maxDocuments: MAX_TRANSCRIPT_DOCUMENTS,
        speechOnly: true,
        inspect: (reference, passage) => {
          const count = countWordOccurrences(
            excludeAttributedInterjections(passage),
            word,
          );
          return count === 0 ? undefined : { reference, count };
        },
      });
      const speakerCounts = new Map<
        string,
        {
          personId: string;
          speaker: string;
          count: number;
          speeches: Array<Record<string, unknown>>;
        }
      >();
      for (const item of scan.results) {
        const { reference } = item;
        const speakerCount = speakerCounts.get(reference.personId) ?? {
          personId: reference.personId,
          speaker: reference.speaker,
          count: 0,
          speeches: [],
        };
        speakerCount.count += item.count;
        const urlPath =
          reference.fragment === undefined
            ? reference.path
            : `${reference.path}#${reference.fragment}`;
        speakerCount.speeches.push({
          date: reference.date,
          session: reference.session,
          time: transcriptTime(reference.title),
          occurrences: item.count,
          transcriptUrl: toOfficialUrl(urlPath),
          videoUrl: reference.videoUrl,
        });
        speakerCounts.set(reference.personId, speakerCount);
      }

      const rankedSpeakers = [...speakerCounts.values()]
        .map((speaker) => ({
          ...speaker,
          speeches: speaker.speeches.sort((left, right) => {
            const dateComparison = String(left.date ?? "").localeCompare(
              String(right.date ?? ""),
            );
            return dateComparison !== 0
              ? dateComparison
              : String(left.time ?? "").localeCompare(String(right.time ?? ""));
          }),
        }))
        .sort(
          (left, right) =>
            right.count - left.count ||
            left.speaker.localeCompare(right.speaker, "de-AT"),
        );

      return textResult({
        source:
          "https://www.parlament.gv.at/recherchieren/open-data/daten-und-lizenz/stenographische-protkolle/index.html",
        word,
        matchType: "case-insensitive whole-word match",
        evidenceBasis:
          "Official HTML transcript passages; matching transcript text was inspected and counted.",
        transcriptTextReviewed: true,
        audioVideoReviewed: false,
        period: { start: start_date, end: end_date },
        chamber,
        sessionsInRange: sessionTargets.length,
        sessionsLoaded: scan.sessionsLoaded,
        speechTranscriptsChecked: scan.passagesRead,
        transcriptSelection: transcriptSelectionSummary(scan.selection),
        totalOccurrences: rankedSpeakers.reduce(
          (sum, speaker) => sum + speaker.count,
          0,
        ),
        speakersWithMatches: rankedSpeakers.length,
        ...scanFailureFields(scan.failures),
        returnedSpeakers: Math.min(max_results, rankedSpeakers.length),
        mediaReviewStatus: "not reviewed",
        mediaReviewNote: MEDIA_REVIEW_NOTE,
        speakers: rankedSpeakers.slice(0, max_results),
      });
    },
  );
}
