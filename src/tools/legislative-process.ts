import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { getJsonRecord, toOfficialUrl } from "../api/parliament-api.js";
import { extractParliamentaryProcess } from "../domain/records.js";
import { RECORD_PATH_TEXT } from "../shared/constants.js";
import { textResult } from "../shared/values.js";

export function registerLegislativeProcessTool(server: McpServer): void {
  server.registerTool(
    "get_parliament_legislative_process",
    {
      title: "Get a legislative process",
      description:
        "Get the dated phases and steps of a Parliament record, with committee steps, protocol passages, documents, " +
        "and related records.",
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
      return textResult({
        source: toOfficialUrl(path),
        process: extractParliamentaryProcess(record),
      });
    },
  );
}
