import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { SiteSearchCategory } from "../domain/site-search.js";
import {
  resolveDocumentTypes,
  SITE_SEARCH_CATEGORIES,
  SITE_SEARCH_TOPICS,
  searchWebsite,
  websiteSearchUrl,
} from "../domain/site-search.js";
import { END_DATE_TEXT, START_DATE_TEXT } from "../shared/constants.js";
import { validateDateRange } from "../shared/dates.js";
import { textResult } from "../shared/values.js";

const MAX_SEARCH_RANGE_DAYS = 36_600;

export function registerWebsiteSearchTool(server: McpServer): void {
  server.registerTool(
    "search_parliament_website",
    {
      title: "Search the Parliament website",
      description:
        "Full-text search of parlament.gv.at, like the search box on the website: records, consultations and statements, " +
        "plenary transcripts, press releases, news, and expert information. Use it first to find a record or page by words, " +
        "for example a draft law and its number; then use the specific tools for details. Matching includes word forms; " +
        "use match=phrase for an exact phrase. document_type takes codes such as AB (answer to an inquiry), AUB (committee " +
        "report), BRH (Rechnungshof report), KOMMUSA (investigative committee communiqué), or MEG (ministerial draft). " +
        "This website interface is not part of the documented Open Data offer.",
      inputSchema: {
        query: z.string().min(1).max(200).describe("Search words."),
        category: z
          .enum(
            Object.keys(SITE_SEARCH_CATEGORIES) as [
              SiteSearchCategory,
              ...SiteSearchCategory[],
            ],
          )
          .optional()
          .describe(
            "Website category. participation contains consultations and statements.",
          ),
        document_type: z
          .array(z.string().min(1).max(60))
          .max(5)
          .optional()
          .describe("Document type codes or German type names."),
        topic: z.enum(SITE_SEARCH_TOPICS).optional(),
        start_date: z.string().optional().describe(START_DATE_TEXT),
        end_date: z.string().optional().describe(END_DATE_TEXT),
        chamber: z.enum(["national_council", "federal_council"]).optional(),
        legislative_period: z
          .string()
          .regex(/^(?:[IVXLCDM]+|BR)$/u)
          .optional()
          .describe("For example XXVIII."),
        match: z.enum(["all", "any", "phrase"]).default("all"),
        title_only: z.boolean().default(false).describe("Search only titles."),
        max_results: z.number().int().min(1).max(50).default(10),
        page: z.number().int().min(1).max(100).default(1),
      },
      annotations: {
        readOnlyHint: true,
        openWorldHint: true,
        destructiveHint: false,
      },
    },
    async ({
      query,
      category,
      document_type,
      topic,
      start_date,
      end_date,
      chamber,
      legislative_period,
      match,
      title_only,
      max_results,
      page,
    }) => {
      if (start_date !== undefined || end_date !== undefined) {
        validateDateRange(
          start_date ?? end_date ?? "",
          end_date ?? start_date ?? "",
          MAX_SEARCH_RANGE_DAYS,
        );
      }
      const documentTypes =
        document_type === undefined
          ? undefined
          : resolveDocumentTypes(document_type);
      if (documentTypes !== undefined && "error" in documentTypes) {
        throw new Error(documentTypes.error);
      }
      const result = await searchWebsite(
        {
          query,
          ...(category === undefined ? {} : { categories: [category] }),
          ...(documentTypes === undefined
            ? {}
            : { documentTypes: documentTypes.codes }),
          ...(topic === undefined ? {} : { topics: [topic] }),
          ...(start_date === undefined ? {} : { startDate: start_date }),
          ...(end_date === undefined ? {} : { endDate: end_date }),
          ...(chamber === undefined ? {} : { chamber }),
          ...(legislative_period === undefined
            ? {}
            : { legislativePeriod: legislative_period }),
          match,
          titleOnly: title_only,
        },
        page,
        max_results,
      );
      return textResult({
        source: websiteSearchUrl(query),
        searchInterface:
          "parlament.gv.at website search; not part of the documented Open Data offer.",
        query,
        ...(documentTypes === undefined
          ? {}
          : { documentTypes: documentTypes.codes }),
        totalHits: result.total,
        page,
        returned: result.hits.length,
        results: result.hits.map((hit) => ({
          title: hit.title,
          date: hit.date,
          category: hit.categories.join(", ") || undefined,
          type: hit.type,
          url: hit.url,
          snippet: hit.snippet,
        })),
      });
    },
  );
}
