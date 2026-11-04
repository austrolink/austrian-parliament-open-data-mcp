import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { getJsonRecord } from "../api/parliament-api.js";
import { throwIfCancelled } from "../api/request-context.js";
import { getCommitteeActivities } from "../domain/committees.js";
import { extractSessionOtherContributions } from "../domain/contributions.js";
import { resolveParliamentPerson } from "../domain/people.js";
import {
  chooseSessions,
  getPersonFormalRecords,
  getPersonSpeechReferences,
  requestPersonActivity,
  sessionSelectionSummary,
} from "../domain/person-activity.js";
import { getSessionTargets } from "../domain/sessions.js";
import {
  createSpeechEvidenceAudit,
  extractPersonTranscriptPartUrls,
  extractSessionSpeeches,
  reconcileOfficialSpeechList,
} from "../domain/speeches.js";
import {
  END_DATE_TEXT,
  MAX_CONTRIBUTION_RANGE_DAYS,
  MAX_CONTRIBUTION_SESSIONS,
  MAX_INDEXED_SESSIONS,
  MEDIA_REVIEW_NOTE,
  SESSION_DETAIL_CONCURRENCY,
  START_DATE_TEXT,
} from "../shared/constants.js";
import { spansMoreThanOneYear, validateDateRange } from "../shared/dates.js";
import { auditProtocolLinks } from "../shared/protocol-links.js";
import { mapWithConcurrency, textResult } from "../shared/values.js";

export function registerSpeechesTool(server: McpServer): void {
  server.registerTool(
    "search_parliament_speeches",
    {
      title: "Search parliamentary speeches",
      description:
        "Find a person's plenary speeches and other named contributions (calls to order, procedural statements, oral questions) " +
        "in both chambers over up to ten years. Use this instead of per-session lookups. Results include transcript and video links; " +
        "transcript links are checked for reachability. The response reconciles the speeches with the official speech list and returns " +
        "listed speeches that are missing from session records in speechesOnlyInOfficialList. Set include_related_activity for a " +
        "person's wider parliamentary work; committee records do not prove attendance or speech. For what other speakers call " +
        "the person, use search_parliament_person_mentions. Each speech shows the official AI-assistance marker; for AI questions, " +
        "consider marked and unmarked speeches, because a missing marker does not prove that no AI was used. " +
        "No audio or video review: links are not evidence of delivery, gestures, or audience reactions.",
      inputSchema: {
        speaker: z
          .string()
          .min(2)
          .max(100)
          .describe("Person's name, for example Katayun Pracher-Hilander."),
        start_date: z.string().describe(START_DATE_TEXT),
        end_date: z.string().describe(END_DATE_TEXT),
        chamber: z
          .enum(["national_council", "federal_council", "all"])
          .default("all"),
        include_related_activity: z
          .boolean()
          .default(false)
          .describe(
            "Also return committee memberships, committee meetings, and formal records.",
          ),
        max_results: z.number().int().min(1).max(100).default(50),
      },
      annotations: {
        readOnlyHint: true,
        openWorldHint: true,
        destructiveHint: false,
      },
    },
    async ({
      speaker,
      start_date,
      end_date,
      chamber,
      include_related_activity,
      max_results,
    }) => {
      validateDateRange(start_date, end_date, MAX_CONTRIBUTION_RANGE_DAYS);
      const personRequest = resolveParliamentPerson(speaker);
      // The official speech list is fast; it reconciles the results and
      // narrows long ranges.
      const speechList = personRequest.then((match) =>
        getPersonSpeechReferences(match.personId),
      );
      speechList.catch(() => undefined);
      // Long ranges need the activity lists; start them with the session index.
      const earlyActivity = spansMoreThanOneYear(start_date, end_date)
        ? requestPersonActivity(personRequest, start_date, end_date, speechList)
        : undefined;
      const [person, sessionTargets] = await Promise.all([
        personRequest,
        getSessionTargets(
          start_date,
          end_date,
          chamber,
          undefined,
          MAX_INDEXED_SESSIONS,
        ),
      ]);
      const relatedActivity = include_related_activity
        ? Promise.all([
            getCommitteeActivities(person.personId, start_date, end_date),
            getPersonFormalRecords(person.personId, start_date, end_date),
          ])
        : undefined;
      // Errors surface when the related activity is awaited below.
      relatedActivity?.catch(() => undefined);

      const selection = await chooseSessions(
        sessionTargets,
        personRequest,
        earlyActivity,
        start_date,
        end_date,
        chamber,
        speechList,
      );
      if (selection.targets.length > MAX_CONTRIBUTION_SESSIONS) {
        throw new Error(
          `This search would load more than ${MAX_CONTRIBUTION_SESSIONS} sessions. Narrow the date range and try again.`,
        );
      }

      const details = await mapWithConcurrency(
        selection.targets,
        SESSION_DETAIL_CONCURRENCY,
        async ({ path, url, date }) => {
          const record = await getJsonRecord(path, { referenceDate: date });
          const speeches = extractSessionSpeeches(record, person.personId, url);
          const speechTranscriptUrls = new Set(
            speeches
              .map((speech) => speech.transcriptUrl)
              .filter((item): item is string => typeof item === "string"),
          );
          return {
            speeches,
            speechPartUrls: extractPersonTranscriptPartUrls(
              record,
              person.personId,
            ),
            otherContributions: extractSessionOtherContributions(
              record,
              speaker,
              person.officialName,
              url,
            ).filter((contribution) => {
              const protocolUrl = contribution.protocolUrl;
              return (
                typeof protocolUrl !== "string" ||
                !speechTranscriptUrls.has(protocolUrl)
              );
            }),
          };
        },
        "Session records",
      );
      const allSpeeches = details.flatMap((detail) => detail.speeches);
      const allOtherContributions = details.flatMap(
        (detail) => detail.otherContributions,
      );
      const speechEvidenceAudit = createSpeechEvidenceAudit(
        allSpeeches,
        max_results,
      );
      const officialSpeechList = await speechList.then(
        (references) =>
          reconcileOfficialSpeechList(
            references,
            start_date,
            end_date,
            chamber,
            {
              speechUrls: new Set(
                allSpeeches
                  .map((speech) => speech.transcriptUrl)
                  .filter((item): item is string => typeof item === "string"),
              ),
              speechPartUrls: new Set(
                details.flatMap((detail) => detail.speechPartUrls),
              ),
              otherContributionUrls: new Set(
                allOtherContributions
                  .map((contribution) => contribution.protocolUrl)
                  .filter((item): item is string => typeof item === "string"),
              ),
            },
          ),
        (error: unknown) => {
          throwIfCancelled();
          return error instanceof Error ? error.message : String(error);
        },
      );
      const [committeeActivity, formalRecords] = (await relatedActivity) ?? [
        undefined,
        undefined,
      ];

      return textResult(
        await auditProtocolLinks({
          source:
            "https://www.parlament.gv.at/recherchieren/open-data/daten-und-lizenz/stenographische-protkolle/index.html",
          speaker: person.officialName,
          period: { start: start_date, end: end_date },
          chamber,
          evidenceBasis:
            "Structured plenary-session records and speech references; transcript and video contents were not inspected.",
          transcriptTextReviewed: false,
          audioVideoReviewed: false,
          sessionsChecked: selection.targets.length,
          sessionSelection: sessionSelectionSummary(selection),
          totalMatches: allSpeeches.length + allOtherContributions.length,
          totalSpeeches: allSpeeches.length,
          speechEvidenceAudit,
          totalOtherContributions: allOtherContributions.length,
          relatedActivityIncluded: include_related_activity,
          returnedSpeeches: speechEvidenceAudit.returnedSpeeches,
          returnedOtherContributions: Math.min(
            allOtherContributions.length,
            max_results,
          ),
          mediaReviewStatus: "not reviewed",
          mediaReviewNote: MEDIA_REVIEW_NOTE,
          speeches: allSpeeches.slice(0, max_results),
          otherContributions: allOtherContributions.slice(0, max_results),
          officialSpeechList:
            typeof officialSpeechList === "string"
              ? { status: "unavailable", error: officialSpeechList }
              : {
                  ...officialSpeechList.summary,
                  note:
                    "The official speech list counts each transcript part, including continued speeches, as one entry. " +
                    "Entries that no session record contains are listed in speechesOnlyInOfficialList without speech type or AI marker.",
                },
          ...(typeof officialSpeechList === "string" ||
          officialSpeechList.onlyInOfficialList.length === 0
            ? {}
            : {
                speechesOnlyInOfficialList:
                  officialSpeechList.onlyInOfficialList.slice(0, max_results),
              }),
          ...(committeeActivity === undefined || formalRecords === undefined
            ? {}
            : {
                totalCommitteeMemberships:
                  committeeActivity.committeeMemberships.length,
                totalCommitteeMeetings:
                  committeeActivity.committeeMeetings.length,
                totalFormalRecordsAssociated: formalRecords.length,
                returnedFormalRecords: Math.min(
                  formalRecords.length,
                  max_results,
                ),
                committeeEvidenceNote:
                  "Committee entries show membership and published meeting agendas/history only; they do not establish attendance or an individual's spoken contribution. Formal records are associated with this person by the official person filter and do not by themselves prove authorship or speech.",
                committeeMemberships:
                  committeeActivity.committeeMemberships.slice(0, max_results),
                committeeMeetings: committeeActivity.committeeMeetings.slice(
                  0,
                  max_results,
                ),
                formalRecordsAssociatedWithPerson: formalRecords.slice(
                  0,
                  max_results,
                ),
              }),
        }),
      );
    },
  );
}
