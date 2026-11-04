import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { getJsonRecord } from "../api/parliament-api.js";
import type { SpecialDebate, SpecialDebateKind } from "../domain/debate.js";
import { extractSpecialDebates, normalizeClub } from "../domain/debate.js";
import { getSessionTargets } from "../domain/sessions.js";
import {
  END_DATE_TEXT,
  SESSION_DETAIL_CONCURRENCY,
  START_DATE_TEXT,
} from "../shared/constants.js";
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

const KIND_LABELS: Record<SpecialDebateKind, string> = {
  current_hour: "Aktuelle Stunde",
  europe_hour: "Aktuelle Europastunde",
  question_time: "Fragestunde",
  urgent_inquiry: "Dringliche Anfrage",
  urgent_motion: "Dringlicher Antrag",
  short_debate: "Kurze Debatte",
  statement: "Erklärung",
  other: "Sonstiges",
};
const MAX_ROWS = 60;

interface DatedSpecialDebate extends SpecialDebate {
  date: string;
  session: string;
  sessionUrl: string;
}

function topicText(item: SpecialDebate): string {
  if (item.topic !== undefined) return item.topic;
  const sentence = (item.description ?? "").split(/(?<=\.)\s/u)[0] ?? "";
  return sentence.length > 160 ? `${sentence.slice(0, 159)}…` : sentence;
}

export function registerSpecialDebatesTool(server: McpServer): void {
  server.registerTool(
    "search_parliament_special_debates",
    {
      title: "Search special debates",
      description:
        "List the special debates of National Council or Federal Council sittings in a period: current hours (Aktuelle " +
        "Stunde) and EU hours with their topic and requesting club, question times with the minister, urgent inquiries " +
        "and motions (Dringliche), short debates, and statements. Filter by kind, club, or words. Show displayMarkdown " +
        "directly in the chat answer.",
      inputSchema: {
        start_date: z.string().describe(START_DATE_TEXT),
        end_date: z.string().describe(END_DATE_TEXT),
        chamber: z
          .enum(["national_council", "federal_council"])
          .default("national_council"),
        kinds: z
          .array(
            z.enum([
              "current_hour",
              "europe_hour",
              "question_time",
              "urgent_inquiry",
              "urgent_motion",
              "short_debate",
              "statement",
              "other",
            ]),
          )
          .optional(),
        club: z
          .string()
          .min(2)
          .max(40)
          .optional()
          .describe("Requesting club, for example FPÖ."),
        query: z
          .string()
          .min(2)
          .max(120)
          .optional()
          .describe("Words in the topic or description."),
      },
      annotations: {
        readOnlyHint: true,
        openWorldHint: true,
        destructiveHint: false,
      },
    },
    async ({ start_date, end_date, chamber, kinds, club, query }) => {
      validateDateRange(start_date, end_date);
      const targets = await getSessionTargets(start_date, end_date, chamber);
      const perSession = await mapWithConcurrency(
        targets,
        SESSION_DETAIL_CONCURRENCY,
        async (target): Promise<DatedSpecialDebate[]> =>
          extractSpecialDebates(
            await getJsonRecord(target.path, { referenceDate: target.date }),
          ).map((item) => ({
            ...item,
            date: target.date,
            session: target.citation,
            sessionUrl: target.url,
          })),
        "Session records",
      );
      const wantedClub =
        club === undefined ? undefined : normalizeClub(club.trim());
      const terms =
        query === undefined
          ? []
          : normalizeSearchText(query).split(/\s+/u).filter(Boolean);
      const items = perSession
        .flat()
        .filter(
          (item) =>
            (kinds === undefined || kinds.includes(item.kind)) &&
            (wantedClub === undefined ||
              normalizeSearchText(item.club ?? "") ===
                normalizeSearchText(wantedClub)) &&
            terms.every((term) =>
              normalizeSearchText(
                `${item.title} ${item.topic ?? ""} ${item.description ?? ""}`,
              ).includes(term),
            ),
        )
        .sort((left, right) => left.date.localeCompare(right.date));

      const rows = items
        .slice(0, MAX_ROWS)
        .map((item) => [
          formatDisplayDate(item.date),
          markdownLink(item.session, item.sessionUrl),
          markdownCell(KIND_LABELS[item.kind]),
          markdownCell(topicText(item) || item.title),
          markdownCell(item.club ?? "–"),
        ]);
      const displayMarkdown = [
        `${items.length} besondere Debatten in ${targets.length} Sitzungen.`,
        "",
        rows.length === 0
          ? "Keine Treffer."
          : markdownTable(
              ["Datum", "Sitzung", "Art", "Thema", "Verlangt von"],
              ["---", "---", "---", "---", "---"],
              rows,
            ),
        ...(items.length > MAX_ROWS
          ? ["", `… ${items.length - MAX_ROWS} weitere.`]
          : []),
      ].join("\n");

      return textResult({
        source: "https://www.parlament.gv.at/recherchieren/plenarsitzungen/",
        period: { start: start_date, end: end_date },
        sessionsChecked: targets.length,
        total: items.length,
        byKind: Object.fromEntries(
          countBy(items, (item) => KIND_LABELS[item.kind]).map((entry) => [
            entry.key,
            entry.count,
          ]),
        ),
        byClub: Object.fromEntries(
          countBy(
            items.filter((item) => item.club !== undefined),
            (item) => item.club,
          ).map((entry) => [entry.key, entry.count]),
        ),
        note: "The requesting club comes from the description of the Parliament; it can be missing.",
        displayMarkdown,
      });
    },
  );
}
