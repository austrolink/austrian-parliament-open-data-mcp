import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { getJsonRecord, toOfficialUrl } from "../api/parliament-api.js";
import {
  extractParliamentVoteResults,
  extractParliamentaryProcess,
} from "../domain/records.js";
import { RECORD_PATH_TEXT } from "../shared/constants.js";
import { textResult } from "../shared/values.js";

export function registerVoteResultsTool(server: McpServer): void {
  server.registerTool(
    "get_parliament_vote_results",
    {
      title: "Get parliamentary vote results",
      description:
        "Use for the published vote outcomes and party positions of one record path, such as a bill or " +
        "committee report. Does not infer individual vote counts. For the decisions of a period, use " +
        "search_parliament_votes.",
      inputSchema: {
        path: z
          .string()
          .regex(/^\/[A-Za-z0-9/_-]+$/u)
          .refine(
            (value) =>
              !value.startsWith("//") &&
              !value.split("/").some((part) => part === "." || part === ".."),
          )
          .describe(RECORD_PATH_TEXT),
      },
      annotations: {
        readOnlyHint: true,
        openWorldHint: true,
        destructiveHint: false,
      },
    },
    async ({ path }) => {
      const record = await getJsonRecord(path);
      const results = extractParliamentVoteResults(record);
      return textResult({
        source: toOfficialUrl(path),
        record: extractParliamentaryProcess(record),
        totalResults: results.length,
        results,
        note:
          results.length === 0
            ? "The selected record does not publish an explicit vote outcome in its structured history."
            : "Vote details reflect only the outcome and party positions explicitly published in the source record.",
      });
    },
  );
}
