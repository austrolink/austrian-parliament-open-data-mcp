import { addDays, viennaDate } from "../api/cache.js";
import {
  getJsonRecord,
  getOfficialHtml,
  toOfficialUrl,
} from "../api/parliament-api.js";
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
  /** The scan reads at most this many transcript documents. */
  maxDocuments: number;
  /** Read only the words of the speakers; see TranscriptPassageOptions. */
  speechOnly?: boolean;
  inspect: (reference: TranscriptReference, passage: string) => T | undefined;
}

/** A sitting record or transcript passage that the scan could not read. */
export interface TranscriptScanFailure {
  url: string;
  error: string;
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
  /** Records and passages that failed; the results do not include them. */
  failures: TranscriptScanFailure[];
}

/**
 * Builds a website search query that finds every passage in which the
 * terms occur as whole words. A trailing wildcard also finds suffixed
 * forms such as genitives. The search splits words at hyphens and finds
 * nothing for a wildcard after a hyphenated word, so it searches the
 * longest part of such a word. Unusual terms return undefined.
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
  if (words.length > 1) return { query: words.join(" "), match: "phrase" };
  const parts = (words[0] ?? "").split(/[-'’]/u);
  const longest = parts.reduce(
    (best, part) => (part.length > best.length ? part : best),
    "",
  );
  return longest.length < 3
    ? undefined
    : { query: `${longest}*`, match: "all" };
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

/**
 * The website search indexes each single speech, so its hits select the
 * passages of sittings that have single-speech documents. It indexes full
 * protocols by page and sometimes with another date, so a full protocol
 * without hits can still contain the terms; the scan reads all of it.
 */
function selectSessionReferences(
  references: TranscriptReference[],
  hitPaths: Set<string> | undefined,
): TranscriptReference[] {
  if (!references.every((reference) => PASSAGE_DOCUMENT.test(reference.path))) {
    return references;
  }
  return hitPaths === undefined
    ? []
    : references.filter((reference) => hitPaths.has(reference.path));
}

/** Result fields that report the records and passages that failed. */
export function scanFailureFields(
  failures: TranscriptScanFailure[],
): Record<string, unknown> {
  return failures.length === 0
    ? {}
    : {
        complete: false,
        failedReads: failures.length,
        failures: failures.slice(0, 10),
        failureNote:
          "Some sitting records or transcript passages could not be read. The results do not include them, so the counts can be too low.",
      };
}

export function transcriptSelectionSummary(
  selection: TranscriptSelection,
): Record<string, unknown> {
  return {
    ...selection,
    explanation:
      selection.method === "website_search"
        ? "The website search selected the single-speech passages that contain the term or a related word form. The server read these passages, all passages of the last three days, and the full protocols of older sittings, which the website search does not index reliably. It matched the text exactly."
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
  // Each record shows whether the sitting has single-speech documents.
  const targets = options.sessionTargets;

  const failures: TranscriptScanFailure[] = [];
  const failed = (url: string, error: unknown): void => {
    throwIfCancelled();
    failures.push({
      url,
      error: error instanceof Error ? error.message : String(error),
    });
  };

  const referenceGroups = await mapWithConcurrency(
    targets,
    SESSION_DETAIL_CONCURRENCY,
    async (target) => {
      let record: Record<string, unknown>;
      try {
        record = await getJsonRecord(target.path, {
          referenceDate: target.date,
        });
      } catch (error) {
        failed(target.url, error);
        return [];
      }
      const references = extractSessionTranscriptReferences(record, target.url);
      const selected =
        hitsBySession === undefined || isRecent(target)
          ? references
          : selectSessionReferences(
              references,
              hitsBySession.get(keyOf(target)),
            );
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
  const documents = new Set(
    [...uniqueReferences.values()].map((reference) => reference.path),
  );
  if (documents.size > options.maxDocuments) {
    throw new Error(
      `This date range needs more than ${options.maxDocuments} transcript documents. Narrow the date range and try again.`,
    );
  }

  const resultsByDocument = await mapWithConcurrency(
    groupByKey([...uniqueReferences.values()], (reference) => reference.path),
    TRANSCRIPT_CONCURRENCY,
    async ({ key: path, items }) => {
      const documentUrl = toOfficialUrl(path) ?? path;
      let html: string;
      try {
        html = await getOfficialHtml(path, MAX_TRANSCRIPT_RESPONSE_BYTES, {
          referenceDate: items[0]?.date,
        });
      } catch (error) {
        failed(documentUrl, error);
        return [];
      }
      const passages = createTranscriptPassageReader(html, {
        speechOnly: options.speechOnly === true,
      });
      return items.map((reference) => {
        try {
          return options.inspect(reference, passages(reference.fragment));
        } catch (error) {
          failed(
            reference.fragment === undefined
              ? documentUrl
              : `${documentUrl}#${reference.fragment}`,
            error,
          );
          return undefined;
        }
      });
    },
    "Transcripts",
  );

  return {
    results: resultsByDocument
      .flat()
      .filter((result): result is T => result !== undefined),
    sessionsLoaded: targets.length,
    passagesRead: uniqueReferences.size,
    failures,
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
