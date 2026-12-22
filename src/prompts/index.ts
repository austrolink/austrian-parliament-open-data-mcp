import { completable } from "@modelcontextprotocol/sdk/server/completable.js";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { addDays, viennaDate } from "../api/cache.js";
import { searchParliamentPeople } from "../domain/people.js";
import { isCalendarDate } from "../shared/dates.js";
import { normalizeSearchText } from "../shared/values.js";

const MAX_COMPLETIONS = 15;

/** Names from the people directory that contain all typed words. */
async function completePerson(value: string | undefined): Promise<string[]> {
  const terms = normalizeSearchText(value ?? "")
    .split(/\s+/u)
    .filter(Boolean);
  if (terms.length === 0 || (terms[0]?.length ?? 0) < 2) return [];
  const people = await searchParliamentPeople();
  const nameIndex = people.header.findIndex(
    (column) => column.label === "Name",
  );
  const linkIndex = people.header.findIndex(
    (column) => column.label === "link",
  );
  const names = people.rows.flatMap((row) => {
    const name = row[nameIndex];
    const link = row[linkIndex];
    if (typeof name !== "string" || typeof link !== "string") return [];
    // "Rosenkranz Walter, Dr." → "Rosenkranz Walter"
    const plain = name.split(",", 1)[0]?.trim() ?? name;
    const normalized = normalizeSearchText(plain);
    return terms.every((term) => normalized.includes(term))
      ? [{ plain, starts: normalized.startsWith(terms[0] ?? "") }]
      : [];
  });
  return [
    ...new Set(
      names
        .sort((left, right) => Number(right.starts) - Number(left.starts))
        .map((entry) => entry.plain),
    ),
  ].slice(0, MAX_COMPLETIONS);
}

function date(value: string | undefined, fallback: string): string {
  return value !== undefined && isCalendarDate(value.trim())
    ? value.trim()
    : fallback;
}

function userPrompt(text: string) {
  return {
    messages: [
      { role: "user" as const, content: { type: "text" as const, text } },
    ],
  };
}

const SHOW_TABLES =
  "Zeige die Tabellen aus displayMarkdown oder displayTable direkt im Chat und verlinke die offiziellen Quellen. " +
  "Hat ein Ergebnis appView, sieht der Benutzer die Tabelle schon in der App-Ansicht: Wiederhole sie dann nicht.";

/** Slash commands for frequent research tasks. */
export function registerParliamentPrompts(server: McpServer): void {
  server.registerPrompt(
    "wochenbriefing",
    {
      title: "Wochenbriefing",
      description:
        "Was diese Woche im Parlament passiert: Plenar- und Ausschusssitzungen, Begutachtungen, neue Regierungsvorlagen.",
      argsSchema: {
        start: z
          .string()
          .optional()
          .describe("Erster Tag (JJJJ-MM-TT); Standard: heute."),
      },
    },
    ({ start }) => {
      const from = date(start, viennaDate());
      const to = addDays(from, 6);
      return userPrompt(
        `Erstelle ein Briefing zum österreichischen Parlament für ${from} bis ${to}. ` +
          `1. Rufe get_parliament_overview für diesen Zeitraum auf. ` +
          "2. Rufe für jede Plenarsitzung get_parliament_session_agenda auf und nenne die wichtigsten Tagesordnungspunkte. " +
          "3. Fasse die fünf wichtigsten Themen der Woche in wenigen Sätzen zusammen. " +
          SHOW_TABLES,
      );
    },
  );

  server.registerPrompt(
    "gesetz-verfolgen",
    {
      title: "Gesetz verfolgen",
      description:
        "Ein Gesetz vom Ministerialentwurf bis zum Bundesgesetzblatt verfolgen, mit Stellungnahmen und Abstimmungen.",
      argsSchema: {
        gesetz: z
          .string()
          .describe(
            "Titel, Zitat wie 625 d.B. oder 121/ME, oder BGBl.-Nummer.",
          ),
      },
    },
    ({ gesetz }) =>
      userPrompt(
        `Verfolge das Gesetz „${gesetz}“ vom Ministerialentwurf bis zum Bundesgesetzblatt. ` +
          "Ist es ein Zitat oder eine BGBl.-Nummer, rufe get_parliament_law_status direkt auf. Sonst finde den " +
          "Gegenstand mit search_parliament_website (Kategorie records) und rufe dann get_parliament_law_status auf. " +
          "Gibt es einen Ministerialentwurf, fasse die Stellungnahmen mit get_parliament_consultation_statements " +
          "zusammen. Nenne die Dauer der Schritte, das Abstimmungsverhalten der Parteien und den Link zum RIS. " +
          SHOW_TABLES,
      ),
  );

  server.registerPrompt(
    "personendossier",
    {
      title: "Personendossier",
      description:
        "Dossier über eine Abgeordnete, einen Abgeordneten oder ein Regierungsmitglied: Funktionen, Reden, Anfragen, Ordnungsrufe, Transparenz.",
      argsSchema: {
        // describe() returns a copy, so it must come before completable().
        person: completable(z.string().describe("Name der Person."), (value) =>
          completePerson(value),
        ),
      },
    },
    ({ person }) => {
      const today = viennaDate();
      const yearAgo = addDays(today, -365);
      return userPrompt(
        `Erstelle ein Dossier über ${person}. ` +
          "1. Rufe get_parliament_person_profile auf; passen mehrere Personen, frage nach. " +
          `2. Rufe für ${yearAgo} bis ${today} search_parliament_speeches (speaker), search_parliament_inquiries ` +
          "(asker) und search_parliament_calls_to_order (recipient) auf. " +
          "3. Rufe search_parliament_transparency mit person auf, wenn die Person Mitglied des Nationalrates oder " +
          "des Bundesrates ist. Trenne belegte Fakten von Bewertungen. " +
          SHOW_TABLES,
      );
    },
  );

  server.registerPrompt(
    "abstimmungsanalyse",
    {
      title: "Abstimmungsanalyse",
      description:
        "Wie die Parteien abgestimmt haben: Übereinstimmung, umstrittene Beschlüsse, vertagte Anträge.",
      argsSchema: {
        start: z
          .string()
          .optional()
          .describe("Von (JJJJ-MM-TT); Standard: vor einem Jahr."),
        ende: z
          .string()
          .optional()
          .describe("Bis (JJJJ-MM-TT); Standard: heute."),
        kammer: z
          .string()
          .optional()
          .describe("Nationalrat (Standard) oder Bundesrat."),
      },
    },
    ({ start, ende, kammer }) => {
      const to = date(ende, viennaDate());
      const from = date(start, addDays(to, -365));
      const chamber = /bundesrat/iu.test(kammer ?? "")
        ? "federal_council"
        : "national_council";
      return userPrompt(
        `Analysiere das Abstimmungsverhalten im ${chamber === "federal_council" ? "Bundesrat" : "Nationalrat"} ` +
          `von ${from} bis ${to} mit search_parliament_votes (chamber ${chamber}). ` +
          "Zeige, wie oft die Parteien gleich abgestimmt haben, nenne umstrittene und knappe Beschlüsse, und liste " +
          "mit kind postponed_motions die in Ausschüssen vertagten Anträge der Opposition. " +
          SHOW_TABLES,
      );
    },
  );

  server.registerPrompt(
    "ordnungsrufe",
    {
      title: "Ordnungsrufe",
      description:
        "Ordnungsrufe in einem Zeitraum, nach Klub, Person und Vorsitz, mit Links zu den Protokollstellen.",
      argsSchema: {
        start: z
          .string()
          .optional()
          .describe("Von (JJJJ-MM-TT); Standard: vor einem Jahr."),
        ende: z
          .string()
          .optional()
          .describe("Bis (JJJJ-MM-TT); Standard: heute."),
        person: completable(
          z.string().optional().describe("Nur Ordnungsrufe an diese Person."),
          (value) => completePerson(value),
        ),
      },
    },
    ({ start, ende, person }) => {
      const to = date(ende, viennaDate());
      const from = date(start, addDays(to, -365));
      return userPrompt(
        `Liste die Ordnungsrufe im Nationalrat von ${from} bis ${to} mit search_parliament_calls_to_order` +
          (person === undefined || person.trim() === ""
            ? ". "
            : ` für ${person} (recipient). `) +
          "Gruppiere nach Klub und Person, nenne die Vorsitzführung und den Anlass, und verlinke die " +
          "Protokollstellen. " +
          SHOW_TABLES,
      );
    },
  );

  server.registerPrompt(
    "stellungnahmen",
    {
      title: "Stellungnahmen",
      description:
        "Alle Stellungnahmen zu einem Ministerialentwurf als Tabelle, mit verspäteten und meistunterstützten Stellungnahmen.",
      argsSchema: {
        entwurf: z
          .string()
          .describe(
            "Titel oder Zitat des Entwurfs, zum Beispiel Klimagesetz oder 137/ME.",
          ),
      },
    },
    ({ entwurf }) =>
      userPrompt(
        `Zeige alle Stellungnahmen zum Ministerialentwurf „${entwurf}“. Ist es ein Zitat wie 137/ME, rufe ` +
          "get_parliament_consultation_statements direkt auf; sonst finde den Entwurf mit " +
          "search_parliament_consultations. Zeige die Tabelle aus displayMarkdown unverändert im Chat und fasse " +
          "danach die Zahl der Stellungnahmen, die verspäteten und die meistunterstützten zusammen.",
      ),
  );
}
