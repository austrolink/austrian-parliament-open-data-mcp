import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { getJsonRecord, toOfficialUrl } from "../api/parliament-api.js";
import { textResult } from "../shared/values.js";

export function registerRecordTool(server: McpServer): void {
  server.registerTool(
    "get_parliament_record",
    {
      title: "Get a Parliament record",
      description:
        "Use to read an official detail page as JSON when you have its path, for example " +
        "/gegenstand/XXVII/A/709 or /person/88386.",
      inputSchema: {
        path: z
          .string()
          .regex(/^\/[A-Za-z0-9/_-]+$/)
          .refine(
            (path) =>
              !path.startsWith("//") &&
              !path.split("/").some((part) => part === "." || part === ".."),
          )
          .describe("Official relative path without a query string."),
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
        record,
      });
    },
  );
}
