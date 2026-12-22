import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { getJsonRecord } from "../api/parliament-api.js";
import { extractPlenaryAgenda } from "../domain/records.js";
import { getSessionTargets } from "../domain/sessions.js";
import { SESSION_DETAIL_CONCURRENCY } from "../shared/constants.js";
import { validateDateRange } from "../shared/dates.js";
import { mapWithConcurrency, textResult } from "../shared/values.js";

export function registerSessionAgendaTool(server: McpServer): void {
  server.registerTool(
    "get_parliament_session_agenda",
    {
      title: "Get a plenary session agenda",
      description:
        "Use for the agenda (Tagesordnung) of the National Council, Federal Council, or Federal Assembly " +
        "(Bundesversammlung) on a date: special activities, agenda amendments, related records, and agenda " +
        "document links for every session on that date.",
      inputSchema: {
        date: z.string().describe("Session date (YYYY-MM-DD)."),
        chamber: z.enum([
          "national_council",
          "federal_council",
          "federal_assembly",
        ]),
        legislative_period: z
          .string()
          .regex(/^[IVXLCDM]+$/u)
          .optional()
          .describe(
            "Legislative period in Roman numerals, for example XXVIII.",
          ),
      },
      annotations: {
        readOnlyHint: true,
        openWorldHint: true,
        destructiveHint: false,
      },
    },
    async ({ date, chamber, legislative_period }) => {
      validateDateRange(date, date);
      const targets = await getSessionTargets(
        date,
        date,
        chamber,
        legislative_period,
      );
      if (targets.length === 0) {
        throw new Error(
          `No ${chamber.replace("_", " ")} plenary session was found for ${date}.`,
        );
      }

      const agendas = await mapWithConcurrency(
        targets,
        SESSION_DETAIL_CONCURRENCY,
        async (target) => ({
          date: target.date,
          citation: target.citation,
          legislativePeriod: target.legislativePeriod,
          ...extractPlenaryAgenda(
            await getJsonRecord(target.path, { referenceDate: target.date }),
            target.url,
          ),
        }),
      );
      return textResult({
        source: "https://www.parlament.gv.at/recherchieren/plenarsitzungen/",
        chamber,
        date,
        sessions: agendas,
      });
    },
  );
}
