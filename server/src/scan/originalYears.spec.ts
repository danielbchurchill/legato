import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import type { Database } from "../sqlite.js";
import { openDb } from "../db.js";
import { recompute } from "../recompute.js";
import { runFfmpeg } from "../test-ffmpeg.js";
import { readOriginalYears, type OriginalYearsOptions } from "./originalYears.js";
import { runFullScan } from "./scanner.js";

// #672: a library scanned before original years were kept gets them once, in
// the background, without a scan and without a step from anyone.

let db: Database;
let dir: string;
let rootId: number;
let lines: string[];

const log = (level: "info" | "warn", message: string) => lines.push(`${level}: ${message}`);
const quick: OriginalYearsOptions = { pauseMs: 0, retryMs: 1 };

beforeEach(() => {
  db = openDb(":memory:");
  dir = mkdtempSync(path.join(tmpdir(), "legato-original-years-"));
  rootId = (db.prepare("INSERT INTO library_roots (path) VALUES (?) RETURNING id").get(dir) as { id: number }).id;
  lines = [];
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

/** An ID3v2.3 MP3, as Picard writes one: a reissue's own date, and its
 *  original year in TORY, since 2.3 has no TDOR. */
function mp3(folder: string, name: string, tags: Record<string, string>): string {
  mkdirSync(path.join(dir, folder), { recursive: true });
  const filePath = path.join(dir, folder, name);
  runFfmpeg([
    "-f",
    "lavfi",
    "-i",
    "sine=frequency=440:duration=0.2",
    "-c:a",
    "libmp3lame",
    "-id3v2_version",
    "3",
    ...Object.entries(tags).flatMap(([key, value]) => ["-metadata", `${key}=${value}`]),
    "-y",
    filePath,
  ]);
  return filePath;
}

/** The library as a server from before #672 left it: scanned, recomputed,
 *  and no original year kept in any file's tags_raw. */
async function scannedBeforeOriginalYears(): Promise<void> {
  await runFullScan(db, rootId, dir);
  db.prepare("UPDATE files SET tags_raw = json_remove(tags_raw, '$.originalYear', '$.originalDate')").run();
  recompute(db);
  db.prepare("UPDATE albums SET original_year_min = NULL, original_year_max = NULL").run();
  db.prepare("UPDATE recordings SET original_year = NULL").run();
  db.prepare("DELETE FROM local_edges_pending").run();
}

function albumYears(title: string) {
  return db
    .prepare(
      `SELECT al.year_min AS own, al.original_year_min AS original FROM albums al JOIN nodes n ON n.id = al.node_id
        WHERE n.type = 'release' AND n.title = ?`,
    )
    .get(title);
}

const reissue = { title: "Sand", artist: "Pearl", album: "Shore", track: "1", date: "2011", TORY: "1971" };

describe("reading original years once (#672)", () => {
  it("reads a TORY-only file's original year into tags_raw, and recomputes the album's", async () => {
    mp3("Pearl - Shore", "01 Sand.mp3", reissue);
    await scannedBeforeOriginalYears();
    expect(albumYears("Shore")).toEqual({ own: 2011, original: null });

    const report = await readOriginalYears(db, log, quick);

    expect(report).toEqual({ owed: 1, read: 1, found: 1, unreachable: 0, failed: 0, recomputed: true });
    const tags = JSON.parse((db.prepare("SELECT tags_raw FROM files").get() as { tags_raw: string }).tags_raw);
    expect(tags).toMatchObject({ title: "Sand", releaseDate: "2011", originalYear: 1971, originalDate: null });
    expect(albumYears("Shore")).toEqual({ own: 2011, original: 1971 });
    expect(lines).toEqual([
      "info: original years: reading 1 file(s) scanned before original years were kept, once, in the background",
      "info: original years: read 1 of 1 file(s), 1 with an original year",
    ]);
  });

  it("leaves a file's local edges alone, unless something else had queued them", async () => {
    mp3("Pearl - Shore", "01 Sand.mp3", reissue);
    mp3("Pearl - Shore", "02 Tide.mp3", { ...reissue, title: "Tide", track: "2" });
    await scannedBeforeOriginalYears();
    const queued = (db.prepare("SELECT file_path FROM files ORDER BY id LIMIT 1").get() as { file_path: string })
      .file_path;
    db.prepare("INSERT INTO local_edges_pending (file_path) VALUES (?)").run(queued);

    await readOriginalYears(db, log, { ...quick, recompute: async () => {} });

    expect(db.prepare("SELECT file_path FROM local_edges_pending").all()).toEqual([{ file_path: queued }]);
  });

  it("reads nothing and says nothing in a library that's caught up", async () => {
    mp3("Pearl - Shore", "01 Sand.mp3", reissue);
    await runFullScan(db, rootId, dir);
    let reads = 0;
    const report = await readOriginalYears(db, log, {
      ...quick,
      read: async () => {
        reads++;
        return { originalDate: null, originalYear: null };
      },
    });
    expect([report, reads, lines]).toEqual([null, 0, []]);
  });

  it("skips a library folder that can't be reached and a file it can't read, without marking either missing", async () => {
    mp3("Pearl - Shore", "01 Sand.mp3", reissue);
    mp3("Pearl - Shore", "02 Tide.mp3", { ...reissue, title: "Tide", track: "2" });
    await scannedBeforeOriginalYears();
    const away = (db.prepare("INSERT INTO library_roots (path) VALUES ('/away') RETURNING id").get() as { id: number })
      .id;
    db.prepare(
      `INSERT INTO files (recording_node_id, library_root_id, file_path, file_mtime, file_size, tags_raw)
       SELECT recording_node_id, ?, '/away/03 Shell.mp3', file_mtime, file_size, tags_raw FROM files LIMIT 1`,
    ).run(away);

    const report = await readOriginalYears(db, log, {
      ...quick,
      reachable: async (id) => id !== away,
      read: async (filePath) => {
        if (filePath.endsWith("02 Tide.mp3")) throw new Error("unreadable");
        return { originalDate: null, originalYear: 1971 };
      },
      recompute: async () => {},
    });

    expect(report).toEqual({ owed: 3, read: 1, found: 1, unreachable: 1, failed: 1, recomputed: true });
    expect(db.prepare("SELECT COUNT(*) AS n FROM files WHERE missing_since IS NOT NULL").get()).toEqual({ n: 0 });
    expect(lines.at(-1)).toBe(
      "info: original years: read 1 of 3 file(s), 1 with an original year; skipped 1 in a library folder that isn't there and 1 that couldn't be read, for the next start",
    );
    // Both are read at the next start.
    const next = await readOriginalYears(db, log, { ...quick, reachable: async () => true, recompute: async () => {} });
    expect(next).toMatchObject({ owed: 2 });
  });

  it("waits while a scan or a recompute runs, and reads nothing meanwhile", async () => {
    mp3("Pearl - Shore", "01 Sand.mp3", reissue);
    await scannedBeforeOriginalYears();
    let checks = 0;
    let readWhileBusy = false;
    let busy = true;
    await readOriginalYears(db, log, {
      ...quick,
      busy: () => {
        checks++;
        if (checks === 3) busy = false;
        return busy;
      },
      read: async () => {
        readWhileBusy ||= busy;
        return { originalDate: null, originalYear: 1971 };
      },
      recompute: async () => {},
    });
    expect(checks).toBeGreaterThanOrEqual(3);
    expect(readWhileBusy).toBe(false);
  });

  it("recomputes once after the upgrade even when no file has an original year, so the albums' are worked out", async () => {
    mp3("Pearl - Shore", "01 Sand.mp3", { ...reissue, TORY: "" });
    await scannedBeforeOriginalYears();
    let recomputes = 0;
    const report = await readOriginalYears(db, log, {
      ...quick,
      recompute: async (target) => {
        recomputes++;
        recompute(target);
      },
    });
    expect([report?.found, recomputes]).toEqual([0, 1]);
    expect(albumYears("Shore")).toEqual({ own: 2011, original: 2011 });
  });
});
