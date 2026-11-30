import { recomputeBusy } from "../recompute.js";
import { onScanDone } from "../scan/scanner.js";
import type { Database } from "../sqlite.js";
import { CACHE_DIR } from "./store.js";
import { describeCoverSweep, sweepCoverCache } from "./evict.js";

// Issue #551: when the server sweeps the cover cache (evict.ts). Once
// shortly after it starts, so a cache from before this, the Pi's 5.3 GB
// included, comes down with nobody at a terminal, and after every scan that
// finishes, since a scan is what leaves most orphans behind (a file's album
// changes, a node goes and takes its cover_art rows with it).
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

export const START_DELAY_MS = 60_000;
export const RETRY_MS = 60_000;

export type CoverSweeps = {
  /** Asks for a sweep: now, or once nothing is running. */
  request(): void;
  /** Resolves once no sweep is running or waiting to. For specs. */
  idle(): Promise<void>;
  stop(): void;
};

function scanRunning(db: Database): boolean {
  return db.prepare("SELECT 1 FROM scan_jobs WHERE status = 'running' LIMIT 1").get() != null;
}

export function startCoverSweeps(
  db: Database,
  log: (level: "info" | "warn", message: string) => void,
  {
    cacheDir = CACHE_DIR,
    startDelayMs = START_DELAY_MS,
    retryMs = RETRY_MS,
    busy = () => scanRunning(db) || recomputeBusy(),
    minAgeMs,
  }: { cacheDir?: string; startDelayMs?: number; retryMs?: number; busy?: () => boolean; minAgeMs?: number } = {},
): CoverSweeps {
  let stopped = false;
  let waiting: ReturnType<typeof setTimeout> | null = null;
  let due = false;
  let sweeping: Promise<void> | null = null;
  let again = false;
  const idleWaiters: (() => void)[] = [];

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
    sweeping = sweepCoverCache(db, { dryRun: false, cacheDir, minAgeMs })
      .then(
        (report) => {
          const line = describeCoverSweep(report);
          if (line) log(line.level, line.message);
        },
        (err: unknown) => log("warn", `cover cache: the sweep failed: ${err instanceof Error ? err.message : String(err)}`),
      )
      .finally(() => {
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
      if (waiting) clearTimeout(waiting);
      unsubscribe();
      settle();
    },
  };
}
