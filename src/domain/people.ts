import type { FilterResult } from "../api/parliament-api.js";
import { searchFilter, toOfficialUrl } from "../api/parliament-api.js";
import { askUserToChoose } from "../api/request-context.js";
import { MAX_PEOPLE_RESPONSE_BYTES } from "../shared/constants.js";
import { normalizeSearchText, personIdFromPath } from "../shared/values.js";

function personNameSearchCandidates(query: string): string[] {
  const words = query.trim().split(/\s+/u).filter(Boolean);
  const candidates = [query.trim()];
  if (words.length > 1) candidates.push([...words].reverse().join(" "));
  return [...new Set(candidates)];
}

export async function searchParliamentPeople(
  query?: string,
): Promise<FilterResult> {
  const nameCandidates =
    query === undefined ? [] : personNameSearchCandidates(query);
  if (nameCandidates.length > 1) {
    const matches = await searchFilter(
      10400,
      { NAME: nameCandidates },
      MAX_PEOPLE_RESPONSE_BYTES,
    );
    if (matches.count > matches.rows.length) {
      throw new Error(
        "The Parliament returned an incomplete people search result. Use a more specific name.",
      );
    }
    if (matches.rows.length > 0) return matches;
  }

  const people = await searchFilter(10400, {}, MAX_PEOPLE_RESPONSE_BYTES);
  if (people.count > people.rows.length) {
    throw new Error(
      "The Parliament returned an incomplete people directory. Narrow the search and try again.",
    );
  }
  return people;
}

interface ResolvedPerson {
  personId: string;
  officialName: string;
  surname: string;
}

export interface PersonCandidate {
  personId: string;
  name: string;
  functions: string | undefined;
  url: string | undefined;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
}

/**
 * People with a detail page whose names contain all query words. Names that
 * contain the words as whole words come first: "Bures" finds Doris Bures,
 * not Karl Buresch.
 */
export function matchPersonCandidates(
  people: FilterResult,
  query: string,
): PersonCandidate[] {
  const column = (label: string) =>
    people.header.findIndex((entry) => entry.label === label);
  const nameIndex = column("Name");
  const functionIndex = column("Funktion");
  const linkIndex = column("link");
  if (nameIndex < 0 || linkIndex < 0) {
    throw new Error(
      "The Parliament people search returned an unexpected column layout.",
    );
  }
  const terms = normalizeSearchText(query)
    .split(/[\s,]+/u)
    .filter(Boolean);
  if (terms.length === 0) return [];
  const wholeWords = terms.map(
    (term) =>
      new RegExp(
        `(?:^|[^\\p{L}\\p{N}])${escapeRegExp(term)}(?:$|[^\\p{L}\\p{N}])`,
        "u",
      ),
  );
  const matches = people.rows.flatMap((row) => {
    const name = row[nameIndex];
    const personId = personIdFromPath(row[linkIndex]);
    if (typeof name !== "string" || personId === undefined) return [];
    const normalized = normalizeSearchText(name);
    if (!terms.every((term) => normalized.includes(term))) return [];
    const functions = functionIndex < 0 ? undefined : row[functionIndex];
    return [
      {
        candidate: {
          personId,
          name,
          functions: typeof functions === "string" ? functions : undefined,
          url: toOfficialUrl(row[linkIndex]),
        },
        whole: wholeWords.every((pattern) => pattern.test(normalized)),
      },
    ];
  });
  const whole = matches.filter((match) => match.whole);
  return (whole.length > 0 ? whole : matches).map((match) => match.candidate);
}

export function ambiguousPersonMessage(
  query: string,
  candidates: PersonCandidate[],
): string {
  const names = candidates
    .slice(0, 8)
    .map((candidate) =>
      candidate.functions === undefined
        ? candidate.name
        : `${candidate.name} (${candidate.functions})`,
    )
    .join("; ");
  return `More than one parliamentary person matched "${query}": ${names}${candidates.length > 8 ? "; …" : ""}. Please provide a more specific name.`;
}

const MAX_CHOICES = 20;

/**
 * Asks the user which of several people a name means, if the client supports
 * forms. Returns undefined without a choice.
 */
export async function choosePersonCandidate(
  query: string,
  candidates: PersonCandidate[],
): Promise<PersonCandidate | undefined> {
  if (candidates.length < 2 || candidates.length > MAX_CHOICES) {
    return undefined;
  }
  const choice = await askUserToChoose(
    `Mehrere Personen passen zu „${query}“. Welche Person ist gemeint?`,
    candidates.map((candidate) => ({
      value: candidate.personId,
      title:
        candidate.functions === undefined
          ? candidate.name
          : `${candidate.name} – ${candidate.functions.length > 90 ? `${candidate.functions.slice(0, 89)}…` : candidate.functions}`,
    })),
  );
  return candidates.find((candidate) => candidate.personId === choice);
}

/** Name particles that belong to the following part of a surname. */
const SURNAME_PARTICLE = /^(?:von|van|der|den|de|di|da|zu|la|le)$/iu;

/**
 * The surname from a directory name such as "Rosenkranz Walter, Dr.". The
 * directory puts the surname first. A surname with particles, such as
 * "von Künsberg Sarre Martina" or "Van der Bellen Alexander", keeps the
 * particles and the next word.
 */
export function directorySurname(name: string): string | undefined {
  const words = (name.split(",", 1)[0] ?? "").trim().split(/\s+/u);
  const parts: string[] = [];
  for (const word of words) {
    if (word === "") break;
    parts.push(word);
    if (!SURNAME_PARTICLE.test(word)) break;
  }
  const surname = parts.join(" ");
  return surname === "" || SURNAME_PARTICLE.test(parts.at(-1) ?? "")
    ? undefined
    : surname;
}

export async function resolveParliamentPerson(
  query: string,
  options: { askUser?: boolean } = {},
): Promise<ResolvedPerson> {
  // The cached directory resolves names in one step; the server-side name
  // filter often misses names with academic titles.
  const matches = matchPersonCandidates(await searchParliamentPeople(), query);
  if (matches.length === 0) {
    throw new Error(`No parliamentary person matched "${query}".`);
  }
  const match =
    matches.length === 1
      ? matches[0]
      : options.askUser === false
        ? undefined
        : await choosePersonCandidate(query, matches);
  if (match === undefined) {
    throw new Error(ambiguousPersonMessage(query, matches));
  }

  const { personId } = match;
  const officialName = match.name;
  const surname = directorySurname(officialName);
  if (surname === undefined) {
    throw new Error(
      "The Parliament people search returned a name without a searchable surname.",
    );
  }
  return { personId, officialName, surname };
}

const CHAMBER_FUNCTIONS = {
  national_council: { body: /nationalrat/u, role: /abgeord|prasident/u },
  federal_council: { body: /bundesrat/u, role: /mitglied|prasident/u },
} as const;

/**
 * The person IDs of all members of a chamber, now or earlier, including its
 * presidents. The directory lists every function that a person ever had.
 */
export function getChamberMemberIds(
  people: Awaited<ReturnType<typeof searchFilter>>,
  chamber: keyof typeof CHAMBER_FUNCTIONS,
): Set<string> {
  const functionIndex = people.header.findIndex(
    (column) => column.label === "Funktion",
  );
  const linkIndex = people.header.findIndex(
    (column) => column.label === "link",
  );
  if (functionIndex < 0 || linkIndex < 0) {
    throw new Error(
      "The Parliament people search returned an unexpected column layout.",
    );
  }

  const { body, role } = CHAMBER_FUNCTIONS[chamber];
  const members = new Set<string>();
  for (const row of people.rows) {
    const value = row[functionIndex];
    const personId = personIdFromPath(row[linkIndex]);
    if (typeof value !== "string" || personId === undefined) continue;
    const normalized = normalizeSearchText(value);
    if (body.test(normalized) && role.test(normalized)) members.add(personId);
  }
  if (members.size === 0) {
    throw new Error(
      `The Parliament people directory did not identify any ${chamber === "national_council" ? "National Council" : "Federal Council"} members.`,
    );
  }
  return members;
}

export function peopleNamesById(people: FilterResult): Map<string, string> {
  const nameIndex = people.header.findIndex(
    (column) => column.label === "Name",
  );
  const linkIndex = people.header.findIndex(
    (column) => column.label === "link",
  );
  const names = new Map<string, string>();
  if (nameIndex < 0 || linkIndex < 0) return names;
  for (const row of people.rows) {
    const personId = personIdFromPath(row[linkIndex]);
    const name = row[nameIndex];
    if (personId !== undefined && typeof name === "string") {
      names.set(personId, name);
    }
  }
  return names;
}
