import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type {
  ChamberMember,
  MemberChamber,
  PresidiumMember,
} from "../domain/composition.js";
import {
  getChamberGenderCounts,
  getChamberMembers,
  getPresidium,
  getSpokespersons,
} from "../domain/composition.js";
import {
  markdownCell,
  markdownLink,
  markdownTable,
} from "../shared/markdown.js";
import { normalizeSearchText, textResult } from "../shared/values.js";

const CHAMBER_PAGES: Record<MemberChamber, string> = {
  national_council:
    "https://www.parlament.gv.at/recherchieren/personen/nationalrat/",
  federal_council:
    "https://www.parlament.gv.at/recherchieren/personen/bundesrat/",
};

function countBy(
  members: ChamberMember[],
  keyOf: (member: ChamberMember) => string | undefined,
): Array<{ key: string; seats: number }> {
  const counts = new Map<string, number>();
  for (const member of members) {
    const key = keyOf(member) ?? "unknown";
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return [...counts]
    .map(([key, seats]) => ({ key, seats }))
    .sort(
      (left, right) =>
        right.seats - left.seats || left.key.localeCompare(right.key, "de-AT"),
    );
}

function matches(value: string | undefined, filter: string | undefined) {
  return (
    filter === undefined ||
    (value !== undefined &&
      normalizeSearchText(value).includes(normalizeSearchText(filter)))
  );
}

export function registerCompositionTool(server: McpServer): void {
  server.registerTool(
    "get_parliament_composition",
    {
      title: "Get the composition of a chamber",
      description:
        "Current composition of the National Council, the Federal Council, or the Federal Assembly (both chambers): seats " +
        "by club and state, women and men, and the presidium. For the Federal Council, also seats by state and club and the " +
        "state that holds the presidency. Set club or state, or include_members, to list the members with links. Set " +
        "spokesperson_area to list the area spokespersons (Bereichssprecher) of the clubs, for example Bildung.",
      inputSchema: {
        chamber: z
          .enum(["national_council", "federal_council", "federal_assembly"])
          .default("national_council"),
        club: z
          .string()
          .min(2)
          .max(60)
          .optional()
          .describe("List members of this club, for example SPÖ."),
        state: z
          .string()
          .min(2)
          .max(40)
          .optional()
          .describe("List members from this state, for example Tirol."),
        include_members: z.boolean().default(false),
        spokesperson_area: z
          .string()
          .min(2)
          .max(80)
          .optional()
          .describe(
            "Area words, for example Bildung, or all; combine with club to limit the list.",
          ),
      },
      annotations: {
        readOnlyHint: true,
        openWorldHint: true,
        destructiveHint: false,
      },
    },
    async ({ chamber, club, state, include_members, spokesperson_area }) => {
      const chambers: MemberChamber[] =
        chamber === "federal_assembly"
          ? ["national_council", "federal_council"]
          : [chamber];
      const spokespersonsRequest =
        spokesperson_area === undefined ? undefined : getSpokespersons();
      // Errors surface when the spokespersons are awaited below.
      spokespersonsRequest?.catch(() => undefined);
      const parts = await Promise.all(
        chambers.map(async (part) => {
          const [members, gender, presidium] = await Promise.all([
            getChamberMembers(part),
            getChamberGenderCounts(part),
            getPresidium(part),
          ]);
          return { part, members, gender, presidium };
        }),
      );
      const members = parts.flatMap((part) => part.members);
      const women = parts.reduce((sum, part) => sum + part.gender.women, 0);
      const men = parts.reduce((sum, part) => sum + part.gender.men, 0);
      const stateById = new Map(
        members.map((member) => [member.personId, member.state]),
      );
      const presidium = parts.flatMap(({ part, presidium: entries }) =>
        entries
          .filter(
            (entry: PresidiumMember) =>
              chamber !== "federal_assembly" || !/vize/iu.test(entry.function),
          )
          .map((entry) => ({
            function: entry.function,
            name: entry.name,
            ...(part === "federal_council"
              ? { state: stateById.get(entry.personId) }
              : {}),
            url: entry.url,
          })),
      );
      const federalCouncil = chamber === "federal_council";
      const president = presidium.find((entry) =>
        /^präsident(in)? des bundesrates/iu.test(entry.function),
      );
      const listed = members.filter(
        (member) => matches(member.club, club) && matches(member.state, state),
      );
      const listMembers =
        (include_members || club !== undefined || state !== undefined) &&
        spokesperson_area === undefined;
      const areaTerms = /^(?:all|alle)$/iu.test(spokesperson_area ?? "")
        ? []
        : normalizeSearchText(spokesperson_area ?? "")
            .split(/\s+/u)
            .filter(Boolean);
      const spokespersons = (await spokespersonsRequest)?.filter(
        (person) =>
          matches(person.club, club) &&
          (areaTerms.length === 0 ||
            person.areas.some((area) =>
              areaTerms.every((term) =>
                normalizeSearchText(area).includes(term),
              ),
            )),
      );

      return textResult({
        source: chambers.map((part) => CHAMBER_PAGES[part]),
        chamber,
        seats: members.length,
        byClub: countBy(members, (member) => member.club).map(
          ({ key, seats }) => ({
            club: key,
            clubName: members.find((member) => member.club === key)?.clubName,
            seats,
          }),
        ),
        byState: countBy(members, (member) => member.state).map(
          ({ key, seats }) => ({
            state: key,
            seats,
            ...(federalCouncil
              ? {
                  clubs: countBy(
                    members.filter((member) => member.state === key),
                    (member) => member.club,
                  ).map((entry) => ({ club: entry.key, seats: entry.seats })),
                }
              : {}),
          }),
        ),
        women,
        men,
        womenShare: `${((100 * women) / Math.max(1, women + men)).toFixed(1)} %`,
        presidium,
        ...(federalCouncil
          ? {
              presidingState: president?.state,
              presidencyNote:
                "The presidency of the Federal Council changes every six months to the next state in alphabetical order.",
            }
          : {}),
        ...(spokespersons === undefined
          ? {}
          : {
              spokespersons: spokespersons.length,
              spokespersonSource:
                "https://www.parlament.gv.at/recherchieren/personen/klubs/",
              displayMarkdown:
                spokespersons.length === 0
                  ? "Keine Bereichssprecherinnen oder Bereichssprecher gefunden."
                  : markdownTable(
                      ["Klub", "Name", "Bereiche"],
                      ["---", "---", "---"],
                      spokespersons.map((person) => [
                        markdownCell(person.club),
                        markdownLink(person.name, person.url),
                        markdownCell(person.areas.join("; ")),
                      ]),
                    ),
            }),
        ...(listMembers
          ? {
              members: listed.map((member) => ({
                name: member.name,
                club: member.club,
                state: member.state,
                constituency: member.constituency,
                url: member.url,
              })),
            }
          : {}),
      });
    },
  );
}
