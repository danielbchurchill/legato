import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { SWEEP_MIN_AGE_MS } from "../cover/evict.js";
import { openDb } from "../db.js";
import type { Database } from "../sqlite.js";
import { describeWaveformSweep, sweepWaveformCache } from "./evict.js";

let db: Database;
let dir: string;
let root: number;

beforeEach(() => {
  db = openDb(":memory:");
  dir = mkdtempSync(path.join(tmpdir(), "legato-waveform-evict-test-"));
  root = (db.prepare("INSERT INTO library_roots (path) VALUES ('/music') RETURNING id").get() as { id: number }).id;
});

afterEach(() => {
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

const hex = (fill: string) => fill.repeat(40).slice(0, 40);
const LIVE = hex("a1");
const ORPHAN = hex("b2");
const OTHER_ORPHAN = hex("c3");

let files = 0;

// A files row with this hash, as a scan leaves it.
function name(hash: string, { missing = false } = {}): number {
  const node = db.prepare("INSERT INTO nodes (type, title) VALUES ('recording', 'x') RETURNING id").get() as { id: number };
  const row = db
    .prepare(
      `INSERT INTO files (recording_node_id, library_root_id, file_path, file_mtime, file_size, file_hash, missing_since)
       VALUES (?, ?, ?, datetime('now'), 0, ?, ?) RETURNING id`,
    )
    .get(node.id, root, `/music/${++files}.flac`, hash, missing ? "2026-11-01 00:00:00" : null) as { id: number };
  return row.id;
}

const TWO_HOURS_AGO = new Date(Date.now() - 2 * 60 * 60_000);
const PEAKS = JSON.stringify([0, 0.5, 1]);

// cachePath()'s shape, <root>/<hash prefix>/<hash>.json, aged past the
// sweep's margin unless told otherwise.
function write(hash: string, { aged = true } = {}): string {
  const file = path.join(dir, hash.slice(0, 2), `${hash}.json`);
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, PEAKS);
  if (aged) utimesSync(file, TWO_HOURS_AGO, TWO_HOURS_AGO);
  return file;
}

function writeRaw(relative: string): string {
  const file = path.join(dir, relative);
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, "not a waveform");
  utimesSync(file, TWO_HOURS_AGO, TWO_HOURS_AGO);
  return file;
}

describe("sweepWaveformCache", () => {
  it("removes waveforms no file names and keeps live ones and anything that isn't a waveform", async () => {
    name(LIVE);
    const live = write(LIVE);
    const orphans = [write(ORPHAN), write(OTHER_ORPHAN)];
    const left = [
      writeRaw(`b2/${ORPHAN}.json.tmp`),
      writeRaw(`b2/${ORPHAN}.jpg`),
      writeRaw("b2/peaks.json"),
      // A hash in capitals (its own, since macOS's disk would take ORPHAN's
      // in capitals for the same file).
      writeRaw(`e7/${hex("e7").toUpperCase()}.json`),
      // The right name under the wrong prefix isn't something cachePath writes.
      writeRaw(`ff/${OTHER_ORPHAN}.json`),
      writeRaw("b2/.DS_Store"),
      writeRaw("notes.txt"),
    ];
    // Nested deeper than cachePath writes: not looked at, nor counted.
    const nested = writeRaw(`b2/old/${ORPHAN}.json`);
    const link = path.join(dir, "d4", `${hex("d4")}.json`);
    mkdirSync(path.dirname(link), { recursive: true });
    symlinkSync(live, link);

    const report = await sweepWaveformCache(db, { cacheDir: dir, dryRun: false });

    for (const file of [live, ...left, nested, link]) expect(existsSync(file)).toBe(true);
    for (const file of orphans) expect(existsSync(file)).toBe(false);
    expect(report).toMatchObject({
      liveHashes: 1,
      removed: 2,
      removedBytes: 2 * PEAKS.length,
      kept: 1,
      recent: 0,
      inUse: 0,
      other: left.length + 1,
      refused: null,
      error: null,
    });
  });

  it("only counts in a dry run, the default, and says which files it would remove", async () => {
    name(LIVE);
    write(LIVE);
    const orphan = write(ORPHAN);
    const heard: string[] = [];

    const report = await sweepWaveformCache(db, { cacheDir: dir, onRemoved: (file) => heard.push(file.path) });

    expect(existsSync(orphan)).toBe(true);
    expect(heard).toEqual([orphan]);
    expect(report.removed).toBe(1);
    expect(report.removedBytes).toBe(PEAKS.length);
    expect(report.kept).toBe(1);
  });

  it("keeps an orphan changed within the hour", async () => {
    name(LIVE);
    write(LIVE);
    const fresh = write(ORPHAN, { aged: false });
    const justOld = write(OTHER_ORPHAN, { aged: false });
    const almost = new Date(Date.now() - SWEEP_MIN_AGE_MS + 60_000);
    utimesSync(justOld, almost, almost);

    const report = await sweepWaveformCache(db, { cacheDir: dir, dryRun: false });

    expect(existsSync(fresh)).toBe(true);
    expect(existsSync(justOld)).toBe(true);
    expect(report.recent).toBe(2);
    expect(report.removed).toBe(0);
  });

  // A drive that's unplugged: its files keep their rows, marked missing, and
  // their waveforms are wanted again once it's back.
  it("keeps the waveform of a file that's missing", async () => {
    name(LIVE, { missing: true });
    const file = write(LIVE);

    const report = await sweepWaveformCache(db, { cacheDir: dir, dryRun: false });

    expect(existsSync(file)).toBe(true);
    expect(report.kept).toBe(1);
  });

  it("removes nothing when files names no files but the cache holds some", async () => {
    const orphans = [write(ORPHAN), write(OTHER_ORPHAN)];

    const report = await sweepWaveformCache(db, { cacheDir: dir, dryRun: false });

    for (const file of orphans) expect(existsSync(file)).toBe(true);
    expect(report.removed).toBe(0);
    expect(describeWaveformSweep(report)).toEqual({
      level: "warn",
      message: "waveform cache: removed nothing, because the database names no files at all, but the cache holds some waveforms",
    });
  });

  it("removes nothing when files can't be read", async () => {
    const orphan = write(ORPHAN);
    db.exec("PRAGMA foreign_keys = OFF; DROP TABLE files");

    const report = await sweepWaveformCache(db, { cacheDir: dir, dryRun: false });

    expect(existsSync(orphan)).toBe(true);
    expect(report.refused).toContain("couldn't read which files are in the library");
    expect(describeWaveformSweep(report)?.level).toBe("warn");
  });

  it("has nothing to do for an empty table and a cache never written to", async () => {
    const report = await sweepWaveformCache(db, { cacheDir: path.join(dir, "never-created"), dryRun: false });
    expect(report.refused).toBeNull();
    expect(report.removed).toBe(0);
    expect(describeWaveformSweep(report)).toBeNull();
  });

  it("reads every file's hash however many pages they take", async () => {
    const hashes = Array.from({ length: 2_500 }, (_, i) => i.toString(16).padStart(40, "0"));
    db.transaction(() => hashes.forEach((hash) => name(hash)))();
    const kept = [hashes[0]!, hashes[1_234]!, hashes[2_499]!].map((hash) => write(hash));
    const orphan = write(ORPHAN);

    const report = await sweepWaveformCache(db, { cacheDir: dir, dryRun: false });

    expect(report.liveHashes).toBe(2_500);
    for (const file of kept) expect(existsSync(file)).toBe(true);
    expect(existsSync(orphan)).toBe(false);
  });

  // The first read of files is long gone by the time a big cache's last
  // orphans come up, so each batch is checked against files again.
  it("keeps an orphan a file names by the time its batch is checked", async () => {
    name(LIVE);
    const first = write(ORPHAN);
    const second = write(OTHER_ORPHAN);

    // A rescan gives a file the second orphan's hash once the first has gone.
    const report = await sweepWaveformCache(db, {
      cacheDir: dir,
      dryRun: false,
      batchSize: 1,
      onRemoved: () => name(OTHER_ORPHAN),
    });

    expect(existsSync(first)).toBe(false);
    expect(existsSync(second)).toBe(true);
    expect(report.removed).toBe(1);
    expect(report.inUse).toBe(1);
  });

  it("checks a whole batch at once, and removes it all when nothing names it", async () => {
    name(LIVE);
    const orphans = Array.from({ length: 7 }, (_, i) => write(`${i}`.repeat(40)));

    const report = await sweepWaveformCache(db, { cacheDir: dir, dryRun: false, batchSize: 3 });

    for (const file of orphans) expect(existsSync(file)).toBe(false);
    expect(report.removed).toBe(7);
  });

  it("stops, removing nothing more, when files names no files by the time it checks again", async () => {
    name(LIVE);
    const first = write(ORPHAN);
    const second = write(OTHER_ORPHAN);

    // The library root is taken out, and every file with it.
    const report = await sweepWaveformCache(db, {
      cacheDir: dir,
      dryRun: false,
      batchSize: 1,
      onRemoved: () => db.exec("DELETE FROM files"),
    });

    expect(existsSync(first)).toBe(false);
    expect(existsSync(second)).toBe(true);
    expect(report.removed).toBe(1);
    expect(report.error).toBe("the database named no files any more");
    expect(describeWaveformSweep(report)).toEqual({
      level: "warn",
      message:
        `waveform cache: stopped after it removed 1 file(s), ${PEAKS.length} B, that no file in the library uses any more; ` +
        "kept 0 in use, 0 back in use by the time it checked again, 0 changed in the last hour and 0 that aren't waveforms. " +
        "It stopped because the database named no files any more",
    });
  });

  // Root ignores a directory's permissions, so there's no failure to see.
  it.skipIf(process.getuid?.() === 0)("stops at the first file it can't remove and says which", async () => {
    name(LIVE);
    write(LIVE);
    const orphan = write(ORPHAN);
    const shard = path.dirname(orphan);
    // A directory that can't be written to stands in for a read-only disk.
    const { mode } = statSync(shard);
    chmodSync(shard, 0o555);
    try {
      const report = await sweepWaveformCache(db, { cacheDir: dir, dryRun: false });
      expect(existsSync(orphan)).toBe(true);
      expect(report.removed).toBe(0);
      expect(report.error).toStartWith(`it couldn't remove ${path.join("b2", `${ORPHAN}.json`)}: `);
      expect(describeWaveformSweep(report)?.message).toStartWith("waveform cache: stopped after it removed 0 file(s)");
    } finally {
      chmodSync(shard, mode);
    }
  });

  it("logs one line saying how many files and bytes went and how many stayed", () => {
    const line = describeWaveformSweep({
      liveHashes: 1_342,
      removed: 174,
      removedBytes: 5.9 * 1024 ** 2,
      kept: 1_191,
      recent: 3,
      inUse: 1,
      other: 2,
      refused: null,
      error: null,
    });
    expect(line).toEqual({
      level: "info",
      message:
        "waveform cache: removed 174 file(s), 5.9 MB, that no file in the library uses any more; " +
        "kept 1191 in use, 1 back in use by the time it checked again, 3 changed in the last hour and 2 that aren't waveforms",
    });
  });
});
