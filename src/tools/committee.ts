import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { viennaDate } from "../api/cache.js";
import type { CommitteeMeeting } from "../domain/committee-page.js";
import {
  getCommitteePage,
  getCommittees,
  getReportDecisions,
  matchCommittees,
} from "../domain/committee-page.js";
import { SESSION_DETAIL_CONCURRENCY } from "../shared/constants.js";
import {
  currentLegislativePeriod,
  legislativePeriodsBetween,
} from "../domain/sessions.js";
import { validateDateRange } from "../shared/dates.js";
import {
  formatDisplayDate,
  markdownCell,
  markdownLink,
  markdownTable,
} from "../shared/markdown.js";
import {
  mapWithConcurrency,
  optionalPart,
  textResult,
} from "../shared/values.js";

function meetingMarkdown(meeting: CommitteeMeeting): string {
  const heading = `#### ${meeting.number === undefined ? "Sitzung" : `${meeting.number}. Sitzung`} am ${formatDisplayDate(meeting.date)}`;
  const agenda =
    meeting.agendaUrl === undefined
      ? ""
      : `\n\n${markdownLink("Tagesordnung", meeting.agendaUrl)}`;
  if (meeting.decisions.length === 0) {
    return `${heading}${agenda}\n\nKeine Beschlüsse veröffentlicht.`;
  }
  return `${heading}${agenda}\n\n${markdownTable(
    ["TOP", "Gegenstand", "Entscheidung", "Dafür", "Dagegen"],
    ["---", "---", "---", "---", "---"],
    meeting.decisions.map((decision) => [
      markdownCell(decision.agendaItem ?? "–"),
      markdownLink(
        [decision.title, decision.record && `(${decision.record})`]
          .filter(Boolean)
          .join(" "),
        decision.recordUrl,
      ),
      markdownCell(decision.decision),
      decision.inFavor.length > 0
        ? markdownCell(decision.inFavor.join(", "))
        : decision.unanimous
          ? "einstimmig"
          : "–",
      markdownCell(decision.against.join(", ") || "–"),
    ]),
  )}`;
}

export function registerCommitteeTool(server: McpServer): void {
  server.registerTool(
    "get_parliament_committee",
    {
      title: "Get a committee and its meetings",
      description:
        "Use for a National Council or Federal Council committee by name or code (for example Budgetausschuss " +
        "or A-LF): officers, planned meetings, the decisions of recent meetings or of the meeting on a date " +
        "with the parties in favor and against, press releases (Parlamentskorrespondenz) about the committee, " +
        "and pending items. Committee meetings are not public; the press releases report what happened. Show " +
        "displayMarkdown in the chat answer.",
      inputSchema: {
        committee: z
          .string()
          .min(2)
          .max(120)
          .describe("Committee name words or code."),
        chamber: z
          .enum(["national_council", "federal_council"])
          .default("national_council"),
        date: z.string().optional().describe("Meeting date (YYYY-MM-DD)."),
        legislative_period: z
          .string()
          .regex(/^[IVXLCDM]+$/u)
          .optional(),
        max_meetings: z.number().int().min(1).max(10).default(2),
      },
      annotations: {
        readOnlyHint: true,
        openWorldHint: true,
        destructiveHint: false,
      },
    },
    async ({ committee, chamber, date, legislative_period, max_meetings }) => {
      if (date !== undefined) validateDateRange(date, date);
      const today = viennaDate();
      const committees = await getCommittees(
        chamber,
        legislative_period ??
          (date === undefined
            ? undefined
            : legislativePeriodsBetween(date, date)[0]) ??
          currentLegislativePeriod(),
      );
      const [match, ...others] = matchCommittees(committees, committee);
      if (match === undefined) {
        throw new Error(
          `No committee matches "${committee}". Committees: ${committees
            .map((entry) => entry.name)
            .slice(0, 50)
            .join("; ")}.`,
        );
      }
      const page = await getCommitteePage(match.path, today);
      const warnings: string[] = [];
      const knownDates = new Set(
        [
          ...page.pastMeetings.map((meeting) => meeting.date),
          ...page.plannedMeetings.map((meeting) => meeting.date),
          ...page.meetings.map((meeting) => meeting.date ?? ""),
          ...page.reports.map((report) => report.date ?? ""),
        ].filter(Boolean),
      );
      const meetingDates =
        date !== undefined
          ? knownDates.has(date)
            ? [date]
            : []
          : [
              ...new Set(
                [
                  ...page.pastMeetings.map((meeting) => meeting.date),
                  ...page.meetings.map((meeting) => meeting.date ?? ""),
                ].filter(Boolean),
              ),
            ]
              .sort()
              .reverse()
              .slice(0, max_meetings);
      const meetings: CommitteeMeeting[] = await mapWithConcurrency(
        meetingDates,
        2,
        async (meetingDate) => {
          const settled = page.meetings.find(
            (meeting) => meeting.date === meetingDate,
          );
          const reported = await mapWithConcurrency(
            page.reports.filter((report) => report.date === meetingDate),
            SESSION_DETAIL_CONCURRENCY,
            (report) =>
              optionalPart(
                getReportDecisions(report, meetingDate),
                [],
                `Decisions of ${report.record ?? report.title}`,
                warnings,
              ),
          );
          return {
            number:
              settled?.number ??
              page.pastMeetings.find((meeting) => meeting.date === meetingDate)
                ?.number,
            date: meetingDate,
            agendaUrl: settled?.agendaUrl,
            decisions: [...reported.flat(), ...(settled?.decisions ?? [])],
          };
        },
        "Committee meetings",
      );
      const pressReleases =
        date === undefined
          ? page.pressReleases.slice(0, 5)
          : page.pressReleases.filter((release) => release.date === date);
      const pendingByStatus = new Map<string, number>();
      for (const item of page.pendingItems) {
        pendingByStatus.set(
          item.status,
          (pendingByStatus.get(item.status) ?? 0) + 1,
        );
      }
      const lines = [
        `### ${markdownLink(page.name ?? match.name, page.url)}`,
        ...meetings.map((meeting) => `\n${meetingMarkdown(meeting)}`),
      ];
      if (meetings.length === 0) {
        const recent = page.pastMeetings
          .map((meeting) => meeting.date)
          .sort()
          .reverse()
          .slice(0, 3)
          .map(formatDisplayDate);
        lines.push(
          "",
          date === undefined
            ? "Keine Sitzungen mit veröffentlichten Beschlüssen."
            : `Keine Sitzung am ${formatDisplayDate(date)}.` +
                (recent.length === 0
                  ? ""
                  : ` Letzte Sitzungen: ${recent.join(", ")}.`),
        );
      }
      if (pressReleases.length > 0) {
        lines.push("", "#### Parlamentskorrespondenz");
        for (const release of pressReleases) {
          lines.push(
            `- ${formatDisplayDate(release.date)}: ${markdownLink(release.title, release.url)}`,
          );
        }
      }

      return textResult({
        source: page.url,
        committee: page.name ?? match.name,
        citation: page.citation ?? match.citation,
        otherMatches: others.slice(0, 5).map((entry) => entry.name),
        officers: page.officers,
        plannedMeetings: page.plannedMeetings.slice(0, 5),
        meetingsHeld: page.pastMeetings.length,
        pendingItems: [...pendingByStatus].map(([status, count]) => ({
          status,
          count,
        })),
        pendingExamples: page.pendingItems.slice(0, 10).map((item) => ({
          record: item.record,
          title: item.title,
          party: item.party,
          url: item.url,
        })),
        ...(warnings.length === 0 ? {} : { warnings }),
        displayMarkdown: lines.join("\n"),
      });
    },
  );
}
