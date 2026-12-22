import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { getJsonRecord } from "../api/parliament-api.js";
import { throwIfCancelled } from "../api/request-context.js";
import {
  contributionContext,
  contributionMatchesTimeRange,
  extractSessionContributions,
  uniqueSessionContributions,
} from "../domain/contributions.js";
import { resolveParliamentPerson } from "../domain/people.js";
import {
  chooseSessions,
  requestPersonActivity,
  sessionSelectionSummary,
} from "../domain/person-activity.js";
import { getSessionTargets } from "../domain/sessions.js";
import type { TranscriptSearchFailure } from "../domain/transcripts.js";
import { searchTranscriptCandidates } from "../domain/transcripts.js";
import {
  END_DATE_TEXT,
  MAX_CONTRIBUTION_RANGE_DAYS,
  MAX_CONTRIBUTION_SESSIONS,
  MAX_CONTRIBUTION_TRANSCRIPTS,
  MAX_INDEXED_SESSIONS,
  MEDIA_REVIEW_NOTE,
  SESSION_DETAIL_CONCURRENCY,
  START_DATE_TEXT,
} from "../shared/constants.js";
import {
  spansMoreThanOneYear,
  validateDateRange,
  validateTimeRange,
} from "../shared/dates.js";
import { auditProtocolLinks } from "../shared/protocol-links.js";
import {
  mapWithConcurrency,
  normalizeSearchText,
  textResult,
} from "../shared/values.js";

export function registerContributionsTool(server: McpServer): void {
  server.registerTool(
    "search_parliament_contributions",
    {
      title: "Search parliamentary contributions",
      description:
        "Use to find plenary speeches and other recorded contributions in both chambers over up to ten years " +
        "by text, speaker, and time of day. Optionally search the transcript text (needs a speaker or a time " +
        "range) and add nearby events with video links. Transcript links are checked. For calls to order " +
        "(Ordnungsrufe), use search_parliament_calls_to_order. Video links are references only.",
      inputSchema: {
        query: z
          .string()
          .min(1)
          .max(200)
          .describe("Text to find in records or transcripts."),
        start_date: z.string().describe(START_DATE_TEXT),
        end_date: z.string().describe(END_DATE_TEXT),
        speaker: z.string().min(2).max(100).optional(),
        start_time: z
          .string()
          .regex(/^\d{2}:\d{2}(?::\d{2})?$/u)
          .optional()
          .describe("Inclusive start time of day (HH:MM or HH:MM:SS)."),
        end_time: z
          .string()
          .regex(/^\d{2}:\d{2}(?::\d{2})?$/u)
          .optional()
          .describe("Inclusive end time of day (HH:MM or HH:MM:SS)."),
        search_transcripts: z
          .boolean()
          .default(false)
          .describe(
            "Also search transcript text. Needs a speaker or a time range.",
          ),
        context_minutes: z
          .number()
          .int()
          .min(0)
          .max(15)
          .default(0)
          .describe(
            "Add contributions within this many minutes of each match.",
          ),
        chamber: z
          .enum(["national_council", "federal_council", "all"])
          .default("all"),
        contribution_type: z
          .enum(["all", "speeches", "other_contributions"])
          .default("all"),
        max_results: z.number().int().min(1).max(100).default(50),
      },
      annotations: {
        readOnlyHint: true,
        openWorldHint: true,
        destructiveHint: false,
      },
    },
    async ({
      query,
      start_date,
      end_date,
      speaker,
      start_time,
      end_time,
      search_transcripts,
      context_minutes,
      chamber,
      contribution_type,
      max_results,
    }) => {
      validateDateRange(start_date, end_date, MAX_CONTRIBUTION_RANGE_DAYS);
      validateTimeRange(start_time, end_time);
      if (
        search_transcripts &&
        speaker === undefined &&
        start_time === undefined
      ) {
        throw new Error(
          "Transcript search requires a speaker or a time-of-day range to keep the search focused.",
        );
      }
      // The person only selects the sittings. The speaker filter uses the
      // name words, so an ambiguous name needs no choice of the user.
      const personRequest =
        speaker === undefined
          ? Promise.resolve(undefined)
          : resolveParliamentPerson(speaker, { askUser: false }).catch(() => {
              throwIfCancelled();
              return undefined;
            });
      // Errors surface when the session selection awaits the person.
      personRequest.catch(() => undefined);
      // Long ranges need the activity lists; start them with the session index.
      const earlyActivity =
        speaker !== undefined && spansMoreThanOneYear(start_date, end_date)
          ? requestPersonActivity(personRequest, start_date, end_date)
          : undefined;
      const sessionTargets = await getSessionTargets(
        start_date,
        end_date,
        chamber,
        undefined,
        MAX_INDEXED_SESSIONS,
      );
      const selection = await chooseSessions(
        sessionTargets,
        personRequest,
        earlyActivity,
        start_date,
        end_date,
        chamber,
      );
      if (selection.targets.length > MAX_CONTRIBUTION_SESSIONS) {
        throw new Error(
          `This search would load more than ${MAX_CONTRIBUTION_SESSIONS} sessions. Narrow the date range or name a speaker.`,
        );
      }
      const details = await mapWithConcurrency(
        selection.targets,
        SESSION_DETAIL_CONCURRENCY,
        async ({ path, url, date }) =>
          extractSessionContributions(
            await getJsonRecord(path, { referenceDate: date }),
            url,
          ),
        "Session records",
      );
      const allItems = uniqueSessionContributions(details.flat());
      const queryTerms = normalizeSearchText(query)
        .split(/\s+/u)
        .filter(Boolean);
      const speakerTerms =
        speaker === undefined
          ? []
          : normalizeSearchText(speaker).split(/\s+/u).filter(Boolean);
      const scopedItems = allItems.filter((item) => {
        if (
          contribution_type !== "all" &&
          item.kind !==
            (contribution_type === "speeches" ? "speech" : "other_contribution")
        ) {
          return false;
        }
        return (
          contributionMatchesTimeRange(item, start_time, end_time) &&
          speakerTerms.every(
            (term) =>
              typeof item.speaker === "string" &&
              normalizeSearchText(item.speaker).includes(term),
          )
        );
      });
      const searchableMetadata = (item: Record<string, unknown>) =>
        normalizeSearchText(
          [
            item.speaker,
            item.description,
            item.speechType,
            item.referenceTitle,
            item.session,
          ]
            .filter((value): value is string => typeof value === "string")
            .join(" "),
        );
      const metadataMatches: Array<Record<string, unknown>> = scopedItems
        .filter((item) =>
          queryTerms.every((term) => searchableMetadata(item).includes(term)),
        )
        .map((item) => ({
          ...item,
          matchedIn: ["session_record"],
          transcriptTextReviewed: false,
        }));
      const metadataMatchPaths = new Set(
        metadataMatches
          .map((item) => item.protocolUrl)
          .filter((path) => typeof path === "string"),
      );
      // Each transcript part of a speech is a passage; a match links its part.
      const transcriptCandidates = search_transcripts
        ? scopedItems.flatMap((item) => {
            if (
              typeof item.protocolUrl !== "string" ||
              metadataMatchPaths.has(item.protocolUrl)
            ) {
              return [];
            }
            const parts = Array.isArray(item.transcriptPartUrls)
              ? item.transcriptPartUrls.filter(
                  (url): url is string => typeof url === "string",
                )
              : [item.protocolUrl];
            return parts.map((url) => ({ ...item, protocolUrl: url }));
          })
        : [];
      let transcriptSearchStatus:
        "not_requested" | "complete" | "partial" | "skipped_limit" =
        "not_requested";
      let transcriptSearchNote: string | undefined;
      let transcriptPassagesChecked = 0;
      let transcriptSearchFailures: TranscriptSearchFailure[] = [];
      let transcriptMatches: Array<Record<string, unknown>> = [];
      if (search_transcripts) {
        if (transcriptCandidates.length > MAX_CONTRIBUTION_TRANSCRIPTS) {
          transcriptSearchStatus = "skipped_limit";
          transcriptSearchNote =
            `Transcript search was not run because ${transcriptCandidates.length} passages exceed the ` +
            `${MAX_CONTRIBUTION_TRANSCRIPTS}-passage limit. Narrow the speaker or time range. ` +
            "Structured session-record matches are still included.";
        } else {
          const transcriptSearch = await searchTranscriptCandidates(
            transcriptCandidates,
            queryTerms,
          );
          transcriptMatches = transcriptSearch.matches;
          transcriptPassagesChecked = transcriptSearch.checkedPassages;
          transcriptSearchFailures = transcriptSearch.failures;
          transcriptSearchStatus =
            transcriptSearchFailures.length === 0 ? "complete" : "partial";
          if (transcriptSearchFailures.length > 0) {
            transcriptSearchNote =
              `Transcript search could not inspect ${transcriptSearchFailures.length} passage(s). ` +
              "See transcriptSearchFailures; structured session-record matches are still included.";
          }
        }
      }
      const matches: Array<Record<string, unknown>> = [
        ...metadataMatches,
        ...transcriptMatches,
      ];
      matches.sort((left, right) => {
        const dateComparison = String(right.date ?? "").localeCompare(
          String(left.date ?? ""),
        );
        return dateComparison !== 0
          ? dateComparison
          : String(right.time ?? "").localeCompare(String(left.time ?? ""));
      });
      const returnedItems = matches.slice(0, max_results).map((item) =>
        context_minutes === 0
          ? item
          : {
              ...item,
              nearbyContributions: contributionContext(
                item,
                allItems,
                context_minutes,
              ),
            },
      );

      return textResult(
        await auditProtocolLinks({
          source:
            "https://www.parlament.gv.at/recherchieren/open-data/daten-und-lizenz/stenographische-protkolle/index.html",
          query,
          speaker,
          period: { start: start_date, end: end_date },
          timeOfDay:
            start_time === undefined
              ? undefined
              : { start: start_time, end: end_time },
          chamber,
          contributionType: contribution_type,
          searchTranscripts: search_transcripts,
          contextMinutes: context_minutes,
          evidenceBasis:
            transcriptSearchStatus === "complete"
              ? "Structured plenary-session records and all eligible transcript passages were inspected."
              : transcriptSearchStatus === "partial"
                ? "Structured plenary-session records and available transcript passages were inspected; failures are listed."
                : "Structured plenary-session records; transcript search was not completed.",
          transcriptTextReviewed: transcriptPassagesChecked > 0,
          transcriptSearchStatus,
          transcriptSearchNote,
          transcriptSearchFailures,
          audioVideoReviewed: false,
          sessionsChecked: selection.targets.length,
          sessionSelection: sessionSelectionSummary(selection),
          transcriptPassagesRequested: transcriptCandidates.length,
          transcriptPassagesChecked,
          matchingTranscriptPassages: transcriptMatches.length,
          totalMatches: matches.length,
          returned: Math.min(matches.length, max_results),
          mediaReviewStatus: "not reviewed",
          mediaReviewNote: MEDIA_REVIEW_NOTE,
          items: returnedItems,
        }),
      );
    },
  );
}
