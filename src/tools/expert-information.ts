import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { ExpertSource } from "../domain/expert-information.js";
import {
  getAuditReports,
  getExpertPublications,
} from "../domain/expert-information.js";
import { getLawRecord } from "../domain/law-status.js";
import { currentLegislativePeriod } from "../domain/sessions.js";
import { validateDateRange } from "../shared/dates.js";
import {
  formatDisplayDate,
  markdownCell,
  markdownLink,
  markdownTable,
} from "../shared/markdown.js";
import {
  countBy,
  mapWithConcurrency,
  normalizeSearchText,
  textResult,
} from "../shared/values.js";

const SOURCE_LABELS: Record<ExpertSource, string> = {
  budget_office: "Budgetdienst",
  research_service: "Wissenschaftlicher Dienst",
  library_and_archive: "Bibliothek und Archiv",
  legal_monitoring: "Rechtsmonitoring",
};
const ALL_SOURCES: ExpertSource[] = [
  "budget_office",
  "research_service",
  "library_and_archive",
  "legal_monitoring",
];

function terms(value: string | undefined): string[] {
  return value === undefined
    ? []
    : normalizeSearchText(value).split(/\s+/u).filter(Boolean);
}

export function registerExpertInformationTool(server: McpServer): void {
  server.registerTool(
    "search_parliament_expert_information",
    {
      title: "Search expert information of the Parliament",
      description:
        "List the publications of the Parliament's Budget Office (Budgetdienst: analyses of budgets, laws, and " +
        "requests), the Research Service (case-law analyses, dossiers, future topics, legal opinions), the legal " +
        "monitoring (Rechtsmonitoring) of drafts and bills, and the library and archive; or the reports of the Court of " +
        "Audit (Rechnungshof) with their status in Parliament. Filter by words, category, topic, and date. Show " +
        "displayMarkdown directly in the chat answer.",
      inputSchema: {
        source: z
          .enum([
            "all",
            "budget_office",
            "research_service",
            "library_and_archive",
            "legal_monitoring",
            "audit_court",
          ])
          .default("all"),
        query: z
          .string()
          .min(2)
          .max(120)
          .optional()
          .describe("Words in the title."),
        category: z
          .string()
          .min(2)
          .max(80)
          .optional()
          .describe("Words in the category, for example Analysen zu Gesetzen."),
        topic: z
          .string()
          .min(2)
          .max(80)
          .optional()
          .describe("Words in a topic, for example Gesundheit."),
        start_date: z.string().optional().describe("YYYY-MM-DD."),
        end_date: z.string().optional().describe("YYYY-MM-DD."),
        legislative_period: z
          .string()
          .regex(/^(?:[IVXLCDM]+|all)$/u)
          .optional()
          .describe(
            "For Court of Audit reports; default is the current period, or all periods when dates are given.",
          ),
        max_results: z.number().int().min(1).max(50).default(15),
      },
      annotations: {
        readOnlyHint: true,
        openWorldHint: true,
        destructiveHint: false,
      },
    },
    async ({
      source,
      query,
      category,
      topic,
      start_date,
      end_date,
      legislative_period,
      max_results,
    }) => {
      if (start_date !== undefined || end_date !== undefined) {
        validateDateRange(
          start_date ?? end_date ?? "",
          end_date ?? start_date ?? "",
          36_600,
        );
      }
      const queryTerms = terms(query);
      if (source === "audit_court") {
        // With dates, the date filter selects the reports of any period.
        const period =
          legislative_period === "all" ||
          (legislative_period === undefined &&
            (start_date !== undefined || end_date !== undefined))
            ? undefined
            : (legislative_period ?? currentLegislativePeriod());
        const reports = (
          await getAuditReports(period, start_date, end_date)
        ).filter((report) =>
          queryTerms.every((term) =>
            normalizeSearchText(
              `${report.title} ${report.series ?? ""} ${report.citation ?? ""}`,
            ).includes(term),
          ),
        );
        const shown = await mapWithConcurrency(
          reports.slice(0, max_results),
          4,
          async (report) => ({
            ...report,
            status:
              report.path === undefined
                ? undefined
                : (await getLawRecord(report.path).catch(() => undefined))
                    ?.status,
          }),
          "Report records",
        );
        return textResult({
          source: "https://www.parlament.gv.at/recherchieren/gegenstaende/",
          legislativePeriod: period ?? "all",
          total: reports.length,
          returned: shown.length,
          items: shown.map((report) => ({
            date: report.date,
            citation: report.citation,
            title: report.title,
            series: report.series,
            url: report.url,
          })),
          displayMarkdown:
            shown.length === 0
              ? "Keine Berichte des Rechnungshofes gefunden."
              : markdownTable(
                  ["Eingelangt", "Bericht", "Titel", "Stand im Parlament"],
                  ["---", "---", "---", "---"],
                  shown.map((report) => [
                    formatDisplayDate(report.date),
                    markdownLink(report.citation ?? "Bericht", report.url),
                    markdownCell(
                      [report.title, report.series && `(${report.series})`]
                        .filter(Boolean)
                        .join(" "),
                    ),
                    markdownCell(report.status ?? "–"),
                  ]),
                ),
        });
      }

      const sources = source === "all" ? ALL_SOURCES : [source];
      const categoryTerms = terms(category);
      const topicTerms = terms(topic);
      const publications = (
        await getExpertPublications(sources, start_date, end_date)
      ).filter(
        (publication) =>
          queryTerms.every((term) =>
            normalizeSearchText(publication.title).includes(term),
          ) &&
          categoryTerms.every((term) =>
            normalizeSearchText(publication.category ?? "").includes(term),
          ) &&
          (topicTerms.length === 0 ||
            publication.topics.some((entry) =>
              topicTerms.every((term) =>
                normalizeSearchText(entry).includes(term),
              ),
            )),
      );
      const shown = publications.slice(0, max_results);
      return textResult({
        source: "https://www.parlament.gv.at/fachinfos",
        total: publications.length,
        returned: shown.length,
        bySource: Object.fromEntries(
          countBy(publications, (entry) => SOURCE_LABELS[entry.source]).map(
            (entry) => [entry.key, entry.count],
          ),
        ),
        byCategory: Object.fromEntries(
          countBy(publications, (entry) => entry.category)
            .slice(0, 15)
            .map((entry) => [entry.key, entry.count]),
        ),
        displayMarkdown:
          shown.length === 0
            ? "Keine Publikationen gefunden."
            : markdownTable(
                ["Datum", "Quelle", "Kategorie", "Titel"],
                ["---", "---", "---", "---"],
                shown.map((publication) => [
                  formatDisplayDate(publication.date),
                  SOURCE_LABELS[publication.source],
                  markdownCell(publication.category ?? "–"),
                  markdownLink(publication.title, publication.url),
                ]),
              ),
      });
    },
  );
}
