/** Statuses after which a later attempt can succeed. */
const RETRYABLE_STATUSES = new Set([408, 429, 500, 502, 503, 504]);

/** Error codes of connections that failed before a response arrived. */
const TRANSIENT_NETWORK_CODES = new Set([
  "ECONNREFUSED",
  "ECONNRESET",
  "EPIPE",
  "ETIMEDOUT",
  "EAI_AGAIN",
  "UND_ERR_CONNECT_TIMEOUT",
  "UND_ERR_SOCKET",
]);

export interface RetryOptions {
  /** Attempts in total, including the first request. */
  maxAttempts: number;
  /** The wait before the first retry; it triples for each further retry. */
  baseDelayMs: number;
  /** A longer Retry-After stops the retries. */
  maxDelayMs: number;
}

const DEFAULT_RETRY_OPTIONS: RetryOptions = {
  maxAttempts: 3,
  baseDelayMs: 500,
  maxDelayMs: 10_000,
};

let retryOptions: RetryOptions = DEFAULT_RETRY_OPTIONS;

export function configureRequestRetries(options: Partial<RetryOptions>): void {
  retryOptions = { ...DEFAULT_RETRY_OPTIONS, ...options };
}

export function isRetryableStatus(status: number): boolean {
  return RETRYABLE_STATUSES.has(status);
}

function errorCode(error: unknown): string | undefined {
  if (typeof error !== "object" || error === null) return undefined;
  const { code, errors } = error as { code?: unknown; errors?: unknown };
  if (typeof code === "string") return code;
  // A connection to several addresses fails with an AggregateError.
  if (Array.isArray(errors)) {
    for (const nested of errors) {
      const nestedCode = errorCode(nested);
      if (nestedCode !== undefined) return nestedCode;
    }
  }
  return undefined;
}

/**
 * Node's fetch reports a failed connection as a TypeError with the socket
 * error as its cause. Timeouts and cancellations are not transient here.
 */
export function isTransientNetworkError(error: unknown): boolean {
  if (!(error instanceof TypeError)) return false;
  const code = errorCode(error.cause);
  return code !== undefined && TRANSIENT_NETWORK_CODES.has(code);
}

/** Reads a Retry-After header in seconds or as an HTTP date. */
export function retryAfterMs(
  value: string | null,
  now = Date.now(),
): number | undefined {
  const text = value?.trim() ?? "";
  if (/^\d+$/u.test(text)) return Number(text) * 1000;
  const date = Date.parse(text);
  return Number.isNaN(date) ? undefined : Math.max(0, date - now);
}

/**
 * The wait before the next attempt, or undefined when no attempt follows.
 * Without Retry-After, the wait grows exponentially with a random part, so
 * that parallel requests do not retry at the same time.
 */
export function retryDelayMs(
  attempt: number,
  retryAfter: string | null,
  random: () => number = Math.random,
  now = Date.now(),
): number | undefined {
  if (attempt >= retryOptions.maxAttempts) return undefined;
  const requested = retryAfterMs(retryAfter, now);
  if (requested !== undefined) {
    return requested <= retryOptions.maxDelayMs ? requested : undefined;
  }
  const delay = retryOptions.baseDelayMs * 3 ** (attempt - 1);
  return Math.min(
    retryOptions.maxDelayMs,
    Math.round(delay * (0.8 + random() * 0.4)),
  );
}
