import { beforeEach, describe, expect, it } from "bun:test";
import type { Database } from "../sqlite.js";
import { openDb } from "../db.js";
import { recompute } from "../recompute.js";
import { search } from "../routes/search.js";
import { applyCredits } from "../enrich/credits.js";
import { forget } from "../trash/forget.js";
import { applyLineChoice, undoLineDecision } from "../match/artistLines.js";
import { removeUnusedPeople } from "./unusedPeople.js";

// Issue #617: an artist or credit that nothing credits any more goes from
// search, the Library and the map at the next recompute, unless it carries
// something of the owner's.

let db: Database;
let rootId: number;

beforeEach(() => {
  db = openDb(":memory:");
  rootId = (db.prepare("INSERT INTO library_roots (path) VALUES ('/music') RETURNING id").get() as { id: number }).id;
});

function addTrack(filePath: string, tags: Record<string, unknown>): { fileId: number; recording: number } {
  const title = typeof tags.title === "string" ? tags.title : "x";
  const recording = (db.prepare("INSERT INTO nodes (type, title) VALUES ('recording', ?) RETURNING id").get(title) as { id: number }).id;
  db.prepare("INSERT INTO recordings (node_id) VALUES (?)").run(recording);
  const fileId = (
    db
      .prepare(
        `INSERT INTO files (recording_node_id, library_root_id, file_path, file_mtime, file_size, match_source, track_no, tags_raw)
         VALUES (?, ?, ?, datetime('now'), 0, 'mbid', ?, ?) RETURNING id`,
      )
      .get(recording, rootId, filePath, (tags.trackNo as number | undefined) ?? null, JSON.stringify(tags)) as { id: number }
  ).id;
  return { fileId, recording };
}

function person(name: string): number | null {
  return (
    (db.prepare("SELECT id FROM nodes WHERE type IN ('artist', 'credit') AND title = ?").get(name) as { id: number } | undefined)?.id ??
    null
  );
}

// What search lists by exactly this name, as an artist or a credit.
function searchFinds(name: string): boolean {
  return search(db, name, { perKind: 20, total: 50 }).some((hit) => (hit.type === "artist" || hit.type === "credit") && hit.title === name);
}

// Whether the Library's artists and the map's positions still have a row.
function inLibraryOrOnMap(id: number): boolean {
  return (
    db.prepare("SELECT 1 FROM artists WHERE node_id = ?").get(id) != null ||
    db.prepare("SELECT 1 FROM positions WHERE node_id = ?").get(id) != null
  );
}

// "Smith & Jones" on two tracks, split by their ARTISTS tags into Smith and
// Jones, and recomputed, so both are artists in the Library and on the map.
function smithAndJones(): { smith: number; jones: number } {
  addTrack("/music/Smith & Jones/1.flac", {
    title: "One",
    artist: "Smith & Jones",
    artists: ["Smith", "Jones"],
    album: "Pair",
    trackNo: 1,
  });
  addTrack("/music/Smith & Jones/2.flac", {
    title: "Two",
    artist: "Smith & Jones",
    artists: ["Smith", "Jones"],
    album: "Pair",
    trackNo: 2,
  });
  recompute(db);
  const smith = person("Smith")!;
  const jones = person("Jones")!;
  expect(inLibraryOrOnMap(jones)).toBe(true);
  expect(searchFinds("Jones")).toBe(true);
  return { smith, jones };
}

function keepWhole(line: string): void {
  applyLineChoice(db, { line, kind: "whole", names: null });
  recompute(db);
}

describe("artists nothing credits any more (#617)", () => {
  it("removes the line's other names once it's kept whole, and folds the first into it", () => {
    const { smith, jones } = smithAndJones();
    db.prepare("INSERT INTO favourites (node_id) VALUES (?)").run(smith);
    keepWhole("Smith & Jones");

    const whole = person("Smith & Jones")!;
    // The first name went into the whole line, its favourite with it
    // (match/edges.ts's retireIntoKeptLines).
    expect(person("Smith")).toBeNull();
    expect(db.prepare("SELECT 1 FROM favourites WHERE node_id = ?").get(whole)).not.toBeNull();
    // The second, which nothing credits now, is gone everywhere.
    expect(person("Jones")).toBeNull();
    expect(searchFinds("Jones")).toBe(false);
    expect(inLibraryOrOnMap(jones)).toBe(false);
    expect(db.prepare("SELECT COUNT(*) AS n FROM edges WHERE from_node = ? OR to_node = ?").get(jones, jones)).toEqual({ n: 0 });
    // And a scan's recompute after that changes nothing more.
    recompute(db);
    expect(person("Smith & Jones")).toBe(whole);
  });

  it("removes the names of a split undone, unless one carries something of the owner's", () => {
    addTrack("/music/Smith & Jones/1.flac", { title: "One", artist: "Smith & Jones", album: "Pair", trackNo: 1 });
    recompute(db);
    expect(person("Smith & Jones")).not.toBeNull();
    const { decision } = applyLineChoice(db, { line: "Smith & Jones", kind: "split", names: ["Smith", "Jones", "Somebody Unheard Of"] });
    recompute(db);
    const unheard = person("Somebody Unheard Of")!;
    expect(searchFinds("Somebody Unheard Of")).toBe(true);
    db.prepare("INSERT INTO favourites (node_id) VALUES (?)").run(person("Jones")!);

    undoLineDecision(db, decision.id);
    recompute(db);
    expect(person("Smith & Jones")).not.toBeNull();
    expect(person("Smith")).toBeNull();
    expect(person("Somebody Unheard Of")).toBeNull();
    expect(searchFinds("Somebody Unheard Of")).toBe(false);
    expect(inLibraryOrOnMap(unheard)).toBe(false);
    // The favourite keeps Jones, as the owner left it.
    expect(person("Jones")).not.toBeNull();
  });

  it("leaves a name that something else still credits", () => {
    smithAndJones();
    addTrack("/music/Jones/1.flac", { title: "Solo", artist: "Jones", album: "Alone", trackNo: 1 });
    keepWhole("Smith & Jones");
    expect(person("Jones")).not.toBeNull();
    expect(searchFinds("Jones")).toBe(true);
  });

  it("leaves a name a MusicBrainz relation or a band membership still names", () => {
    const { jones } = smithAndJones();
    const other = addTrack("/music/Other/1.flac", { title: "Other", artist: "Other", album: "Other", trackNo: 1 });
    db.prepare(
      "INSERT INTO edges (from_node, to_node, type, source, label) VALUES (?, ?, 'performed_credit', 'musicbrainz', 'guitar')",
    ).run(other.recording, jones);
    keepWhole("Smith & Jones");
    expect(person("Jones")).toBe(jones);

    db.prepare("DELETE FROM edges WHERE to_node = ? AND source = 'musicbrainz'").run(jones);
    db.prepare("INSERT INTO edges (from_node, to_node, type, source) VALUES (?, ?, 'member_of', 'musicbrainz')").run(
      jones,
      person("Other")!,
    );
    recompute(db);
    expect(person("Jones")).toBe(jones);
  });

  const OWNERS: [string, (id: number) => void][] = [
    ["a favourite", (id) => db.prepare("INSERT INTO favourites (node_id) VALUES (?)").run(id)],
    [
      "a connection drawn by hand to it",
      (id) =>
        db
          .prepare("INSERT INTO edges (from_node, to_node, type, source) VALUES (?, ?, 'collaborated_with', 'manual')")
          .run(person("Smith & Jones")!, id),
    ],
    [
      "a connection drawn by hand from it",
      (id) =>
        db
          .prepare("INSERT INTO edges (from_node, to_node, type, source) VALUES (?, ?, 'collaborated_with', 'manual')")
          .run(id, person("Smith & Jones")!),
    ],
    [
      "a position dragged on the map",
      (id) =>
        db
          .prepare(
            "INSERT OR REPLACE INTO positions (node_id, granularity, seed_x, seed_y, user_x, user_y) VALUES (?, 'artists', 0, 0, 5, 5)",
          )
          .run(id),
    ],
    ["a photo set by hand", (id) => db.prepare("INSERT INTO cover_art (node_id, source, hash) VALUES (?, 'manual', 'by-hand')").run(id)],
    [
      "a field set by hand",
      (id) => db.prepare("INSERT INTO field_provenance (node_id, field, value, source) VALUES (?, 'title', 'Jones', 'manual')").run(id),
    ],
  ];
  for (const [what, give] of OWNERS) {
    it(`keeps an artist nothing credits when it carries ${what}`, () => {
      const { jones } = smithAndJones();
      applyLineChoice(db, { line: "Smith & Jones", kind: "whole", names: null });
      give(jones);
      recompute(db);
      expect(person("Jones")).toBe(jones);
    });
  }

  it("takes what enrichment found for it, and its seeded position, with it", () => {
    const { jones } = smithAndJones();
    db.prepare("INSERT INTO cover_art (node_id, source, hash) VALUES (?, 'artist_image', 'found')").run(jones);
    db.prepare("INSERT INTO descriptions (node_id, body, source) VALUES (?, 'A singer.', 'wikipedia')").run(jones);
    db.prepare("INSERT INTO field_provenance (node_id, field, value, source) VALUES (?, 'mbid', 'x', 'musicbrainz')").run(jones);
    db.prepare("INSERT INTO enrich_jobs (node_id, job_type, status) VALUES (?, 'artist_image_lookup', 'done')").run(jones);
    keepWhole("Smith & Jones");
    expect(person("Jones")).toBeNull();
    for (const table of ["cover_art", "descriptions", "field_provenance", "enrich_jobs", "positions", "artists"]) {
      expect({ table, rows: db.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE node_id = ?`).get(jones) }).toEqual({
        table,
        rows: { n: 0 },
      });
    }
  });

  it("removes the artist a tag edit took a track's only credit from", () => {
    const { fileId } = addTrack("/music/Pearl/1.flac", { title: "One", artist: "Pearl", album: "Shore", trackNo: 1, producer: ["Ruby"] });
    recompute(db);
    expect(person("Pearl")).not.toBeNull();
    expect(person("Ruby")).not.toBeNull();
    db.prepare("UPDATE files SET tags_raw = ? WHERE id = ?").run(
      JSON.stringify({ title: "One", artist: "Opal", album: "Shore", trackNo: 1 }),
      fileId,
    );
    recompute(db);
    expect(person("Pearl")).toBeNull();
    expect(person("Ruby")).toBeNull();
    expect(person("Opal")).not.toBeNull();
  });

  it("removes the artist of a track deleted to the trash", () => {
    const { fileId, recording } = addTrack("/music/Pearl/1.flac", { title: "One", artist: "Pearl", album: "Shore", trackNo: 1 });
    recompute(db);
    const release = (
      db.prepare("SELECT to_node FROM edges WHERE from_node = ? AND type = 'appears_on'").get(recording) as { to_node: number }
    ).to_node;
    db.transaction(() => forget(db, [fileId], [recording], [release]))();
    recompute(db);
    expect(person("Pearl")).toBeNull();
  });

  it("removes a person MusicBrainz named in a relation Legato keeps no edge for", () => {
    const { recording } = addTrack("/music/Pearl/1.flac", { title: "One", artist: "Pearl", album: "Shore", trackNo: 1 });
    applyCredits(db, recording, [
      { type: "producer", artistName: "Ruby", attributes: [] },
      { type: "recording", artistName: "Jet", attributes: [] },
    ]);
    recompute(db);
    expect(person("Ruby")).not.toBeNull();
    expect(person("Jet")).toBeNull();
  });

  it("writes nothing when nobody is left without a credit", () => {
    smithAndJones();
    const changes = () => (db.prepare("SELECT total_changes() AS n").get() as { n: number }).n;
    const before = changes();
    expect(removeUnusedPeople(db)).toBe(0);
    expect(changes()).toBe(before);
  });
});
