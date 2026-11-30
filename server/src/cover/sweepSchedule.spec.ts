import { existsSync, mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { openDb } from "../db.js";
import { runIncrementalScan } from "../scan/scanner.js";
import type { Database } from "../sqlite.js";
import { startCoverSweeps, type CoverSweeps } from "./sweepSchedule.js";

let db: Database;
let dir: string;
let lines: { level: string; message: string }[];
let sweeps: CoverSweeps | null;

const LIVE = "a1".repeat(20);
const ORPHAN = "b2".repeat(20);
const TWO_HOURS_AGO = new Date(Date.now() - 2 * 60 * 60_000);

function write(hash: string, size = "256"): string {
  const file = path.join(dir, "covers", size, hash.slice(0, 2), `${hash}.jpg`);
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, "cover");
  utimesSync(file, TWO_HOURS_AGO, TWO_HOURS_AGO);
  return file;
}

const cacheDir = () => path.join(dir, "covers");
const log = (level: "info" | "warn", message: string) => lines.push({ level, message });

async function until(condition: () => boolean, ms = 2_000): Promise<void> {
  const deadline = Date.now() + ms;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error("timed out waiting");
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

beforeEach(() => {
  db = openDb(":memory:");
  dir = mkdtempSync(path.join(tmpdir(), "legato-cover-sweeps-test-"));
  lines = [];
  sweeps = null;
  const node = db.prepare("INSERT INTO nodes (type, title) VALUES ('release', 'x') RETURNING id").get() as { id: number };
  db.prepare("INSERT INTO cover_art (node_id, source, hash) VALUES (?, 'embedded', ?)").run(node.id, LIVE);
  write(LIVE);
});

afterEach(() => {
  sweeps?.stop();
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

describe("startCoverSweeps", () => {
  it("sweeps once shortly after the server starts, with one line saying what went", async () => {
    const orphans = [write(ORPHAN, "256"), write(ORPHAN, "512")];
    sweeps = startCoverSweeps(db, log, { cacheDir: cacheDir(), startDelayMs: 20, busy: () => false });

    expect(existsSync(orphans[0]!)).toBe(true);
    await until(() => lines.length > 0);
    await sweeps.idle();

    for (const file of orphans) expect(existsSync(file)).toBe(false);
    expect(lines).toEqual([
      {
        level: "info",
        message:
          "cover cache: removed 2 file(s), 10 B, that no cover uses any more; " +
          "kept 1 in use, 0 stored while it ran, 0 changed in the last hour and 0 that aren't covers",
      },
    ]);
  });

  it("says nothing when there was nothing to remove", async () => {
    sweeps = startCoverSweeps(db, log, { cacheDir: cacheDir(), startDelayMs: 60_000, busy: () => false });
    sweeps.request();
    await sweeps.idle();
    expect(lines).toEqual([]);
  });

  it("waits while a scan or a recompute is running, then sweeps", async () => {
    const orphan = write(ORPHAN);
    let busy = true;
    let asked = 0;
    sweeps = startCoverSweeps(db, log, {
      cacheDir: cacheDir(),
      startDelayMs: 60_000,
      retryMs: 10,
      busy: () => {
        asked++;
        return busy;
      },
    });

    sweeps.request();
    await until(() => asked >= 3);
    expect(existsSync(orphan)).toBe(true);
    expect(lines).toEqual([]);

    busy = false;
    await until(() => lines.length > 0);
    expect(existsSync(orphan)).toBe(false);
  });

  it("waits for a scan_jobs row that's running, by default", async () => {
    const orphan = write(ORPHAN);
    const root = db.prepare("INSERT INTO library_roots (path) VALUES (?) RETURNING id").get(dir) as { id: number };
    const job = db
      .prepare("INSERT INTO scan_jobs (library_root_id, status, mode) VALUES (?, 'running', 'full') RETURNING id")
      .get(root.id) as { id: number };
    sweeps = startCoverSweeps(db, log, { cacheDir: cacheDir(), startDelayMs: 60_000, retryMs: 10 });

    sweeps.request();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(existsSync(orphan)).toBe(true);

    db.prepare("UPDATE scan_jobs SET status = 'done' WHERE id = ?").run(job.id);
    await until(() => !existsSync(orphan));
  });

  it("sweeps after a scan finishes", async () => {
    const library = mkdtempSync(path.join(tmpdir(), "legato-cover-sweeps-library-"));
    try {
      const root = db.prepare("INSERT INTO library_roots (path) VALUES (?) RETURNING id").get(library) as { id: number };
      sweeps = startCoverSweeps(db, log, { cacheDir: cacheDir(), startDelayMs: 60_000, retryMs: 10 });
      const orphan = write(ORPHAN);

      const jobId = await runIncrementalScan(db, root.id, library);

      const { status } = db.prepare("SELECT status FROM scan_jobs WHERE id = ?").get(jobId) as { status: string };
      expect(status).toBe("done");
      await until(() => lines.length > 0);
      expect(existsSync(orphan)).toBe(false);
    } finally {
      rmSync(library, { recursive: true, force: true });
    }
  });

  it("runs one sweep at a time, and once more for anything asked meanwhile", async () => {
    sweeps = startCoverSweeps(db, log, { cacheDir: cacheDir(), startDelayMs: 60_000, busy: () => false });
    sweeps.request();
    sweeps.request();
    sweeps.request();
    const orphan = write(ORPHAN);
    await sweeps.idle();
    // The first sweep may have listed the cache before the orphan landed;
    // the one more after it didn't.
    expect(existsSync(orphan)).toBe(false);
    expect(lines.length).toBe(1);
  });

  it("stops asking once stopped", async () => {
    const orphan = write(ORPHAN);
    sweeps = startCoverSweeps(db, log, { cacheDir: cacheDir(), startDelayMs: 20, busy: () => false });
    sweeps.stop();
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(existsSync(orphan)).toBe(true);
    sweeps.request();
    await sweeps.idle();
    expect(existsSync(orphan)).toBe(true);
  });
});
