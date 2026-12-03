import { afterEach, describe, expect, it } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { openDb } from "../db.js";
import { recomputeTracksLayout } from "../layout/seed.js";
import { openSqlite, type Database } from "../sqlite.js";
import { MIGRATIONS } from "./manifest.generated.js";

// Migration 0061 (#592): the map's one "people" chip becomes a chip per role.
// A map that existed before keeps what it showed, a new one starts with
// every role off, and everyone credited with a role gets a place on the map.

const ROLES = ["showProducers", "showEngineers", "showMixers", "showMastering", "showPlayers", "showOtherPeople"];

let dataDir: string | null = null;

afterEach(() => {
  if (dataDir) rmSync(dataDir, { recursive: true, force: true });
  dataDir = null;
});

/** A data dir at the schema before 0061, filled in by `fill`, then opened
 * as the upgraded server opens it. */
function upgrade(fill: (db: Database) => void): Database {
  dataDir = mkdtempSync(path.join(tmpdir(), "legato-0061-"));
  const dbPath = path.join(dataDir, "legato.db");
  const old = openSqlite(dbPath);
  old.exec("CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL DEFAULT (datetime('now')))");
  for (const { version, sql } of MIGRATIONS) {
    if (version >= 61) break;
    old.exec(sql);
    old.prepare("INSERT INTO schema_migrations (version) VALUES (?)").run(version);
  }
  old.exec("PRAGMA foreign_keys = ON");
  fill(old);
  old.close();
  return openDb(dbPath, { log: () => {} });
}

function roles(db: Database): Record<string, string> {
  const rows = db.prepare(`SELECT key, value FROM settings WHERE key IN (${ROLES.map(() => "?").join(", ")})`).all(...ROLES) as {
    key: string;
    value: string;
  }[];
  return Object.fromEntries(rows.map((row) => [row.key, row.value]));
}

function node(db: Database, type: string, title: string): number {
  return (db.prepare("INSERT INTO nodes (type, title) VALUES (?, ?) RETURNING id").get(type, title) as { id: number }).id;
}

function edge(db: Database, from: number, to: number, type: string): void {
  db.prepare("INSERT INTO edges (from_node, to_node, type, source) VALUES (?, ?, ?, 'musicbrainz')").run(from, to, type);
}

function place(db: Database, id: number, x: number, y: number): void {
  db.prepare("INSERT INTO positions (node_id, granularity, seed_x, seed_y, seed_version, settled_x, settled_y) VALUES (?, 'tracks', ?, ?, 1, ?, ?)").run(
    id,
    x,
    y,
    x + 1,
    y + 1,
  );
}

/** A track with a file, by an artist of yours, placed at (x, y). */
function track(db: Database, artist: number, x: number, y: number): number {
  const id = node(db, "recording", `Track at ${x},${y}`);
  db.prepare("INSERT INTO recordings (node_id) VALUES (?)").run(id);
  db.prepare(
    "INSERT INTO files (recording_node_id, library_root_id, file_path, file_mtime, file_size) VALUES (?, (SELECT id FROM library_roots LIMIT 1), ?, datetime('now'), 0)",
  ).run(id, `/fake/${id}.flac`);
  edge(db, id, artist, "performed_by");
  place(db, id, x, y);
  return id;
}

/** A library whose map has been drawn: an artist and a track, both placed. */
function drawnMap(db: Database): void {
  db.prepare("INSERT INTO library_roots (path) VALUES ('/fake')").run();
  const artist = node(db, "artist", "Harbour Lights");
  db.prepare("INSERT INTO artists (node_id, track_count, album_count) VALUES (?, 1, 0)").run(artist);
  place(db, artist, 0, 0);
  track(db, artist, 10, 20);
}

const keptAsShown = {
  showProducers: "true",
  showEngineers: "true",
  showMixers: "false",
  showMastering: "false",
  showPlayers: "false",
  showOtherPeople: "false",
};

describe("migration 0061: people by role (#592)", () => {
  it("turns people on into the producers and engineers it drew, and the four roles it never drew off", () => {
    const db = upgrade((old) => {
      drawnMap(old);
      old.prepare("INSERT INTO settings (key, value) VALUES ('showCreditNodes', 'true')").run();
    });
    expect(roles(db)).toEqual(keptAsShown);
  });

  // Since #549 people were on until someone turned them off.
  it("reads people never set on a library that has a map as people on", () => {
    expect(roles(upgrade(drawnMap))).toEqual(keptAsShown);
  });

  it("turns people off into every role off", () => {
    const db = upgrade((old) => {
      drawnMap(old);
      old.prepare("INSERT INTO settings (key, value) VALUES ('showCreditNodes', 'false')").run();
    });
    expect(roles(db)).toEqual(Object.fromEntries(ROLES.map((key) => [key, "false"])));
  });

  // A library with files but no map yet is a new map, too: its first scan's
  // recompute hasn't placed anything.
  it("writes nothing for a data dir with no map, so it starts with every role off", () => {
    expect(roles(upgrade(() => {}))).toEqual({});
    const scannedNoMap = upgrade((old) => {
      old.prepare("INSERT INTO library_roots (path) VALUES ('/fake')").run();
      const id = node(old, "recording", "Unplaced");
      old.prepare("INSERT INTO recordings (node_id) VALUES (?)").run(id);
    });
    expect(roles(scannedNoMap)).toEqual({});
    expect(roles(openDb(":memory:"))).toEqual({});
  });

  it("leaves a role that was already set as it was, and people's own setting where it was", () => {
    const db = upgrade((old) => {
      drawnMap(old);
      old.prepare("INSERT INTO settings (key, value) VALUES ('showCreditNodes', 'true'), ('showPlayers', 'true')").run();
    });
    expect(roles(db)).toEqual({ ...keptAsShown, showPlayers: "true" });
    expect(db.prepare("SELECT value FROM settings WHERE key = 'showCreditNodes'").get()).toEqual({ value: "true" });
  });

  it("places everyone credited with a role where the next recompute would, moving no one already placed", () => {
    let ids: Record<string, number> = {};
    const db = upgrade((old) => {
      old.prepare("INSERT INTO library_roots (path) VALUES ('/fake')").run();
      const artist = node(old, "artist", "Harbour Lights");
      old.prepare("INSERT INTO artists (node_id, track_count, album_count) VALUES (?, 2, 0)").run(artist);
      place(old, artist, 0, 0);
      const one = track(old, artist, 10, 20);
      const two = track(old, artist, 30, 60);
      // Placed already, as a producer, by an earlier recompute.
      const producer = node(old, "credit", "Mara Quinn");
      edge(old, one, producer, "produced_by");
      edge(old, two, producer, "mixed_by");
      place(old, producer, 10, 20);
      // Credited only with roles the map had no place for.
      const player = node(old, "credit", "Leo Park");
      edge(old, one, player, "performed_credit");
      edge(old, two, player, "arranged_by");
      const mastering = node(old, "credit", "Ana Ruiz");
      edge(old, two, mastering, "mastered_by");
      // A track with no file has no place, so it pulls on no one.
      const unplaced = node(old, "recording", "No file");
      const remixer = node(old, "credit", "Iron Coast");
      edge(old, unplaced, remixer, "remixed_by");
      // An artist of yours who mixed a record keeps the artist's place.
      const mixingArtist = node(old, "artist", "Velvet Signals");
      old.prepare("INSERT INTO artists (node_id, track_count, album_count) VALUES (?, 0, 0)").run(mixingArtist);
      edge(old, one, mixingArtist, "mixed_by");
      place(old, mixingArtist, -5, -5);
      ids = { artist, one, two, producer, player, mastering, remixer, mixingArtist };
    });
    const at = (id: number) =>
      db.prepare("SELECT seed_x AS x, seed_y AS y, settled_x AS sx FROM positions WHERE node_id = ? AND granularity = 'tracks'").get(id);

    expect(at(ids.player!)).toEqual({ x: 20, y: 40, sx: null });
    expect(at(ids.mastering!)).toEqual({ x: 30, y: 60, sx: null });
    expect(at(ids.remixer!)).toEqual({ x: 0, y: 0, sx: null });
    expect(at(ids.producer!)).toEqual({ x: 10, y: 20, sx: 11 });
    expect(at(ids.mixingArtist!)).toEqual({ x: -5, y: -5, sx: -4 });

    // The recompute gives the new people the seeds the migration did. It
    // reseeds the tracks themselves, so they're compared against it.
    const seeds = (id: number) => db.prepare("SELECT seed_x AS x, seed_y AS y FROM positions WHERE node_id = ?").get(id) as { x: number; y: number };
    recomputeTracksLayout(db);
    const one = seeds(ids.one!);
    const two = seeds(ids.two!);
    expect(seeds(ids.player!).x).toBeCloseTo((one.x + two.x) / 2);
    expect(seeds(ids.player!).y).toBeCloseTo((one.y + two.y) / 2);
    expect(seeds(ids.mastering!)).toEqual(two);
    expect(seeds(ids.remixer!)).toEqual({ x: 0, y: 0 });
  });
});
