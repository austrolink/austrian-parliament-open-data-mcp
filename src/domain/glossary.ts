import { getJsonRecord, toOfficialUrl } from "../api/parliament-api.js";
import {
  asRecord,
  normalizeSearchText,
  stringValue,
  stripHtml,
} from "../shared/values.js";

export const GLOSSARIES = {
  allgemein: "Allgemeines Glossar",
  abkuerzungen: "Abkürzungen",
  budget: "Budget-Glossar",
  eu: "EU-Glossar",
  internationales: "Glossar internationaler Begriffe",
  architektur: "Architektur-Glossar",
  "einfach-verstehen": "Begriffe einfach erklärt",
} as const;

export type GlossaryName = keyof typeof GLOSSARIES;

export interface GlossaryEntry {
  title: string;
  anchor: string;
  text: string;
  url: string | undefined;
}

export function isGlossaryName(value: string): value is GlossaryName {
  return Object.hasOwn(GLOSSARIES, value);
}

function glossaryPath(name: GlossaryName): string {
  return `/verstehen/glossare/${name}`;
}

/** Plain text with paragraphs and list items from the HTML of an entry. */
function entryText(html: string): string {
  return stripHtml(
    html
      .replace(/<\/(?:p|div|h\d)>/giu, "\n\n")
      .replace(/<li\b[^>]*>/giu, "\n- ")
      .replace(/<br\s*\/?>/giu, "\n"),
  )
    .replace(/[ \t]+/gu, " ")
    .replace(/ *\n */gu, "\n")
    .replace(/\n{3,}/gu, "\n\n")
    .trim();
}

export function extractGlossary(
  payload: unknown,
  name: GlossaryName,
): GlossaryEntry[] {
  const content = asRecord(payload)?.content;
  const glossary = (Array.isArray(content) ? content : [])
    .map(asRecord)
    .find((item) => item?.rendertype === "glossar");
  const groups = asRecord(asRecord(glossary?.data)?.entries) ?? {};
  return Object.values(groups)
    .flatMap((group) => (Array.isArray(group) ? group : []))
    .flatMap((rawEntry) => {
      const entry = asRecord(rawEntry);
      const title = stringValue(entry?.title);
      const anchor = stringValue(entry?.anchor);
      if (title === undefined || anchor === undefined) return [];
      return [
        {
          title: stripHtml(title),
          anchor,
          text: entryText(stringValue(entry?.html) ?? ""),
          url: toOfficialUrl(`${glossaryPath(name)}#${anchor}`),
        },
      ];
    })
    .sort((left, right) => left.title.localeCompare(right.title, "de-AT"));
}

export async function getGlossary(
  name: GlossaryName,
): Promise<GlossaryEntry[]> {
  return extractGlossary(await getJsonRecord(glossaryPath(name)), name);
}

/** Entries whose title or anchor matches; an exact title comes first. */
export function findGlossaryEntries(
  entries: GlossaryEntry[],
  query: string,
): GlossaryEntry[] {
  const wanted = normalizeSearchText(query);
  if (wanted === "") return [];
  const exact = entries.filter(
    (entry) =>
      normalizeSearchText(entry.title) === wanted || entry.anchor === query,
  );
  if (exact.length > 0) return exact;
  const starts = entries.filter((entry) =>
    normalizeSearchText(entry.title).startsWith(wanted),
  );
  const contains = entries.filter(
    (entry) =>
      !starts.includes(entry) &&
      normalizeSearchText(entry.title).includes(wanted),
  );
  return [...starts, ...contains];
}
