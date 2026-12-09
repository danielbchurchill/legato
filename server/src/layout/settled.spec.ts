import { afterEach, describe, expect, it } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { openDb } from "../db.js";
import { MIGRATIONS } from "../migrations/manifest.generated.js";
import { openSqlite, type Database } from "../sqlite.js";
import { releasePlacements, saveSettledPositions } from "./settled.js";

// Legato v4 (#638): a node dropped by hand is placed, and stays put until
// it's released. The flag rides on the settled positions (#274).

let dataDir: string | null = null;

afterEach(() => {
  if (dataDir) rmSync(dataDir, { recursive: true, force: true });
  dataDir = null;
});

type Row = { user_x: number | null; user_y: number | null; settled_x: number | null; settled_y: number | null; placed: number };

function node(db: Database, x: number, y: number): number {
  const id = (db.prepare("INSERT INTO nodes (type, title) VALUES ('recording', 'Sinnerman') RETURNING id").get() as { id: number }).id;
  db.prepare("INSERT INTO positions (node_id, granularity, seed_x, seed_y, seed_version) VALUES (?, 'tracks', ?, ?, 1)").run(id, x, y);
  return id;
}

function row(db: Database, id: number): Row {
  return db.prepare("SELECT user_x, user_y, settled_x, settled_y, placed FROM positions WHERE node_id = ?").get(id) as Row;
}

describe("placed (#638)", () => {
  it("round-trips: a drop places the node at the drop, a release lets it go", () => {
    const db = openDb(":memory:");
    const id = node(db, 0, 0);

    expect(saveSettledPositions(db, [{ id, x: 12.5, y: -3, placed: true }])).toBe(1);
    expect(row(db, id)).toEqual({ user_x: 12.5, user_y: -3, settled_x: 12.5, settled_y: -3, placed: 1 });

    expect(saveSettledPositions(db, [{ id, x: 20, y: 4, placed: false }])).toBe(1);
    expect(row(db, id)).toEqual({ user_x: 20, user_y: 4, settled_x: 20, settled_y: 4, placed: 0 });
  });

  it("a plain settle leaves a placed node where it was dropped", () => {
    const db = openDb(":memory:");
    const id = node(db, 0, 0);
    saveSettledPositions(db, [{ id, x: 1, y: 2, placed: true }]);

    // Another device's map, which still has it loose, settles it elsewhere.
    expect(saveSettledPositions(db, [{ id, x: 50, y: 60 }])).toBe(0);
    expect(row(db, id)).toEqual({ user_x: 1, user_y: 2, settled_x: 1, settled_y: 2, placed: 1 });
  });

  it("a plain settle of a node never placed works as before", () => {
    const db = openDb(":memory:");
    const id = node(db, 0, 0);
    expect(saveSettledPositions(db, [{ id, x: 7, y: 8 }])).toBe(1);
    expect(row(db, id)).toEqual({ user_x: null, user_y: null, settled_x: 7, settled_y: 8, placed: 0 });
  });

  it("releases the nodes named, or every one, and counts only the placed", () => {
    const db = openDb(":memory:");
    const [a, b, c] = [node(db, 0, 0), node(db, 1, 1), node(db, 2, 2)];
    saveSettledPositions(db, [
      { id: a, x: 0, y: 0, placed: true },
      { id: b, x: 1, y: 1, placed: true },
    ]);

    expect(releasePlacements(db, [a, c])).toBe(1);
    expect([row(db, a).placed, row(db, b).placed, row(db, c).placed]).toEqual([0, 1, 0]);
    // Its spot stays: the layout takes it from there.
    expect(row(db, a)).toMatchObject({ user_x: 0, settled_x: 0 });

    saveSettledPositions(db, [{ id: a, x: 0, y: 0, placed: true }]);
    expect(releasePlacements(db, null)).toBe(2);
    expect([row(db, a).placed, row(db, b).placed]).toEqual([0, 0]);
    expect(releasePlacements(db, null)).toBe(0);
  });

  it("reads every row from before 0067 as not placed, a dragged one included", () => {
    dataDir = mkdtempSync(path.join(tmpdir(), "legato-0067-"));
    const dbPath = path.join(dataDir, "legato.db");
    const old = openSqlite(dbPath);
    old.exec("CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL DEFAULT (datetime('now')))");
    for (const { version, sql } of MIGRATIONS) {
      if (version >= 67) break;
      old.exec(sql);
      old.prepare("INSERT INTO schema_migrations (version) VALUES (?)").run(version);
    }
    const loose = node(old, 3, 4);
    // Dragged under #46, when a drop was only a starting point.
    const dragged = node(old, 5, 6);
    old.prepare("UPDATE positions SET user_x = 9, user_y = 9, settled_x = 9, settled_y = 9 WHERE node_id = ?").run(dragged);
    old.close();

    const db = openDb(dbPath, { log: () => {} });
    expect(row(db, loose).placed).toBe(0);
    expect(row(db, dragged)).toEqual({ user_x: 9, user_y: 9, settled_x: 9, settled_y: 9, placed: 0 });
    db.close();
  });
});
