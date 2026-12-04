import { existsSync, mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { openDb } from "../db.js";
import { runIncrementalScan } from "../scan/scanner.js";
import type { Database } from "../sqlite.js";
import { startCacheSweeps, type CacheSweeps } from "./sweepSchedule.js";

let db: Database;
let dir: string;
let lines: { level: string; message: string }[];
let sweeps: CacheSweeps | null;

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

describe("startCacheSweeps", () => {
  it("sweeps once shortly after the server starts, with one line saying what went", async () => {
    const orphans = [write(ORPHAN, "256"), write(ORPHAN, "512")];
    sweeps = startCacheSweeps(db, log, { cacheDir: cacheDir(), startDelayMs: 20, busy: () => false });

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

  it("sweeps the waveform cache after the cover cache, with a line of its own", async () => {
    const waveforms = path.join(dir, "waveforms");
    const waveform = (hash: string) => {
      const file = path.join(waveforms, hash.slice(0, 2), `${hash}.json`);
      mkdirSync(path.dirname(file), { recursive: true });
      writeFileSync(file, "[0,1]");
      utimesSync(file, TWO_HOURS_AGO, TWO_HOURS_AGO);
      return file;
    };
    const root = db.prepare("INSERT INTO library_roots (path) VALUES ('/music') RETURNING id").get() as { id: number };
    const node = db.prepare("INSERT INTO nodes (type, title) VALUES ('recording', 'x') RETURNING id").get() as { id: number };
    db.prepare(
      "INSERT INTO files (recording_node_id, library_root_id, file_path, file_mtime, file_size, file_hash) VALUES (?, ?, '/music/1.flac', 'x', 0, ?)",
    ).run(node.id, root.id, LIVE);
    const live = waveform(LIVE);
    const orphan = waveform(ORPHAN);
    const cover = write(ORPHAN);

    sweeps = startCacheSweeps(db, log, { cacheDir: cacheDir(), waveformDir: waveforms, startDelayMs: 20, busy: () => false });
    await until(() => lines.length > 1);
    await sweeps.idle();

    expect(existsSync(cover)).toBe(false);
    expect(existsSync(orphan)).toBe(false);
    expect(existsSync(live)).toBe(true);
    expect(lines).toEqual([
      {
        level: "info",
        message:
          "cover cache: removed 1 file(s), 5 B, that no cover uses any more; " +
          "kept 1 in use, 0 stored while it ran, 0 changed in the last hour and 0 that aren't covers",
      },
      {
        level: "info",
        message:
          "waveform cache: removed 1 file(s), 5 B, that no file in the library uses any more; " +
          "kept 1 in use, 0 back in use by the time it checked again, 0 changed in the last hour and 0 that aren't waveforms",
      },
    ]);
  });

  it("says nothing when there was nothing to remove", async () => {
    sweeps = startCacheSweeps(db, log, { cacheDir: cacheDir(), startDelayMs: 60_000, busy: () => false });
    sweeps.request();
    await sweeps.idle();
    expect(lines).toEqual([]);
  });

  it("waits while a scan or a recompute is running, then sweeps", async () => {
    const orphan = write(ORPHAN);
    let busy = true;
    let asked = 0;
    sweeps = startCacheSweeps(db, log, {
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
    sweeps = startCacheSweeps(db, log, { cacheDir: cacheDir(), startDelayMs: 60_000, retryMs: 10 });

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
      sweeps = startCacheSweeps(db, log, { cacheDir: cacheDir(), startDelayMs: 60_000, retryMs: 10 });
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
    sweeps = startCacheSweeps(db, log, { cacheDir: cacheDir(), startDelayMs: 60_000, busy: () => false });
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
    sweeps = startCacheSweeps(db, log, { cacheDir: cacheDir(), startDelayMs: 20, busy: () => false });
    sweeps.stop();
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(existsSync(orphan)).toBe(true);
    sweeps.request();
    await sweeps.idle();
    expect(existsSync(orphan)).toBe(true);
  });

  // Issue #593: the trash's 30 days ride on the same schedule.
  it("empties the trash of what's 30 days old after the caches, says so, and never while a scan runs", async () => {
    const order: string[] = [];
    let scanning = true;
    const expire = async () => {
      order.push("trash");
      return { items: 2, fileCount: 7, bytes: 7_000, waiting: 0, refused: 0 };
    };
    sweeps = startCacheSweeps(db, log, { cacheDir: cacheDir(), startDelayMs: 20, retryMs: 20, busy: () => scanning, expire });
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(order).toEqual([]);
    scanning = false;
    await until(() => order.length === 1);
    await sweeps.idle();
    expect(lines.at(-1)).toEqual({ level: "info", message: "trash: removed 2 items deleted 30 days ago or more (7 files, 7000 bytes)" });
  });

  it("asks once a day as well, for a server that runs for weeks without a scan", async () => {
    let runs = 0;
    const expire = async () => {
      runs += 1;
      return { items: 0, fileCount: 0, bytes: 0, waiting: 0, refused: 0 };
    };
    sweeps = startCacheSweeps(db, log, { cacheDir: cacheDir(), startDelayMs: 60_000, dailyMs: 30, busy: () => false, expire });
    await until(() => runs >= 2);
    // Nothing went, so nothing is said.
    expect(lines.filter((l) => l.message.startsWith("trash"))).toEqual([]);
  });
});
