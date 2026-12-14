import { afterEach, describe, expect, it } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { openDb } from "../db.js";
import { recomputeTracksLayout } from "../layout/seed.js";
import { openSqlite, type Database } from "../sqlite.js";
import { MIGRATIONS } from "./manifest.generated.js";

// Migration 0070 (#679): record labels become a kind the map can show, off
// by default. A map that existed before keeps showing what it showed, and
// every label a track names gets a place, so the chip has something to draw
// before the next scan.

let dataDir: string | null = null;

afterEach(() => {
  if (dataDir) rmSync(dataDir, { recursive: true, force: true });
  dataDir = null;
});

/** A data dir at the schema before 0070, filled in by `fill`, then opened
 * as the upgraded server opens it. */
function upgrade(fill: (db: Database) => void): Database {
  dataDir = mkdtempSync(path.join(tmpdir(), "legato-0070-"));
  const dbPath = path.join(dataDir, "legato.db");
  const old = openSqlite(dbPath);
  old.exec("CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL DEFAULT (datetime('now')))");
  for (const { version, sql } of MIGRATIONS) {
    if (version >= 70) break;
    old.exec(sql);
    old.prepare("INSERT INTO schema_migrations (version) VALUES (?)").run(version);
  }
  old.exec("PRAGMA foreign_keys = ON");
  fill(old);
  old.close();
  return openDb(dbPath, { log: () => {} });
}

const showLabels = (db: Database) =>
  (db.prepare("SELECT value FROM settings WHERE key = 'showLabels'").get() as { value: string } | undefined)?.value ?? null;

function node(db: Database, type: string, title: string): number {
  return (db.prepare("INSERT INTO nodes (type, title) VALUES (?, ?) RETURNING id").get(type, title) as { id: number }).id;
}

function edge(db: Database, from: number, to: number, type: string): void {
  db.prepare("INSERT INTO edges (from_node, to_node, type, source) VALUES (?, ?, ?, 'local')").run(from, to, type);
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

/** A track with a file, by an artist, placed at (x, y). */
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

function artist(db: Database): number {
  db.prepare("INSERT INTO library_roots (path) VALUES ('/fake')").run();
  const id = node(db, "artist", "Harbour Lights");
  db.prepare("INSERT INTO artists (node_id, track_count, album_count) VALUES (?, 2, 0)").run(id);
  place(db, id, 0, 0);
  return id;
}

describe("migration 0070: labels on the map (#679)", () => {
  it("writes labels off for a library that already has a map", () => {
    const db = upgrade((old) => track(old, artist(old), 10, 20));
    expect(showLabels(db)).toBe("false");
  });

  it("writes nothing for a data dir with no map, which starts from the chip's own default", () => {
    expect(showLabels(upgrade(() => {}))).toBeNull();
    expect(showLabels(openDb(":memory:"))).toBeNull();
  });

  it("leaves labels as they were when the library already set them", () => {
    const db = upgrade((old) => {
      track(old, artist(old), 10, 20);
      old.prepare("INSERT INTO settings (key, value) VALUES ('showLabels', 'true')").run();
    });
    expect(showLabels(db)).toBe("true");
  });

  // The dot size slider shows the mean of every kind's size, a missing one
  // counting as 1 (src/canvas/nodeTypes.ts's nodeSizeScale).
  it("starts labels' dot size at the slider's value, so the slider doesn't move", () => {
    const size = (db: Database) =>
      (db.prepare("SELECT value FROM settings WHERE key = 'nodeSize:label'").get() as { value: string } | undefined)?.value ?? null;
    const moved = upgrade((old) => {
      for (const type of ["artist", "release", "recording", "credit"]) {
        old.prepare("INSERT INTO settings (key, value) VALUES (?, '1.40')").run(`nodeSize:${type}`);
      }
    });
    expect(size(moved)).toBe("1.40");
    const apart = upgrade((old) => {
      old.prepare("INSERT INTO settings (key, value) VALUES ('nodeSize:artist', '2.00'), ('nodeSize:credit', '0.60')").run();
    });
    expect(size(apart)).toBe("1.15");
    expect(size(upgrade(() => {}))).toBeNull();
  });

  it("places every label a track names where the next recompute would, moving nothing already placed", () => {
    let ids: Record<string, number> = {};
    const db = upgrade((old) => {
      const by = artist(old);
      const one = track(old, by, 10, 20);
      const two = track(old, by, 30, 60);
      const iron = node(old, "label", "Iron Coast Records");
      edge(old, one, iron, "released_on");
      edge(old, two, iron, "released_on");
      const apple = node(old, "label", "Apple");
      edge(old, two, apple, "released_on");
      // Named only by a track with no file, which has no place.
      const fileless = node(old, "recording", "No file");
      const philips = node(old, "label", "Philips");
      edge(old, fileless, philips, "released_on");
      // A label nothing names gets no place.
      const unused = node(old, "label", "Nobody's Records");
      ids = { by, one, two, iron, apple, philips, unused };
    });
    const at = (id: number) =>
      db.prepare("SELECT seed_x AS x, seed_y AS y, settled_x AS sx FROM positions WHERE node_id = ? AND granularity = 'tracks'").get(id) ?? null;

    expect(at(ids.iron!)).toEqual({ x: 20, y: 40, sx: null });
    expect(at(ids.apple!)).toEqual({ x: 30, y: 60, sx: null });
    expect(at(ids.philips!)).toEqual({ x: 0, y: 0, sx: null });
    expect(at(ids.unused!)).toBeNull();
    expect(at(ids.one!)).toEqual({ x: 10, y: 20, sx: 11 });

    // The recompute gives the labels the seeds the migration did. It
    // reseeds the tracks themselves, so they're compared against it.
    const seeds = (id: number) => db.prepare("SELECT seed_x AS x, seed_y AS y FROM positions WHERE node_id = ?").get(id) as { x: number; y: number };
    recomputeTracksLayout(db);
    const one = seeds(ids.one!);
    const two = seeds(ids.two!);
    expect(seeds(ids.iron!).x).toBeCloseTo((one.x + two.x) / 2);
    expect(seeds(ids.iron!).y).toBeCloseTo((one.y + two.y) / 2);
    expect(seeds(ids.apple!)).toEqual(two);
    expect(seeds(ids.philips!)).toEqual({ x: 0, y: 0 });
  });
});
