import { recomputeBusy } from "../recompute.js";
import { onScanDone } from "../scan/scanner.js";
import type { Database } from "../sqlite.js";
import { CACHE_DIR as WAVEFORM_CACHE_DIR } from "../waveform/store.js";
import { describeWaveformSweep, sweepWaveformCache } from "../waveform/evict.js";
import { TRASH_DAYS } from "../trash/paths.js";
import { expireTrash, type Emptied } from "../trash/trash.js";
import { CACHE_DIR } from "./store.js";
import { describeCoverSweep, sweepCoverCache } from "./evict.js";

// Issue #551: when the server sweeps the cover cache (evict.ts) and, since
// #564, the waveform cache after it (waveform/evict.ts), each with a line of
// its own. Once shortly after it starts, so a cache from before this, the
// Pi's 5.3 GB included, comes down with nobody at a terminal, and after
// every scan that finishes, since a scan is what leaves most orphans behind
// (a file's album changes, a node goes and takes its cover_art rows with it,
// a file's hash changes).
//
// Never while a scan or a recompute is running: a scan's covers are stored
// in its last stage, and a recompute removes nodes, and with them their
// rows, in pieces. The sweep would be safe beside either (a cover being
// written is held, store.ts, and a row only ever leaves by a node or a cover
// going for good), but it would compete with them for the disk and judge a
// library halfway through changing. A sweep that's due waits for them,
// checking again every minute. A scan or a cover write that starts while it
// runs is safe, for the reasons in store.ts and evict.ts.
//
// Off the request loop: the work is directory listings, stats and unlinks,
// awaited one at a time, and the database reads give way every 10 ms
// (evict.ts), so a request waits at most about that long behind it.
//
// Issue #593: the trash goes last, each time: anything deleted 30 days ago or
// more is removed for good (trash/trash.ts's expireTrash). Never during a
// scan, for the reason above, and because a scan's walk and a removal under
// the same library folder would compete for the same disk. And once a day
// as well, for a server that runs for weeks without a scan finishing, so
// the 30 days hold on it too.

export const START_DELAY_MS = 60_000;
export const RETRY_MS = 60_000;
export const DAILY_MS = 24 * 60 * 60_000;

/** The trash sweep's line: what went, or nothing when nothing did. */
export function describeTrashSweep(report: Emptied): Line {
  if (report.items === 0 && report.waiting === 0) return null;
  const went =
    report.items > 0
      ? `removed ${report.items} item${report.items === 1 ? "" : "s"} deleted ${TRASH_DAYS} days ago or more (${report.fileCount} files, ${report.bytes} bytes)`
      : "nothing removed";
  const waiting = report.waiting > 0 ? `; ${report.waiting} wait for a library folder that isn't there` : "";
  return { level: "info", message: `trash: ${went}${waiting}` };
}

export type CacheSweeps = {
  /** Asks for a sweep: now, or once nothing is running. */
  request(): void;
  /** Resolves once no sweep is running or waiting to. For specs. */
  idle(): Promise<void>;
  stop(): void;
};

function scanRunning(db: Database): boolean {
  return db.prepare("SELECT 1 FROM scan_jobs WHERE status = 'running' LIMIT 1").get() != null;
}

type Line = { level: "info" | "warn"; message: string } | null;

export function startCacheSweeps(
  db: Database,
  log: (level: "info" | "warn", message: string) => void,
  {
    cacheDir = CACHE_DIR,
    waveformDir = WAVEFORM_CACHE_DIR,
    startDelayMs = START_DELAY_MS,
    retryMs = RETRY_MS,
    busy = () => scanRunning(db) || recomputeBusy(),
    minAgeMs,
    dailyMs = DAILY_MS,
    expire = expireTrash,
  }: {
    cacheDir?: string;
    waveformDir?: string;
    startDelayMs?: number;
    retryMs?: number;
    busy?: () => boolean;
    minAgeMs?: number;
    dailyMs?: number;
    expire?: (db: Database) => Promise<Emptied>;
  } = {},
): CacheSweeps {
  let stopped = false;
  let waiting: ReturnType<typeof setTimeout> | null = null;
  let due = false;
  let sweeping: Promise<void> | null = null;
  let again = false;
  const idleWaiters: (() => void)[] = [];

  // One cache's sweep and its line. One that fails doesn't keep the next
  // from running.
  const sweep = async <R>(cache: string, run: () => Promise<R>, describe: (report: R) => Line) => {
    try {
      const line = describe(await run());
      if (line) log(line.level, line.message);
    } catch (err) {
      log("warn", `${cache}: the sweep failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  };

  const settle = () => {
    if (due || sweeping) return;
    for (const resolve of idleWaiters.splice(0)) resolve();
  };

  const attempt = () => {
    waiting = null;
    if (stopped) return;
    let wait: boolean;
    try {
      wait = busy();
    } catch {
      wait = true;
    }
    if (wait) {
      waiting = setTimeout(attempt, retryMs);
      waiting.unref?.();
      return;
    }
    due = false;
    sweeping = (async () => {
      await sweep("cover cache", () => sweepCoverCache(db, { dryRun: false, cacheDir, minAgeMs }), describeCoverSweep);
      await sweep(
        "waveform cache",
        () => sweepWaveformCache(db, { dryRun: false, cacheDir: waveformDir, minAgeMs }),
        describeWaveformSweep,
      );
      await sweep("trash", () => expire(db), describeTrashSweep);
    })().finally(() => {
      sweeping = null;
      if (again && !stopped) {
        again = false;
        request();
      }
      settle();
    });
  };

  const request = () => {
    if (stopped) return;
    if (sweeping) {
      again = true;
      return;
    }
    if (due) return;
    due = true;
    attempt();
  };

  const startTimer = setTimeout(request, startDelayMs);
  startTimer.unref?.();
  const dailyTimer = setInterval(request, dailyMs);
  dailyTimer.unref?.();
  const unsubscribe = onScanDone(request);

  return {
    request,
    idle: () => {
      if (!due && !sweeping) return Promise.resolve();
      return new Promise((resolve) => idleWaiters.push(resolve));
    },
    stop: () => {
      stopped = true;
      due = false;
      again = false;
      clearTimeout(startTimer);
      clearInterval(dailyTimer);
      if (waiting) clearTimeout(waiting);
      unsubscribe();
      settle();
    },
  };
}
