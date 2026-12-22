import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { toOfficialUrl } from "../api/parliament-api.js";
import type {
  ParticipationItem,
  ParticipationRecord,
  PopularInitiativeResult,
} from "../domain/participation.js";
import {
  getParticipation,
  getParticipationRecord,
  getPopularInitiativeResult,
  getPopularInitiatives,
} from "../domain/participation.js";
import { currentLegislativePeriod } from "../domain/sessions.js";
import {
  formatDisplayDate,
  markdownCell,
  markdownLink,
  markdownTable,
} from "../shared/markdown.js";
import {
  mapWithConcurrency,
  normalizeSearchText,
  optionalPart,
  textResult,
} from "../shared/values.js";

const MAX_POPULAR_INITIATIVE_LOOKUPS = 100;
const DETAIL_CONCURRENCY = 6;

interface DetailedItem extends ParticipationItem {
  record: ParticipationRecord | undefined;
  result: PopularInitiativeResult | undefined;
}

function terms(value: string | undefined): string[] {
  return value === undefined
    ? []
    : normalizeSearchText(value).split(/\s+/u).filter(Boolean);
}

function numberText(value: number | undefined): string {
  return value === undefined ? "–" : value.toLocaleString("de-AT");
}

async function withDetails(
  item: ParticipationItem,
  warnings: string[],
): Promise<DetailedItem> {
  if (item.path === undefined) {
    return { ...item, record: undefined, result: undefined };
  }
  const record = await optionalPart(
    getParticipationRecord(item.path),
    undefined,
    `Record ${item.number}`,
    warnings,
  );
  if (record === undefined) return { ...item, record, result: undefined };
  const result =
    item.kind === "popular_initiative" && record.documentPath !== undefined
      ? await optionalPart(
          getPopularInitiativeResult(record.documentPath),
          undefined,
          `Result of ${item.number}`,
          warnings,
        )
      : undefined;
  return { ...item, record, result };
}

function supportsOf(item: DetailedItem): number | undefined {
  return item.kind === "popular_initiative"
    ? item.result?.entries
    : item.supports;
}

export function registerParticipationTool(server: McpServer): void {
  server.registerTool(
    "search_parliament_participation",
    {
      title: "Search citizens' initiatives, petitions, and popular initiatives",
      description:
        "List parliamentary citizens' initiatives (Bürgerinitiativen) and petitions with their online supports, " +
        "statements, participations in the last 30 days, sponsor, and treatment status; or popular initiatives " +
        "(Volksbegehren) with the valid entries and turnout that the Federal Electoral Board found. Sort by supports, " +
        "date, or trend. Show displayMarkdown directly in the chat answer.",
      inputSchema: {
        kind: z
          .enum([
            "initiatives_and_petitions",
            "citizens_initiatives",
            "petitions",
            "popular_initiatives",
          ])
          .default("initiatives_and_petitions"),
        query: z
          .string()
          .min(2)
          .max(120)
          .optional()
          .describe("Words in the title."),
        topic: z
          .string()
          .min(2)
          .max(80)
          .optional()
          .describe("Words in a topic, for example Gesundheit."),
        open_only: z
          .boolean()
          .default(false)
          .describe("Only initiatives and petitions that take supports."),
        sort: z.enum(["supports", "recent", "trend"]).default("supports"),
        legislative_period: z
          .string()
          .regex(/^(?:[IVXLCDM]+|all)$/u)
          .optional()
          .describe("Roman numeral or all; default is the current period."),
        max_results: z.number().int().min(1).max(30).default(10),
      },
      annotations: {
        readOnlyHint: true,
        openWorldHint: true,
        destructiveHint: false,
      },
    },
    async ({
      kind,
      query,
      topic,
      open_only,
      sort,
      legislative_period,
      max_results,
    }) => {
      const period =
        legislative_period === "all"
          ? undefined
          : (legislative_period ?? currentLegislativePeriod());
      const popular = kind === "popular_initiatives";
      const types: Array<"BI" | "PET"> =
        kind === "citizens_initiatives"
          ? ["BI"]
          : kind === "petitions"
            ? ["PET"]
            : ["BI", "PET"];
      const items = popular
        ? await getPopularInitiatives(period)
        : await getParticipation(types, period);

      const queryTerms = terms(query);
      const topicTerms = terms(topic);
      const matching = items.filter(
        (item) =>
          queryTerms.every((term) =>
            normalizeSearchText(`${item.title} ${item.number}`).includes(term),
          ) &&
          (topicTerms.length === 0 ||
            item.topics.some((entry) =>
              topicTerms.every((term) =>
                normalizeSearchText(entry).includes(term),
              ),
            )) &&
          (!open_only || popular || item.open === true),
      );
      const byDate = (left: ParticipationItem, right: ParticipationItem) =>
        (right.date ?? "").localeCompare(left.date ?? "");
      matching.sort(byDate);

      // Popular initiatives need their documents before a sort by entries.
      if (popular && sort === "supports") {
        if (matching.length > MAX_POPULAR_INITIATIVE_LOOKUPS) {
          throw new Error(
            "Too many popular initiatives match. Add title words or a legislative period.",
          );
        }
      }
      const detailCandidates =
        popular && sort === "supports"
          ? matching
          : [...matching]
              .sort((left, right) =>
                sort === "supports"
                  ? (right.supports ?? -1) - (left.supports ?? -1) ||
                    byDate(left, right)
                  : sort === "trend"
                    ? (right.trend ?? -1) - (left.trend ?? -1) ||
                      byDate(left, right)
                    : byDate(left, right),
              )
              .slice(0, max_results);
      const warnings: string[] = [];
      const detailed = await mapWithConcurrency(
        detailCandidates,
        DETAIL_CONCURRENCY,
        (item) => withDetails(item, warnings),
        "Initiative records",
      );
      const shown = detailed
        .sort((left, right) =>
          sort === "supports"
            ? (supportsOf(right) ?? -1) - (supportsOf(left) ?? -1) ||
              byDate(left, right)
            : sort === "trend"
              ? (right.trend ?? -1) - (left.trend ?? -1) || byDate(left, right)
              : byDate(left, right),
        )
        .slice(0, max_results);

      const rows = shown.map((item) => [
        markdownLink(item.number, toOfficialUrl(item.path)),
        markdownCell(item.title),
        formatDisplayDate(item.date),
        ...(popular
          ? [
              numberText(item.result?.entries),
              item.result === undefined
                ? "–"
                : `${item.result.percent.toLocaleString("de-AT")} %`,
            ]
          : [numberText(item.supports), numberText(item.trend)]),
        markdownCell(item.record?.status ?? item.record?.lastStep?.text ?? "–"),
      ]);
      const header = popular
        ? [
            "Nr.",
            "Volksbegehren",
            "Eingelangt",
            "Eintragungen",
            "Beteiligung",
            "Stand",
          ]
        : ["Nr.", "Titel", "Eingelangt", "Unterstützungen", "30 Tage", "Stand"];

      return textResult({
        source:
          "https://www.parlament.gv.at/recherchieren/open-data/index.html",
        legislativePeriod: period ?? "all",
        matched: matching.length,
        returned: shown.length,
        ...(popular
          ? {}
          : {
              summary: {
                citizensInitiatives: matching.filter(
                  (item) => item.kind === "citizens_initiative",
                ).length,
                petitions: matching.filter((item) => item.kind === "petition")
                  .length,
                openForSupport: matching.filter((item) => item.open === true)
                  .length,
                supports: matching.reduce(
                  (sum, item) => sum + (item.supports ?? 0),
                  0,
                ),
              },
            }),
        ...(warnings.length === 0
          ? {}
          : { warnings: warnings.slice(0, 5), failedReads: warnings.length }),
        items: shown.map((item) => ({
          number: item.number,
          title: item.title,
          date: item.date,
          url: toOfficialUrl(item.path),
          ...(popular
            ? {
                entries: item.result?.entries,
                eligibleVoters: item.result?.eligibleVoters,
                percent: item.result?.percent,
              }
            : {
                supports: item.supports,
                statements: item.statements,
                trend: item.trend,
                open: item.open,
                sponsor: item.record?.sponsor,
              }),
          status: item.record?.status,
          lastStep: item.record?.lastStep,
        })),
        note: popular
          ? "Entries are the valid entries including declarations of support, from the result of the Federal Electoral Board in the official text. Records before about 2003 have only a PDF text, so their entries are missing."
          : "Supports are online supports on the Parliament website. The trend counts participations in the last 30 days.",
        displayMarkdown:
          rows.length === 0
            ? "Keine Treffer."
            : markdownTable(
                header,
                header.map(() => "---"),
                rows,
              ),
      });
    },
  );
}
