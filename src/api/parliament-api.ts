import {
  addDays,
  cacheKey,
  currentListTtlMs,
  HOUR_MS,
  MAX_CACHE_TTL_MS,
  MINUTE_MS,
  recencyTtlMs,
  recordPlenaryDates,
  responseCache,
  viennaDate,
} from "./cache.js";
import type { CacheEntry } from "./cache.js";
import { requestRateLimiter, sleep } from "./rate-limit.js";
import { currentAbortSignal } from "./request-context.js";
import {
  isRetryableStatus,
  isTransientNetworkError,
  retryDelayMs,
} from "./retry.js";
import { USER_AGENT } from "../package-info.js";

export const PARLIAMENT_ORIGIN = "https://www.parlament.gv.at";

const REQUEST_TIMEOUT_MS = 20_000;
const LINK_CHECK_TIMEOUT_MS = 10_000;
const LINK_CHECK_CONCURRENCY = 8;
const MAX_SITE_SEARCH_RESPONSE_BYTES = 8 * 1024 * 1024;
const FAILED_LINK_CHECK_TTL_MS = MINUTE_MS;
const STABLE_LIST_TTL_MS = 12 * HOUR_MS;
const STABLE_LIST_IDS = new Set([10400, 250, 2008, 402, 403, 1717, 10401]);
const PLENARY_INDEX_LIST_IDS = new Set([211, 11070]);
const DATE_FILTER_DIMENSIONS = new Set(["DATUM", "DATUM_VON", "DATERANGE"]);
const PLENARY_SESSIONS_LIST_ID = 11070;
const SESSION_RECORD_PATH =
  /^\/(?:gegenstand|sitzunghis)\/(?:[IVXLCDM]+|BR|BV)\/(?:NRSITZ|BRSITZ|BVSITZ)\/\d+$/u;
const OFFICIAL_DOCUMENT_PATH = /^\/dokument\/[A-Za-z0-9/_.-]+\.html$/u;

export interface FilterColumn {
  label: string;
  fieldName?: string;
}

export interface FilterResult {
  count: number;
  header: FilterColumn[];
  rows: unknown[][];
}

export interface OfficialLinkCheck {
  url: string;
  reachable: boolean;
  httpStatus?: number;
  error?: string;
  fromCache?: boolean;
}

/** The sitting or record date that a request concerns; it sets the cache lifetime. */
export interface CacheHint {
  referenceDate?: string | undefined;
}

export interface CachedRequest<T> {
  key: string;
  url: URL;
  init: RequestInit;
  maxBytes: number;
  parse: (body: string) => T;
  ttlMs: (body: string, lastModified: string | undefined) => number;
  revalidate?: boolean;
  /**
   * The website delays filter lists and record pages after a burst of
   * requests. It serves transcript documents without delay.
   */
  rateLimited?: boolean;
  failure: (status: number) => string;
  tooLarge: string;
  empty: string;
  onStored?: (entry: CacheEntry) => void;
}

/**
 * One fetch serves all callers that ask for the same response at the same
 * time. It stops only when every waiting caller has cancelled.
 */
interface PendingRequest {
  promise: Promise<{ body: string; value: unknown }>;
  controller: AbortController;
  waiters: number;
}

const pendingRequests = new Map<string, PendingRequest>();

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function requestSignal(
  timeoutMs: number,
  cancellation: AbortSignal | undefined,
): AbortSignal {
  const timeout = AbortSignal.timeout(timeoutMs);
  return cancellation === undefined
    ? timeout
    : AbortSignal.any([timeout, cancellation]);
}

/** The MCP SDK aborts with the text of the client's reason, not an Error. */
function abortError(reason: unknown): Error {
  if (reason instanceof Error && reason.name === "AbortError") return reason;
  return new DOMException(
    reason instanceof Error
      ? reason.message
      : String(reason ?? "The operation was aborted."),
    "AbortError",
  );
}

/** Waits for the promise, or rejects at once when the signal aborts. */
function untilAborted<T>(
  promise: Promise<T>,
  signal: AbortSignal | undefined,
): Promise<T> {
  if (signal === undefined) return promise;
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => {
      reject(abortError(signal.reason));
    };
    if (signal.aborted) {
      onAbort();
      return;
    }
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener("abort", onAbort);
        resolve(value);
      },
      (error: unknown) => {
        signal.removeEventListener("abort", onAbort);
        reject(error as Error);
      },
    );
  });
}

function officialDateText(isoDate: string): string {
  return isoDate.split("-").reverse().join(".");
}

function parseJson(text: string, url: URL): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch (error) {
    throw new Error(`Parliament API returned invalid JSON (${url.pathname}).`, {
      cause: error,
    });
  }
}

async function readLimitedText(
  response: Response,
  request: Pick<CachedRequest<unknown>, "maxBytes" | "tooLarge" | "empty">,
): Promise<string> {
  const contentLength = response.headers.get("content-length");
  if (contentLength !== null && Number(contentLength) > request.maxBytes) {
    await response.body?.cancel().catch(() => undefined);
    throw new Error(request.tooLarge);
  }
  if (response.body === null) {
    throw new Error(request.empty);
  }

  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      totalBytes += value.byteLength;
      if (totalBytes > request.maxBytes) {
        await reader.cancel();
        throw new Error(request.tooLarge);
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks, totalBytes).toString("utf8");
}

function storeResponse<T>(
  request: CachedRequest<T>,
  body: string,
  etag: string | undefined,
  lastModified: string | undefined,
): void {
  const storedAt = Date.now();
  const ttlMs = Math.min(
    MAX_CACHE_TTL_MS,
    Math.max(0, request.ttlMs(body, lastModified)),
  );
  const entry: CacheEntry = {
    body,
    storedAt,
    expiresAt: storedAt + ttlMs,
    ...(etag === undefined ? {} : { etag }),
    ...(lastModified === undefined ? {} : { lastModified }),
  };
  responseCache.set(request.key, entry);
  request.onStored?.(entry);
}

/**
 * Fetches a URL and repeats the request after a temporary failure, such as a
 * reset connection or HTTP 503. Each attempt has its own timeout and passes
 * the rate limiter again. A cancelled tool call stops the waits at once.
 */
// The server reads only from the Parliament and the RIS, also after redirects.
const ALLOWED_ORIGINS = new Set([PARLIAMENT_ORIGIN, "https://data.bka.gv.at"]);
const MAX_REDIRECTS = 5;

function allowedUrl(value: URL | string, base?: URL): URL {
  const url = new URL(value, base);
  if (!ALLOWED_ORIGINS.has(url.origin)) {
    throw new Error(
      `The server reads only from ${[...ALLOWED_ORIGINS].join(" and ")}, not from ${url.origin}.`,
    );
  }
  return url;
}

async function fetchAllowed(
  url: URL | string,
  init: RequestInit,
): Promise<Response> {
  let current = allowedUrl(url);
  let request = init;
  for (let redirects = 0; ; redirects += 1) {
    const response = await fetch(current, { ...request, redirect: "manual" });
    const location = response.headers.get("location");
    if (response.status < 300 || response.status > 399 || location === null) {
      return response;
    }
    await response.body?.cancel().catch(() => undefined);
    if (redirects >= MAX_REDIRECTS) {
      throw new Error(`Too many redirects (${current.href}).`);
    }
    current = allowedUrl(location, current);
    if (
      response.status === 303 ||
      ((response.status === 301 || response.status === 302) &&
        request.method === "POST")
    ) {
      const headers = new Headers(request.headers);
      headers.delete("Content-Type");
      request = { ...request, method: "GET", headers, body: null };
    }
  }
}

async function fetchWithRetry(
  url: URL | string,
  init: RequestInit,
  timeoutMs: number,
  rateLimited: boolean,
  signal: AbortSignal | undefined,
): Promise<Response> {
  for (let attempt = 1; ; attempt += 1) {
    if (rateLimited) await requestRateLimiter.acquire(signal);
    let delay: number | undefined;
    try {
      const response = await fetchAllowed(url, {
        ...init,
        signal: requestSignal(timeoutMs, signal),
      });
      if (!isRetryableStatus(response.status)) return response;
      delay = retryDelayMs(attempt, response.headers.get("retry-after"));
      if (delay === undefined) return response;
      await response.body?.cancel().catch(() => undefined);
    } catch (error) {
      delay = isTransientNetworkError(error)
        ? retryDelayMs(attempt, null)
        : undefined;
      if (delay === undefined) throw error;
    }
    await sleep(delay, signal);
  }
}

async function fetchIntoCache<T>(
  request: CachedRequest<T>,
  stale: CacheEntry | undefined,
  signal: AbortSignal,
): Promise<{ body: string; value: T }> {
  const headers = new Headers(request.init.headers);
  headers.set("User-Agent", USER_AGENT);
  if (request.revalidate === true && stale !== undefined) {
    if (stale.etag !== undefined) headers.set("If-None-Match", stale.etag);
    if (stale.lastModified !== undefined) {
      headers.set("If-Modified-Since", stale.lastModified);
    }
  }
  const response = await fetchWithRetry(
    request.url,
    { ...request.init, headers },
    REQUEST_TIMEOUT_MS,
    request.rateLimited === true,
    signal,
  );

  if (response.status === 304 && stale !== undefined) {
    await response.body?.cancel().catch(() => undefined);
    const value = request.parse(stale.body);
    storeResponse(request, stale.body, stale.etag, stale.lastModified);
    return { body: stale.body, value };
  }
  if (!response.ok) {
    await response.body?.cancel().catch(() => undefined);
    throw new Error(request.failure(response.status));
  }

  const body = await readLimitedText(response, request);
  const value = request.parse(body);
  storeResponse(
    request,
    body,
    response.headers.get("etag") ?? undefined,
    response.headers.get("last-modified") ?? undefined,
  );
  return { body, value };
}

export async function cachedRequest<T>(request: CachedRequest<T>): Promise<T> {
  const cached = await responseCache.get(request.key);
  if (cached !== undefined && cached.expiresAt > Date.now()) {
    try {
      return request.parse(cached.body);
    } catch {
      // Refetch an unreadable cache entry.
    }
  }

  // A caller with a larger size limit can succeed where a smaller one fails.
  const pendingKey = `${request.key}\n${request.maxBytes}`;
  let pending = pendingRequests.get(pendingKey);
  if (pending === undefined) {
    const controller = new AbortController();
    const entry: PendingRequest = {
      promise: fetchIntoCache(request, cached, controller.signal),
      controller,
      waiters: 0,
    };
    pendingRequests.set(pendingKey, entry);
    // The fetch can settle after all callers have left.
    void entry.promise
      .catch(() => undefined)
      .finally(() => {
        if (pendingRequests.get(pendingKey) === entry) {
          pendingRequests.delete(pendingKey);
        }
      });
    pending = entry;
  }

  const entry = pending;
  const signal = currentAbortSignal();
  entry.waiters += 1;
  try {
    return (await untilAborted(entry.promise, signal)).value as T;
  } finally {
    entry.waiters -= 1;
    if (entry.waiters === 0 && signal?.aborted === true) {
      entry.controller.abort(signal.reason);
      if (pendingRequests.get(pendingKey) === entry) {
        pendingRequests.delete(pendingKey);
      }
    }
  }
}

function dateFilterEnd(
  filters: Record<string, string[]>,
  today: string,
): string | undefined {
  let end: string | undefined;
  for (const [dimension, values] of Object.entries(filters)) {
    if (!DATE_FILTER_DIMENSIONS.has(dimension)) continue;
    const dates = values
      .map((value) => value.slice(0, 10))
      .filter((value) => /^\d{4}-\d{2}-\d{2}$/u.test(value))
      .sort();
    const last = dates.at(-1);
    if (last === undefined) continue;
    // The API treats the last of two dates as exclusive; one date is open-ended.
    const candidate = dates.length === 1 ? today : addDays(last, -1);
    if (end === undefined || candidate > end) end = candidate;
  }
  if (end === undefined) return undefined;
  return end > today ? today : end;
}

export function filterCacheTtlMs(
  listId: number,
  filters: Record<string, string[]>,
  body: string,
  now = Date.now(),
): number {
  const today = viennaDate(now);
  if (PLENARY_INDEX_LIST_IDS.has(listId)) {
    recordPlenaryDates(
      [today, addDays(today, -1)].filter((date) =>
        body.includes(officialDateText(date)),
      ),
      now,
    );
  }
  const end = dateFilterEnd(filters, today);
  if (end !== undefined) return recencyTtlMs(end, now);
  if (STABLE_LIST_IDS.has(listId)) return STABLE_LIST_TTL_MS;
  return currentListTtlMs(now);
}

export function detailCacheTtlMs(
  path: string,
  hint: CacheHint | undefined,
  now = Date.now(),
): number {
  if (SESSION_RECORD_PATH.test(path)) {
    if (hint?.referenceDate === viennaDate(now)) {
      recordPlenaryDates([hint.referenceDate], now);
    }
    return recencyTtlMs(hint?.referenceDate, now);
  }
  if (path.startsWith("/person/")) return STABLE_LIST_TTL_MS;
  return recencyTtlMs(hint?.referenceDate, now);
}

export function transcriptCacheTtlMs(
  hint: CacheHint | undefined,
  lastModified: string | undefined,
  now = Date.now(),
): number {
  if (hint?.referenceDate !== undefined) {
    return recencyTtlMs(hint.referenceDate, now);
  }
  const modified =
    lastModified === undefined ? Number.NaN : Date.parse(lastModified);
  return recencyTtlMs(
    Number.isNaN(modified) ? undefined : viennaDate(modified),
    now,
  );
}

export function parseFilterResult(payload: unknown): FilterResult {
  if (
    !isRecord(payload) ||
    !Array.isArray(payload.header) ||
    !Array.isArray(payload.rows)
  ) {
    throw new Error("Parliament API returned an unexpected filter response.");
  }

  const header: FilterColumn[] = payload.header.map((column, index) => {
    if (!isRecord(column)) {
      throw new Error("Parliament API returned an invalid filter column.");
    }

    // Link columns, such as protocol and video buttons, can be unnamed.
    const label =
      typeof column.label === "string"
        ? column.label
        : typeof column.feld_name === "string"
          ? column.feld_name
          : typeof column.field_name === "string"
            ? column.field_name
            : `column_${index + 1}`;

    const fieldName =
      typeof column.feld_name === "string"
        ? column.feld_name
        : typeof column.field_name === "string"
          ? column.field_name
          : undefined;
    return fieldName === undefined ? { label } : { label, fieldName };
  });

  const rows = payload.rows.map((row) => {
    if (!Array.isArray(row)) {
      throw new Error("Parliament API returned an invalid filter row.");
    }
    return row;
  });

  return {
    count: typeof payload.count === "number" ? payload.count : rows.length,
    header,
    rows,
  };
}

function filterRequest(
  url: URL,
  listId: number,
  filters: Record<string, string[]>,
  maxResponseBytes: number,
  ttlMs?: () => number,
): Promise<FilterResult> {
  const body = JSON.stringify(filters);
  return cachedRequest({
    key: cacheKey("POST", url.href, body),
    url,
    init: {
      method: "POST",
      headers: {
        Accept: "application/json",
        "Content-Type": "application/json",
      },
      body,
    },
    maxBytes: maxResponseBytes,
    parse: (text) => parseFilterResult(parseJson(text, url)),
    ttlMs: (text) => ttlMs?.() ?? filterCacheTtlMs(listId, filters, text),
    rateLimited: true,
    failure: (status) =>
      `Parliament API request failed with HTTP ${status} (${url.pathname}).`,
    tooLarge: `Parliament API response exceeds the ${maxResponseBytes}-byte limit. Narrow the search and try again.`,
    empty: `Parliament API returned an empty response (${url.pathname}).`,
  });
}

export async function searchFilter(
  listId: number,
  filters: Record<string, string[]>,
  maxResponseBytes: number,
): Promise<FilterResult> {
  const url = new URL(
    `/Filter/api/filter/data/${listId}?js=eval&showAll=true`,
    PARLIAMENT_ORIGIN,
  );
  return filterRequest(url, listId, filters, maxResponseBytes);
}

export async function searchPlenarySessions(
  filters: Record<string, string[]>,
  maxResponseBytes: number,
): Promise<FilterResult> {
  const url = new URL(
    `/Filter/api/json/post?jsMode=EVAL&FBEZ=WFP_007&listeId=${PLENARY_SESSIONS_LIST_ID}&showAll=true`,
    PARLIAMENT_ORIGIN,
  );
  return filterRequest(
    url,
    PLENARY_SESSIONS_LIST_ID,
    filters,
    maxResponseBytes,
  );
}

/**
 * Website lists that the filter API serves by form name (FBEZ), such as the
 * current members of a chamber. Their content changes rarely.
 */
export async function searchFormList(
  formName: string,
  filters: Record<string, string[]>,
  maxResponseBytes: number,
): Promise<FilterResult> {
  if (!/^[A-Z_]{2,10}\d{3}$/u.test(formName)) {
    throw new Error("Invalid Parliament list name.");
  }
  const url = new URL(
    `/Filter/api/json/post?jsMode=EVAL&FBEZ=${formName}&showAll=true`,
    PARLIAMENT_ORIGIN,
  );
  return filterRequest(
    url,
    0,
    filters,
    maxResponseBytes,
    () => STABLE_LIST_TTL_MS,
  );
}

export interface SiteSearchPayload {
  count: number;
  rows: Array<Record<string, unknown>>;
}

export function parseSiteSearchPayload(payload: unknown): SiteSearchPayload {
  if (!isRecord(payload) || !Array.isArray(payload.rows)) {
    throw new Error(
      "The Parliament website search returned an unexpected response.",
    );
  }
  const rows = payload.rows.filter(isRecord);
  return {
    count: typeof payload.count === "number" ? payload.count : rows.length,
    rows,
  };
}

/**
 * Full-text search of the Parliament website (the search box on
 * parlament.gv.at). It is not part of the documented Open Data offer.
 */
export async function searchWebsitePage(
  body: Record<string, unknown>,
  page: number,
  pageSize: number,
  hint?: CacheHint,
): Promise<SiteSearchPayload> {
  const url = new URL(
    `/Filter/api/filterform/vts/data?FBEZ=VTS_01&page=${page}&pagesize=${pageSize}`,
    PARLIAMENT_ORIGIN,
  );
  const requestBody = JSON.stringify(body);
  return cachedRequest({
    key: cacheKey("POST", url.href, requestBody),
    url,
    init: {
      method: "POST",
      headers: {
        Accept: "application/json",
        "Content-Type": "application/json",
      },
      body: requestBody,
    },
    maxBytes: MAX_SITE_SEARCH_RESPONSE_BYTES,
    parse: (text) => parseSiteSearchPayload(parseJson(text, url)),
    ttlMs: () =>
      hint?.referenceDate === undefined
        ? currentListTtlMs()
        : recencyTtlMs(hint.referenceDate),
    rateLimited: true,
    failure: (status) =>
      `The Parliament website search failed with HTTP ${status}.`,
    tooLarge: `The Parliament website search response exceeds the ${MAX_SITE_SEARCH_RESPONSE_BYTES}-byte limit. Narrow the search and try again.`,
    empty: "The Parliament website search returned an empty response.",
  });
}

function jsonRecordUrl(path: string): URL {
  const url = new URL(path, PARLIAMENT_ORIGIN);
  url.searchParams.set("json", "TRUE");
  return url;
}

/** True if a valid copy of the record page is in the memory cache. */
export function isJsonRecordCached(path: string, now = Date.now()): boolean {
  const entry = responseCache.peek(cacheKey("GET", jsonRecordUrl(path).href));
  return entry !== undefined && entry.expiresAt > now;
}

export async function getJsonRecord(
  path: string,
  hint?: CacheHint,
): Promise<Record<string, unknown>> {
  const url = jsonRecordUrl(path);
  return cachedRequest({
    key: cacheKey("GET", url.href),
    url,
    init: { method: "GET", headers: { Accept: "application/json" } },
    maxBytes: 8 * 1024 * 1024,
    parse: (text) => {
      const payload = parseJson(text, url);
      if (!isRecord(payload)) {
        throw new Error(
          "Parliament returned an unexpected detail-page response.",
        );
      }
      return payload;
    },
    ttlMs: () => detailCacheTtlMs(url.pathname, hint),
    rateLimited: true,
    failure: (status) =>
      `Parliament API request failed with HTTP ${status} (${url.pathname}).`,
    tooLarge:
      "Parliament API response exceeds the 8388608-byte limit. Narrow the search and try again.",
    empty: `Parliament API returned an empty response (${url.pathname}).`,
  });
}

function officialDocumentUrl(value: string): URL {
  const url = new URL(value, PARLIAMENT_ORIGIN);
  if (
    url.origin !== PARLIAMENT_ORIGIN ||
    !OFFICIAL_DOCUMENT_PATH.test(url.pathname)
  ) {
    throw new Error(
      "Transcript URL is not a valid official Parliament HTML document.",
    );
  }
  url.hash = "";
  return url;
}

function rememberLinkCheck(
  url: string,
  result: Pick<OfficialLinkCheck, "reachable" | "httpStatus" | "error">,
  expiresAt: number,
): void {
  const storedAt = Date.now();
  responseCache.set(cacheKey("LINK", url), {
    body: JSON.stringify(result),
    storedAt,
    expiresAt,
  });
}

export async function getOfficialHtml(
  path: string,
  maxResponseBytes = 2 * 1024 * 1024,
  hint?: CacheHint,
): Promise<string> {
  const url = officialDocumentUrl(path);
  return cachedRequest({
    key: cacheKey("GET", url.href),
    url,
    init: { method: "GET", headers: { Accept: "text/html" } },
    maxBytes: maxResponseBytes,
    parse: (text) => text,
    ttlMs: (_text, lastModified) => transcriptCacheTtlMs(hint, lastModified),
    revalidate: true,
    failure: (status) =>
      `Parliament transcript request failed with HTTP ${status} (${url.href}).`,
    tooLarge: `Parliament transcript exceeds the ${maxResponseBytes}-byte limit.`,
    empty: `Parliament returned an empty transcript (${url.pathname}).`,
    onStored: (entry) =>
      rememberLinkCheck(
        url.href,
        { reachable: true, httpStatus: 200 },
        entry.expiresAt,
      ),
  });
}

async function checkOfficialLink(
  url: string,
  referenceDate: string | undefined,
): Promise<OfficialLinkCheck> {
  const cached = await responseCache.get(cacheKey("LINK", url));
  if (cached !== undefined && cached.expiresAt > Date.now()) {
    try {
      const stored = JSON.parse(cached.body) as Record<string, unknown>;
      return {
        url,
        reachable: stored.reachable === true,
        ...(typeof stored.httpStatus === "number"
          ? { httpStatus: stored.httpStatus }
          : {}),
        ...(typeof stored.error === "string" ? { error: stored.error } : {}),
        fromCache: true,
      };
    } catch {
      // Check the link again below.
    }
  }

  try {
    const response = await fetchWithRetry(
      url,
      {
        method: "GET",
        headers: {
          Accept: "text/html",
          Range: "bytes=0-0",
          "User-Agent": USER_AGENT,
        },
      },
      LINK_CHECK_TIMEOUT_MS,
      false,
      currentAbortSignal(),
    );
    await response.body?.cancel().catch(() => undefined);
    const result = {
      reachable: response.ok,
      httpStatus: response.status,
      ...(response.ok
        ? {}
        : {
            error: `HTTP ${response.status}${response.statusText ? ` ${response.statusText}` : ""}`,
          }),
    };
    rememberLinkCheck(
      url,
      result,
      Date.now() +
        (response.ok
          ? transcriptCacheTtlMs({ referenceDate }, undefined)
          : FAILED_LINK_CHECK_TTL_MS),
    );
    return { url, ...result };
  } catch (error) {
    if (currentAbortSignal()?.aborted) throw error;
    return {
      url,
      reachable: false,
      error:
        error instanceof Error
          ? error.message
          : "The request failed for an unknown reason.",
    };
  }
}

export async function checkOfficialTranscriptLinks(
  urls: string[],
  referenceDates?: ReadonlyMap<string, string | undefined>,
): Promise<OfficialLinkCheck[]> {
  const uniqueUrls = [...new Set(urls)];
  const requestUrls = uniqueUrls.map((url) => officialDocumentUrl(url).href);
  const referenceDateByRequestUrl = new Map<string, string>();
  uniqueUrls.forEach((url, index) => {
    const requestUrl = requestUrls[index];
    const referenceDate = referenceDates?.get(url);
    if (
      requestUrl !== undefined &&
      referenceDate !== undefined &&
      !referenceDateByRequestUrl.has(requestUrl)
    ) {
      referenceDateByRequestUrl.set(requestUrl, referenceDate);
    }
  });

  const uniqueRequestUrls = [...new Set(requestUrls)];
  const results = new Array<OfficialLinkCheck>(uniqueRequestUrls.length);
  let nextIndex = 0;
  await Promise.all(
    Array.from(
      { length: Math.min(LINK_CHECK_CONCURRENCY, uniqueRequestUrls.length) },
      async () => {
        while (nextIndex < uniqueRequestUrls.length) {
          const index = nextIndex;
          nextIndex += 1;
          const url = uniqueRequestUrls[index];
          if (url === undefined) continue;
          results[index] = await checkOfficialLink(
            url,
            referenceDateByRequestUrl.get(url),
          );
        }
      },
    ),
  );

  const resultsByRequestUrl = new Map(
    results.map((result) => [result.url, result]),
  );
  return uniqueUrls.map((url, index) => {
    const requestUrl = requestUrls[index];
    const result =
      requestUrl === undefined
        ? undefined
        : resultsByRequestUrl.get(requestUrl);
    if (result === undefined) {
      throw new Error("Transcript link check did not return a result.");
    }
    return { ...result, url };
  });
}

export function getColumnValue(
  result: FilterResult,
  row: unknown[],
  label: string,
): unknown {
  const index = result.header.findIndex(
    (column) =>
      column.label.toLocaleLowerCase("de-AT") ===
        label.toLocaleLowerCase("de-AT") ||
      column.fieldName?.toLocaleLowerCase("de-AT") ===
        label.toLocaleLowerCase("de-AT"),
  );
  return index < 0 ? undefined : row[index];
}

export function getColumnValueByFieldName(
  result: FilterResult,
  row: unknown[],
  fieldName: string,
): unknown {
  const index = result.header.findIndex(
    (column) =>
      column.fieldName?.toLocaleLowerCase("de-AT") ===
      fieldName.toLocaleLowerCase("de-AT"),
  );
  return index < 0 ? undefined : row[index];
}

export function toOfficialUrl(path: unknown): string | undefined {
  if (
    typeof path !== "string" ||
    !path.startsWith("/") ||
    path.startsWith("//")
  ) {
    return undefined;
  }

  const rawPath = path.split(/[?#]/u, 1)[0];
  if (
    rawPath === undefined ||
    rawPath.split("/").some((part) => part === "." || part === "..") ||
    !/^\/[A-Za-z0-9/_.-]+$/u.test(rawPath)
  ) {
    return undefined;
  }

  const url = new URL(path, PARLIAMENT_ORIGIN);
  if (
    url.origin !== PARLIAMENT_ORIGIN ||
    url.pathname.split("/").some((part) => part === "." || part === "..") ||
    !/^\/[A-Za-z0-9/_.-]+$/u.test(url.pathname)
  ) {
    return undefined;
  }
  return url.toString();
}
