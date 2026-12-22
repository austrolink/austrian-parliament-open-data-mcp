import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import {
  getColumnValue,
  searchFilter,
  toOfficialUrl,
} from "../api/parliament-api.js";
import {
  END_DATE_TEXT,
  MAX_PROTOCOL_RESPONSE_BYTES,
  START_DATE_TEXT,
} from "../shared/constants.js";
import {
  apiDateRange,
  officialDate,
  validateDateRange,
} from "../shared/dates.js";
import { CHAMBER_SESSION_TYPES } from "../domain/sessions.js";
import { textResult } from "../shared/values.js";

// The Federal Assembly met 19 times since 1945, so any period is small.
const FEDERAL_ASSEMBLY_RANGE_DAYS = 36_600;

export function registerProtocolsTool(server: McpServer): void {
  server.registerTool(
    "search_parliament_protocols",
    {
      title: "Search plenary protocols",
      description:
        "Use to list the stenographic protocols of the National Council or Federal Council over up to 366 " +
        "days, or of the Federal Assembly (Bundesversammlung) over any period, with detail-page paths. To " +
        "search their text, use search_parliament_website.",
      inputSchema: {
        start_date: z.string().describe(START_DATE_TEXT),
        end_date: z.string().describe(END_DATE_TEXT),
        chamber: z.enum([
          "national_council",
          "federal_council",
          "federal_assembly",
        ]),
        legislative_period: z
          .string()
          .regex(/^[IVXLCDM]+$/)
          .optional()
          .describe("Legislative period in Roman numerals, for example XXVII."),
        max_results: z.number().int().min(1).max(100).default(30),
      },
      annotations: {
        readOnlyHint: true,
        openWorldHint: true,
        destructiveHint: false,
      },
    },
    async ({
      start_date,
      end_date,
      chamber,
      legislative_period,
      max_results,
    }) => {
      validateDateRange(
        start_date,
        end_date,
        chamber === "federal_assembly" ? FEDERAL_ASSEMBLY_RANGE_DAYS : 366,
      );

      const filters: Record<string, string[]> = {
        NBVS: [CHAMBER_SESSION_TYPES[chamber]],
        DATUM: apiDateRange(start_date, end_date),
      };
      if (legislative_period !== undefined) {
        filters.GP_CODE = [legislative_period];
      }

      const result = await searchFilter(
        211,
        filters,
        MAX_PROTOCOL_RESPONSE_BYTES,
      );
      if (result.count > result.rows.length) {
        throw new Error(
          "The Parliament returned an incomplete protocol list. Narrow the date range and try again.",
        );
      }
      const rows = [...result.rows].sort((left, right) =>
        String(
          officialDate(getColumnValue(result, right, "Datum")) ?? "",
        ).localeCompare(
          String(officialDate(getColumnValue(result, left, "Datum")) ?? ""),
        ),
      );
      const items = rows.slice(0, max_results).map((row) => ({
        date: getColumnValue(result, row, "Datum"),
        legislativePeriod: getColumnValue(result, row, "GP_CODE"),
        title: getColumnValue(result, row, "Sitzung"),
        citation: getColumnValue(result, row, "Zitation"),
        type: getColumnValue(result, row, "Typ"),
        url: toOfficialUrl(getColumnValue(result, row, "uri")),
      }));

      return textResult({
        source:
          "https://www.parlament.gv.at/recherchieren/open-data/daten-und-lizenz/stenographische-protkolle/index.html",
        total: result.count,
        returned: items.length,
        items,
      });
    },
  );
}
