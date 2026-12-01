import { lstat, readdir } from "node:fs/promises";
import path from "node:path";
import { formatBytes } from "../maintenance/evict.js";
import { Pacer, READ_SLICE_MS } from "../similarity/vectorIndex.js";
import type { Database } from "../sqlite.js";
import { CACHE_DIR, coverHeld, removeCoverCopy } from "./store.js";

// Issue #551: the cover cache keeps every image ever stored, at each size,
// and nothing removed one when no cover_art row named it any more: a manual
// cover replaced or reset, a node that went and took its rows with it
// (#269's membership prune took 180,000 artists' photo rows on the Pi and
// left 74,526 photos per size behind), an album's art that changed. This is
// the sweep that removes them. The server runs it on its own (sweepSchedule.ts),
// because a packaged app, the Pi's compiled binary and Docker have no npm;
// `npm --prefix server run sweep:caches` shows what it would remove.
//
// It deletes files on machines nobody is watching, and a manual cover lives
// nowhere but here, so it errs towards keeping:
//   * Only `<size>/<hash prefix>/<40 hex>.jpg`, the one name cachePath()
//     writes, under a prefix that matches. A `.tmp` still being written, a
//     symlink, or anything else is left where it is.
//   * Only a hash no cover_art row names, read again just before each file
//     goes, and never one storeCover is writing or wrote in the last hour
//     (store.ts's hold, which closes the gap between a file landing and
//     its row being recorded).
//   * Never a file changed in the last hour, by its mtime, as a second line
//     of defence that doesn't depend on this process: a sweep run by hand
//     beside a running server can't see that server's holds.
//   * Nothing at all if cover_art can't be read, or names no covers while
//     the cache holds some: that's a database that isn't this cache's, or
//     one that's broken, not a library whose every cover is an orphan.

/** A cached file changed more recently than this is never removed. */
export const SWEEP_MIN_AGE_MS = 60 * 60_000;

const COVER_FILE = /^[0-9a-f]{40}\.jpg$/;

// The live set is read a page at a time, giving way to the request loop
// between pages, the way vectorIndex.ts reads the similarity vectors.
const PAGE_ROWS = 1000;

export type RemovedFile = { path: string; bytes: number };

export type CoverSweepReport = {
  /** Distinct hashes cover_art names. */
  liveHashes: number;
  /** Files removed, or in a dry run the files that would be, and their size. */
  removed: number;
  removedBytes: number;
  /** Cover files kept because a cover_art row names their hash. */
  kept: number;
  /** Orphans kept because they changed within SWEEP_MIN_AGE_MS. */
  recent: number;
  /** Orphans kept because storeCover was writing them or a row named them
   *  by the time their turn came. */
  inUse: number;
  /** Files under the cache that aren't a finished cover, left alone. */
  other: number;
  /** Set when the sweep removed nothing on purpose, and why. */
  refused: string | null;
  /** Set when an error stopped the sweep partway, after `removed`. */
  error: string | null;
};

function emptyReport(): CoverSweepReport {
  return { liveHashes: 0, removed: 0, removedBytes: 0, kept: 0, recent: 0, inUse: 0, other: 0, refused: null, error: null };
}

async function liveCoverHashes(db: Database, pacer: Pacer): Promise<Set<string>> {
  const page = db.prepare("SELECT DISTINCT hash FROM cover_art WHERE hash > ? ORDER BY hash LIMIT ?");
  const live = new Set<string>();
  for (let after = ""; ; ) {
    const rows = page.values(after, PAGE_ROWS) as [string][];
    for (const [hash] of rows) live.add(hash);
    if (rows.length < PAGE_ROWS) break;
    after = rows[rows.length - 1]![0];
    await pacer.pace();
  }
  return live;
}

/** A directory's subdirectories, sorted, and how many other entries it
 *  holds. Nothing for a directory that can't be read. */
export async function directories(dir: string): Promise<{ dirs: string[]; files: number }> {
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return { dirs: [], files: 0 };
  }
  const dirs = entries.filter((entry) => entry.isDirectory()).map((entry) => entry.name);
  return { dirs: dirs.sort(), files: entries.length - dirs.length };
}

// Every cover file under the cache, as [hash, path], with the count of
// anything else found on the way. Any directory at the top counts as a size,
// so a rung an older ladder wrote (store.ts) is swept the same as today's.
async function* coverFiles(cacheDir: string, other: { count: number }): AsyncGenerator<[string, string]> {
  const sizes = await directories(cacheDir);
  other.count += sizes.files;
  for (const size of sizes.dirs) {
    const sizeDir = path.join(cacheDir, size);
    const shards = await directories(sizeDir);
    other.count += shards.files;
    for (const shard of shards.dirs) {
      const shardDir = path.join(sizeDir, shard);
      let entries;
      try {
        entries = await readdir(shardDir, { withFileTypes: true });
      } catch {
        continue;
      }
      for (const entry of entries) {
        if (entry.isFile() && COVER_FILE.test(entry.name) && entry.name.startsWith(shard)) {
          yield [entry.name.slice(0, 40), path.join(shardDir, entry.name)];
        } else if (!entry.isDirectory()) {
          other.count++;
        }
      }
    }
  }
}

/** Removes, or in a dry run (the default) only counts, the cached cover
 *  files no cover_art row names. See the rules above. `onRemoved` hears of
 *  each, for a caller that lists them. */
export async function sweepCoverCache(
  db: Database,
  {
    dryRun = true,
    cacheDir = CACHE_DIR,
    minAgeMs = SWEEP_MIN_AGE_MS,
    sliceMs = READ_SLICE_MS,
    onRemoved,
  }: {
    dryRun?: boolean;
    cacheDir?: string;
    minAgeMs?: number;
    sliceMs?: number;
    onRemoved?: (file: RemovedFile) => void;
  } = {},
): Promise<CoverSweepReport> {
  const report = emptyReport();
  const pacer = new Pacer(sliceMs);

  let live: Set<string>;
  try {
    live = await liveCoverHashes(db, pacer);
  } catch (err) {
    report.refused = `couldn't read which covers are in use (${err instanceof Error ? err.message : String(err)})`;
    return report;
  }
  report.liveHashes = live.size;

  const other = { count: 0 };
  const removed = (file: RemovedFile) => {
    report.removed++;
    report.removedBytes += file.bytes;
    onRemoved?.(file);
  };
  const named = db.prepare("SELECT 1 FROM cover_art WHERE hash = ? LIMIT 1");
  const stillNamed = (hash: string) => {
    try {
      return named.get(hash) != null;
    } catch {
      // Can't tell, so it stays.
      return true;
    }
  };

  for await (const [hash, filePath] of coverFiles(cacheDir, other)) {
    if (live.has(hash)) {
      report.kept++;
      await pacer.pace();
      continue;
    }
    if (live.size === 0) {
      report.refused = "the database names no covers at all, but the cache holds some";
      break;
    }

    let info;
    try {
      info = await lstat(filePath);
    } catch {
      continue; // gone since the listing
    }
    if (!info.isFile()) continue;
    if (Date.now() - info.mtimeMs < minAgeMs) {
      report.recent++;
      continue;
    }

    if (dryRun) {
      if (coverHeld(hash) || stillNamed(hash)) report.inUse++;
      else removed({ path: filePath, bytes: info.size });
      continue;
    }

    try {
      const outcome = await removeCoverCopy(hash, filePath, () => stillNamed(hash));
      if (outcome === "removed") removed({ path: filePath, bytes: info.size });
      else if (outcome !== "gone") report.inUse++;
    } catch (err) {
      // A read-only disk or a permission problem would fail the same way
      // for every file, so the first one ends the sweep.
      report.error = `${path.relative(cacheDir, filePath)}: ${err instanceof Error ? err.message : String(err)}`;
      break;
    }
  }

  report.other = other.count;
  return report;
}

/** The sweep's one log line, as the stream cache's budget has one: what
 *  went and what stayed. Null when there's nothing to say. */
export function describeCoverSweep(report: CoverSweepReport): { level: "info" | "warn"; message: string } | null {
  if (report.refused) return { level: "warn", message: `cover cache: removed nothing, because ${report.refused}` };
  const removed = `removed ${report.removed} file(s), ${formatBytes(report.removedBytes)}, that no cover uses any more`;
  const kept =
    `kept ${report.kept} in use, ${report.inUse} stored while it ran, ${report.recent} changed in the last hour ` +
    `and ${report.other} that aren't covers`;
  if (report.error) return { level: "warn", message: `cover cache: stopped after it ${removed}; ${kept}. It stopped at ${report.error}` };
  if (report.removed === 0) return null;
  return { level: "info", message: `cover cache: ${removed}; ${kept}` };
}
