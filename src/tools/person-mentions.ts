import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { toOfficialUrl } from "../api/parliament-api.js";
import { transcriptTime, transcriptTopic } from "../domain/contributions.js";
import { resolveParliamentPerson } from "../domain/people.js";
import { getSessionTargets } from "../domain/sessions.js";
import {
  scanFailureFields,
  scanTranscripts,
  transcriptSelectionSummary,
} from "../domain/transcript-scan.js";
import {
  excludeAttributedInterjections,
  extractTranscriptPersonMention,
} from "../domain/transcripts.js";
import {
  END_DATE_TEXT,
  MAX_TRANSCRIPT_DOCUMENTS,
  MEDIA_REVIEW_NOTE,
  START_DATE_TEXT,
} from "../shared/constants.js";
import { validateDateRange } from "../shared/dates.js";
import { textResult } from "../shared/values.js";

export function registerPersonMentionsTool(server: McpServer): void {
  server.registerTool(
    "search_parliament_person_mentions",
    {
      title: "Find parliamentary references to a person",
      description:
        "Find a member's surname, including compounds such as Gender-Steiner, in plenary speech transcripts of both chambers " +
        "over up to 366 days. Use for nicknames, epithets, insults, or what other speakers call a person. Returns the " +
        "surrounding text with speaker, session, date, and links. Candidate labels are evidence to assess, not proof of a " +
        "nickname. Transcript text only; no audio or video review.",
      inputSchema: {
        person: z.string().min(2).max(100).describe("Member's name."),
        start_date: z.string().describe(START_DATE_TEXT),
        end_date: z.string().describe(END_DATE_TEXT),
        max_results: z
          .number()
          .int()
          .min(1)
          .max(100)
          .default(25)
          .describe("Maximum number of cited passages."),
      },
      annotations: {
        readOnlyHint: true,
        openWorldHint: true,
        destructiveHint: false,
      },
    },
    async ({ person: personQuery, start_date, end_date, max_results }) => {
      validateDateRange(start_date, end_date);
      const [person, sessionTargets] = await Promise.all([
        resolveParliamentPerson(personQuery),
        getSessionTargets(start_date, end_date, "all"),
      ]);
      const scan = await scanTranscripts({
        sessionTargets,
        startDate: start_date,
        endDate: end_date,
        prefilter: { terms: person.surname },
        // The person's own speeches name the person in the heading.
        includeReference: (reference) => reference.personId !== person.personId,
        maxDocuments: MAX_TRANSCRIPT_DOCUMENTS,
        speechOnly: true,
        inspect: (reference, passage) => {
          // Interjections are the words of other persons, not of the speaker.
          const mention = extractTranscriptPersonMention(
            excludeAttributedInterjections(passage),
            person.surname,
          );
          if (mention === undefined) return undefined;
          const transcriptPath =
            reference.fragment === undefined
              ? reference.path
              : `${reference.path}#${reference.fragment}`;
          return {
            date: reference.date,
            session: reference.session,
            time: transcriptTime(reference.title),
            speaker: reference.speaker,
            topic: transcriptTopic(reference.title),
            surnameMentions: mention.occurrences,
            ...(mention.candidateLabels.length === 0
              ? {}
              : { candidateLabels: mention.candidateLabels }),
            excerpt: mention.excerpt,
            transcriptUrl: toOfficialUrl(transcriptPath),
            videoUrl: reference.videoUrl,
          };
        },
      });
      const citedMatches = scan.results.sort((left, right) => {
        const dateComparison = String(right.date ?? "").localeCompare(
          String(left.date ?? ""),
        );
        return dateComparison !== 0
          ? dateComparison
          : String(right.time ?? "").localeCompare(String(left.time ?? ""));
      });
      const candidateLabels = [
        ...new Set(
          citedMatches.flatMap((match) => match.candidateLabels ?? []),
        ),
      ];

      return textResult({
        source:
          "https://www.parlament.gv.at/recherchieren/open-data/daten-und-lizenz/stenographische-protkolle/index.html",
        person: person.officialName,
        searchedSurname: person.surname,
        period: { start: start_date, end: end_date },
        chambers: ["National Council", "Federal Council"],
        evidenceBasis:
          "Official transcript passages; matching text and excerpts were inspected.",
        transcriptTextReviewed: true,
        audioVideoReviewed: false,
        sessionsInRange: sessionTargets.length,
        sessionsLoaded: scan.sessionsLoaded,
        speechTranscriptsChecked: scan.passagesRead,
        transcriptSelection: transcriptSelectionSummary(scan.selection),
        matchingSpeechPassages: citedMatches.length,
        ...scanFailureFields(scan.failures),
        returned: Math.min(max_results, citedMatches.length),
        candidateLabels,
        interpretationNote:
          "A surname mention or compound form is a search hit, not a determination that a phrase is a nickname or that the speaker intended it as one.",
        mediaReviewStatus: "not reviewed",
        mediaReviewNote: MEDIA_REVIEW_NOTE,
        committeeCoverageNote:
          "The available committee Open Data provides memberships, meeting histories, agendas, and related records, but not reliable individual committee speech transcripts for this text search.",
        matches: citedMatches.slice(0, max_results),
      });
    },
  );
}
