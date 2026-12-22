import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { toOfficialUrl } from "../api/parliament-api.js";
import { findConsultations } from "../domain/consultations.js";
import { addDays, viennaDate } from "../api/cache.js";
import {
  currentLegislativePeriod,
  legislativePeriodsBetween,
} from "../domain/sessions.js";
import { REVIEW_LOOKBACK_DAYS } from "../shared/constants.js";
import { validateDateRange } from "../shared/dates.js";
import { normalizeSearchText, textResult } from "../shared/values.js";

export function registerConsultationsTool(server: McpServer): void {
  server.registerTool(
    "search_parliament_consultations",
    {
      title: "Search consultations on ministerial drafts",
      description:
        "Use to find review procedures (Begutachtungsverfahren) on ministerial drafts (Ministerialentwürfe): " +
        "number, title, ministry, receipt date, end of the review period, number of statements, and link. " +
        "Filter by title words, open or closed status, topic, ministry code, and the end of the review " +
        "period. For the statements on one draft, use get_parliament_consultation_statements.",
      inputSchema: {
        query: z
          .string()
          .min(2)
          .max(200)
          .optional()
          .describe("Words in the title, for example Klimagesetz."),
        status: z.enum(["open", "closed", "all"]).default("all"),
        topic: z
          .string()
          .min(2)
          .max(80)
          .optional()
          .describe("Words in a topic, for example Klima or Bildung."),
        ministry: z
          .string()
          .min(2)
          .max(20)
          .optional()
          .describe("Ministry code, for example BMJ or BMF."),
        deadline_from: z
          .string()
          .optional()
          .describe("Earliest end of the review period (YYYY-MM-DD)."),
        deadline_to: z
          .string()
          .optional()
          .describe("Latest end of the review period (YYYY-MM-DD)."),
        legislative_period: z
          .string()
          .regex(/^[IVXLCDM]+$/u)
          .optional()
          .describe("Default is the current period."),
        max_results: z.number().int().min(1).max(50).default(10),
      },
      annotations: {
        readOnlyHint: true,
        openWorldHint: true,
        destructiveHint: false,
      },
    },
    async ({
      query,
      status,
      topic,
      ministry,
      deadline_from,
      deadline_to,
      legislative_period,
      max_results,
    }) => {
      if (deadline_from !== undefined || deadline_to !== undefined) {
        validateDateRange(
          deadline_from ?? deadline_to ?? "",
          deadline_to ?? deadline_from ?? "",
          36_600,
        );
      }
      // A review period ends some weeks after the draft arrives, possibly in
      // the next legislative period. Without an end, the range reaches today.
      const today = viennaDate();
      const periods =
        legislative_period !== undefined
          ? [legislative_period]
          : deadline_from !== undefined || deadline_to !== undefined
            ? legislativePeriodsBetween(
                addDays(
                  deadline_from ?? deadline_to ?? "",
                  -REVIEW_LOOKBACK_DAYS,
                ),
                deadline_to ??
                  [deadline_from ?? today, today].sort().at(-1) ??
                  today,
              )
            : [currentLegislativePeriod()];
      const legislativePeriod = periods.join(", ");
      const terms =
        query === undefined
          ? []
          : normalizeSearchText(query).split(/\s+/u).filter(Boolean);
      const { matched, items: matching } = await findConsultations({
        legislativePeriod: periods,
        status,
        terms,
        topic,
        ministry,
        deadlineFrom: deadline_from,
        deadlineTo: deadline_to,
        maxResults: max_results,
      });

      return textResult({
        source:
          "https://www.parlament.gv.at/recherchieren/open-data/index.html",
        legislativePeriod,
        status,
        matched,
        returned: Math.min(max_results, matching.length),
        consultations: matching
          .slice(0, max_results)
          .map(({ consultation, reviewDeadline }) => ({
            number: consultation.number,
            title: consultation.title,
            ministry: consultation.ministryCode,
            topics: consultation.topics,
            received: consultation.received,
            reviewDeadline,
            status: consultation.open ? "open" : "closed",
            statements: consultation.statements,
            url:
              consultation.path === undefined
                ? undefined
                : toOfficialUrl(consultation.path),
          })),
      });
    },
  );
}
