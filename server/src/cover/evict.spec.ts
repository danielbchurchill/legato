import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { Database } from "../sqlite.js";
import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { openDb } from "../db.js";
import { runFfmpeg } from "../test-ffmpeg.js";
import { describeCoverSweep, sweepCoverCache, SWEEP_MIN_AGE_MS } from "./evict.js";
import { CACHE_DIR, cachePath, coverHeld, hashBytes, removeCoverCopy, storeCover } from "./store.js";

let db: Database;
let dir: string;

beforeEach(() => {
  db = openDb(":memory:");
  dir = mkdtempSync(path.join(tmpdir(), "legato-cover-evict-test-"));
});

afterEach(() => {
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

const hex = (fill: string) => fill.repeat(40).slice(0, 40);
const LIVE = hex("a1");
const ORPHAN = hex("b2");
const OTHER_ORPHAN = hex("c3");

function name(hash: string, source: "embedded" | "manual" = "embedded"): void {
  const node = db.prepare("INSERT INTO nodes (type, title) VALUES ('release', 'x') RETURNING id").get() as { id: number };
  db.prepare("INSERT INTO cover_art (node_id, source, hash) VALUES (?, ?, ?)").run(node.id, source, hash);
}

const TWO_HOURS_AGO = new Date(Date.now() - 2 * 60 * 60_000);

// cachePath()'s shape, <root>/<pixel bound>/<hash prefix>/<hash>.jpg, aged
// past the sweep's margin unless told otherwise.
function write(root: string, size: string, hash: string, { aged = true, contents = `cover ${hash}` } = {}): string {
  const file = path.join(root, size, hash.slice(0, 2), `${hash}.jpg`);
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, contents);
  if (aged) utimesSync(file, TWO_HOURS_AGO, TWO_HOURS_AGO);
  return file;
}

function writeRaw(relative: string, aged = true): string {
  const file = path.join(dir, relative);
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, "not a cover");
  if (aged) utimesSync(file, TWO_HOURS_AGO, TWO_HOURS_AGO);
  return file;
}

describe("sweepCoverCache", () => {
  // The issue's own case: live covers, orphans at both sizes and a write in
  // progress, with the strays a real cache directory can hold.
  it("removes orphans at both sizes and keeps live covers, a write in progress and anything that isn't a cover", async () => {
    name(LIVE);
    const live = [write(dir, "256", LIVE), write(dir, "512", LIVE)];
    const orphans = [write(dir, "256", ORPHAN), write(dir, "512", ORPHAN), write(dir, "128", OTHER_ORPHAN)];
    const left = [
      // storeCover's temp file for a cover still being written.
      writeRaw(`512/${ORPHAN.slice(0, 2)}/${ORPHAN}.jpg.7f1c2a4e-0d1b-4c43-9a55-0e3d2f1a9b7c.tmp`),
      writeRaw("256/b2/cover.jpg"),
      // A hash in capitals (its own, since macOS's disk would take ORPHAN's
      // in capitals for the same file).
      writeRaw(`256/e7/${hex("e7").toUpperCase()}.jpg`),
      // The right name under the wrong prefix isn't something cachePath writes.
      writeRaw(`256/ff/${OTHER_ORPHAN}.jpg`),
      writeRaw("256/.DS_Store"),
      writeRaw("notes.txt"),
    ];
    const link = path.join(dir, "256", ORPHAN.slice(0, 2), `${hex("d4")}.jpg`);
    symlinkSync(live[0], link);

    const report = await sweepCoverCache(db, { cacheDir: dir, dryRun: false });

    for (const file of [...live, ...left, link]) expect(existsSync(file)).toBe(true);
    for (const file of orphans) expect(existsSync(file)).toBe(false);
    expect(report).toMatchObject({
      liveHashes: 1,
      removed: 3,
      removedBytes: orphans.length * `cover ${ORPHAN}`.length,
      kept: 2,
      recent: 0,
      inUse: 0,
      other: left.length + 1,
      refused: null,
      error: null,
    });
  });

  it("only counts in a dry run, the default, and says which files it would remove", async () => {
    name(LIVE);
    write(dir, "256", LIVE);
    const orphan = write(dir, "256", ORPHAN);
    const heard: string[] = [];

    const report = await sweepCoverCache(db, { cacheDir: dir, onRemoved: (file) => heard.push(file.path) });

    expect(existsSync(orphan)).toBe(true);
    expect(heard).toEqual([orphan]);
    expect(report.removed).toBe(1);
    expect(report.kept).toBe(1);
  });

  it("keeps an orphan changed within the hour", async () => {
    name(LIVE);
    write(dir, "256", LIVE);
    const fresh = write(dir, "256", ORPHAN, { aged: false });
    const justOld = write(dir, "512", ORPHAN, { aged: false });
    const almost = new Date(Date.now() - SWEEP_MIN_AGE_MS + 60_000);
    utimesSync(justOld, almost, almost);

    const report = await sweepCoverCache(db, { cacheDir: dir, dryRun: false });

    expect(existsSync(fresh)).toBe(true);
    expect(existsSync(justOld)).toBe(true);
    expect(report.recent).toBe(2);
    expect(report.removed).toBe(0);
  });

  it("keeps every size of a manual cover, the one kind that lives nowhere else", async () => {
    name(LIVE, "manual");
    const files = [write(dir, "256", LIVE), write(dir, "512", LIVE)];

    const report = await sweepCoverCache(db, { cacheDir: dir, dryRun: false });

    for (const file of files) expect(existsSync(file)).toBe(true);
    expect(report.kept).toBe(2);
  });

  it("removes nothing when cover_art names no covers but the cache holds some", async () => {
    const files = [write(dir, "256", ORPHAN), write(dir, "512", ORPHAN)];

    const report = await sweepCoverCache(db, { cacheDir: dir, dryRun: false });

    for (const file of files) expect(existsSync(file)).toBe(true);
    expect(report.removed).toBe(0);
    expect(report.refused).toContain("names no covers");
    expect(describeCoverSweep(report)).toEqual({
      level: "warn",
      message: "cover cache: removed nothing, because the database names no covers at all, but the cache holds some",
    });
  });

  it("removes nothing when cover_art can't be read", async () => {
    const files = [write(dir, "256", ORPHAN), write(dir, "512", ORPHAN)];
    db.exec("DROP TABLE cover_art");

    const report = await sweepCoverCache(db, { cacheDir: dir, dryRun: false });

    for (const file of files) expect(existsSync(file)).toBe(true);
    expect(report.refused).toContain("couldn't read which covers are in use");
    expect(describeCoverSweep(report)?.level).toBe("warn");
  });

  it("has nothing to do for an empty table and a cache never written to", async () => {
    const report = await sweepCoverCache(db, { cacheDir: path.join(dir, "never-created"), dryRun: false });
    expect(report.refused).toBeNull();
    expect(report.removed).toBe(0);
    expect(describeCoverSweep(report)).toBeNull();
  });

  it("reads every live cover however many pages they take", async () => {
    const hashes = Array.from({ length: 2_500 }, (_, i) => i.toString(16).padStart(40, "0"));
    db.transaction(() => hashes.forEach((hash) => name(hash)))();
    const files = [hashes[0]!, hashes[1_234]!, hashes[2_499]!].map((hash) => write(dir, "256", hash));
    const orphan = write(dir, "256", ORPHAN);

    const report = await sweepCoverCache(db, { cacheDir: dir, dryRun: false });

    expect(report.liveHashes).toBe(2_500);
    for (const file of files) expect(existsSync(file)).toBe(true);
    expect(existsSync(orphan)).toBe(false);
  });

  // Root ignores a directory's permissions, so there's no failure to see.
  it.skipIf(process.getuid?.() === 0)("stops at the first file it can't remove and says where", async () => {
    name(LIVE);
    write(dir, "256", LIVE);
    const orphan = write(dir, "256", ORPHAN);
    const shard = path.dirname(orphan);
    // A directory that can't be written to stands in for a read-only disk.
    const { mode } = statSync(shard);
    chmodSync(shard, 0o555);
    try {
      const report = await sweepCoverCache(db, { cacheDir: dir, dryRun: false });
      expect(existsSync(orphan)).toBe(true);
      expect(report.removed).toBe(0);
      expect(report.error).toContain(`${ORPHAN}.jpg`);
      expect(describeCoverSweep(report)?.message).toStartWith("cover cache: stopped after it removed 0 file(s)");
    } finally {
      chmodSync(shard, mode);
    }
  });

  it("logs one line saying how many files and bytes went and how many stayed", () => {
    const line = describeCoverSweep({
      liveHashes: 922,
      removed: 149_052,
      removedBytes: 5.2 * 1024 ** 3,
      kept: 1_844,
      recent: 3,
      inUse: 1,
      other: 2,
      refused: null,
      error: null,
    });
    expect(line).toEqual({
      level: "info",
      message:
        "cover cache: removed 149052 file(s), 5.2 GB, that no cover uses any more; " +
        "kept 1844 in use, 1 stored while it ran, 3 changed in the last hour and 2 that aren't covers",
    });
  });
});

// The store and the sweep take turns on a hash (store.ts): these write real
// covers through ffmpeg into this spec file's own data dir.
describe("the sweep beside storeCover", () => {
  let pictures = 0;
  // A small JPEG no other test has made, so its hash is new to the cache.
  const picture = () => {
    const colour = (0x102030 + ++pictures * 7919).toString(16);
    return runFfmpeg(["-f", "lavfi", "-i", `color=c=0x${colour}:s=32x32`, "-frames:v", "1", "-f", "mjpeg", "pipe:1"]);
  };

  const age = (file: string) => utimesSync(file, TWO_HOURS_AGO, TWO_HOURS_AGO);

  it("leaves a cover alone while storeCover writes it and for the hour after, before its row exists", async () => {
    name(LIVE);
    const bytes = picture();
    const hash = hashBytes(bytes);
    // An old copy of the same picture, from before, that nothing names yet.
    const thumb = write(CACHE_DIR, "256", hash);

    const storing = storeCover(bytes);
    expect(coverHeld(hash)).toBe(true);
    const during = await sweepCoverCache(db, { dryRun: false });
    expect(existsSync(thumb)).toBe(true);
    expect(during.inUse).toBe(1);

    expect(await storing).toBe(hash);
    age(cachePath(hash, "full"));
    const after = await sweepCoverCache(db, { dryRun: false });
    expect(existsSync(cachePath(hash, "thumb"))).toBe(true);
    expect(existsSync(cachePath(hash, "full"))).toBe(true);
    expect(after.inUse).toBe(2);
    expect(after.removed).toBe(0);
  });

  it("has storeCover wait for a removal under way and write the cover again", async () => {
    const bytes = picture();
    const hash = hashBytes(bytes);
    const thumb = write(CACHE_DIR, "256", hash, { contents: "an orphan's old bytes" });
    const full = write(CACHE_DIR, "512", hash, { contents: "an orphan's old bytes" });

    const removing = removeCoverCopy(hash, thumb, () => false);
    const storing = storeCover(bytes);

    expect(await removing).toBe("removed");
    expect(await storing).toBe(hash);
    // Written again from the bytes storeCover was given: a JPEG.
    expect(readFileSync(thumb).subarray(0, 2)).toEqual(Buffer.from([0xff, 0xd8]));
    expect(readFileSync(full, "utf8")).toBe("an orphan's old bytes");
    // And held now, so the other copy stays too.
    expect(await removeCoverCopy(hash, full, () => false)).toBe("held");
    expect(existsSync(full)).toBe(true);
  });

  it("doesn't remove a copy whose row appeared after the sweep read the live set", async () => {
    const hash = hex("e5");
    const file = write(dir, "256", hash);
    expect(await removeCoverCopy(hash, file, () => true)).toBe("named");
    expect(existsSync(file)).toBe(true);
    expect(await removeCoverCopy(hash, file, () => false)).toBe("removed");
    expect(existsSync(file)).toBe(false);
    expect(await removeCoverCopy(hash, file, () => false)).toBe("gone");
  });
});
