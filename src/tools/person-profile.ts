import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { viennaDate } from "../api/cache.js";
import { searchFilter, toOfficialUrl } from "../api/parliament-api.js";
import { currentLegislativePeriod } from "../domain/sessions.js";
import { extractCommitteeMemberships } from "../domain/committees.js";
import type {
  PersonActivity,
  PersonProfile,
} from "../domain/person-profile.js";
import {
  getPersonActivities,
  getPersonProfile,
} from "../domain/person-profile.js";
import type { PersonSpeechReference } from "../domain/person-activity.js";
import { getPersonSpeechReferences } from "../domain/person-activity.js";
import {
  choosePersonCandidate,
  matchPersonCandidates,
  searchParliamentPeople,
} from "../domain/people.js";
import type { Declaration, IncomeCategory } from "../domain/transparency.js";
import { DECLARATION_LABELS } from "../domain/transparency.js";
import { MAX_PROTOCOL_RESPONSE_BYTES } from "../shared/constants.js";
import {
  formatDisplayDate,
  markdownCell,
  markdownLink,
  markdownTable,
} from "../shared/markdown.js";
import {
  countBy,
  optionalPart,
  stringValue,
  textResult,
} from "../shared/values.js";

const CHAMBER_LABELS: Record<string, string> = {
  NRSITZ: "Nationalrat",
  BRSITZ: "Bundesrat",
  BVSITZ: "Bundesversammlung",
};

const MAX_LIST_ITEMS = 6;

type ProfileSpeech = PersonSpeechReference & { sessionUrl: string | undefined };

interface CommitteeMembership {
  committee: string;
  roles: string[];
  startDate: string | undefined;
}

/** Current memberships with one row per committee: a chair is also a member. */
function currentCommittees(
  memberships: Array<Record<string, unknown>>,
  today: string,
): CommitteeMembership[] {
  const period = currentLegislativePeriod();
  const committees = new Map<string, CommitteeMembership>();
  for (const membership of memberships) {
    const endDate = stringValue(membership.endDate);
    const legislativePeriod = stringValue(membership.legislativePeriod);
    if (endDate !== undefined && endDate < today) continue;
    if (
      legislativePeriod !== undefined &&
      /^[IVXLCDM]+$/u.test(legislativePeriod) &&
      legislativePeriod !== period
    ) {
      continue;
    }
    const committee = String(membership.committee);
    const entry = committees.get(committee) ?? {
      committee,
      roles: [],
      startDate: undefined,
    };
    const role = stringValue(membership.role) ?? "Mitglied";
    if (!entry.roles.includes(role)) entry.roles.push(role);
    const startDate = stringValue(membership.startDate);
    if (
      startDate !== undefined &&
      (entry.startDate === undefined || startDate < entry.startDate)
    ) {
      entry.startDate = startDate;
    }
    committees.set(committee, entry);
  }
  return [...committees.values()]
    .map((entry) => ({
      ...entry,
      roles:
        entry.roles.length > 1
          ? entry.roles.filter((role) => role !== "Mitglied")
          : entry.roles,
    }))
    .sort((left, right) =>
      left.committee.localeCompare(right.committee, "de-AT"),
    );
}

function period(startDate?: string, endDate?: string): string {
  if (startDate === undefined) return "–";
  return endDate === undefined
    ? `seit ${formatDisplayDate(startDate)}`
    : `${formatDisplayDate(startDate)} – ${formatDisplayDate(endDate)}`;
}

function sessionLabel(speech: PersonSpeechReference): string {
  const [legislativePeriod, , number] = speech.sessionKey.split("/");
  const chamber = CHAMBER_LABELS[speech.chamberType] ?? speech.chamberType;
  const gp =
    legislativePeriod !== undefined && /^[IVXLCDM]+$/u.test(legislativePeriod)
      ? `, ${legislativePeriod}. GP`
      : "";
  return `${number}. Sitzung ${chamber}${gp}`;
}

function incomeText(income: IncomeCategory): string {
  return `${income.year}: ${income.text}`;
}

function bulletList(title: string, items: string[]): string[] {
  if (items.length === 0) return [];
  const shown = items.slice(0, MAX_LIST_ITEMS).map((item) => `- ${item}`);
  if (items.length > MAX_LIST_ITEMS) {
    shown.push(`- … (${items.length - MAX_LIST_ITEMS} weitere)`);
  }
  return ["", `#### ${title}`, "", ...shown];
}

function declarationRows(declarations: Declaration[]): string[][] {
  return declarations.map((declaration) => [
    markdownCell(DECLARATION_LABELS[declaration.category]),
    markdownCell(declaration.organization || "–"),
    markdownCell(
      `${declaration.activity || "–"}${declaration.unpaid ? " (ohne Einkommen)" : ""}`,
    ),
  ]);
}

function profileMarkdown(
  profile: PersonProfile,
  committees: CommitteeMembership[],
  speeches: ProfileSpeech[],
  activities: PersonActivity[],
  recentItems: number,
): string {
  const lines = [
    `### ${markdownLink(profile.name, profile.url)}${profile.active ? " (aktiv)" : ""}`,
    "",
    [
      profile.born === undefined ? undefined : `Geb.: ${profile.born}`,
      profile.died === undefined ? undefined : `Verst.: ${profile.died}`,
      profile.occupation,
      profile.seat === undefined ? undefined : `Sitzplatz ${profile.seat}`,
    ]
      .filter(Boolean)
      .join(" · "),
  ];

  if (profile.mandates.length > 0) {
    lines.push(
      "",
      "#### Mandate und Funktionen",
      "",
      markdownTable(
        ["Funktion", "Zeitraum", "Wahlkreis"],
        ["---", "---", "---"],
        profile.mandates.map((mandate) => [
          markdownCell(mandate.title),
          period(mandate.startDate, mandate.endDate),
          markdownCell(mandate.constituency ?? "–"),
        ]),
      ),
    );
  }
  lines.push(
    ...bulletList("Politische Funktionen", profile.politicalFunctions),
    ...bulletList("Beruflicher Werdegang", profile.career),
    ...bulletList("Bildungsweg", profile.education),
  );
  if (profile.notes !== undefined) lines.push("", profile.notes);

  if (committees.length > 0) {
    lines.push(
      "",
      "#### Ausschüsse (aktuell)",
      "",
      markdownTable(
        ["Ausschuss", "Funktion", "seit"],
        ["---", "---", "---"],
        committees.map((membership) => [
          markdownCell(membership.committee),
          markdownCell(membership.roles.join(", ")),
          formatDisplayDate(membership.startDate),
        ]),
      ),
    );
  }

  if (speeches.length > 0) {
    const chambers = countBy(
      speeches,
      (speech) => CHAMBER_LABELS[speech.chamberType] ?? speech.chamberType,
    )
      .map((entry) => `${entry.key} ${entry.count}`)
      .join(", ");
    lines.push(
      "",
      `#### Reden im Plenum (${speeches.length})`,
      "",
      `${chambers}; ${formatDisplayDate(speeches.at(-1)?.date)} – ${formatDisplayDate(speeches[0]?.date)}.`,
    );
    if (recentItems > 0) {
      lines.push(
        "",
        markdownTable(
          ["Datum", "Sitzung", "Thema", "Protokoll"],
          ["---", "---", "---", "---"],
          speeches
            .slice(0, recentItems)
            .map((speech) => [
              formatDisplayDate(speech.date),
              markdownLink(sessionLabel(speech), speech.sessionUrl),
              markdownCell(speech.topic ?? "–"),
              speech.transcriptUrl === undefined
                ? "–"
                : markdownLink("Protokoll", speech.transcriptUrl),
            ]),
        ),
      );
    }
  }

  if (activities.length > 0) {
    const types = countBy(activities, (activity) => activity.type)
      .slice(0, 8)
      .map((entry) => `${entry.key} ${entry.count}`)
      .join(" · ");
    lines.push(
      "",
      `#### Parlamentarische Aktivitäten (${activities.length})`,
      "",
      types,
    );
    if (recentItems > 0) {
      lines.push(
        "",
        markdownTable(
          ["Datum", "Art", "Gegenstand", "Stand"],
          ["---", "---", "---", "---"],
          activities
            .slice(0, recentItems)
            .map((activity) => [
              formatDisplayDate(activity.date),
              markdownCell(activity.type ?? activity.typeCode ?? "–"),
              markdownLink(
                [activity.number, activity.title].filter(Boolean).join(" "),
                activity.url,
              ),
              markdownCell(activity.status ?? "–"),
            ]),
        ),
      );
    }
  }

  for (const transparency of profile.transparency) {
    lines.push(
      "",
      `#### ${markdownCell(transparency.list ?? "Transparenz")}`,
      "",
    );
    lines.push(
      transparency.declarations.length === 0
        ? "Keine Angaben zu leitenden Stellungen oder Tätigkeiten."
        : markdownTable(
            ["Art", "Rechtsträger", "Tätigkeit"],
            ["---", "---", "---"],
            declarationRows(transparency.declarations),
          ),
    );
    if (transparency.incomeCategories.length > 0) {
      lines.push(
        "",
        `Einkommenskategorie: ${transparency.incomeCategories.map(incomeText).join("; ")}`,
      );
    }
    if (transparency.documentUrl !== undefined) {
      lines.push("", markdownLink("Liste (PDF)", transparency.documentUrl));
    }
  }
  return lines.join("\n");
}

export function registerPersonProfileTool(server: McpServer): void {
  server.registerTool(
    "get_parliament_person_profile",
    {
      title: "Get a person profile",
      description:
        "Get the profile of a current or former member of Parliament or of the government since 1918: biography, " +
        "mandates and functions, current committees, plenary speeches, parliamentary activities (motions, inquiries, " +
        "answers), and declared positions, activities, and income categories (Unvereinbarkeits- und " +
        "Transparenz-Gesetz). If the name matches more than one person, the result lists the candidates. Show " +
        "displayMarkdown directly in the chat answer.",
      inputSchema: {
        person: z
          .string()
          .min(2)
          .max(120)
          .describe("Name, person ID, or /person/<ID> path."),
        recent_items: z
          .number()
          .int()
          .min(0)
          .max(20)
          .default(5)
          .describe("Number of the newest speeches and activities to list."),
      },
      annotations: {
        readOnlyHint: true,
        openWorldHint: true,
        destructiveHint: false,
      },
    },
    async ({ person, recent_items }) => {
      let personId = /^(?:\/person\/)?(\d+)$/u.exec(person.trim())?.[1];
      if (personId === undefined) {
        const candidates = matchPersonCandidates(
          await searchParliamentPeople(),
          person,
        );
        if (candidates.length === 0) {
          throw new Error(
            `No parliamentary person matched "${person}". Check the spelling or use search_parliament_people.`,
          );
        }
        const chosen =
          candidates.length === 1
            ? candidates[0]
            : await choosePersonCandidate(person, candidates);
        if (chosen === undefined) {
          return textResult({
            ambiguous: true,
            query: person,
            totalCandidates: candidates.length,
            candidates: candidates.slice(0, 15),
            note: "More than one person matches. Ask the user which person is meant, or call the tool again with the personId.",
          });
        }
        personId = chosen.personId;
      }
      if (personId === undefined) {
        throw new Error(`No parliamentary person matched "${person}".`);
      }

      const warnings: string[] = [];
      const [profile, speeches, activityList, membershipResult] =
        await Promise.all([
          getPersonProfile(personId),
          optionalPart(
            getPersonSpeechReferences(personId),
            [],
            "Speeches",
            warnings,
          ),
          optionalPart(
            getPersonActivities(personId),
            { activities: [], complete: false },
            "Activities",
            warnings,
          ),
          optionalPart(
            searchFilter(
              250,
              { PAD_INTERN: [personId] },
              MAX_PROTOCOL_RESPONSE_BYTES,
            ),
            { count: 0, header: [], rows: [] },
            "Committees",
            warnings,
          ),
        ]);
      const memberships = extractCommitteeMemberships(
        membershipResult,
        "1900-01-01",
        "2999-12-31",
      );
      const committees = profile.active
        ? currentCommittees(memberships, viennaDate())
        : [];
      const sortedSpeeches: ProfileSpeech[] = speeches
        .map((speech) => ({
          ...speech,
          sessionUrl: toOfficialUrl(speech.sessionPath),
        }))
        .sort((left, right) => right.date.localeCompare(left.date));
      const { activities, complete } = activityList;

      // The Markdown holds the details; the JSON keeps facts and counts small.
      return textResult({
        source: profile.url,
        person: {
          personId: profile.personId,
          name: profile.name,
          active: profile.active,
          born: profile.born,
          died: profile.died,
          occupation: profile.occupation,
        },
        currentFunctions: profile.mandates
          .filter((mandate) => mandate.active)
          .map((mandate) => mandate.title),
        mandates: profile.mandates.length,
        committees: {
          current: committees.length,
          allMemberships: memberships.length,
        },
        speeches: {
          total: sortedSpeeches.length,
          byChamber: Object.fromEntries(
            countBy(
              sortedSpeeches,
              (speech) =>
                CHAMBER_LABELS[speech.chamberType] ?? speech.chamberType,
            ).map((entry) => [entry.key, entry.count]),
          ),
          first: sortedSpeeches.at(-1)?.date,
          last: sortedSpeeches[0]?.date,
        },
        activities: {
          total: activities.length,
          complete,
          byType: Object.fromEntries(
            countBy(activities, (activity) => activity.type)
              .slice(0, 8)
              .map((entry) => [entry.key, entry.count]),
          ),
        },
        transparency: profile.transparency.map((list) => ({
          list: list.list,
          declarations: list.declarations.length,
          incomeCategories: list.incomeCategories.map(incomeText),
        })),
        links: profile.links,
        ...(warnings.length === 0 ? {} : { warnings }),
        note:
          "Activities are the records that the person page lists, for example motions and inquiries that the person " +
          "submitted and answers that the person gave as a minister. Use search_parliament_speeches, " +
          "search_parliament_inquiries, or search_parliament_calls_to_order for details.",
        displayMarkdown: profileMarkdown(
          profile,
          committees,
          sortedSpeeches,
          activities,
          recent_items,
        ),
      });
    },
  );
}
