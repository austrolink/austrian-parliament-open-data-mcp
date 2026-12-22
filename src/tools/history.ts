import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { addDays, viennaDate } from "../api/cache.js";
import { getJsonRecord } from "../api/parliament-api.js";
import type { MemberChamber } from "../domain/composition.js";
import type { GovernmentRole } from "../domain/government.js";
import { getGovernmentRoles } from "../domain/government.js";
import type { GovernmentSummary, PresidentTerm } from "../domain/history.js";
import {
  extractSittingTimes,
  getLegislativePeriods,
  getPresidentTerms,
  governmentAt,
  summarizeGovernments,
  termsAt,
} from "../domain/history.js";
import {
  currentLegislativePeriod,
  getSessionTargets,
} from "../domain/sessions.js";
import { extractSessionSpeechIdentities } from "../domain/speeches.js";
import { SESSION_DETAIL_CONCURRENCY } from "../shared/constants.js";
import { validateDateRange } from "../shared/dates.js";
import {
  formatDisplayDate,
  markdownCell,
  markdownLink,
  markdownTable,
} from "../shared/markdown.js";
import {
  mapWithConcurrency,
  matchNames,
  normalizeSearchText,
  textResult,
} from "../shared/values.js";

const MAX_RECORD_SITTINGS = 320;
const DAYS_PER_YEAR = 365.25;

function terms(value: string | undefined): string[] {
  return (
    normalizeSearchText(value ?? "")
      .split(/\s+/u)
      .filter(Boolean)
      // "Finanzminister" names the minister of Finanzen.
      .map((term) => /^(.{4,}?)minister(?:in)?$/u.exec(term)?.[1] ?? term)
  );
}

/** "Finanzminister" or "Justizministerin" asks for ministers, not state secretaries. */
function asksForMinister(query: string | undefined): boolean {
  return /\p{L}{4,}minister(?:in)?\b/iu.test(query ?? "");
}

function period(start: string | undefined, end: string | undefined): string {
  if (start === undefined) return "–";
  return end === undefined
    ? `seit ${formatDisplayDate(start)}`
    : `${formatDisplayDate(start)} – ${formatDisplayDate(end)}`;
}

function years(start: string | undefined, end: string | undefined): number {
  if (start === undefined) return 0;
  const days =
    (Date.parse(end ?? viennaDate()) - Date.parse(start)) / 86_400_000;
  return Math.max(0, days / DAYS_PER_YEAR);
}

function hoursText(minutes: number): string {
  return `${Math.floor(minutes / 60)}:${String(minutes % 60).padStart(2, "0")}`;
}

function presidentsResult(
  chamber: MemberChamber,
  terms: PresidentTerm[],
  shown: PresidentTerm[],
  heading: string,
) {
  const federalCouncil = chamber === "federal_council";
  // Total time in the highest office, for questions about records.
  const totals = new Map<string, { name: string; years: number }>();
  for (const term of terms.filter((entry) => entry.rank === 1)) {
    const key = term.personId ?? term.name;
    const entry = totals.get(key) ?? { name: term.name, years: 0 };
    entry.years += years(term.start, term.end);
    totals.set(key, entry);
  }
  const longest = [...totals.values()]
    .sort((left, right) => right.years - left.years)
    .slice(0, 5)
    .map((entry) => ({
      name: entry.name,
      years: Math.round(entry.years * 10) / 10,
    }));
  return {
    source: federalCouncil
      ? "https://www.parlament.gv.at/recherchieren/personen/bundesrat/praesidentinnen-seit-1920"
      : "https://www.parlament.gv.at/recherchieren/personen/nationalrat/praesidentinnen-seit-1920",
    total: shown.length,
    ...(federalCouncil ? {} : { longestInOffice: longest }),
    note: federalCouncil
      ? "The presidency of the Federal Council changes every six months. Until 30 June 1988, the office was called Vorsitzender."
      : undefined,
    displayMarkdown: [
      heading,
      "",
      shown.length === 0
        ? "Keine Treffer."
        : markdownTable(
            [
              "Amt",
              "Name",
              federalCouncil ? "Fraktion" : "Klub",
              ...(federalCouncil ? ["Bundesland"] : []),
              "Amtszeit",
            ],
            ["---", "---", "---", ...(federalCouncil ? ["---"] : []), "---"],
            shown.map((term) => [
              markdownCell(term.office),
              markdownLink(term.name, term.url),
              markdownCell(term.club ?? "–"),
              ...(federalCouncil ? [markdownCell(term.state ?? "–")] : []),
              period(term.start, term.end),
            ]),
          ),
    ].join("\n"),
  };
}

function rolesTable(roles: GovernmentRole[], withGovernment: boolean): string {
  return markdownTable(
    [
      ...(withGovernment ? ["Regierung"] : []),
      "Funktion",
      "Name",
      "Ressort",
      "Partei",
      "Zeitraum",
    ],
    [...(withGovernment ? ["---"] : []), "---", "---", "---", "---", "---"],
    roles.map((role) => [
      ...(withGovernment ? [markdownCell(role.government)] : []),
      markdownCell(role.function),
      markdownLink(role.name, role.url),
      markdownCell(role.ministry ?? "–"),
      markdownCell(
        role.party === undefined || role.party === "X"
          ? "–"
          : role.party === "OP"
            ? "parteilos"
            : role.party,
      ),
      period(role.start, role.end),
    ]),
  );
}

function governmentsTable(governments: GovernmentSummary[]): string {
  return markdownTable(
    [
      "Regierung",
      "Beginn",
      "Ende",
      "Bundeskanzler:in",
      "Parteien",
      "Mitglieder",
    ],
    ["---", "---", "---", "---", "---", "---:"],
    governments.map((government) => [
      markdownCell(government.name),
      formatDisplayDate(government.start),
      government.current ? "aktuell" : formatDisplayDate(government.end),
      markdownCell(government.heads.join(", ") || "–"),
      markdownCell(
        government.parties
          .map((party) => `${party.party} ${party.members}`)
          .join(", ") || "keine Angabe",
      ),
      String(government.members),
    ]),
  );
}

export function registerHistoryTool(server: McpServer): void {
  server.registerTool(
    "get_parliament_history",
    {
      title: "Get history and records",
      description:
        "Use for the history of Parliament and government: presidents of the National Council and the Federal " +
        "Council since 1920 (on a date or by name), federal governments since 1918 with chancellors and " +
        "parties (on a date, by name, or the holders of a ministry such as Finanzen), the legislative periods " +
        "with their sittings, and sitting records (longest sittings, latest ends, most speeches; from 2019). " +
        "Show displayMarkdown in the chat answer.",
      inputSchema: {
        topic: z.enum([
          "presidents",
          "governments",
          "legislative_periods",
          "sitting_records",
        ]),
        chamber: z
          .enum(["national_council", "federal_council"])
          .default("national_council"),
        date: z
          .string()
          .optional()
          .describe(
            "Presidents or government in office on this date (YYYY-MM-DD).",
          ),
        query: z
          .string()
          .min(2)
          .max(120)
          .optional()
          .describe("Person, government, or ministry words."),
        legislative_period: z
          .string()
          .regex(/^[IVXLCDM]+$/u)
          .optional()
          .describe("For sitting records; default is the current period."),
        start_date: z
          .string()
          .optional()
          .describe("Sitting records from (YYYY-MM-DD)."),
        end_date: z
          .string()
          .optional()
          .describe("Sitting records to (YYYY-MM-DD)."),
        max_results: z.number().int().min(1).max(100).default(30),
      },
      annotations: {
        readOnlyHint: true,
        openWorldHint: true,
        destructiveHint: false,
      },
    },
    async ({
      topic,
      chamber,
      date,
      query,
      legislative_period,
      start_date,
      end_date,
      max_results,
    }) => {
      if (date !== undefined) validateDateRange(date, date);
      const queryTerms = terms(query);

      if (topic === "presidents") {
        const all = await getPresidentTerms(chamber);
        const selected =
          date !== undefined
            ? termsAt(all, date).sort((left, right) => left.rank - right.rank)
            : queryTerms.length > 0
              ? all.filter((term) =>
                  queryTerms.every((word) =>
                    normalizeSearchText(term.name).includes(word),
                  ),
                )
              : all.filter((term) => term.rank === 1);
        const chamberName =
          chamber === "national_council" ? "Nationalrat" : "Bundesrat";
        return textResult(
          presidentsResult(
            chamber,
            all,
            selected.slice(0, max_results),
            date !== undefined
              ? `### Präsidium ${chamberName} am ${formatDisplayDate(date)}`
              : `### Präsidentinnen und Präsidenten ${chamberName}${selected.length > max_results ? ` (neueste ${max_results} von ${selected.length})` : ""}`,
          ),
        );
      }

      if (topic === "governments") {
        const roles = await getGovernmentRoles();
        const governments = summarizeGovernments(roles);
        const source =
          "https://www.parlament.gv.at/recherchieren/personen/bundesregierung/";
        // "Kurz I" names one government; "Kurz" names two.
        const namedGovernments = new Set(
          queryTerms.length === 0
            ? []
            : matchNames(
                governments.map((government) => government.name),
                (query ?? "").replace(/^\s*(?:bundes)?regierung\s+/iu, ""),
              ),
        );
        const named = governments.filter((government) =>
          namedGovernments.has(government.name),
        );
        const government =
          date !== undefined
            ? governmentAt(governments, date)
            : named.length === 1
              ? named[0]
              : undefined;
        if (government !== undefined) {
          const members = roles
            .filter(
              (role) =>
                role.government === government.name &&
                (date === undefined ||
                  ((role.start === undefined || role.start <= date) &&
                    (role.end === undefined || role.end >= date))),
            )
            .sort(
              (left, right) =>
                (left.rank ?? "Z").localeCompare(right.rank ?? "Z") ||
                (left.start ?? "").localeCompare(right.start ?? ""),
            );
          return textResult({
            source,
            government: {
              name: government.name,
              start: government.start,
              end: government.end,
              heads: government.heads,
              viceChancellors: government.viceChancellors,
              parties: government.parties,
              current: government.current,
            },
            members: members.length,
            displayMarkdown: [
              `### Bundesregierung ${markdownCell(government.name)} (${period(government.start, government.end)})`,
              "",
              date === undefined
                ? "Alle Mitglieder während der Amtszeit."
                : `Mitglieder am ${formatDisplayDate(date)}.`,
              "",
              rolesTable(members, false),
            ].join("\n"),
          });
        }
        if (date !== undefined) {
          throw new Error(`No federal government was in office on ${date}.`);
        }
        if (queryTerms.length > 0) {
          const ministersOnly = asksForMinister(query);
          // One row per term, also when the term spans several governments.
          const holders = new Map<string, GovernmentRole>();
          for (const role of roles) {
            if (ministersOnly && role.rank !== "C" && role.rank !== "E") {
              continue;
            }
            const text = normalizeSearchText(
              `${role.name} ${role.function} ${role.ministry ?? ""}`,
            );
            if (!queryTerms.every((word) => text.includes(word))) continue;
            const key = [
              role.personId,
              role.function,
              role.ministry,
              role.start,
              role.end,
            ].join("|");
            const known = holders.get(key);
            holders.set(
              key,
              known === undefined
                ? role
                : {
                    ...known,
                    government: `${known.government}, ${role.government}`,
                  },
            );
          }
          const sorted = [...holders.values()].sort((left, right) =>
            (right.start ?? "").localeCompare(left.start ?? ""),
          );
          if (sorted.length > 0 || named.length === 0) {
            return textResult({
              source,
              total: sorted.length,
              returned: Math.min(sorted.length, max_results),
              ...(named.length > 0
                ? { governments: named.map((entry) => entry.name) }
                : {}),
              displayMarkdown: [
                ...(named.length > 0
                  ? [governmentsTable([...named].reverse()), ""]
                  : []),
                sorted.length === 0
                  ? "Keine Treffer."
                  : rolesTable(sorted.slice(0, max_results), true),
              ].join("\n"),
            });
          }
        }
        const listed = (named.length > 0 ? named : governments)
          .slice()
          .reverse()
          .slice(0, max_results);
        return textResult({
          source,
          total: governments.length,
          returned: listed.length,
          note: "Party data is mostly complete from the mid-1990s and partial or missing before. The list has no head of the State Chancellery of 1918–1920 and 1945.",
          displayMarkdown: governmentsTable(listed),
        });
      }

      if (topic === "legislative_periods") {
        const periods = await getLegislativePeriods();
        const current = currentLegislativePeriod();
        return textResult({
          source: "https://www.parlament.gv.at/recherchieren/plenarsitzungen/",
          total: periods.length,
          note:
            "A legislative period starts with the first sitting of the elected National Council and ends when the next " +
            "National Council meets. From March 1933 to December 1945, the National Council did not meet.",
          displayMarkdown: markdownTable(
            ["GP", "Erste Sitzung", "Letzte Sitzung", "Sitzungen"],
            ["---", "---", "---", "---:"],
            [...periods]
              .reverse()
              .map((entry) => [
                entry.period === current
                  ? `${entry.period} (laufend)`
                  : entry.period,
                formatDisplayDate(entry.firstSitting),
                formatDisplayDate(entry.lastSitting),
                String(entry.sittings),
              ]),
          ),
        });
      }

      // Sitting records.
      const today = viennaDate();
      const usePeriod =
        start_date === undefined &&
        end_date === undefined &&
        chamber === "national_council";
      const end = end_date ?? today;
      const start =
        start_date ?? (usePeriod ? "1918-01-01" : addDays(end, -365));
      if (!usePeriod) validateDateRange(start, end);
      const targets = await getSessionTargets(
        start,
        end,
        chamber,
        usePeriod
          ? (legislative_period ?? currentLegislativePeriod())
          : undefined,
        MAX_RECORD_SITTINGS,
      );
      const sittings = await mapWithConcurrency(
        targets,
        SESSION_DETAIL_CONCURRENCY,
        async (target) => {
          const record = await getJsonRecord(target.path, {
            referenceDate: target.date,
          });
          return {
            target,
            times: extractSittingTimes(record),
            speeches: extractSessionSpeechIdentities(record).length,
          };
        },
        "Session records",
      );
      const timed = sittings.filter(
        (sitting): sitting is typeof sitting & { times: { minutes: number } } =>
          sitting.times.minutes !== undefined,
      );
      const totalMinutes = timed.reduce(
        (sum, sitting) => sum + sitting.times.minutes,
        0,
      );
      const longest = [...timed]
        .sort((left, right) => right.times.minutes - left.times.minutes)
        .slice(0, max_results);
      const latestEnd = [...timed].sort(
        (left, right) =>
          (right.times.endOfDay ?? 0) - (left.times.endOfDay ?? 0),
      )[0];
      const mostSpeeches = [...sittings]
        .sort((left, right) => right.speeches - left.speeches)
        .slice(0, 5);
      const endText = (times: (typeof sittings)[number]["times"]) =>
        times.end === undefined
          ? "–"
          : `${times.end}${(times.endOfDay ?? 0) >= 24 * 60 ? " (+1)" : ""}`;
      const row = (sitting: (typeof sittings)[number]) => [
        formatDisplayDate(sitting.target.date),
        markdownLink(sitting.target.citation, sitting.target.url),
        sitting.times.begin ?? "–",
        endText(sitting.times),
        String(sitting.times.days),
        sitting.times.minutes === undefined
          ? "–"
          : hoursText(sitting.times.minutes),
        String(sitting.speeches),
      ];
      const header = [
        "Datum",
        "Sitzung",
        "Beginn",
        "Ende",
        "Tage",
        "Dauer",
        "Reden",
      ];
      const separator = ["---", "---", "---", "---", "---:", "---:", "---:"];
      const scope = usePeriod
        ? `${legislative_period ?? currentLegislativePeriod()}. GP`
        : `${formatDisplayDate(start)} – ${formatDisplayDate(end)}`;
      return textResult({
        source: "https://www.parlament.gv.at/recherchieren/plenarsitzungen/",
        scope,
        sittings: sittings.length,
        sittingsWithTimes: timed.length,
        totalHours: Math.round(totalMinutes / 6) / 10,
        averageHours:
          timed.length === 0
            ? undefined
            : Math.round(totalMinutes / timed.length / 6) / 10,
        latestEnd:
          latestEnd === undefined
            ? undefined
            : {
                date: latestEnd.target.date,
                session: latestEnd.target.citation,
                end: endText(latestEnd.times),
              },
        note:
          "The duration is the time in session from the opening to the closing, without interruptions; a sitting can " +
          "continue on the next days. The sitting records have these times from the XXVII legislative period " +
          "(October 2019).",
        displayMarkdown: [
          `### Sitzungsrekorde ${chamber === "national_council" ? "Nationalrat" : "Bundesrat"}, ${scope}`,
          "",
          `${sittings.length} Sitzungen, ${timed.length} mit Beginn und Ende` +
            (timed.length === 0
              ? "."
              : `; zusammen ${hoursText(totalMinutes)} Stunden, im Schnitt ${hoursText(Math.round(totalMinutes / timed.length))}.`) +
            (latestEnd === undefined
              ? ""
              : ` Spätestes Ende: ${endText(latestEnd.times)} (${markdownLink(latestEnd.target.citation, latestEnd.target.url)}, ${formatDisplayDate(latestEnd.target.date)}).`),
          ...(longest.length === 0
            ? []
            : [
                "",
                "#### Längste Sitzungen",
                "",
                markdownTable(header, separator, longest.map(row)),
              ]),
          ...(mostSpeeches.length === 0
            ? []
            : [
                "",
                "#### Meiste Reden",
                "",
                markdownTable(header, separator, mostSpeeches.map(row)),
              ]),
        ].join("\n"),
      });
    },
  );
}
