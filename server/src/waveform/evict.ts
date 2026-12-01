import { lstat, readdir, unlink } from "node:fs/promises";
import path from "node:path";
import { directories, SWEEP_MIN_AGE_MS, type RemovedFile } from "../cover/evict.js";
import { formatBytes } from "../maintenance/evict.js";
import { Pacer } from "../similarity/vectorIndex.js";
import type { Database } from "../sqlite.js";
import { CACHE_DIR } from "./store.js";

// Issue #564: the waveform cache (store.ts) keeps one envelope per audio
// file, named by the file's hash, and nothing removed one when no file had
// that hash any more: a file removed from the library or a folder taken out
// of it, or a file whose hash changed. The hash is a SHA-1 of the file's
// first 64 KB (scan/scanner.ts), which is where FLAC and ID3v2 tags live, so
// a tag edit changes it. On the reference Pi, 174 of 1,365 waveforms, 5.9 MB,
// were named by no file; at about 34 KB each, a 30,000-file library edited
// once would leave about 1 GB. This is the sweep that removes them, run by
// the cover sweep's schedule (cover/sweepSchedule.ts), because a packaged
// app, the Pi's compiled binary and Docker have no npm. `npm --prefix server
// run sweep:caches` shows what it would remove.
//
// It follows the cover sweep's rules (cover/evict.ts), though a waveform is
// never lost for good: the peaks route decodes one again for any file whose
// envelope is missing (peaks.ts), so a wrong removal costs a decode, not
// data. Still, it doesn't remove what a file names:
//   * Only `<hash prefix>/<40 hex>.json`, the one name cachePath() writes,
//     under a prefix that matches. Anything else is left where it is.
//   * Only a hash no files row names, missing files included: a file on a
//     drive that's unplugged keeps its row, and its waveform, for when it's
//     back. Read again just before each batch of files goes.
//   * Never a file changed in the last hour, by its mtime. writePeaks writes
//     in place, so a waveform being written is always that new.
//   * Nothing at all if files can't be read, or names no files while the
//     cache holds some.
//
// No hold like storeCover's (cover/store.ts). That one covers a file that
// lands before the row naming it, which can't happen here: every writer
// (the scan's ensurePeaksForFile, the peaks route, the backfill) reads the
// hash from a files row and only then decodes. What's left is a row coming
// back to an old hash, a tag edit undone, after its batch was checked and
// before its orphan goes: the waveform goes too, and the next time it's
// asked for it's decoded again.
//
// files.file_hash has no index, and nothing else looks files up by hash, so
// rather than one lookup per file, each a scan of the whole table, the check
// before each batch reads the live set again, a page at a time. With up to
// 120 of those in a sweep, it gives way to the request loop every
// millisecond, not every 10 ms as the cover sweep's single read does: on a
// 30,000-file library with every waveform orphaned, a 1 ms ticker beside it
// was held up 3-4 ms at the 99th percentile rather than 12, for a sweep
// about 3 s longer (9 s rather than 6).
const SLICE_MS = 1;

const WAVEFORM_FILE = /^[0-9a-f]{40}\.json$/;

const PAGE_ROWS = 1000;

/** How many orphans are checked against files again at once, just before
 *  they go. Each check reads the whole live set again, about 9 ms of paged
 *  reads at 30,000 files on an Apple Silicon Mac, so 250 a batch keeps the
 *  worst case, a whole 30,000-file library's waveforms orphaned at once, to
 *  120 reads. The gap between a check and the last removal it allows is one
 *  batch's unlinks. */
export const RECHECK_BATCH = 250;

export type WaveformSweepReport = {
  /** Distinct hashes files names. */
  liveHashes: number;
  /** Files removed, or in a dry run the files that would be, and their size. */
  removed: number;
  removedBytes: number;
  /** Waveforms kept because a files row names their hash. */
  kept: number;
  /** Orphans kept because they changed within SWEEP_MIN_AGE_MS. */
  recent: number;
  /** Orphans kept because a files row named them by the time their batch
   *  was checked. */
  inUse: number;
  /** Files under the cache that aren't a waveform, left alone. */
  other: number;
  /** Set when the sweep removed nothing on purpose, and why. */
  refused: string | null;
  /** Set when the sweep stopped partway, after `removed`, and why. */
  error: string | null;
};

function emptyReport(): WaveformSweepReport {
  return { liveHashes: 0, removed: 0, removedBytes: 0, kept: 0, recent: 0, inUse: 0, other: 0, refused: null, error: null };
}

function message(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

// Paged by id, which every row has, since file_hash has no index to page by.
async function liveFileHashes(db: Database, pacer: Pacer): Promise<Set<string>> {
  const page = db.prepare("SELECT id, file_hash FROM files WHERE id > ? AND file_hash IS NOT NULL ORDER BY id LIMIT ?");
  const live = new Set<string>();
  for (let after = 0; ; ) {
    const rows = page.values(after, PAGE_ROWS) as [number, string][];
    for (const [, hash] of rows) live.add(hash);
    if (rows.length < PAGE_ROWS) break;
    after = rows[rows.length - 1]![0];
    await pacer.pace();
  }
  return live;
}

// Every waveform file under the cache, as [hash, path], with the count of
// anything else found on the way.
async function* waveformFiles(cacheDir: string, other: { count: number }): AsyncGenerator<[string, string]> {
  const shards = await directories(cacheDir);
  other.count += shards.files;
  for (const shard of shards.dirs) {
    const shardDir = path.join(cacheDir, shard);
    let entries;
    try {
      entries = await readdir(shardDir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (entry.isFile() && WAVEFORM_FILE.test(entry.name) && entry.name.startsWith(shard)) {
        yield [entry.name.slice(0, 40), path.join(shardDir, entry.name)];
      } else if (!entry.isDirectory()) {
        other.count++;
      }
    }
  }
}

type Orphan = RemovedFile & { hash: string };

/** Removes, or in a dry run (the default) only counts, the cached waveforms
 *  no files row names. See the rules above. `onRemoved` hears of each, for a
 *  caller that lists them. */
export async function sweepWaveformCache(
  db: Database,
  {
    dryRun = true,
    cacheDir = CACHE_DIR,
    minAgeMs = SWEEP_MIN_AGE_MS,
    sliceMs = SLICE_MS,
    batchSize = RECHECK_BATCH,
    onRemoved,
  }: {
    dryRun?: boolean;
    cacheDir?: string;
    minAgeMs?: number;
    sliceMs?: number;
    batchSize?: number;
    onRemoved?: (file: RemovedFile) => void;
  } = {},
): Promise<WaveformSweepReport> {
  const report = emptyReport();
  const pacer = new Pacer(sliceMs);

  let live: Set<string>;
  try {
    live = await liveFileHashes(db, pacer);
  } catch (err) {
    report.refused = `couldn't read which files are in the library (${message(err)})`;
    return report;
  }
  report.liveHashes = live.size;

  // Checks a batch of orphans against files again and removes those it
  // still doesn't name. False once the sweep has to stop.
  let batch: Orphan[] = [];
  const settle = async (): Promise<boolean> => {
    const orphans = batch;
    batch = [];
    if (orphans.length === 0) return true;

    let now: Set<string>;
    try {
      now = await liveFileHashes(db, pacer);
    } catch (err) {
      report.error = `it couldn't read which files are in the library again (${message(err)})`;
      return false;
    }
    if (now.size === 0) {
      report.error = "the database named no files any more";
      return false;
    }

    for (const orphan of orphans) {
      if (now.has(orphan.hash)) {
        report.inUse++;
        continue;
      }
      if (!dryRun) {
        try {
          await unlink(orphan.path);
        } catch (err) {
          if ((err as NodeJS.ErrnoException).code === "ENOENT") continue;
          // A read-only disk or a permission problem would fail the same way
          // for every file, so the first one ends the sweep.
          report.error = `it couldn't remove ${path.relative(cacheDir, orphan.path)}: ${message(err)}`;
          return false;
        }
      }
      report.removed++;
      report.removedBytes += orphan.bytes;
      onRemoved?.({ path: orphan.path, bytes: orphan.bytes });
    }
    return true;
  };

  const other = { count: 0 };
  let stopped = false;
  for await (const [hash, filePath] of waveformFiles(cacheDir, other)) {
    if (live.has(hash)) {
      report.kept++;
      await pacer.pace();
      continue;
    }
    if (live.size === 0) {
      report.refused = "the database names no files at all, but the cache holds some waveforms";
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

    batch.push({ hash, path: filePath, bytes: info.size });
    if (batch.length >= batchSize && !(await settle())) {
      stopped = true;
      break;
    }
  }
  if (!stopped && !report.refused) await settle();

  report.other = other.count;
  return report;
}

/** The sweep's one log line, as the cover cache's: what went and what
 *  stayed. Null when there's nothing to say. */
export function describeWaveformSweep(report: WaveformSweepReport): { level: "info" | "warn"; message: string } | null {
  if (report.refused) return { level: "warn", message: `waveform cache: removed nothing, because ${report.refused}` };
  const removed = `removed ${report.removed} file(s), ${formatBytes(report.removedBytes)}, that no file in the library uses any more`;
  const kept =
    `kept ${report.kept} in use, ${report.inUse} back in use by the time it checked again, ` +
    `${report.recent} changed in the last hour and ${report.other} that aren't waveforms`;
  if (report.error) return { level: "warn", message: `waveform cache: stopped after it ${removed}; ${kept}. It stopped because ${report.error}` };
  if (report.removed === 0) return null;
  return { level: "info", message: `waveform cache: ${removed}; ${kept}` };
}
