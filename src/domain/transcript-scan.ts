import { addDays, viennaDate } from "../api/cache.js";
import { getJsonRecord, getOfficialHtml } from "../api/parliament-api.js";
import { throwIfCancelled } from "../api/request-context.js";
import {
  MAX_TRANSCRIPT_RESPONSE_BYTES,
  SESSION_DETAIL_CONCURRENCY,
  TRANSCRIPT_CONCURRENCY,
} from "../shared/constants.js";
import { groupByKey, mapWithConcurrency } from "../shared/values.js";
import type { SessionTarget } from "./sessions.js";
import { sessionKey } from "./sessions.js";
import { searchWebsiteCompletely } from "./site-search.js";
import type { TranscriptReference } from "./transcripts.js";
import {
  createTranscriptPassageReader,
  extractSessionTranscriptReferences,
} from "./transcripts.js";

/** Above this number of hits, the full scan is about as fast. */
const MAX_PREFILTER_HITS = 3000;
/** The website search index can lag behind newly published transcripts. */
const RECENT_SESSION_DAYS = 3;
const PASSAGE_DOCUMENT = /\/[A-Z]_-_\d{2}_\d{2}_\d{2}_\d+\.html$/u;
const SEARCHABLE_TERM = /^[\p{L}\p{N}]+(?:[-'’][\p{L}\p{N}]+)*$/u;
const QUERY_OPERATORS = new Set(["AND", "OR", "NOT", "TO"]);

export interface TranscriptPrefilter {
  /** Whole words or a name, as the tool matches them in the passage text. */
  terms: string;
  chamber?: "national_council" | "federal_council";
}

export interface TranscriptScanOptions<T> {
  sessionTargets: SessionTarget[];
  startDate: string;
  endDate: string;
  prefilter?: TranscriptPrefilter;
  includeReference?: (reference: TranscriptReference) => boolean;
  maxReferences: number;
  inspect: (reference: TranscriptReference, passage: string) => T | undefined;
}

export interface TranscriptSelection {
  method: "website_search" | "all_passages";
  reason?: string;
  websiteSearchHits?: number;
  sessionsWithHits?: number;
  recentSessionsReadCompletely?: number;
}

export interface TranscriptScanResult<T> {
  results: T[];
  sessionsLoaded: number;
  passagesRead: number;
  selection: TranscriptSelection;
}

/**
 * Builds a website search query that finds every passage in which the
 * terms occur as whole words. A trailing wildcard also finds suffixed
 * forms such as genitives. Unusual terms return undefined.
 */
export function prefilterQuery(
  terms: string,
): { query: string; match: "all" | "phrase" } | undefined {
  const words = terms.trim().split(/\s+/u).filter(Boolean);
  if (
    words.length === 0 ||
    words.some(
      (word) => !SEARCHABLE_TERM.test(word) || QUERY_OPERATORS.has(word),
    )
  ) {
    return undefined;
  }
  return words.length === 1
    ? { query: `${words[0]}*`, match: "all" }
    : { query: words.join(" "), match: "phrase" };
}

function documentSessionKey(path: string): string | undefined {
  const match = /^\/dokument\/([IVXLCDM]+|BR)\/(NRSITZ|BRSITZ)\/(\d+)\//u.exec(
    path,
  );
  return match === null ? undefined : `${match[1]}/${match[2]}/${match[3]}`;
}

async function findPassagesWithTerms(
  prefilter: TranscriptPrefilter,
  startDate: string,
  endDate: string,
): Promise<
  | { hitsBySession: Map<string, Set<string>>; total: number }
  | { reason: string }
> {
  const query = prefilterQuery(prefilter.terms);
  if (query === undefined) {
    return {
      reason:
        "The search terms contain characters that the website search cannot match reliably.",
    };
  }
  try {
    const search = await searchWebsiteCompletely(
      {
        ...query,
        categories: ["protocols"],
        startDate,
        endDate,
        ...(prefilter.chamber === undefined
          ? {}
          : { chamber: prefilter.chamber }),
      },
      MAX_PREFILTER_HITS,
    );
    if (!search.complete) {
      return {
        reason: `The website search found ${search.total} passages, too many for a preselection.`,
      };
    }
    const hitsBySession = new Map<string, Set<string>>();
    for (const hit of search.hits) {
      const key =
        hit.documentPath === undefined
          ? undefined
          : documentSessionKey(hit.documentPath);
      if (key === undefined || hit.documentPath === undefined) continue;
      const paths = hitsBySession.get(key) ?? new Set<string>();
      paths.add(hit.documentPath);
      hitsBySession.set(key, paths);
    }
    return { hitsBySession, total: search.total };
  } catch (error) {
    throwIfCancelled();
    return {
      reason: `The website search was unavailable (${error instanceof Error ? error.message : String(error)}).`,
    };
  }
}

function selectSessionReferences(
  references: TranscriptReference[],
  hitPaths: Set<string>,
): TranscriptReference[] {
  // Older protocols can use other document files than the search index.
  // Then the hits cannot select passages, so the whole sitting is read.
  const comparable =
    [...hitPaths].every((path) => PASSAGE_DOCUMENT.test(path)) &&
    references.some((reference) => PASSAGE_DOCUMENT.test(reference.path));
  return comparable
    ? references.filter((reference) => hitPaths.has(reference.path))
    : references;
}

export function transcriptSelectionSummary(
  selection: TranscriptSelection,
): Record<string, unknown> {
  return {
    ...selection,
    explanation:
      selection.method === "website_search"
        ? "The website search selected the passages that contain the term or a related word form. The server read these passages and all passages of the last three days, and matched the text exactly."
        : "The server read every speech passage of the sittings in the range.",
  };
}

/**
 * Reads the speech passages of the given sittings. With a prefilter, the
 * website search selects the passages that contain the terms, so the scan
 * reads only those passages and the sittings of the last days.
 */
export async function scanTranscripts<T>(
  options: TranscriptScanOptions<T>,
): Promise<TranscriptScanResult<T>> {
  const search =
    options.prefilter === undefined
      ? undefined
      : await findPassagesWithTerms(
          options.prefilter,
          options.startDate,
          options.endDate,
        );
  const hitsBySession =
    search !== undefined && "hitsBySession" in search
      ? search.hitsBySession
      : undefined;
  const recentFrom = addDays(viennaDate(), -RECENT_SESSION_DAYS);
  const keyOf = (target: SessionTarget) =>
    sessionKey(target.path) ?? target.path;
  const isRecent = (target: SessionTarget) => target.date >= recentFrom;
  const targets =
    hitsBySession === undefined
      ? options.sessionTargets
      : options.sessionTargets.filter(
          (target) => isRecent(target) || hitsBySession.has(keyOf(target)),
        );

  const referenceGroups = await mapWithConcurrency(
    targets,
    SESSION_DETAIL_CONCURRENCY,
    async (target) => {
      const references = extractSessionTranscriptReferences(
        await getJsonRecord(target.path, { referenceDate: target.date }),
        target.url,
      );
      const hitPaths = hitsBySession?.get(keyOf(target));
      const selected =
        hitPaths === undefined || isRecent(target)
          ? references
          : selectSessionReferences(references, hitPaths);
      return options.includeReference === undefined
        ? selected
        : selected.filter(options.includeReference);
    },
    "Session records",
  );

  const uniqueReferences = new Map<string, TranscriptReference>();
  for (const reference of referenceGroups.flat()) {
    const key = `${reference.personId}\u0000${reference.path}\u0000${reference.fragment ?? ""}`;
    uniqueReferences.set(key, reference);
  }
  if (uniqueReferences.size > options.maxReferences) {
    throw new Error(
      `This date range contains more than ${options.maxReferences} speech references. Narrow the date range and try again.`,
    );
  }

  const resultsByDocument = await mapWithConcurrency(
    groupByKey([...uniqueReferences.values()], (reference) => reference.path),
    TRANSCRIPT_CONCURRENCY,
    async ({ key: path, items }) => {
      const html = await getOfficialHtml(path, MAX_TRANSCRIPT_RESPONSE_BYTES, {
        referenceDate: items[0]?.date,
      });
      const passages = createTranscriptPassageReader(html);
      return items.map((reference) =>
        options.inspect(reference, passages(reference.fragment)),
      );
    },
    "Transcripts",
  );

  return {
    results: resultsByDocument
      .flat()
      .filter((result): result is T => result !== undefined),
    sessionsLoaded: targets.length,
    passagesRead: uniqueReferences.size,
    selection:
      hitsBySession === undefined
        ? {
            method: "all_passages",
            ...(search !== undefined && "reason" in search
              ? { reason: search.reason }
              : {}),
          }
        : {
            method: "website_search",
            websiteSearchHits:
              search !== undefined && "total" in search ? search.total : 0,
            sessionsWithHits: hitsBySession.size,
            recentSessionsReadCompletely:
              options.sessionTargets.filter(isRecent).length,
          },
  };
}
