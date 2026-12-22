import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { addDays, viennaDate } from "../api/cache.js";
import {
  getColumnValueByFieldName,
  searchFilter,
  toOfficialUrl,
} from "../api/parliament-api.js";
import {
  findConsultations,
  getConsultations,
} from "../domain/consultations.js";
import type { ParliamentEvent } from "../domain/events.js";
import { getEvents } from "../domain/events.js";
import { legislativePeriodsBetween } from "../domain/sessions.js";
import { searchWebsite } from "../domain/site-search.js";
import {
  MAX_PROTOCOL_RESPONSE_BYTES,
  REVIEW_LOOKBACK_DAYS,
} from "../shared/constants.js";
import {
  apiDateRange,
  officialDate,
  validateDateRange,
} from "../shared/dates.js";
import { formatDisplayDate, markdownLink } from "../shared/markdown.js";
import { optionalPart, stringValue, textResult } from "../shared/values.js";

const WEEKDAYS = ["So", "Mo", "Di", "Mi", "Do", "Fr", "Sa"];
const MAX_OVERVIEW_DAYS = 31;

function dayHeading(date: string): string {
  const weekday = WEEKDAYS[new Date(`${date}T12:00:00Z`).getUTCDay()] ?? "";
  return `#### ${weekday}, ${formatDisplayDate(date)}`;
}

function eventLine(event: ParliamentEvent): string {
  const parts = [
    event.time === undefined ? undefined : `${event.time}:`,
    markdownLink(event.title, event.url),
    event.place === undefined ? undefined : `(${event.place})`,
    event.agendaUrl === undefined
      ? undefined
      : `– ${markdownLink("Tagesordnung", event.agendaUrl)}`,
    event.livestreamUrl === undefined
      ? undefined
      : `– ${markdownLink("Livestream", event.livestreamUrl)}`,
  ];
  return `- ${parts.filter(Boolean).join(" ")}`;
}

export function registerOverviewTool(server: McpServer): void {
  server.registerTool(
    "get_parliament_overview",
    {
      title: "Get an overview of a week in Parliament",
      description:
        "Use for what happens in Parliament in a period of up to 31 days (default: today and the next 6 " +
        "days): plenary sessions, committee meetings with agenda links, enquêtes and events, review periods " +
        "that end, new government bills and ministerial drafts, and press releases (Parlamentskorrespondenz). " +
        "Show displayMarkdown in the chat answer.",
      inputSchema: {
        start_date: z.string().optional().describe("First day (YYYY-MM-DD)."),
        end_date: z.string().optional().describe("Last day (YYYY-MM-DD)."),
        include_visitor_offers: z
          .boolean()
          .default(false)
          .describe("Also list guided tours and visits to sittings."),
        max_press_releases: z.number().int().min(0).max(50).default(10),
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
      include_visitor_offers,
      max_press_releases,
    }) => {
      const start = start_date ?? viennaDate();
      const end = end_date ?? addDays(start, 6);
      validateDateRange(start, end, MAX_OVERVIEW_DAYS);
      // Review periods that end in the range began some weeks before it.
      const legislativePeriod = legislativePeriodsBetween(
        addDays(start, -REVIEW_LOOKBACK_DAYS),
        end,
      );

      const warnings: string[] = [];
      const noHits = { total: 0, hits: [] };
      const [events, ending, drafts, bills, press, weekly] = await Promise.all([
        getEvents(start, end, include_visitor_offers),
        optionalPart(
          findConsultations({
            legislativePeriod,
            status: "all",
            terms: [],
            deadlineFrom: start,
            deadlineTo: end,
            maxResults: 50,
            truncateLookups: true,
          }),
          { matched: 0, items: [] },
          "Review periods",
          warnings,
        ),
        optionalPart(
          getConsultations(legislativePeriod, "all"),
          [],
          "Ministerial drafts",
          warnings,
        ),
        optionalPart(
          searchFilter(
            101,
            { DOKTYP: ["RV"], DATUM_VON: apiDateRange(start, end) },
            MAX_PROTOCOL_RESPONSE_BYTES,
          ),
          { count: 0, header: [], rows: [] },
          "Government bills",
          warnings,
        ),
        max_press_releases === 0
          ? Promise.resolve(noHits)
          : optionalPart(
              searchWebsite(
                {
                  query: "*",
                  categories: ["press_releases"],
                  startDate: start,
                  endDate: end,
                },
                1,
                max_press_releases,
              ),
              noHits,
              "Press releases",
              warnings,
            ),
        optionalPart(
          searchWebsite(
            {
              query: "Parlamentswoche",
              categories: ["press_releases"],
              titleOnly: true,
              startDate: addDays(start, -7),
              endDate: end,
            },
            1,
            3,
          ),
          noHits,
          "Weekly preview",
          warnings,
        ),
      ]);

      const newDrafts = drafts.filter(
        (draft) =>
          draft.received !== undefined &&
          draft.received >= start &&
          draft.received <= end,
      );
      const newBills = bills.rows.flatMap((row) => {
        const title = stringValue(
          getColumnValueByFieldName(bills, row, "PFAD"),
        );
        return title === undefined
          ? []
          : [
              {
                date: officialDate(
                  getColumnValueByFieldName(bills, row, "DATUM"),
                ),
                record: stringValue(
                  getColumnValueByFieldName(bills, row, "ZITATION"),
                ),
                title,
                url: toOfficialUrl(
                  getColumnValueByFieldName(bills, row, "HIS_URL"),
                ),
              },
            ];
      });
      const isPlenary = (event: ParliamentEvent) =>
        event.type === "Plenarsitzung";
      const isCommittee = (event: ParliamentEvent) =>
        /ausschuss/iu.test(event.type);

      const lines: string[] = [
        `### Parlament ${formatDisplayDate(start)} – ${formatDisplayDate(end)}`,
      ];
      const preview = weekly.hits.find((hit) =>
        /Parlamentswoche/u.test(hit.title),
      );
      if (preview !== undefined) {
        lines.push("", `Vorschau: ${markdownLink(preview.title, preview.url)}`);
      }
      const days = [...new Set(events.map((event) => event.date ?? ""))]
        .filter(Boolean)
        .sort();
      for (const day of days) {
        lines.push("", dayHeading(day));
        for (const event of events.filter((entry) => entry.date === day)) {
          lines.push(eventLine(event));
        }
      }
      if (days.length === 0) lines.push("", "Keine Sitzungen oder Termine.");
      if (ending.items.length > 0) {
        lines.push("", "#### Ende der Begutachtungsfrist");
        for (const { consultation, reviewDeadline } of ending.items) {
          lines.push(
            `- ${formatDisplayDate(reviewDeadline)}: ${markdownLink(
              `${consultation.title} (${consultation.number})`,
              consultation.path === undefined
                ? undefined
                : toOfficialUrl(consultation.path),
            )} – ${consultation.statements ?? 0} Stellungnahmen`,
          );
        }
      }
      if (newBills.length > 0) {
        lines.push("", "#### Neue Regierungsvorlagen");
        for (const bill of newBills) {
          lines.push(
            `- ${formatDisplayDate(bill.date)}: ${markdownLink(
              `${bill.title} (${bill.record ?? ""})`,
              bill.url,
            )}`,
          );
        }
      }
      if (newDrafts.length > 0) {
        lines.push("", "#### Neue Ministerialentwürfe in Begutachtung");
        for (const draft of newDrafts) {
          lines.push(
            `- ${formatDisplayDate(draft.received)}: ${markdownLink(
              `${draft.title} (${draft.number})`,
              draft.path === undefined ? undefined : toOfficialUrl(draft.path),
            )}`,
          );
        }
      }
      if (press.hits.length > 0) {
        lines.push("", `#### Parlamentskorrespondenz (${press.total})`);
        for (const hit of press.hits) {
          lines.push(
            `- ${formatDisplayDate(hit.date)}: ${markdownLink(hit.title, hit.url)}`,
          );
        }
      }

      return textResult({
        source: "https://www.parlament.gv.at/aktuelles/termine/",
        period: { start, end },
        plenarySessions: events.filter(isPlenary).length,
        committeeMeetings: events.filter(isCommittee).length,
        otherEvents: events.filter(
          (event) => !isPlenary(event) && !isCommittee(event),
        ).length,
        reviewPeriodsEnding: ending.items.length,
        newGovernmentBills: newBills.length,
        newMinisterialDrafts: newDrafts.length,
        pressReleases: press.total,
        ...(warnings.length === 0 ? {} : { warnings }),
        displayMarkdown: lines.join("\n"),
      });
    },
  );
}
