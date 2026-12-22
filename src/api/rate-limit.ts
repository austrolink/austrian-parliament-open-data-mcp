const DEFAULT_REQUESTS_PER_SECOND = 14;
export const DEFAULT_BURST = 100;

export function sleep(
  milliseconds: number,
  signal?: AbortSignal,
): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason as Error);
      return;
    }
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal?.reason as Error);
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, milliseconds);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

/**
 * Token bucket that keeps one process below the request rate at which the
 * Parliament website starts to delay filter lists and record pages.
 */
export class RequestRateLimiter {
  private tokens: number;
  private updatedAt = Date.now();

  constructor(
    private requestsPerSecond: number,
    private burst: number,
  ) {
    this.tokens = burst;
  }

  configure(requestsPerSecond: number, burst = this.burst): void {
    this.requestsPerSecond = requestsPerSecond;
    this.burst = burst;
    this.tokens = burst;
    this.updatedAt = Date.now();
  }

  /** Requests that can start now without a delay. */
  availableTokens(): number {
    if (this.requestsPerSecond <= 0) return Number.POSITIVE_INFINITY;
    this.refill();
    return Math.max(0, Math.floor(this.tokens));
  }

  async acquire(signal?: AbortSignal): Promise<void> {
    if (this.requestsPerSecond <= 0) return;
    this.refill();
    this.tokens -= 1;
    if (this.tokens >= 0) return;

    try {
      await sleep(
        Math.ceil((-this.tokens / this.requestsPerSecond) * 1000),
        signal,
      );
    } catch (error) {
      this.tokens += 1;
      throw error;
    }
  }

  private refill(): void {
    const now = Date.now();
    this.tokens = Math.min(
      this.burst,
      this.tokens + ((now - this.updatedAt) / 1000) * this.requestsPerSecond,
    );
    this.updatedAt = now;
  }
}

export function requestsPerSecondFromEnvironment(
  environment: NodeJS.ProcessEnv = process.env,
): number {
  const value = environment.PARLIAMENT_MCP_REQUESTS_PER_SECOND?.trim();
  if (value === undefined || value === "") return DEFAULT_REQUESTS_PER_SECOND;
  const requestsPerSecond = Number(value);
  return Number.isFinite(requestsPerSecond) && requestsPerSecond >= 0
    ? requestsPerSecond
    : DEFAULT_REQUESTS_PER_SECOND;
}

export const requestRateLimiter = new RequestRateLimiter(
  requestsPerSecondFromEnvironment(),
  DEFAULT_BURST,
);

export function configureRequestRateLimit(
  requestsPerSecond: number,
  burst?: number,
): void {
  requestRateLimiter.configure(requestsPerSecond, burst);
}
