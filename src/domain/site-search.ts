import { addDays, HOUR_MS, viennaDate } from "../api/cache.js";
import {
  PARLIAMENT_ORIGIN,
  searchWebsitePage,
  toOfficialUrl,
} from "../api/parliament-api.js";
import { DOCUMENT_TYPES } from "../data/document-types.js";
import {
  asRecord,
  normalizeSearchText,
  stringValue,
  stripHtml,
} from "../shared/values.js";

export const SITE_SEARCH_CATEGORIES = {
  records: "Verhandlungsgegenstände",
  participation: "Beteiligung",
  protocols: "Protokolle",
  press_releases: "Parlamentskorrespondenz",
  eu_documents: "EU-Vorlagen",
  eu_dossiers: "Dossiers EU & Internationales",
  other_documents: "Sonstige Dokumente",
  news: "News",
  expert_information: "Fachinfos",
  agendas_and_lists: "Tagesordnungen und Listen",
  appointments: "Termine",
  biographies: "Biografien",
  general_information: "Allgemeine Informationen",
  freedom_of_information: "Veröffentlichungen isD Informationsfreiheit",
  podcasts: "Podcasts",
  videos: "Videos",
  legal_monitoring: "Rechtsmonitorings",
} as const;

export const SITE_SEARCH_TOPICS = [
  "Arbeit",
  "Außenpolitik",
  "Bildung",
  "Budget und Finanzen",
  "Europäische Union",
  "Familie und Generationen",
  "Frauen und Gleichbehandlung",
  "Gesundheit und Ernährung",
  "Information und Medien",
  "Inneres und Recht",
  "Innovation, Technologie und Forschung",
  "Klima, Umwelt und Energie",
  "Kultur",
  "Landesverteidigung",
  "Land- und Forstwirtschaft",
  "Parlament und Demokratie",
  "Soziales",
  "Sport",
  "Verkehr und Infrastruktur",
  "Wirtschaft",
] as const;

export type SiteSearchCategory = keyof typeof SITE_SEARCH_CATEGORIES;
export type SiteSearchTopic = (typeof SITE_SEARCH_TOPICS)[number];

export interface SiteSearchOptions {
  query: string;
  categories?: SiteSearchCategory[];
  documentTypes?: string[];
  topics?: SiteSearchTopic[];
  startDate?: string;
  endDate?: string;
  chamber?: "national_council" | "federal_council";
  legislativePeriod?: string;
  match?: "all" | "any" | "phrase";
  titleOnly?: boolean;
}

export interface SiteSearchHit {
  title: string;
  url: string;
  date: string | undefined;
  categories: string[];
  type: string | undefined;
  snippet: string | undefined;
  documentPath: string | undefined;
}

export interface SiteSearchResult {
  total: number;
  hits: SiteSearchHit[];
}

const EARLIEST_SEARCH_DATE = "1945-01-01";
const MAX_SNIPPET_LENGTH = 300;

export function websiteSearchUrl(query: string): string {
  return `${PARLIAMENT_ORIGIN}/suche?searchMainNav=${encodeURIComponent(query)}`;
}

/** UTC instant at which the given calendar day starts in Vienna. */
export function viennaDayStartUtc(date: string): string {
  const midnight = Date.parse(`${date}T00:00:00.000Z`);
  for (const offsetHours of [1, 2]) {
    const instant = midnight - offsetHours * HOUR_MS;
    if (viennaDate(instant) === date && viennaDate(instant - 1) !== date) {
      return new Date(instant).toISOString();
    }
  }
  return new Date(midnight).toISOString();
}

export function viennaDayEndUtc(date: string): string {
  return new Date(
    Date.parse(viennaDayStartUtc(addDays(date, 1))) - 1,
  ).toISOString();
}

/**
 * Accepts document type codes such as AB or KOMMUSA, or words of their
 * German names such as "Rechnungshof". Returns the codes or an error text.
 */
export function resolveDocumentTypes(
  values: string[],
): { codes: string[] } | { error: string } {
  const codes: string[] = [];
  for (const value of values) {
    const trimmed = value.trim();
    const code = Object.keys(DOCUMENT_TYPES).find(
      (candidate) => candidate.toUpperCase() === trimmed.toUpperCase(),
    );
    if (code !== undefined) {
      codes.push(code);
      continue;
    }
    const terms = normalizeSearchText(trimmed).split(/\s+/u).filter(Boolean);
    const matches = Object.entries(DOCUMENT_TYPES).filter(([, label]) =>
      terms.every((term) => normalizeSearchText(label).includes(term)),
    );
    if (matches.length === 1 && matches[0] !== undefined) {
      codes.push(matches[0][0]);
      continue;
    }
    const examples = (matches.length > 0 ? matches : [])
      .slice(0, 12)
      .map(([candidate, label]) => `${candidate} (${label})`)
      .join(", ");
    return {
      error:
        matches.length > 1
          ? `The document type "${value}" matches several types: ${examples}. Use one code.`
          : `Unknown document type "${value}". Use a code such as AB (answer to an inquiry), AUB (committee report), BRH (Rechnungshof report), or KOMMUSA (investigative committee communiqué).`,
    };
  }
  return { codes: [...new Set(codes)] };
}

export function siteSearchBody(
  options: SiteSearchOptions,
  today = viennaDate(),
): Record<string, unknown> {
  const body: Record<string, unknown> = {
    searchType: [options.match ?? "all"],
    searchScope: [options.titleOnly === true ? "title" : "all"],
    "s.sm.query": options.query,
  };
  if (options.categories !== undefined && options.categories.length > 0) {
    body.category = options.categories.map(
      (category) => SITE_SEARCH_CATEGORIES[category],
    );
  }
  if (options.documentTypes !== undefined && options.documentTypes.length > 0) {
    body.doktyp = options.documentTypes;
  }
  if (options.topics !== undefined && options.topics.length > 0) {
    body.thema = options.topics;
  }
  if (options.chamber !== undefined) {
    body.gremium = [
      options.chamber === "national_council" ? "Nationalrat" : "Bundesrat",
    ];
  }
  if (options.legislativePeriod !== undefined) {
    body.gp_liste = [options.legislativePeriod];
  }
  if (options.startDate !== undefined || options.endDate !== undefined) {
    body.date_range = [
      viennaDayStartUtc(options.startDate ?? EARLIEST_SEARCH_DATE),
      viennaDayEndUtc(options.endDate ?? today),
    ];
  }
  return body;
}

function absoluteUrl(link: string): string | undefined {
  const official = toOfficialUrl(link);
  if (official !== undefined) return official;
  try {
    const url = new URL(link, PARLIAMENT_ORIGIN);
    return url.protocol === "https:" ? url.toString() : undefined;
  } catch {
    return undefined;
  }
}

// Page controls that the website search indexes as text.
const SNIPPET_BOILERPLATE =
  /\s*Exportieren Exportmöglichkeiten(?: JSON(?: Exportieren(?: Details(?: zur(?: Schnittstelle)?)?)?)?)?\s*/gu;

/**
 * Plain snippet text without page controls and without a part that only
 * repeats the title.
 */
function snippet(value: unknown, title: string): string | undefined {
  const text = stringValue(value);
  if (text === undefined) return undefined;
  const plain = stripHtml(text)
    .replace(/\s+/gu, " ")
    .split("...")
    .map((part) => part.replace(SNIPPET_BOILERPLATE, " ").trim())
    .filter((part, index, parts) =>
      index === 0 || index === parts.length - 1
        ? part !== title
        : part !== "" && part !== title,
    )
    .join("...")
    .trim();
  if (plain.replace(/\.\.\./gu, "").trim().length === 0) return undefined;
  return plain.length > MAX_SNIPPET_LENGTH
    ? `${plain.slice(0, MAX_SNIPPET_LENGTH).trimEnd()}…`
    : plain;
}

export function parseSiteSearchHit(row: unknown): SiteSearchHit | undefined {
  const record = asRecord(row);
  const link = stringValue(record?.link);
  const url = link === undefined ? undefined : absoluteUrl(link);
  if (record === undefined || url === undefined) return undefined;
  const timestamp = Date.parse(stringValue(record.datetime) ?? "");
  const parsedUrl = new URL(url);
  const title = stripHtml(stringValue(record.title) ?? parsedUrl.pathname);
  return {
    title,
    url,
    date: Number.isNaN(timestamp) ? undefined : viennaDate(timestamp),
    categories: Array.isArray(record.category)
      ? record.category.filter(
          (category): category is string => typeof category === "string",
        )
      : [],
    type: stringValue(record.item_type) ?? stringValue(record.type),
    snippet: snippet(record.description, title),
    documentPath:
      parsedUrl.origin === PARLIAMENT_ORIGIN &&
      parsedUrl.pathname.startsWith("/dokument/")
        ? parsedUrl.pathname
        : undefined,
  };
}

export async function searchWebsite(
  options: SiteSearchOptions,
  page = 1,
  pageSize = 10,
): Promise<SiteSearchResult> {
  const today = viennaDate();
  // Results for a finished period change rarely; current results change often.
  const referenceDate =
    options.endDate !== undefined && options.endDate < addDays(today, -1)
      ? options.endDate
      : undefined;
  const payload = await searchWebsitePage(
    siteSearchBody(options, today),
    page,
    pageSize,
    { referenceDate },
  );
  const hits = payload.rows
    .map(parseSiteSearchHit)
    .filter((hit): hit is SiteSearchHit => hit !== undefined)
    .filter(
      (hit) =>
        hit.date === undefined ||
        ((options.startDate === undefined || hit.date >= options.startDate) &&
          (options.endDate === undefined || hit.date <= options.endDate)),
    );
  return { total: payload.count, hits };
}

/** Reads every page of a search, unless it has more than `maxHits` hits. */
export async function searchWebsiteCompletely(
  options: SiteSearchOptions,
  maxHits: number,
  pageSize = 1000,
): Promise<SiteSearchResult & { complete: boolean }> {
  const first = await searchWebsite(options, 1, pageSize);
  if (first.total > maxHits) return { ...first, complete: false };
  const hits = [...first.hits];
  for (let page = 2; (page - 1) * pageSize < first.total; page += 1) {
    hits.push(...(await searchWebsite(options, page, pageSize)).hits);
  }
  return { total: first.total, hits, complete: true };
}
