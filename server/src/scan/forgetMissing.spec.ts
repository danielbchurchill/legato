import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { Database } from "../sqlite.js";
import { openDb } from "../db.js";
import { getWorklist } from "../hygiene.js";
import { forgetEveryMissingCopy, forgetMissingCopy } from "./forgetMissing.js";

// Issue #666, on a throwaway library folder under the OS temp dir: the
// files named here are never written, except where a spec puts one back.

let db: Database;
let root: string;
let rootId: number;

beforeEach(() => {
  db = openDb(":memory:");
  root = mkdtempSync(path.join(tmpdir(), "legato-forget-missing-"));
  rootId = (db.prepare("INSERT INTO library_roots (path) VALUES (?) RETURNING id").get(root) as { id: number }).id;
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

function track(title: string): number {
  const id = (db.prepare("INSERT INTO nodes (type, title) VALUES ('recording', ?) RETURNING id").get(title) as { id: number }).id;
  db.prepare("INSERT INTO recordings (node_id) VALUES (?)").run(id);
  return id;
}

function copy(recording: number, name: string, opts: { missing?: boolean; bitrate?: number; rootId?: number } = {}): number {
  return (
    db
      .prepare(
        `INSERT INTO files (recording_node_id, library_root_id, file_path, file_mtime, file_size, bitrate, missing_since)
         VALUES (?, ?, ?, datetime('now'), 1000, ?, ?) RETURNING id`,
      )
      .get(recording, opts.rootId ?? rootId, path.join(root, name), opts.bitrate ?? null, opts.missing ? "2026-12-01 10:00:00" : null) as {
      id: number;
    }
  ).id;
}

function play(recording: number, fileId: number, playCount = 1): void {
  db.prepare(
    "INSERT INTO plays (recording_node_id, file_id, started_at, ms_played, source, play_count) VALUES (?, ?, datetime('now'), 1000, 'desktop', ?)",
  ).run(recording, fileId, playCount);
}

const count = (sql: string, ...params: number[]) => (db.prepare(sql).get(...params) as { n: number }).n;
const fileExists = (id: number) => count("SELECT COUNT(*) AS n FROM files WHERE id = ?", id) === 1;

describe("forgetMissingCopy", () => {
  it("takes only the file's row, moves what's the track's to the copy playback picks, and leaves the track alone", () => {
    const song = track("Visions of Johanna");
    const low = copy(song, "low.mp3", { bitrate: 192_000 });
    const best = copy(song, "best.flac", { bitrate: 900_000 });
    const gone = copy(song, "gone.flac", { missing: true, bitrate: 1_000_000 });

    play(song, gone);
    play(song, gone, 40); // a Music import's play count
    play(song, best);
    db.prepare("INSERT INTO favourites (node_id) VALUES (?)").run(song);
    const playlist = (db.prepare("INSERT INTO playlists (name) VALUES ('Mix') RETURNING id").get() as { id: number }).id;
    db.prepare("INSERT INTO playlist_tracks (playlist_id, node_id, position) VALUES (?, ?, 0)").run(playlist, song);

    const facts = db.prepare("INSERT INTO imported_track_facts (file_id, source, rating, date_added) VALUES (?, ?, ?, ?)");
    facts.run(gone, "apple_music", 80, "2019-01-01");
    facts.run(gone, "other_import", 60, "2018-01-01");
    facts.run(best, "other_import", 100, "2020-01-01");
    db.prepare("INSERT INTO matches_by_hand (file_id, recording_mbid) VALUES (?, 'mb-recording')").run(gone);
    db.prepare("INSERT INTO tag_writes (file_id, diff_json) VALUES (?, '[]')").run(gone);
    db.prepare("INSERT INTO merge_overrides (file_id, forced_recording_node_id, decided_by) VALUES (?, ?, 'user')").run(gone, song);
    db.prepare("INSERT INTO cover_art (node_id, source, hash, origin_file_id) VALUES (?, 'embedded', 'cover-hash', ?)").run(song, gone);

    const result = forgetMissingCopy(db, gone);

    // One play and an imported total of 40.
    expect(result).toEqual({ fileId: gone, recordingId: song, keptFileId: best, plays: 41 });
    expect(fileExists(gone)).toBe(false);
    expect(fileExists(best)).toBe(true);
    expect(fileExists(low)).toBe(true);

    // Plays move to the copy that plays (the highest bitrate on the disk),
    // so the track's count holds.
    expect(db.prepare("SELECT file_id, play_count FROM plays ORDER BY id").all()).toEqual([
      { file_id: best, play_count: 1 },
      { file_id: best, play_count: 40 },
      { file_id: best, play_count: 1 },
    ]);
    expect(count("SELECT SUM(play_count) AS n FROM plays WHERE recording_node_id = ?", song)).toBe(42);

    // An import's facts move unless that copy has its own for the source.
    expect(db.prepare("SELECT file_id, source, rating FROM imported_track_facts ORDER BY source").all()).toEqual([
      { file_id: best, source: "apple_music", rating: 80 },
      { file_id: best, source: "other_import", rating: 100 },
    ]);
    // The track stays matched by hand.
    expect(db.prepare("SELECT file_id, recording_mbid FROM matches_by_hand").all()).toEqual([
      { file_id: best, recording_mbid: "mb-recording" },
    ]);
    // An edit of the file that's gone, and where it was put, go with it.
    expect(count("SELECT COUNT(*) AS n FROM tag_writes")).toBe(0);
    expect(count("SELECT COUNT(*) AS n FROM merge_overrides")).toBe(0);
    // The art stays the track's.
    expect(db.prepare("SELECT node_id, hash, origin_file_id FROM cover_art").all()).toEqual([
      { node_id: song, hash: "cover-hash", origin_file_id: null },
    ]);

    expect(count("SELECT COUNT(*) AS n FROM nodes WHERE id = ?", song)).toBe(1);
    expect(count("SELECT COUNT(*) AS n FROM favourites WHERE node_id = ?", song)).toBe(1);
    expect(count("SELECT COUNT(*) AS n FROM playlist_tracks WHERE node_id = ?", song)).toBe(1);
    expect(getWorklist(db, "missing_file")).toEqual([]);
  });

  it("keeps the copy's own match by hand", () => {
    const song = track("Song");
    const kept = copy(song, "kept.flac");
    const gone = copy(song, "gone.flac", { missing: true });
    const match = db.prepare("INSERT INTO matches_by_hand (file_id, recording_mbid) VALUES (?, ?)");
    match.run(kept, "mb-kept");
    match.run(gone, "mb-gone");

    expect(forgetMissingCopy(db, gone)).toMatchObject({ keptFileId: kept });
    expect(db.prepare("SELECT file_id, recording_mbid FROM matches_by_hand").all()).toEqual([{ file_id: kept, recording_mbid: "mb-kept" }]);
  });

  it("refuses a track's last copy, which is the track's own delete", () => {
    const song = track("Only Copy");
    const gone = copy(song, "gone.flac", { missing: true });
    const alsoGone = copy(song, "also-gone.flac", { missing: true });
    play(song, gone);

    expect(forgetMissingCopy(db, gone)).toMatchObject({ status: 409, reason: "last_copy" });
    expect(fileExists(gone)).toBe(true);
    expect(fileExists(alsoGone)).toBe(true);
    expect(count("SELECT COUNT(*) AS n FROM plays WHERE file_id = ?", gone)).toBe(1);
  });

  it("refuses a file that's back on the disk", () => {
    const song = track("Came Back");
    copy(song, "kept.flac");
    const back = copy(song, "back.flac", { missing: true });
    writeFileSync(path.join(root, "back.flac"), "not really audio");

    expect(forgetMissingCopy(db, back)).toMatchObject({ status: 409, reason: "back_on_disk" });
    expect(fileExists(back)).toBe(true);
  });

  it("refuses a file whose library folder can't be reached", () => {
    const away = path.join(root, "unplugged-drive");
    const awayId = (db.prepare("INSERT INTO library_roots (path) VALUES (?) RETURNING id").get(away) as { id: number }).id;
    const song = track("On a Drive");
    copy(song, "kept.flac");
    const gone = copy(song, "unplugged-drive/gone.flac", { missing: true, rootId: awayId });

    expect(forgetMissingCopy(db, gone)).toMatchObject({ status: 409, reason: "folder_away" });
    expect(fileExists(gone)).toBe(true);
  });

  it("refuses a file that isn't missing, and one that isn't there", () => {
    const song = track("Present");
    const kept = copy(song, "kept.flac");

    expect(forgetMissingCopy(db, kept)).toMatchObject({ status: 409, reason: "not_missing" });
    expect(forgetMissingCopy(db, 9999)).toMatchObject({ status: 404, reason: "not_found" });
    expect(fileExists(kept)).toBe(true);
  });
});

describe("forgetEveryMissingCopy", () => {
  it("forgets every missing file with a copy on the disk, skips those that may only be away, and leaves last copies", () => {
    const merged = track("Merged");
    const kept = copy(merged, "kept.flac");
    const first = copy(merged, "first-gone.flac", { missing: true });
    const second = copy(merged, "second-gone.flac", { missing: true });
    play(merged, first);
    play(merged, second);

    const returning = track("Returning");
    copy(returning, "returning-kept.flac");
    const back = copy(returning, "returning-back.flac", { missing: true });
    writeFileSync(path.join(root, "returning-back.flac"), "back");

    const away = path.join(root, "away");
    const awayId = (db.prepare("INSERT INTO library_roots (path) VALUES (?) RETURNING id").get(away) as { id: number }).id;
    const onDrive = track("On a Drive");
    copy(onDrive, "drive-kept.flac");
    const unplugged = copy(onDrive, "away/drive-gone.flac", { missing: true, rootId: awayId });

    const lonely = track("Last Copy");
    const last = copy(lonely, "last.flac", { missing: true });

    const outcome = forgetEveryMissingCopy(db);

    expect(outcome.forgotten.map((f) => [f.fileId, f.keptFileId])).toEqual([
      [first, kept],
      [second, kept],
    ]);
    expect(outcome.skipped.map((s) => [s.fileId, s.reason])).toEqual([
      [back, "back_on_disk"],
      [unplugged, "folder_away"],
    ]);
    expect(count("SELECT COUNT(*) AS n FROM plays WHERE file_id = ?", kept)).toBe(2);
    expect([first, second].map(fileExists)).toEqual([false, false]);
    expect([back, unplugged, last].map(fileExists)).toEqual([true, true, true]);

    // What the list shows after: the two that may only be away, and the
    // track whose only copy is missing.
    mkdirSync(away);
    expect(
      getWorklist(db, "missing_file")
        .map((i) => (i.type === "missing_file" ? i.fileId : 0))
        .sort((a, b) => a - b),
    ).toEqual([back, unplugged, last]);
  });

  it("forgets nothing when nothing qualifies", () => {
    const song = track("Clean");
    copy(song, "here.flac");
    expect(forgetEveryMissingCopy(db)).toEqual({ forgotten: [], skipped: [] });
  });
});
