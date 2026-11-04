import { createHash, randomUUID } from "node:crypto";
import {
  mkdir,
  readdir,
  readFile,
  rename,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { promisify } from "node:util";
import { gunzip, gzip } from "node:zlib";

const gzipAsync = promisify(gzip);
const gunzipAsync = promisify(gunzip);

export const MINUTE_MS = 60_000;
export const HOUR_MS = 60 * MINUTE_MS;
export const DAY_MS = 24 * HOUR_MS;
export const MAX_CACHE_TTL_MS = 7 * DAY_MS;

const MIN_PERSISTED_TTL_MS = 2 * MINUTE_MS;
const DISK_RETENTION_MS = MAX_CACHE_TTL_MS + DAY_MS;
const PRUNE_INTERVAL_MS = 6 * HOUR_MS;
const CACHE_FORMAT_VERSION = "v1";
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/u;

export interface CacheEntry {
  body: string;
  storedAt: number;
  expiresAt: number;
  etag?: string;
  lastModified?: string;
}

export interface CacheOptions {
  directory: string | undefined;
  maxDiskBytes: number;
  maxMemoryChars: number;
  maxMemoryEntryChars: number;
}

export function defaultCacheOptions(
  environment: NodeJS.ProcessEnv = process.env,
): CacheOptions {
  const disabled = /^(?:0|false|off|no)$/iu.test(
    environment.PARLIAMENT_MCP_DISK_CACHE?.trim() ?? "",
  );
  const baseDirectory =
    environment.PARLIAMENT_MCP_CACHE_DIR?.trim() ||
    join(
      environment.XDG_CACHE_HOME?.trim() || join(homedir(), ".cache"),
      "austrian-parliament-open-data-mcp",
    );
  const maxMegabytes = Number(environment.PARLIAMENT_MCP_CACHE_MAX_MB);
  return {
    directory: disabled ? undefined : join(baseDirectory, CACHE_FORMAT_VERSION),
    maxDiskBytes:
      (Number.isFinite(maxMegabytes) && maxMegabytes > 0 ? maxMegabytes : 512) *
      1024 *
      1024,
    maxMemoryChars: 32 * 1024 * 1024,
    maxMemoryEntryChars: 4 * 1024 * 1024,
  };
}

export function cacheKey(method: string, url: string, body = ""): string {
  return createHash("sha256")
    .update(`${method.toUpperCase()}\n${url}\n${body}`)
    .digest("hex");
}

export class ResponseCache {
  private options: CacheOptions;
  private readonly memory = new Map<
    string,
    { entry: CacheEntry; chars: number }
  >();
  private memoryChars = 0;
  private diskDisabled = false;
  private lastPrune = 0;
  private pruning: Promise<void> | undefined;
  private readonly pendingWrites = new Set<Promise<void>>();
  private readonly createdDirectories = new Set<string>();

  constructor(options: CacheOptions) {
    this.options = options;
  }

  configure(options: Partial<CacheOptions>): void {
    this.options = { ...this.options, ...options };
    this.clearMemory();
    this.diskDisabled = false;
    this.lastPrune = 0;
    this.createdDirectories.clear();
  }

  get directory(): string | undefined {
    return this.diskDisabled ? undefined : this.options.directory;
  }

  clearMemory(): void {
    this.memory.clear();
    this.memoryChars = 0;
  }

  async get(key: string): Promise<CacheEntry | undefined> {
    const cached = this.memory.get(key);
    if (cached !== undefined) {
      this.memory.delete(key);
      this.memory.set(key, cached);
      return cached.entry;
    }
    const entry = await this.readDisk(key);
    if (entry !== undefined) this.remember(key, entry);
    return entry;
  }

  /** Returns a memory entry without reading the disk or changing the order. */
  peek(key: string): CacheEntry | undefined {
    return this.memory.get(key)?.entry;
  }

  set(key: string, entry: CacheEntry): void {
    this.remember(key, entry);
    if (entry.expiresAt - entry.storedAt < MIN_PERSISTED_TTL_MS) return;
    const write = this.writeDisk(key, entry).finally(() => {
      this.pendingWrites.delete(write);
    });
    this.pendingWrites.add(write);
  }

  async flush(): Promise<void> {
    await Promise.all([...this.pendingWrites]);
    await this.pruning;
  }

  async prune(now = Date.now()): Promise<void> {
    const directory = this.directory;
    if (directory === undefined) return;
    let buckets: string[];
    try {
      buckets = await readdir(directory);
    } catch {
      return;
    }

    const files: Array<{ path: string; size: number; modified: number }> = [];
    for (const bucket of buckets) {
      const bucketPath = join(directory, bucket);
      let names: string[];
      try {
        names = await readdir(bucketPath);
      } catch {
        continue;
      }
      for (const name of names) {
        const path = join(bucketPath, name);
        let information;
        try {
          information = await stat(path);
        } catch {
          continue;
        }
        if (!information.isFile()) continue;
        const age = now - information.mtimeMs;
        if (
          (name.endsWith(".tmp") && age > HOUR_MS) ||
          (name.endsWith(".gz") && age > DISK_RETENTION_MS)
        ) {
          await rm(path, { force: true }).catch(() => undefined);
          continue;
        }
        if (name.endsWith(".gz")) {
          files.push({
            path,
            size: information.size,
            modified: information.mtimeMs,
          });
        }
      }
    }

    let totalBytes = files.reduce((sum, file) => sum + file.size, 0);
    if (totalBytes <= this.options.maxDiskBytes) return;
    const targetBytes = this.options.maxDiskBytes * 0.8;
    files.sort((left, right) => left.modified - right.modified);
    for (const file of files) {
      if (totalBytes <= targetBytes) break;
      await rm(file.path, { force: true }).catch(() => undefined);
      totalBytes -= file.size;
    }
  }

  private remember(key: string, entry: CacheEntry): void {
    const existing = this.memory.get(key);
    if (existing !== undefined) {
      this.memory.delete(key);
      this.memoryChars -= existing.chars;
    }
    const chars = entry.body.length;
    if (chars > this.options.maxMemoryEntryChars) return;
    this.memory.set(key, { entry, chars });
    this.memoryChars += chars;
    while (this.memoryChars > this.options.maxMemoryChars) {
      const oldestKey = this.memory.keys().next().value;
      if (oldestKey === undefined) break;
      const oldest = this.memory.get(oldestKey);
      this.memory.delete(oldestKey);
      if (oldest !== undefined) this.memoryChars -= oldest.chars;
    }
  }

  private filePath(key: string): string | undefined {
    const directory = this.directory;
    return directory === undefined
      ? undefined
      : join(directory, key.slice(0, 2), `${key}.gz`);
  }

  private async readDisk(key: string): Promise<CacheEntry | undefined> {
    const path = this.filePath(key);
    if (path === undefined) return undefined;
    let compressed: Buffer;
    try {
      compressed = await readFile(path);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
        this.disableDisk(error);
      }
      return undefined;
    }

    try {
      const text = (await gunzipAsync(compressed)).toString("utf8");
      const separator = text.indexOf("\n");
      if (separator < 0) throw new Error("Invalid cache entry.");
      const metadata = JSON.parse(text.slice(0, separator)) as Record<
        string,
        unknown
      >;
      if (
        typeof metadata.storedAt !== "number" ||
        typeof metadata.expiresAt !== "number"
      ) {
        throw new Error("Invalid cache entry.");
      }
      return {
        body: text.slice(separator + 1),
        storedAt: metadata.storedAt,
        expiresAt: metadata.expiresAt,
        ...(typeof metadata.etag === "string" ? { etag: metadata.etag } : {}),
        ...(typeof metadata.lastModified === "string"
          ? { lastModified: metadata.lastModified }
          : {}),
      };
    } catch {
      await rm(path, { force: true }).catch(() => undefined);
      return undefined;
    }
  }

  private async writeDisk(key: string, entry: CacheEntry): Promise<void> {
    const path = this.filePath(key);
    if (path === undefined) return;
    const temporaryPath = `${path}.${process.pid}.${randomUUID()}.tmp`;
    try {
      const directory = dirname(path);
      if (!this.createdDirectories.has(directory)) {
        await mkdir(directory, { recursive: true });
        this.createdDirectories.add(directory);
      }
      const metadata = JSON.stringify({
        storedAt: entry.storedAt,
        expiresAt: entry.expiresAt,
        etag: entry.etag,
        lastModified: entry.lastModified,
      });
      await writeFile(
        temporaryPath,
        await gzipAsync(Buffer.from(`${metadata}\n${entry.body}`, "utf8")),
      );
      await rename(temporaryPath, path);
      this.schedulePrune();
    } catch (error) {
      await rm(temporaryPath, { force: true }).catch(() => undefined);
      this.disableDisk(error);
    }
  }

  private schedulePrune(now = Date.now()): void {
    if (this.pruning !== undefined || now - this.lastPrune < PRUNE_INTERVAL_MS)
      return;
    this.lastPrune = now;
    this.pruning = this.prune(now)
      .catch(() => undefined)
      .finally(() => {
        this.pruning = undefined;
      });
  }

  private disableDisk(error: unknown): void {
    if (this.diskDisabled) return;
    this.diskDisabled = true;
    console.error(
      "Parliament MCP disk cache disabled for this process:",
      error instanceof Error ? error.message : error,
    );
  }
}

export const responseCache = new ResponseCache(defaultCacheOptions());

export function configureResponseCache(options: Partial<CacheOptions>): void {
  responseCache.configure(options);
}

const viennaDateFormat = new Intl.DateTimeFormat("en-US", {
  timeZone: "Europe/Vienna",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});

export function viennaDate(time: number = Date.now()): string {
  const parts = Object.fromEntries(
    viennaDateFormat.formatToParts(time).map((part) => [part.type, part.value]),
  );
  return `${parts.year}-${parts.month}-${parts.day}`;
}

export function addDays(date: string, days: number): string {
  const value = new Date(`${date}T00:00:00Z`);
  value.setUTCDate(value.getUTCDate() + days);
  return value.toISOString().slice(0, 10);
}

export function daysBetween(fromDate: string, toDate: string): number {
  return Math.round(
    (Date.parse(`${toDate}T00:00:00Z`) - Date.parse(`${fromDate}T00:00:00Z`)) /
      DAY_MS,
  );
}

const plenaryDates = new Set<string>();

export function recordPlenaryDates(
  dates: Iterable<string | undefined>,
  now = Date.now(),
): void {
  const yesterday = addDays(viennaDate(now), -1);
  for (const date of dates) {
    if (date !== undefined && ISO_DATE.test(date) && date >= yesterday) {
      plenaryDates.add(date);
    }
  }
}

export function isPlenaryPeriod(now = Date.now()): boolean {
  const today = viennaDate(now);
  return plenaryDates.has(today) || plenaryDates.has(addDays(today, -1));
}

export function clearPlenaryDates(): void {
  plenaryDates.clear();
}

/**
 * Data about recent sittings changes while sittings run and while their
 * protocols are published; older records change rarely.
 */
export function recencyTtlMs(
  referenceDate: string | undefined,
  now = Date.now(),
): number {
  const live = isPlenaryPeriod(now);
  if (referenceDate === undefined || !ISO_DATE.test(referenceDate)) {
    return live ? 2 * MINUTE_MS : 15 * MINUTE_MS;
  }
  const age = daysBetween(referenceDate, viennaDate(now));
  if (age <= 1) return live ? MINUTE_MS : 5 * MINUTE_MS;
  if (age <= 14) return 30 * MINUTE_MS;
  if (age <= 90) return 6 * HOUR_MS;
  if (age <= 365) return DAY_MS;
  return MAX_CACHE_TTL_MS;
}

export function currentListTtlMs(now = Date.now()): number {
  return isPlenaryPeriod(now) ? MINUTE_MS : 10 * MINUTE_MS;
}
