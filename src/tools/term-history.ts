import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { getTermHistory, TERM_HISTORY_START } from "../domain/debate.js";
import type { SiteSearchCategory } from "../domain/site-search.js";
import {
  SITE_SEARCH_CATEGORIES,
  websiteSearchUrl,
} from "../domain/site-search.js";
import {
  formatDisplayDate,
  markdownCell,
  markdownLink,
  markdownTable,
} from "../shared/markdown.js";
import { textResult } from "../shared/values.js";

const CATEGORY_KEYS = Object.keys(SITE_SEARCH_CATEGORIES) as [
  SiteSearchCategory,
  ...SiteSearchCategory[],
];

export function registerTermHistoryTool(server: McpServer): void {
  server.registerTool(
    "get_parliament_term_history",
    {
      title: "Find the earliest use of a term",
      description:
        "Use to find since when, or in which document first, a word or phrase appears in Parliament documents " +
        "(from 1918, including scanned documents), with the number of documents per decade. Restrict to " +
        "categories such as protocols for the first use in a plenary debate. Show displayMarkdown in the chat " +
        "answer.",
      inputSchema: {
        term: z.string().min(2).max(120).describe("Word or phrase."),
        match: z.enum(["phrase", "all"]).default("phrase"),
        categories: z
          .array(z.enum(CATEGORY_KEYS))
          .optional()
          .describe("For example protocols or press_releases."),
        by_decade: z.boolean().default(true),
      },
      annotations: {
        readOnlyHint: true,
        openWorldHint: true,
        destructiveHint: false,
      },
    },
    async ({ term, match, categories, by_decade }) => {
      const history = await getTermHistory(
        {
          query: term,
          match,
          ...(categories === undefined ? {} : { categories }),
        },
        by_decade,
      );
      const lines = [
        `### „${markdownCell(term)}“ in Dokumenten des Parlaments`,
        "",
        history.total === 0
          ? `Keine Treffer seit ${formatDisplayDate(TERM_HISTORY_START)}.`
          : `${history.total.toLocaleString("de-AT")} Treffer; die frühesten liegen zwischen ${formatDisplayDate(history.window?.start)} und ${formatDisplayDate(history.window?.end)}.`,
      ];
      if (history.earliest.length > 0) {
        lines.push(
          "",
          markdownTable(
            ["Datum", "Dokument", "Art"],
            ["---", "---", "---"],
            history.earliest.map((hit) => [
              formatDisplayDate(hit.date),
              markdownLink(hit.title, hit.url),
              markdownCell(hit.categories.join(", ") || hit.type || "–"),
            ]),
          ),
        );
      }
      if (history.decades.length > 0) {
        lines.push(
          "",
          "#### Treffer je Jahrzehnt",
          "",
          markdownTable(
            ["Jahrzehnt", "Treffer"],
            ["---", "---:"],
            history.decades.map((decade) => [
              decade.decade,
              decade.count.toLocaleString("de-AT"),
            ]),
          ),
        );
      }
      return textResult({
        source: websiteSearchUrl(term),
        total: history.total,
        earliestWindow: history.window,
        earliest: history.earliest.map((hit) => ({
          date: hit.date,
          title: hit.title,
          url: hit.url,
          categories: hit.categories,
          snippet: hit.snippet,
        })),
        decades: history.decades,
        note:
          "The website search finds word forms (stemming) and text in scanned documents, which can contain " +
          "recognition errors. A document date is the date in the search index. Check the earliest hits in the " +
          "linked documents; an early hit does not prove who first used the term.",
        displayMarkdown: lines.join("\n"),
      });
    },
  );
}
