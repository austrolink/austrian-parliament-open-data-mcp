import type { FilterResult } from "../api/parliament-api.js";
import { reportProgress, throwIfCancelled } from "../api/request-context.js";

export function normalizeSearchText(text: string): string {
  return text
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .toLocaleLowerCase("de-AT")
    .trim();
}

export function textResult(value: unknown) {
  return {
    content: [{ type: "text" as const, text: JSON.stringify(value) }],
  };
}

export function asRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

export function personIdFromPath(path: unknown): string | undefined {
  if (typeof path !== "string") return undefined;
  return /^\/person\/(\d+)$/.exec(path)?.[1];
}

const NAMED_ENTITIES: Readonly<Record<string, string>> = {
  nbsp: " ",
  amp: "&",
  quot: '"',
  apos: "'",
  lt: "<",
  gt: ">",
  auml: "ä",
  ouml: "ö",
  uuml: "ü",
  Auml: "Ä",
  Ouml: "Ö",
  Uuml: "Ü",
  szlig: "ß",
  aacute: "á",
  agrave: "à",
  eacute: "é",
  egrave: "è",
  Eacute: "É",
  iacute: "í",
  oacute: "ó",
  uacute: "ú",
  ccedil: "ç",
  scaron: "š",
  Scaron: "Š",
  ndash: "–",
  mdash: "—",
  minus: "−",
  bdquo: "„",
  ldquo: "“",
  rdquo: "”",
  sbquo: "‚",
  lsquo: "‘",
  rsquo: "’",
  laquo: "«",
  raquo: "»",
  hellip: "…",
  bull: "•",
  middot: "·",
  euro: "€",
  sect: "§",
  para: "¶",
  deg: "°",
  times: "×",
  copy: "©",
  reg: "®",
  trade: "™",
  sup2: "²",
  frac12: "½",
  ensp: " ",
  emsp: " ",
  thinsp: " ",
  shy: "",
  zwnj: "",
};

/** Decodes numeric and common named HTML entities in one pass. */
export function decodeHtmlEntities(value: string): string {
  return value.replace(
    /&(?:#x([0-9a-f]+)|#(\d+)|([a-z][a-z0-9]*));/giu,
    (
      entity,
      hexadecimal: string | undefined,
      decimal: string | undefined,
      name: string | undefined,
    ) => {
      if (name !== undefined) {
        return Object.hasOwn(NAMED_ENTITIES, name)
          ? (NAMED_ENTITIES[name] ?? entity)
          : entity;
      }
      const codePoint = Number.parseInt(
        hexadecimal ?? decimal ?? "",
        hexadecimal === undefined ? 10 : 16,
      );
      return Number.isInteger(codePoint) &&
        codePoint >= 0 &&
        codePoint <= 0x10ffff
        ? String.fromCodePoint(codePoint)
        : " ";
    },
  );
}

export function stripHtml(value: string): string {
  return decodeHtmlEntities(
    value.replace(/<br\s*\/?>/giu, " ").replace(/<[^>]*>/gu, ""),
  ).trim();
}

/**
 * Runs an optional part of a tool result. A failure becomes a warning and the
 * fallback value, so the other parts of the result stay available.
 */
/**
 * The names that a query names: an exact name, else the names with all query
 * words as whole words, else the names that contain all words. "Aktuelle
 * Stunde" does not select "Aktuelle Europastunde", and "Kurz I" does not
 * select "Kurz II".
 */
export function matchNames(names: string[], query: string): string[] {
  const unique = [...new Set(names)];
  const wanted = normalizeSearchText(query);
  const exact = unique.filter((name) => normalizeSearchText(name) === wanted);
  if (exact.length > 0) return exact;
  const terms = wanted.split(/\s+/u).filter(Boolean);
  const words = (name: string) =>
    new Set(normalizeSearchText(name).split(/[^\p{L}\p{N}]+/u));
  const whole = unique.filter((name) => {
    const nameWords = words(name);
    return terms.every((term) => nameWords.has(term));
  });
  if (whole.length > 0) return whole;
  return unique.filter((name) =>
    terms.every((term) => normalizeSearchText(name).includes(term)),
  );
}

export async function optionalPart<T>(
  part: Promise<T>,
  fallback: T,
  label: string,
  warnings: string[],
): Promise<T> {
  try {
    return await part;
  } catch (error) {
    throwIfCancelled();
    warnings.push(
      `${label}: ${error instanceof Error ? error.message : String(error)}`,
    );
    return fallback;
  }
}

export async function mapWithConcurrency<T, U>(
  items: T[],
  concurrency: number,
  mapItem: (item: T) => Promise<U>,
  progressLabel?: string,
): Promise<U[]> {
  if (!Number.isInteger(concurrency) || concurrency < 1) {
    throw new Error("Concurrency must be a positive integer.");
  }

  const results = new Array<U>(items.length);
  let nextIndex = 0;
  let completed = 0;
  let failed = false;
  const workerCount = Math.min(concurrency, items.length);
  await Promise.all(
    Array.from({ length: workerCount }, async () => {
      // After the first error, the call fails; the workers start no new items.
      while (!failed) {
        throwIfCancelled();
        const index = nextIndex;
        nextIndex += 1;
        if (index >= items.length) return;
        const item = items[index];
        if (item === undefined) continue;
        try {
          results[index] = await mapItem(item);
        } catch (error) {
          failed = true;
          throw error;
        }
        completed += 1;
        if (progressLabel !== undefined) {
          reportProgress(`${progressLabel}: ${completed}/${items.length}`);
        }
      }
    }),
  );
  return results;
}

export function getColumnByLabel(
  result: FilterResult,
  row: unknown[],
  label: string,
): unknown {
  const index = result.header.findIndex(
    (column) => column.label === label && column.fieldName === undefined,
  );
  return index < 0 ? undefined : row[index];
}

export function stringValue(value: unknown): string | undefined {
  return typeof value === "string" && value.trim().length > 0
    ? value.trim()
    : undefined;
}

export function groupByKey<T>(
  items: T[],
  keyOf: (item: T) => string,
): Array<{ key: string; items: T[] }> {
  const groups = new Map<string, T[]>();
  for (const item of items) {
    const key = keyOf(item);
    const group = groups.get(key) ?? [];
    group.push(item);
    groups.set(key, group);
  }
  return [...groups].map(([key, groupedItems]) => ({
    key,
    items: groupedItems,
  }));
}

export function nestedRecords(value: unknown): Array<Record<string, unknown>> {
  const records: Array<Record<string, unknown>> = [];
  const visit = (item: unknown): void => {
    if (Array.isArray(item)) {
      for (const child of item) visit(child);
      return;
    }
    const record = asRecord(item);
    if (record === undefined) return;
    records.push(record);
    for (const child of Object.values(record)) visit(child);
  };
  visit(value);
  return records;
}

export function stringArrayValue(value: unknown): string[] {
  if (Array.isArray(value)) {
    return value.filter((item): item is string => typeof item === "string");
  }
  if (typeof value !== "string" || value.trim().length === 0) return [];
  try {
    const parsed = JSON.parse(value) as unknown;
    return Array.isArray(parsed)
      ? parsed.map((item) => String(item))
      : [value.trim()];
  } catch {
    return [value.trim()];
  }
}

export function countBy<T>(
  items: T[],
  keyOf: (item: T) => string | undefined,
): Array<{ key: string; count: number; example: T }> {
  const counts = new Map<string, { key: string; count: number; example: T }>();
  for (const item of items) {
    const key = keyOf(item) ?? "unknown";
    const entry = counts.get(key) ?? { key, count: 0, example: item };
    entry.count += 1;
    counts.set(key, entry);
  }
  return [...counts.values()].sort(
    (left, right) =>
      right.count - left.count || left.key.localeCompare(right.key, "de-AT"),
  );
}
