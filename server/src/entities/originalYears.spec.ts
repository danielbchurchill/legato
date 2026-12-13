import { beforeEach, describe, expect, it } from "bun:test";
import type { Database } from "../sqlite.js";
import { openDb } from "../db.js";
import { recompute } from "../recompute.js";
import { copyOriginalYear, yearOf } from "./originalYears.js";

// #672: a track's original year is the earliest of its files' original
// date, original year and own date, and its album's MusicBrainz first
// release. A reissue keeps its own year everywhere but Insights.

let db: Database;
let rootId: number;

beforeEach(() => {
  db = openDb(":memory:");
  rootId = (db.prepare("INSERT INTO library_roots (path) VALUES ('/music') RETURNING id").get() as { id: number }).id;
});

function newRecording(title: string): number {
  const id = (
    db.prepare("INSERT INTO nodes (type, title) VALUES ('recording', ?) RETURNING id").get(title) as { id: number }
  ).id;
  db.prepare("INSERT INTO recordings (node_id) VALUES (?)").run(id);
  return id;
}

/** A file as the scan stores it: tags_raw is normalizeTags' answer, so
 *  releaseDate already prefers an original date (scan/tags.ts). */
function addFile(recording: number, filePath: string, tags: Record<string, unknown>): void {
  db.prepare(
    `INSERT INTO files (recording_node_id, library_root_id, file_path, file_mtime, file_size, match_source, track_no, tags_raw)
     VALUES (?, ?, ?, datetime('now'), 0, 'mbid', ?, ?)`,
  ).run(recording, rootId, filePath, (tags.trackNo as number | undefined) ?? null, JSON.stringify(tags));
}

function track(album: string, title: string, trackNo: number, dates: Record<string, unknown>): number {
  const recording = newRecording(title);
  addFile(recording, `/music/Pearl - ${album}/${trackNo} ${title}.mp3`, {
    title,
    artist: "Pearl",
    album,
    trackNo,
    ...dates,
  });
  return recording;
}

function albumId(title: string): number {
  return (db.prepare("SELECT id FROM nodes WHERE type = 'release' AND title = ?").get(title) as { id: number }).id;
}

function firstRelease(album: string, date: string, confidence = 1): void {
  db.prepare(
    "INSERT INTO field_provenance (node_id, field, value, source, confidence) VALUES (?, 'first_release_date', ?, 'musicbrainz', ?)",
  ).run(albumId(album), date, confidence);
}

function album(title: string) {
  return db
    .prepare(
      `SELECT year_min AS yearMin, year_max AS yearMax, original_year_min AS originalMin, original_year_max AS originalMax
         FROM albums WHERE node_id = ?`,
    )
    .get(albumId(title));
}

function originalYear(recording: number): number | null {
  return (
    db.prepare("SELECT original_year AS year FROM recordings WHERE node_id = ?").get(recording) as {
      year: number | null;
    }
  ).year;
}

describe("yearOf and copyOriginalYear", () => {
  it("reads the leading four digits of a date, and a year tag's number", () => {
    expect(yearOf("1971-11-08")).toBe(1971);
    expect(yearOf("1971")).toBe(1971);
    expect(yearOf(1971)).toBe(1971);
    expect(yearOf("0000")).toBeNull();
    expect(yearOf("71")).toBeNull();
    expect(yearOf(null)).toBeNull();
    expect(yearOf(Number.NaN)).toBeNull();
  });

  it("takes the earliest year a file says anything about", () => {
    expect(copyOriginalYear({ releaseDate: "2011-03-14", pressingDate: "2011-03-14", originalYear: 1971 })).toBe(1971);
    expect(copyOriginalYear({ releaseDate: "1971-11-08", pressingDate: "2011", originalDate: "1971-11-08" })).toBe(
      1971,
    );
    expect(copyOriginalYear({ releaseDate: "2011" })).toBe(2011);
    expect(copyOriginalYear({})).toBeNull();
  });
});

describe("a reissue's original year (#672)", () => {
  it("comes from an ORIGINALDATE or TDOR tag, which the album's own year already prefers", () => {
    const a = track("Northern Fever", "Rain", 1, {
      releaseDate: "1971-11-08",
      pressingDate: "2011-03-14",
      originalDate: "1971-11-08",
    });
    recompute(db);
    expect(album("Northern Fever")).toEqual({ yearMin: 1971, yearMax: 1971, originalMin: 1971, originalMax: 1971 });
    expect(originalYear(a)).toBe(1971);
  });

  it("comes from an ORIGINALYEAR or TORY tag, while the album keeps the reissue's year", () => {
    const a = track("Northern Fever", "Rain", 1, {
      releaseDate: "2011-03-14",
      pressingDate: "2011-03-14",
      originalYear: 1971,
    });
    const b = track("Northern Fever", "Snow", 2, {
      releaseDate: "2011-03-14",
      pressingDate: "2011-03-14",
      originalYear: 1971,
    });
    recompute(db);
    expect(album("Northern Fever")).toEqual({ yearMin: 2011, yearMax: 2011, originalMin: 1971, originalMax: 1971 });
    expect([originalYear(a), originalYear(b)]).toEqual([1971, 1971]);
  });

  it("comes from the album's MusicBrainz first-release date when the tags have none", () => {
    const a = track("Northern Fever", "Rain", 1, { releaseDate: "2011-03-14", pressingDate: "2011-03-14" });
    recompute(db);
    expect(album("Northern Fever")).toEqual({ yearMin: 2011, yearMax: 2011, originalMin: 2011, originalMax: 2011 });
    firstRelease("Northern Fever", "1971-11-08");
    recompute(db);
    expect(album("Northern Fever")).toEqual({ yearMin: 2011, yearMax: 2011, originalMin: 1971, originalMax: 1971 });
    expect(originalYear(a)).toBe(1971);
  });

  it("takes the MusicBrainz date the details tab shows: the most confident, then the newest", () => {
    track("Northern Fever", "Rain", 1, { releaseDate: "2011" });
    recompute(db);
    firstRelease("Northern Fever", "1975", 0.5);
    firstRelease("Northern Fever", "1971", 1);
    db.prepare("UPDATE field_provenance SET is_active = 0 WHERE value = '1971'").run();
    firstRelease("Northern Fever", "1973", 1);
    recompute(db);
    expect(album("Northern Fever")).toMatchObject({ originalMin: 1973, originalMax: 1973 });
  });

  it("keeps the album's own date when a MusicBrainz match says later, since it can't have come out after a copy you hold", () => {
    const a = track("Shore", "Sand", 1, { releaseDate: "1965" });
    recompute(db);
    firstRelease("Shore", "1990-01-01");
    recompute(db);
    expect(album("Shore")).toEqual({ yearMin: 1965, yearMax: 1965, originalMin: 1965, originalMax: 1965 });
    expect(originalYear(a)).toBe(1965);
  });

  it("uses the first release alone for an album with no date of its own", () => {
    const a = track("Shore", "Sand", 1, {});
    recompute(db);
    firstRelease("Shore", "1966");
    recompute(db);
    expect(album("Shore")).toEqual({ yearMin: null, yearMax: null, originalMin: 1966, originalMax: 1966 });
    expect(originalYear(a)).toBe(1966);
  });

  it("spans a compilation's tracks by when each first came out", () => {
    track("Best Of", "Early", 1, { releaseDate: "1999", originalYear: 1965 });
    track("Best Of", "Late", 2, { releaseDate: "1999", originalDate: "1980-05-01" });
    track("Best Of", "New", 3, { releaseDate: "1999" });
    recompute(db);
    expect(album("Best Of")).toEqual({ yearMin: 1999, yearMax: 1999, originalMin: 1965, originalMax: 1999 });
  });

  it("counts, for a track on two albums, the copies in each album's own folder (#618)", () => {
    const shared = newRecording("Late");
    addFile(shared, "/music/Pearl - Shore/02 Late.flac", {
      title: "Late",
      artist: "Pearl",
      album: "Shore",
      trackNo: 2,
      releaseDate: "1966",
    });
    addFile(shared, "/music/Pearl - Best Of/07 Late.flac", {
      title: "Late",
      artist: "Pearl",
      album: "Best Of",
      trackNo: 7,
      releaseDate: "1976",
      originalYear: 1975,
    });
    track("Shore", "Sand", 1, { releaseDate: "1966" });
    track("Best Of", "Other", 1, { releaseDate: "1976" });
    recompute(db);
    expect(album("Shore")).toEqual({ yearMin: 1966, yearMax: 1966, originalMin: 1966, originalMax: 1966 });
    expect(album("Best Of")).toEqual({ yearMin: 1976, yearMax: 1976, originalMin: 1975, originalMax: 1976 });
    expect(originalYear(shared)).toBe(1966);
  });

  it("writes nothing to the tracks when a recompute finds nothing new", () => {
    track("Northern Fever", "Rain", 1, { releaseDate: "2011", originalYear: 1971 });
    recompute(db);
    db.prepare(
      "CREATE TEMP TRIGGER count_writes AFTER UPDATE OF original_year ON recordings BEGIN SELECT RAISE(ABORT, 'wrote'); END",
    ).run();
    expect(() => recompute(db)).not.toThrow();
  });
});
