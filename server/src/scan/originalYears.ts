import type { Database } from "../sqlite.js";
import { recomputeBusy, recomputeOffThread } from "../recompute.js";
import { checkLibraryRoot } from "./reachability.js";
import { readOriginalDates } from "./tags.js";

/* #672: the original year of files scanned before it was read.
 *
 * Insights counts a reissue from when it first came out
 * (entities/originalYears.ts), and one of the things that says so is a file's
 * original year: ID3v2.3's TORY and TXXX:originalyear, ORIGINALYEAR
 * elsewhere, which is how Picard tags an ID3v2.3 file. Nothing read it before
 * #672, and a scan skips a file whose size and time haven't changed, so a
 * library scanned before it would never see it. scan/backfill-tags.ts would,
 * but it's a manual tool, and packaged installs and Docker have no npm.
 *
 * So once, in the background after the server starts, this reads the
 * original date and year of every present file whose tags_raw has no
 * originalYear key (scan/tags.ts writes it, null or not, for every file it
 * reads), and adds the two keys to tags_raw, leaving the rest as it was.
 * Then, if any file had an original year, or a recompute hasn't worked out
 * the albums' original years since migration 0068, one recompute. A library
 * that's caught up reads its files table a window of ids at a time, yielding
 * between them, and logs nothing.
 *
 * It's careful about what it competes with:
 *  - never beside a scan or a recompute: it waits until both are idle, and
 *    a batch that's due while one runs waits for it, checking every RETRY_MS;
 *  - a library folder that can't be reached is skipped, and so is a file
 *    whose read fails, without marking either missing: both are read at the
 *    next start;
 *  - BATCH files at a time, read one by one, then written in one short
 *    transaction, with PAUSE_MS between batches, so the request loop never
 *    waits on it for long;
 *  - adding keys to tags_raw would queue the file's local edges again
 *    (migration 0057's trigger), and a whole library's would cost a
 *    recompute what deriving every file costs. Nothing local edges are
 *    derived from changes here, so a file that wasn't queued before the
 *    write is taken off the queue again in the same transaction. */

export const BATCH = 25;
export const PAUSE_MS = 100;
export const RETRY_MS = 30_000;
export const START_DELAY_MS = 10_000;
/** File ids looked at per statement, while looking for files owed a read. */
export const WINDOW = 1000;

export type OriginalYearsReport = {
  /** Files owed a read when it started. */
  owed: number;
  read: number;
  /** Of those, how many had an original year (TORY, ORIGINALYEAR). An
   *  original date was already read, as the release date (scan/tags.ts). */
  found: number;
  /** Skipped because their library folder couldn't be reached. */
  unreachable: number;
  failed: number;
  recomputed: boolean;
};

type Log = (level: "info" | "warn", message: string) => void;

export type OriginalYearsOptions = {
  startDelayMs?: number;
  pauseMs?: number;
  retryMs?: number;
  /** Whether a scan or a recompute is running. */
  busy?: () => boolean;
  read?: (filePath: string) => Promise<{ originalDate: string | null; originalYear: number | null }>;
  reachable?: (rootId: number, rootPath: string) => Promise<boolean>;
  recompute?: (db: Database) => Promise<void>;
};

// A file is owed a read when its tags_raw has no originalYear key. One the
// scan couldn't read (no tags_raw) never had tags to begin with.
const OWED = `f.missing_since IS NULL AND json_valid(f.tags_raw) AND json_type(f.tags_raw, '$.originalYear') IS NULL`;

function scanRunning(db: Database): boolean {
  return db.prepare("SELECT 1 FROM scan_jobs WHERE status = 'running' LIMIT 1").get() != null;
}

const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms).unref?.());

/** Starts the read after `startDelayMs`. `done` resolves with what it did,
 *  or null when nothing was owed. Never rejects: a failure is logged. */
export function startOriginalYearsRead(
  db: Database,
  log: Log,
  options: OriginalYearsOptions = {},
): { done: Promise<OriginalYearsReport | null> } {
  const done = wait(options.startDelayMs ?? START_DELAY_MS)
    .then(() => readOriginalYears(db, log, options))
    .catch((err: unknown) => {
      log(
        "warn",
        `original years: the read failed, and the next start tries again: ${err instanceof Error ? err.message : String(err)}`,
      );
      return null;
    });
  return { done };
}

/** The ids of the files owed a read, a window at a time, yielding between. */
async function owedFiles(db: Database): Promise<number[]> {
  const last = (db.prepare("SELECT COALESCE(MAX(id), 0) AS id FROM files").get() as { id: number }).id;
  const window = db.prepare(`SELECT f.id FROM files f WHERE f.id > ? AND f.id <= ? AND ${OWED} ORDER BY f.id`);
  const ids: number[] = [];
  for (let from = 0; from < last; from += WINDOW) {
    for (const [id] of window.values(from, from + WINDOW) as [number][]) ids.push(id);
    await wait(0);
  }
  return ids;
}

export async function readOriginalYears(
  db: Database,
  log: Log,
  {
    pauseMs = PAUSE_MS,
    retryMs = RETRY_MS,
    busy = () => scanRunning(db) || recomputeBusy(),
    read = readOriginalDates,
    reachable = async (rootId, rootPath) => (await checkLibraryRoot(db, rootId, rootPath)).reachable,
    recompute = recomputeOffThread,
  }: OriginalYearsOptions = {},
): Promise<OriginalYearsReport | null> {
  while (busy()) await wait(retryMs);
  const owed = await owedFiles(db);
  if (owed.length === 0) return null;
  log(
    "info",
    `original years: reading ${owed.length} file(s) scanned before original years were kept, once, in the background`,
  );

  const report: OriginalYearsReport = {
    owed: owed.length,
    read: 0,
    found: 0,
    unreachable: 0,
    failed: 0,
    recomputed: false,
  };
  const fileOf = db.prepare(
    `SELECT f.file_path AS path, f.library_root_id AS rootId, r.path AS rootPath
       FROM files f JOIN library_roots r ON r.id = f.library_root_id
      WHERE f.id = ? AND ${OWED}`,
  );
  const stillOwed = db.prepare(`SELECT f.file_path AS path FROM files f WHERE f.id = ? AND ${OWED}`);
  const pending = db.prepare("SELECT 1 FROM local_edges_pending WHERE file_path = ?");
  const write = db.prepare(
    "UPDATE files SET tags_raw = json_set(tags_raw, '$.originalDate', ?, '$.originalYear', ?) WHERE id = ?",
  );
  const unqueue = db.prepare("DELETE FROM local_edges_pending WHERE file_path = ?");
  const roots = new Map<number, boolean>();

  for (let start = 0; start < owed.length; start += BATCH) {
    while (busy()) await wait(retryMs);
    const results: { id: number; originalDate: string | null; originalYear: number | null }[] = [];
    for (const id of owed.slice(start, start + BATCH)) {
      // A scan or an edit since the list was made may have read it already,
      // or it may have gone missing.
      const file = fileOf.get(id) as { path: string; rootId: number; rootPath: string } | undefined;
      if (!file) continue;
      if (!roots.has(file.rootId)) roots.set(file.rootId, await reachable(file.rootId, file.rootPath));
      if (!roots.get(file.rootId)) {
        report.unreachable++;
        continue;
      }
      try {
        results.push({ id, ...(await read(file.path)) });
      } catch {
        report.failed++;
      }
    }
    db.transaction(() => {
      for (const { id, originalDate, originalYear } of results) {
        const file = stillOwed.get(id) as { path: string } | undefined;
        if (!file) continue;
        const queued = pending.get(file.path) != null;
        write.run(originalDate, originalYear, id);
        if (!queued) unqueue.run(file.path);
        report.read++;
        if (originalYear != null) report.found++;
      }
    })();
    await wait(pauseMs);
  }

  // Albums with a year of their own and no original one: no recompute has
  // run since migration 0068 added them.
  const neverWorkedOut =
    db.prepare("SELECT 1 FROM albums WHERE year_min IS NOT NULL AND original_year_min IS NULL LIMIT 1").get() != null;
  const skipped = [
    report.unreachable > 0 ? `${report.unreachable} in a library folder that isn't there` : null,
    report.failed > 0 ? `${report.failed} that couldn't be read` : null,
  ].filter(Boolean);
  log(
    "info",
    `original years: read ${report.read} of ${report.owed} file(s), ${report.found} with an original year` +
      (skipped.length > 0 ? `; skipped ${skipped.join(" and ")}, for the next start` : ""),
  );
  if (report.found > 0 || neverWorkedOut) {
    report.recomputed = true;
    try {
      await recompute(db);
    } catch (err) {
      log(
        "warn",
        `original years: the recompute failed, and the next scan's works them out: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }
  return report;
}
