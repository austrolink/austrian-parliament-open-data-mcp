import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { toOfficialUrl } from "../api/parliament-api.js";
import { searchParliamentPeople } from "../domain/people.js";
import { normalizeSearchText, textResult } from "../shared/values.js";

export function registerPeopleTool(server: McpServer): void {
  server.registerTool(
    "search_parliament_people",
    {
      title: "Search parliamentary people",
      description:
        "Use to find a name or function in the Parliament's people directory. Results include a detail-page " +
        "path for get_parliament_record. For a person's profile, use get_parliament_person_profile.",
      inputSchema: {
        query: z.string().min(2).max(100).describe("Name or function."),
        max_results: z.number().int().min(1).max(50).default(20),
      },
      annotations: {
        readOnlyHint: true,
        openWorldHint: true,
        destructiveHint: false,
      },
    },
    async ({ query, max_results }) => {
      const result = await searchParliamentPeople(query);
      const normalizedQuery = normalizeSearchText(query);
      const terms = normalizedQuery.split(/\s+/u).filter(Boolean);
      const nameIndex = result.header.findIndex(
        (column) => column.label === "Name",
      );
      const functionIndex = result.header.findIndex(
        (column) => column.label === "Funktion",
      );
      const linkIndex = result.header.findIndex(
        (column) => column.label === "link",
      );

      if (nameIndex < 0 || functionIndex < 0 || linkIndex < 0) {
        throw new Error(
          "The Parliament people search returned an unexpected column layout.",
        );
      }

      const matches = result.rows
        .map((row) => ({
          name: row[nameIndex],
          function: row[functionIndex],
          path: row[linkIndex],
        }))
        .filter(
          (person) =>
            typeof person.name === "string" &&
            typeof person.function === "string" &&
            terms.every((term) =>
              normalizeSearchText(`${person.name} ${person.function}`).includes(
                term,
              ),
            ),
        );

      return textResult({
        source: "https://www.parlament.gv.at/recherchieren/personen/index.html",
        total: matches.length,
        returned: Math.min(matches.length, max_results),
        items: matches.slice(0, max_results).map((person) => ({
          name: person.name,
          function: person.function,
          url: toOfficialUrl(person.path),
        })),
      });
    },
  );
}
