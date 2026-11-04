import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { ChamberMember, MemberChamber } from "../domain/composition.js";
import { getChamberMembers } from "../domain/composition.js";
import type {
  Declaration,
  DeclarationCategory,
  MemberDeclarations,
} from "../domain/transparency.js";
import {
  DECLARATION_LABELS,
  INCOME_CATEGORY_RANGES,
  TRANSPARENCY_LIST_PATHS,
  getTransparencyList,
  latestReportedIncomeYear,
} from "../domain/transparency.js";
import { toOfficialUrl } from "../api/parliament-api.js";
import {
  markdownCell,
  markdownLink,
  markdownTable,
} from "../shared/markdown.js";
import { normalizeSearchText, textResult } from "../shared/values.js";

const MAX_DISPLAY_ROWS = 80;

const CHAMBER_LABELS: Record<MemberChamber, string> = {
  national_council: "NR",
  federal_council: "BR",
};

interface MemberResult extends MemberDeclarations {
  club: string | undefined;
  /** The member list writes the surname first, which sorts better. */
  sortName: string;
  matching: Declaration[];
}

function terms(value: string | undefined): string[] {
  return value === undefined
    ? []
    : normalizeSearchText(value).split(/\s+/u).filter(Boolean);
}

function clubMatches(member: ChamberMember | undefined, club: string): boolean {
  if (member === undefined) return false;
  const wanted = normalizeSearchText(club);
  return (
    normalizeSearchText(member.club) === wanted ||
    normalizeSearchText(member.clubName ?? "").includes(wanted)
  );
}

function incomeLevel(entry: MemberDeclarations, year: number | undefined) {
  return entry.incomeCategories.find((income) => income.year === year);
}

function incomeLabel(entry: MemberDeclarations, year: number | undefined) {
  const income = incomeLevel(entry, year);
  if (income === undefined) return "–";
  if (income.level !== undefined) {
    return `${income.level} (${INCOME_CATEGORY_RANGES[income.level] ?? income.text})`;
  }
  return income.status === "no_income" ? "kein Einkommen" : income.text;
}

function countMembers(
  entries: MemberDeclarations[],
  category: DeclarationCategory,
  paidOnly = false,
): number {
  return entries.filter((entry) =>
    entry.declarations.some(
      (declaration) =>
        declaration.category === category && !(paidOnly && declaration.unpaid),
    ),
  ).length;
}

function incomeDistribution(
  entries: MemberDeclarations[],
  year: number | undefined,
): Record<string, number> {
  const distribution: Record<string, number> = {};
  for (const entry of entries) {
    const income = incomeLevel(entry, year);
    const key =
      income === undefined
        ? "not_listed"
        : income.level !== undefined
          ? String(income.level)
          : income.status;
    distribution[key] = (distribution[key] ?? 0) + 1;
  }
  return distribution;
}

export function registerTransparencyTool(server: McpServer): void {
  server.registerTool(
    "search_parliament_transparency",
    {
      title: "Search declared positions and income categories",
      description:
        "Search the declarations of all current members of the National Council and the Federal Council under the " +
        "Unvereinbarkeits- und Transparenz-Gesetz: leading positions in companies (for example supervisory boards), " +
        "other paid activities, leading honorary positions, and income categories by year. Filter by words, " +
        "category, club, person, or minimum income category. The result counts members by club; the table of " +
        "matching members is in displayMarkdown. Show displayMarkdown directly in the chat answer.",
      inputSchema: {
        query: z
          .string()
          .min(2)
          .max(100)
          .optional()
          .describe("Words in the organization or activity."),
        category: z
          .enum(["leading_position", "paid_activity", "honorary_position"])
          .optional(),
        paid_only: z
          .boolean()
          .default(false)
          .describe("Leave out honorary and unpaid positions."),
        chamber: z
          .enum(["national_council", "federal_council", "all"])
          .default("all"),
        club: z
          .string()
          .min(2)
          .max(60)
          .optional()
          .describe("Club abbreviation or name, for example ÖVP."),
        person: z.string().min(2).max(100).optional().describe("Name words."),
        income_year: z
          .number()
          .int()
          .min(2013)
          .max(2100)
          .optional()
          .describe("Defaults to the latest reported year."),
        min_income_category: z
          .number()
          .int()
          .min(1)
          .max(5)
          .optional()
          .describe(
            "1: up to 1,150 euros, 2: up to 4,000, 3: up to 8,000, 4: up to 12,000, 5: more (average a month).",
          ),
        max_results: z.number().int().min(1).max(250).default(30),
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
      paid_only,
      chamber,
      club,
      person,
      income_year,
      min_income_category,
      max_results,
    }) => {
      const chambers: MemberChamber[] =
        chamber === "all" ? ["national_council", "federal_council"] : [chamber];
      const [lists, memberLists] = await Promise.all([
        Promise.all(chambers.map((entry) => getTransparencyList(entry))),
        Promise.all(
          chambers.map((entry) =>
            getChamberMembers(entry).catch((error: unknown) => {
              if (club !== undefined) throw error;
              return [] as ChamberMember[];
            }),
          ),
        ),
      ]);
      const entries = lists.flat();
      const members = new Map(
        memberLists
          .flat()
          .flatMap((member) =>
            member.personId === undefined ? [] : [[member.personId, member]],
          ),
      );
      const year = income_year ?? latestReportedIncomeYear(entries);
      const queryTerms = terms(query);
      const personTerms = terms(person);
      const filtersDeclarations =
        queryTerms.length > 0 || category !== undefined || paid_only;

      const results: MemberResult[] = entries.flatMap((entry) => {
        const member =
          entry.personId === undefined
            ? undefined
            : members.get(entry.personId);
        if (club !== undefined && !clubMatches(member, club)) return [];
        const name = normalizeSearchText(entry.name);
        if (!personTerms.every((term) => name.includes(term))) return [];
        if (min_income_category !== undefined) {
          const level = incomeLevel(entry, year)?.level;
          if (level === undefined || level < min_income_category) return [];
        }
        const matching = entry.declarations.filter((declaration) => {
          if (category !== undefined && declaration.category !== category) {
            return false;
          }
          if (
            paid_only &&
            (declaration.unpaid || declaration.category === "honorary_position")
          ) {
            return false;
          }
          const text = normalizeSearchText(
            `${declaration.organization} ${declaration.activity}`,
          );
          return queryTerms.every((term) => text.includes(term));
        });
        if (filtersDeclarations && matching.length === 0) return [];
        return [
          {
            ...entry,
            club: member?.club,
            sortName: member?.name ?? entry.name,
            matching,
          },
        ];
      });
      results.sort(
        (left, right) =>
          (min_income_category === undefined
            ? 0
            : (incomeLevel(right, year)?.level ?? 0) -
              (incomeLevel(left, year)?.level ?? 0)) ||
          left.sortName.localeCompare(right.sortName, "de-AT"),
      );
      const shown = results.slice(0, max_results);
      const showDeclarations = filtersDeclarations || personTerms.length > 0;

      const clubs = new Map<string, MemberDeclarations[]>();
      for (const entry of entries) {
        const key =
          entry.personId === undefined
            ? undefined
            : members.get(entry.personId)?.club;
        const clubKey = `${CHAMBER_LABELS[entry.chamber]} ${key ?? "?"}`;
        clubs.set(clubKey, [...(clubs.get(clubKey) ?? []), entry]);
      }
      const byClub = [...clubs.entries()]
        .map(([key, clubEntries]) => ({
          club: key,
          members: clubEntries.length,
          withPaidLeadingPositions: countMembers(
            clubEntries,
            "leading_position",
            true,
          ),
          withPaidActivities: countMembers(clubEntries, "paid_activity"),
          withIncome: clubEntries.filter(
            (entry) => (incomeLevel(entry, year)?.level ?? 0) > 0,
          ).length,
        }))
        .sort(
          (left, right) =>
            right.members - left.members ||
            left.club.localeCompare(right.club, "de-AT"),
        );

      const rows = showDeclarations
        ? shown.flatMap((entry) =>
            (filtersDeclarations ? entry.matching : entry.declarations).map(
              (declaration) => [
                markdownLink(entry.name, entry.url),
                markdownCell(entry.club ?? "–"),
                markdownCell(DECLARATION_LABELS[declaration.category]),
                markdownCell(declaration.organization || "–"),
                markdownCell(
                  `${declaration.activity || "–"}${declaration.unpaid ? " (ohne Einkommen)" : ""}`,
                ),
                markdownCell(incomeLabel(entry, year)),
              ],
            ),
          )
        : shown.map((entry) => [
            markdownLink(entry.name, entry.url),
            markdownCell(entry.club ?? "–"),
            String(
              entry.declarations.filter(
                (declaration) =>
                  declaration.category === "leading_position" &&
                  !declaration.unpaid,
              ).length,
            ),
            String(
              entry.declarations.filter(
                (declaration) => declaration.category === "paid_activity",
              ).length,
            ),
            markdownCell(incomeLabel(entry, year)),
          ]);
      const header = showDeclarations
        ? [
            "Name",
            "Klub",
            "Art",
            "Rechtsträger",
            "Tätigkeit",
            `Einkommen ${year ?? ""}`.trim(),
          ]
        : [
            "Name",
            "Klub",
            "Leitende Stellungen mit Einkommen",
            "Tätigkeiten mit Einkommen",
            `Einkommenskategorie ${year ?? ""}`.trim(),
          ];
      const displayMarkdown = [
        `${results.length} von ${entries.length} Mitgliedern. Einkommenskategorie: durchschnittliches monatliches ` +
          "Bruttoeinkommen aus leitenden Stellungen und Tätigkeiten mit Einkommen.",
        "",
        rows.length === 0
          ? "Keine Treffer."
          : markdownTable(
              header,
              header.map(() => "---"),
              rows.slice(0, MAX_DISPLAY_ROWS),
            ),
        ...(rows.length > MAX_DISPLAY_ROWS
          ? ["", `… ${rows.length - MAX_DISPLAY_ROWS} weitere Zeilen.`]
          : []),
        ...(results.length > shown.length
          ? [
              "",
              `Angezeigt: ${shown.length} von ${results.length} Mitgliedern.`,
            ]
          : []),
      ].join("\n");

      return textResult({
        sources: chambers.map((entry) =>
          toOfficialUrl(TRANSPARENCY_LIST_PATHS[entry]),
        ),
        asOf: entries
          .map((entry) => entry.asOf ?? "")
          .sort()
          .at(-1),
        incomeYear: year,
        summary: {
          members: entries.length,
          withLeadingPositions: countMembers(entries, "leading_position"),
          withPaidLeadingPositions: countMembers(
            entries,
            "leading_position",
            true,
          ),
          withPaidActivities: countMembers(entries, "paid_activity"),
          withHonoraryPositions: countMembers(entries, "honorary_position"),
          incomeCategories: incomeDistribution(entries, year),
          byClub,
        },
        total: results.length,
        returned: shown.length,
        note:
          "Members report positions and activities under § 6 Unvereinbarkeits- und Transparenz-Gesetz and the " +
          "income category of a year by 30 June of the next year. The income category is a range, not an amount.",
        displayMarkdown,
      });
    },
  );
}
