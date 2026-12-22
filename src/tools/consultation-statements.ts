import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { viennaDate } from "../api/cache.js";
import {
  getConsultationRecord,
  getStatements,
  parseRecordReference,
} from "../domain/consultations.js";
import { currentLegislativePeriod } from "../domain/sessions.js";
import {
  mostSupportedStatements,
  statementsDisplayMarkdown,
} from "../presentation/statements-table.js";
import { normalizeSearchText, textResult } from "../shared/values.js";

export function registerConsultationStatementsTool(server: McpServer): void {
  server.registerTool(
    "get_parliament_consultation_statements",
    {
      title: "Get statements on a draft or bill",
      description:
        "List all statements (Stellungnahmen) on a ministerial draft (ME) or another record with statements, with number, " +
        "date, sender, and link; non-public statements have no link. Returns counts and the statements after the end of the " +
        "review period. Show displayMarkdown unchanged in the chat answer; do not save it to a file unless the user asks.",
      inputSchema: {
        record: z
          .string()
          .min(3)
          .max(80)
          .describe(
            "Record number such as 137/ME, or a path such as /gegenstand/XXVIII/ME/137.",
          ),
        legislative_period: z
          .string()
          .regex(/^(?:[IVXLCDM]+|BR)$/u)
          .optional()
          .describe("For a record number; default is the current period."),
        sender: z
          .string()
          .min(2)
          .max(100)
          .optional()
          .describe("Show only senders that contain this text."),
        public_only: z
          .boolean()
          .default(false)
          .describe("Show only public statements."),
      },
      annotations: {
        readOnlyHint: true,
        openWorldHint: true,
        destructiveHint: false,
      },
    },
    async ({
      record: recordInput,
      legislative_period,
      sender,
      public_only,
    }) => {
      const reference = parseRecordReference(
        recordInput,
        legislative_period ?? currentLegislativePeriod(),
      );
      if (reference === undefined) {
        throw new Error(
          "Give the record as a number such as 137/ME or as a path such as /gegenstand/XXVIII/ME/137.",
        );
      }
      const record = await getConsultationRecord(reference.path);
      const statements = await getStatements(record, reference);
      const senderTerms =
        sender === undefined
          ? []
          : normalizeSearchText(sender).split(/\s+/u).filter(Boolean);
      const shown = statements.filter(
        (statement) =>
          (!public_only || statement.isPublic) &&
          senderTerms.every((term) =>
            normalizeSearchText(statement.sender).includes(term),
          ),
      );
      const late =
        record.reviewDeadline === undefined
          ? []
          : statements.filter(
              (statement) =>
                statement.date !== undefined &&
                statement.date > (record.reviewDeadline ?? ""),
            );
      const filterNote = [
        public_only ? "nur öffentliche Stellungnahmen" : undefined,
        sender === undefined ? undefined : `Absender enthält „${sender}“`,
      ]
        .filter(Boolean)
        .join(", ");
      const today = viennaDate();
      // Both tables show the statements that the filter selects.
      const mostSupported = mostSupportedStatements(shown);

      return textResult({
        source: record.url,
        record: {
          number: record.citation,
          title: record.title,
          type: record.type,
          submittedBy: record.submittedBy,
          ministry: record.ministry,
          received: record.received,
          reviewDeadline: record.reviewDeadline,
        },
        statements: {
          total: statements.length,
          public: statements.filter((statement) => statement.isPublic).length,
          nonPublic: statements.filter((statement) => !statement.isPublic)
            .length,
          afterReviewDeadline: late.length,
          shown: shown.length,
        },
        ...(late.length === 0 || late.length > 20
          ? {}
          : {
              statementsAfterReviewDeadline: late.map((statement) => ({
                number: statement.number,
                date: statement.date,
                sender: statement.sender,
              })),
            }),
        ...(mostSupported.length === 0
          ? {}
          : {
              mostSupported: mostSupported.map((statement) => ({
                number: statement.number,
                sender: statement.sender,
                supports: statement.supports,
              })),
            }),
        displayMarkdown: statementsDisplayMarkdown(
          record,
          shown,
          today,
          filterNote === "" ? undefined : `Filter: ${filterNote}`,
          mostSupported,
        ),
      });
    },
  );
}
