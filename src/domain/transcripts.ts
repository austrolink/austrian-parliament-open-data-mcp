import { getOfficialHtml, toOfficialUrl } from "../api/parliament-api.js";
import { throwIfCancelled } from "../api/request-context.js";
import {
  MAX_TRANSCRIPT_RESPONSE_BYTES,
  TRANSCRIPT_CONCURRENCY,
} from "../shared/constants.js";
import { officialDate } from "../shared/dates.js";
import {
  asRecord,
  groupByKey,
  mapWithConcurrency,
  normalizeSearchText,
  stripHtml,
} from "../shared/values.js";
import { pageRecord, sessionSections } from "./sessions.js";

function transcriptSearchExcerpt(
  text: string,
  queryTerms: string[],
): string | undefined {
  const normalizedText = normalizeSearchText(text);
  if (!queryTerms.every((term) => normalizedText.includes(term)))
    return undefined;

  const words = [...text.matchAll(/[\p{L}\p{N}_]+/gu)];
  const firstMatch = words.find((word) =>
    queryTerms.some((term) =>
      normalizeSearchText(word[0] ?? "").includes(term),
    ),
  );
  if (firstMatch?.index === undefined) return text.slice(0, 320);

  const start = Math.max(0, firstMatch.index - 140);
  const end = Math.min(
    text.length,
    firstMatch.index + (firstMatch[0]?.length ?? 0) + 180,
  );
  return text.slice(start, end);
}

export interface TranscriptReference {
  personId: string;
  speaker: string;
  path: string;
  fragment: string | undefined;
  title: string | undefined;
  videoUrl: string | undefined;
  date: string | undefined;
  session: string | undefined;
  sessionUrl: string;
}

export function extractSessionTranscriptReferences(
  payload: unknown,
  sessionUrl: string,
): TranscriptReference[] {
  const page = pageRecord(payload);
  const references: TranscriptReference[] = [];

  for (const section of sessionSections(payload)) {
    const citation =
      typeof section.zitation === "string"
        ? section.zitation
        : typeof page?.zitation === "string"
          ? page.zitation
          : undefined;
    const sessionDate =
      officialDate(section.einlangen) ?? officialDate(page?.einlangen);
    if (!Array.isArray(section.stages)) continue;

    for (const rawStage of section.stages) {
      const stage = asRecord(rawStage);
      const date = officialDate(stage?.date) ?? sessionDate;
      const speechData = asRecord(asRecord(stage?.reden)?.data);
      if (!Array.isArray(speechData?.rows)) continue;

      for (const rawRow of speechData.rows) {
        if (!Array.isArray(rawRow) || typeof rawRow[0] !== "string") continue;
        const personId = /href=["']\/person\/(\d+)["']/u.exec(rawRow[0])?.[1];
        const speaker = stripHtml(rawRow[0]);
        if (personId === undefined || speaker.length === 0) continue;
        const transcriptItems = Array.isArray(rawRow[2]) ? rawRow[2] : [];

        for (const rawTranscript of transcriptItems) {
          const transcript = asRecord(rawTranscript);
          const officialUrl = toOfficialUrl(transcript?.url);
          if (officialUrl === undefined) continue;
          const parsedUrl = new URL(officialUrl);
          if (!/^\/dokument\/[A-Za-z0-9/_.-]+\.html$/u.test(parsedUrl.pathname))
            continue;
          const video = asRecord(rawRow[3]);
          references.push({
            personId,
            speaker,
            path: parsedUrl.pathname,
            fragment:
              parsedUrl.hash.length > 1 ? parsedUrl.hash.slice(1) : undefined,
            title:
              typeof transcript?.title === "string"
                ? transcript.title
                : undefined,
            videoUrl: toOfficialUrl(video?.url),
            date,
            session: citation,
            sessionUrl,
          });
        }
      }
    }
  }

  return references;
}

export interface TranscriptSearchFailure {
  transcriptUrl: string;
  error: string;
}

export interface TranscriptSearchOutcome {
  matches: Array<Record<string, unknown>>;
  checkedPassages: number;
  failures: TranscriptSearchFailure[];
}

export async function searchTranscriptCandidates(
  candidates: Array<Record<string, unknown>>,
  queryTerms: string[],
): Promise<TranscriptSearchOutcome> {
  const groups = groupByKey(
    candidates,
    (item) => new URL(String(item.protocolUrl)).pathname,
  );
  const resultsByPage = await mapWithConcurrency(
    groups,
    TRANSCRIPT_CONCURRENCY,
    async ({ key: path, items }) => {
      let html: string;
      try {
        html = await getOfficialHtml(path, MAX_TRANSCRIPT_RESPONSE_BYTES, {
          referenceDate: officialDate(items[0]?.date),
        });
      } catch (error) {
        throwIfCancelled();
        const message = error instanceof Error ? error.message : String(error);
        return {
          matches: [],
          checkedPassages: 0,
          failures: items.flatMap((item) =>
            typeof item.protocolUrl === "string"
              ? [{ transcriptUrl: item.protocolUrl, error: message }]
              : [],
          ),
        };
      }

      const passages = createTranscriptPassageReader(html);
      const matches: Array<Record<string, unknown>> = [];
      const failures: TranscriptSearchFailure[] = [];
      for (const item of items) {
        const transcriptUrl = String(item.protocolUrl);
        try {
          const url = new URL(transcriptUrl);
          const transcriptText = passages(
            url.hash.length > 1 ? url.hash.slice(1) : undefined,
          );
          const excerpt = transcriptSearchExcerpt(transcriptText, queryTerms);
          if (excerpt !== undefined) {
            matches.push({
              ...item,
              matchedIn: ["transcript"],
              transcriptTextReviewed: true,
              transcriptExcerpt: excerpt,
            });
          }
        } catch (error) {
          failures.push({
            transcriptUrl,
            error: error instanceof Error ? error.message : String(error),
          });
        }
      }
      return {
        matches,
        checkedPassages: items.length - failures.length,
        failures,
      };
    },
    "Transcripts",
  );

  return {
    matches: resultsByPage.flatMap((result) => result.matches),
    checkedPassages: resultsByPage.reduce(
      (total, result) => total + result.checkedPassages,
      0,
    ),
    failures: resultsByPage.flatMap((result) => result.failures),
  };
}

export function stripTranscriptHtml(html: string): string {
  return stripHtml(
    html
      .replace(/<script\b[^>]*>[\s\S]*?<\/script\s*>/giu, " ")
      .replace(/<style\b[^>]*>[\s\S]*?<\/style\s*>/giu, " ")
      .replace(/<head\b[^>]*>[\s\S]*?<\/head\s*>/giu, " ")
      .replace(
        /<(?:nav|header|footer)\b[^>]*>[\s\S]*?<\/(?:nav|header|footer)\s*>/giu,
        " ",
      )
      .replace(
        /<\/?(?:p|div|li|h[1-6]|section|article|tr|blockquote)\b[^>]*>/giu,
        " ",
      )
      .replace(/<!--[\s\S]*?-->/gu, " "),
  )
    .replace(/\s+/gu, " ")
    .trim();
}

/**
 * Indexes anchors and speech sections once per document. Full protocols
 * contain more than a hundred speeches, so per-passage scans of the whole
 * document would dominate cached searches.
 */
export function createTranscriptPassageReader(
  html: string,
): (fragment: string | undefined) => string {
  let anchors: Map<string, { index: number; length: number }> | undefined;
  let sectionStarts: number[] | undefined;
  const sectionEnds = new Map<number, number>();
  const passages = new Map<string, string>();
  let wholeDocument: string | undefined;

  const findAnchor = (fragment: string) => {
    if (anchors === undefined) {
      anchors = new Map();
      const attributes =
        /\b(?:id|name)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>"']+)(?=[\s>]))/giu;
      let match: RegExpExecArray | null;
      while ((match = attributes.exec(html)) !== null) {
        const value = (match[1] ?? match[2] ?? match[3] ?? "").toLowerCase();
        if (!anchors.has(value)) {
          anchors.set(value, { index: match.index, length: match[0].length });
        }
      }
    }
    return anchors.get(fragment.toLowerCase());
  };

  const sectionStartBefore = (index: number): number => {
    if (sectionStarts === undefined) {
      sectionStarts = [];
      const sectionOpening =
        /<div\b[^>]*\bclass\s*=\s*(?:"[^"]*\bWordSection[^"]*"|'[^']*\bWordSection[^']*'|[^\s>]*\bWordSection[^\s>]*)[^>]*>/giu;
      let match: RegExpExecArray | null;
      while ((match = sectionOpening.exec(html)) !== null) {
        sectionStarts.push(match.index);
      }
    }
    let low = 0;
    let high = sectionStarts.length - 1;
    let found = -1;
    while (low <= high) {
      const middle = (low + high) >> 1;
      const start = sectionStarts[middle] ?? Number.POSITIVE_INFINITY;
      if (start < index) {
        found = start;
        low = middle + 1;
      } else {
        high = middle - 1;
      }
    }
    return found;
  };

  const sectionEndAfter = (sectionStart: number): number => {
    const cached = sectionEnds.get(sectionStart);
    if (cached !== undefined) return cached;
    const divTags = /<\/?div\b[^>]*>/giu;
    divTags.lastIndex = sectionStart;
    let depth = 0;
    let sectionEnd = -1;
    let match: RegExpExecArray | null;
    while ((match = divTags.exec(html)) !== null) {
      if (match[0].startsWith("</")) {
        depth -= 1;
      } else if (!match[0].endsWith("/>")) {
        depth += 1;
      }
      if (depth === 0) {
        sectionEnd = divTags.lastIndex;
        break;
      }
    }
    sectionEnds.set(sectionStart, sectionEnd);
    return sectionEnd;
  };

  const extract = (fragment: string): string => {
    const anchor = findAnchor(fragment);
    if (anchor === undefined) {
      throw new Error(
        "The transcript reference fragment was not found in the official document.",
      );
    }

    const sectionStart = sectionStartBefore(anchor.index);
    if (sectionStart < 0) {
      const tagStart = html.lastIndexOf("<", anchor.index);
      const nextSpeechMarker =
        /<p\b[^>]*\bclass\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))[^>]*>/giu;
      nextSpeechMarker.lastIndex = anchor.index + anchor.length;
      let nextSpeech: RegExpExecArray | null = null;
      let marker: RegExpExecArray | null;
      while ((marker = nextSpeechMarker.exec(html)) !== null) {
        const classes = (marker[1] ?? marker[2] ?? marker[3] ?? "").split(
          /\s+/u,
        );
        if (
          classes.includes("randnummer") &&
          !classes.includes("randnummer-placeholder-value")
        ) {
          nextSpeech = marker;
          break;
        }
      }
      return stripTranscriptHtml(
        html.slice(
          tagStart < 0 ? anchor.index : tagStart,
          nextSpeech?.index ?? html.length,
        ),
      );
    }

    const sectionEnd = sectionEndAfter(sectionStart);
    if (sectionEnd < 0) {
      throw new Error("The transcript speech section could not be isolated.");
    }
    return stripTranscriptHtml(html.slice(sectionStart, sectionEnd));
  };

  return (fragment) => {
    if (fragment === undefined) {
      wholeDocument ??= stripTranscriptHtml(html);
      return wholeDocument;
    }
    const cached = passages.get(fragment);
    if (cached !== undefined) return cached;
    const passage = extract(fragment);
    passages.set(fragment, passage);
    return passage;
  };
}

export function extractTranscriptPassage(
  html: string,
  fragment: string | undefined,
): string {
  return createTranscriptPassageReader(html)(fragment);
}

export function extractTranscriptPersonMention(
  text: string,
  surname: string,
):
  | { occurrences: number; excerpt: string; candidateLabels: string[] }
  | undefined {
  const escapedSurname = surname.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
  const surnamePattern = new RegExp(
    `(?<![\\p{L}\\p{N}_])${escapedSurname}(?![\\p{L}\\p{N}_])`,
    "giu",
  );
  let firstIndex = -1;
  let occurrences = 0;
  let match: RegExpExecArray | null;
  while ((match = surnamePattern.exec(text)) !== null) {
    if (firstIndex < 0) firstIndex = match.index;
    occurrences += 1;
  }
  if (firstIndex < 0) return undefined;

  const excerptStart = Math.max(0, firstIndex - 120);
  const excerptEnd = Math.min(text.length, firstIndex + surname.length + 160);
  const excerpt = text.slice(excerptStart, excerptEnd);
  const compoundLabelPattern = new RegExp(
    `(?<![\\p{L}\\p{N}])((?:\\p{Lu}[\\p{L}\\p{M}'’.-]*\\s+){0,2}\\p{Lu}[\\p{L}\\p{M}'’.-]*-${escapedSurname})(?![\\p{L}\\p{N}])`,
    "gu",
  );
  const candidateLabels = [
    ...new Set(
      [...text.matchAll(compoundLabelPattern)]
        .map((candidate) =>
          candidate[1]
            ?.replace(/^(?:Der|Die|Das|Ein|Eine|Einen|Einem|Einer)\s+/u, "")
            .trim(),
        )
        .filter((candidate): candidate is string => candidate !== undefined),
    ),
  ];

  return { occurrences, excerpt, candidateLabels };
}

export function excludeAttributedInterjections(text: string): string {
  return text.replace(
    /\(\s*(?:(?:Zwischenruf|Zuruf)\s+(?:des|der)\s+)?(?:Abg\.|Abgeordnete?r|Bundesrat)\s+[^():]+:\s*[^()]*\)/giu,
    " ",
  );
}

export function countWordOccurrences(text: string, word: string): number {
  const escapedWord = word.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
  const expression = new RegExp(
    `(?<![\\p{L}\\p{N}_])${escapedWord}(?![\\p{L}\\p{N}_])`,
    "giu",
  );
  return [...text.matchAll(expression)].length;
}

export function findWording(text: string, query: string): string | undefined {
  const words = query
    .trim()
    .split(/\s+/u)
    .filter(Boolean)
    .map((word) => word.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&"));
  if (words.length === 0) return undefined;
  const match = new RegExp(
    `(?<![\\p{L}\\p{N}_])${words.join("\\s+")}(?![\\p{L}\\p{N}_])`,
    "iu",
  ).exec(text);
  if (match === null) return undefined;
  const start = Math.max(0, match.index - 160);
  const end = Math.min(text.length, match.index + match[0].length + 160);
  return `${start > 0 ? "…" : ""}${text.slice(start, end)}${end < text.length ? "…" : ""}`;
}
