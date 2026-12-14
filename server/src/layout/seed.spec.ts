import { describe, expect, it } from "bun:test";
import type { Database } from "../sqlite.js";
import { openDb } from "../db.js";
import { rebuildLayout, recomputeAllLayouts, recomputeTracksLayout } from "./seed.js";
import { recomputeEntities } from "../entities/aggregate.js";

// computeClusteredSeeds' own properties (determinism, spread, decade/group
// separation, unknown-region handling) are covered by layout/cluster.spec.ts
// — this file covers the DB-reading orchestration on top: which nodes get
// fed to the cluster algorithm, at which granularity, from which edges, and
// (since 2026-08-29's combined graph) how release/artist entities get
// seeded from their recordings' positions.

function makeNode(db: Database, type: string, title: string): number {
  const row = db.prepare("INSERT INTO nodes (type, title) VALUES (?, ?) RETURNING id").get(type, title) as {
    id: number;
  };
  return row.id;
}

function insertEdge(db: Database, from: number, to: number, type: string): void {
  db.prepare("INSERT INTO edges (from_node, to_node, type, source) VALUES (?, ?, ?, 'local')").run(from, to, type);
}

function buildLibrary(db: Database) {
  const artist = makeNode(db, "artist", "The Beatles");
  const release = makeNode(db, "release", "Abbey Road");
  const year = makeNode(db, "year", "1969");
  const recording = makeNode(db, "recording", "Come Together");
  db.prepare("INSERT INTO recordings (node_id, canonical_duration_ms) VALUES (?, ?)").run(recording, 259000);
  db.prepare("INSERT INTO files (recording_node_id, library_root_id, file_path, file_mtime, file_size) VALUES (?, (SELECT id FROM library_roots LIMIT 1), '/fake/x.flac', datetime('now'), 0)").run(recording);
  db.prepare(
    "INSERT INTO albums (node_id, primary_artist_node_id, track_count, total_duration_ms, year_min, year_max) VALUES (?, ?, 1, 259000, 1969, 1969)",
  ).run(release, artist);
  db.prepare("INSERT INTO artists (node_id, track_count, album_count) VALUES (?, 1, 1)").run(artist);
  insertEdge(db, recording, artist, "performed_by");
  insertEdge(db, recording, release, "appears_on");
  insertEdge(db, recording, year, "released_in");
  return { artist, release, year, recording };
}

function pos(db: Database, nodeId: number) {
  return db.prepare("SELECT seed_x, seed_y FROM positions WHERE node_id = ? AND granularity = 'tracks'").get(nodeId) as
    | { seed_x: number; seed_y: number }
    | undefined;
}

describe("recomputeTracksLayout", () => {
  it("positions a recording and its release/artist, but not its year node", () => {
    const db = openDb(":memory:");
    db.prepare("INSERT INTO library_roots (path) VALUES ('/fake')").run();
    const { artist, release, year, recording } = buildLibrary(db);

    recomputeTracksLayout(db);

    for (const nodeId of [recording, artist, release]) {
      const row = pos(db, nodeId);
      expect(row).toBeDefined();
      expect(Number.isFinite(row!.seed_x)).toBe(true);
      expect(Number.isFinite(row!.seed_y)).toBe(true);
    }
    expect(pos(db, year)).toBeUndefined();
  });

  it("seeds a release at the centroid of its recordings' positions", () => {
    const db = openDb(":memory:");
    db.prepare("INSERT INTO library_roots (path) VALUES ('/fake')").run();
    const artist = makeNode(db, "artist", "The Beatles");
    const release = makeNode(db, "release", "Abbey Road");
    db.prepare(
      "INSERT INTO albums (node_id, primary_artist_node_id, track_count, total_duration_ms, year_min, year_max) VALUES (?, ?, 2, 0, 1969, 1969)",
    ).run(release, artist);
    db.prepare("INSERT INTO artists (node_id, track_count, album_count) VALUES (?, 2, 1)").run(artist);
    const libraryRootId = db.prepare("SELECT id FROM library_roots LIMIT 1").get() as { id: number };
    const r1 = makeNode(db, "recording", "Track 1");
    const r2 = makeNode(db, "recording", "Track 2");
    for (const r of [r1, r2]) {
      db.prepare("INSERT INTO recordings (node_id) VALUES (?)").run(r);
      db.prepare(
        "INSERT INTO files (recording_node_id, library_root_id, file_path, file_mtime, file_size) VALUES (?, ?, ?, datetime('now'), 0)",
      ).run(r, libraryRootId.id, `/fake/${r}.flac`);
      insertEdge(db, r, artist, "performed_by");
      insertEdge(db, r, release, "appears_on");
    }

    recomputeTracksLayout(db);

    const [p1, p2, releasePos] = [pos(db, r1)!, pos(db, r2)!, pos(db, release)!];
    expect(releasePos.seed_x).toBeCloseTo((p1.seed_x + p2.seed_x) / 2);
    expect(releasePos.seed_y).toBeCloseTo((p1.seed_y + p2.seed_y) / 2);
  });

  it("still positions a release/artist entity with no recordings at all, without throwing", () => {
    const db = openDb(":memory:");
    db.prepare("INSERT INTO library_roots (path) VALUES ('/fake')").run();
    const artist = makeNode(db, "artist", "Nobody's Heard Of Them");
    const release = makeNode(db, "release", "Unreleased");
    db.prepare("INSERT INTO artists (node_id, track_count, album_count) VALUES (?, 0, 0)").run(artist);
    db.prepare(
      "INSERT INTO albums (node_id, primary_artist_node_id, track_count, total_duration_ms) VALUES (?, NULL, 0, 0)",
    ).run(release);

    expect(() => recomputeTracksLayout(db)).not.toThrow();
    expect(pos(db, artist)).toBeDefined();
    expect(pos(db, release)).toBeDefined();
  });

  it("clusters two recordings by the same artist near each other, apart from a third artist", () => {
    const db = openDb(":memory:");
    db.prepare("INSERT INTO library_roots (path) VALUES ('/fake')").run();

    const artistA = makeNode(db, "artist", "Artist A");
    const artistB = makeNode(db, "artist", "Artist B");
    const year = makeNode(db, "year", "1970");
    const r1 = makeNode(db, "recording", "Track 1");
    const r2 = makeNode(db, "recording", "Track 2");
    const r3 = makeNode(db, "recording", "Track 3");
    const libraryRootId = db.prepare("SELECT id FROM library_roots LIMIT 1").get() as { id: number };
    for (const r of [r1, r2, r3]) {
      db.prepare("INSERT INTO recordings (node_id) VALUES (?)").run(r);
      db.prepare(
        "INSERT INTO files (recording_node_id, library_root_id, file_path, file_mtime, file_size) VALUES (?, ?, ?, datetime('now'), 0)",
      ).run(r, libraryRootId.id, `/fake/${r}.flac`);
    }
    insertEdge(db, r1, artistA, "performed_by");
    insertEdge(db, r1, year, "released_in");
    insertEdge(db, r2, artistA, "performed_by");
    insertEdge(db, r2, year, "released_in");
    insertEdge(db, r3, artistB, "performed_by");
    insertEdge(db, r3, year, "released_in");

    // As recompute() does: the entities first, which decide each track's
    // artist (#359).
    recomputeEntities(db);
    recomputeTracksLayout(db);

    const [p1, p2, p3] = [pos(db, r1)!, pos(db, r2)!, pos(db, r3)!];

    const distSameArtist = Math.hypot(p1.seed_x - p2.seed_x, p1.seed_y - p2.seed_y);
    const distDifferentArtist = Math.hypot(p1.seed_x - p3.seed_x, p1.seed_y - p3.seed_y);
    expect(distSameArtist).toBeLessThan(distDifferentArtist);
  });

  // #359: the map clusters a track under its first credit that is an artist,
  // so its seed starts it there, not in the cell of a 'credit' node
  // credited ahead of the artist.
  it("seeds a track crediting a credit node first in its artist's cell", () => {
    const db = openDb(":memory:");
    db.prepare("INSERT INTO library_roots (path) VALUES ('/fake')").run();
    const artist = makeNode(db, "artist", "Artist A");
    const credit = makeNode(db, "credit", "Producer P");
    const year = makeNode(db, "year", "1970");
    const libraryRootId = db.prepare("SELECT id FROM library_roots LIMIT 1").get() as { id: number };
    const tracks = [1, 2, 3, 4].map((i) => {
      const r = makeNode(db, "recording", `Track ${i}`);
      db.prepare("INSERT INTO recordings (node_id) VALUES (?)").run(r);
      db.prepare(
        "INSERT INTO files (recording_node_id, library_root_id, file_path, file_mtime, file_size) VALUES (?, ?, ?, datetime('now'), 0)",
      ).run(r, libraryRootId.id, `/fake/${r}.flac`);
      insertEdge(db, r, year, "released_in");
      return r;
    });
    const [own, alsoOwn, creditFirst, creditOnly] = tracks as [number, number, number, number];
    insertEdge(db, own, artist, "performed_by");
    insertEdge(db, alsoOwn, artist, "performed_by");
    insertEdge(db, creditFirst, credit, "performed_by");
    insertEdge(db, creditFirst, artist, "performed_by");
    insertEdge(db, creditOnly, credit, "performed_by");

    recomputeEntities(db);
    recomputeTracksLayout(db);

    // Seeded within the artist's cell, so no farther from the artist's own
    // tracks than they are from each other plus the cell's spread, and
    // apart from the track only the credit node performs, which has no
    // artist and starts unclustered.
    const distance = (a: number, b: number) => Math.hypot(pos(db, a)!.seed_x - pos(db, b)!.seed_x, pos(db, a)!.seed_y - pos(db, b)!.seed_y);
    expect(distance(creditFirst, own)).toBeLessThan(distance(creditFirst, creditOnly));
    expect(distance(creditFirst, alsoOwn)).toBeLessThan(distance(creditFirst, creditOnly));
    expect(db.prepare("SELECT artist_node_id AS artist FROM recordings WHERE node_id = ?").get(creditFirst)).toEqual({ artist });
    expect(db.prepare("SELECT artist_node_id AS artist FROM recordings WHERE node_id = ?").get(creditOnly)).toEqual({ artist: null });
  });
});

describe("credit node seeding (#24)", () => {
  it("seeds a credit node at the centroid of the recordings that credit it as producer or engineer", () => {
    const db = openDb(":memory:");
    db.prepare("INSERT INTO library_roots (path) VALUES ('/fake')").run();
    const artist = makeNode(db, "artist", "The Beatles");
    const producer = makeNode(db, "credit", "George Martin");
    const libraryRootId = db.prepare("SELECT id FROM library_roots LIMIT 1").get() as { id: number };
    const r1 = makeNode(db, "recording", "Come Together");
    const r2 = makeNode(db, "recording", "Something");
    for (const r of [r1, r2]) {
      db.prepare("INSERT INTO recordings (node_id) VALUES (?)").run(r);
      db.prepare(
        "INSERT INTO files (recording_node_id, library_root_id, file_path, file_mtime, file_size) VALUES (?, ?, ?, datetime('now'), 0)",
      ).run(r, libraryRootId.id, `/fake/${r}.flac`);
      insertEdge(db, r, artist, "performed_by");
    }
    insertEdge(db, r1, producer, "produced_by");
    insertEdge(db, r2, producer, "engineered_by");

    recomputeTracksLayout(db);

    const [p1, p2, producerPos] = [pos(db, r1)!, pos(db, r2)!, pos(db, producer)!];
    expect(producerPos.seed_x).toBeCloseTo((p1.seed_x + p2.seed_x) / 2);
    expect(producerPos.seed_y).toBeCloseTo((p1.seed_y + p2.seed_y) / 2);
  });

  it("drops a credit node's position once its last produced_by/engineered_by edge is gone", () => {
    const db = openDb(":memory:");
    db.prepare("INSERT INTO library_roots (path) VALUES ('/fake')").run();
    const producer = makeNode(db, "credit", "George Martin");
    const { recording } = buildLibrary(db);
    insertEdge(db, recording, producer, "produced_by");
    recomputeTracksLayout(db);
    expect(pos(db, producer)).toBeDefined();

    db.prepare("DELETE FROM edges WHERE to_node = ? AND type = 'produced_by'").run(producer);
    recomputeTracksLayout(db);

    expect(pos(db, producer)).toBeUndefined();
  });

  // Issue #273: the artist and the producer are one node now.
  it("seeds an artist who also produced a record by the records they made, not the ones they produced", () => {
    const db = openDb(":memory:");
    db.prepare("INSERT INTO library_roots (path) VALUES ('/fake')").run();
    const { artist, recording } = buildLibrary(db);
    const other = makeNode(db, "artist", "Billy Preston");
    const produced = makeNode(db, "recording", "That's the Way God Planned It");
    db.prepare("INSERT INTO recordings (node_id) VALUES (?)").run(produced);
    db.prepare(
      "INSERT INTO files (recording_node_id, library_root_id, file_path, file_mtime, file_size) VALUES (?, (SELECT id FROM library_roots LIMIT 1), '/fake/p.flac', datetime('now'), 0)",
    ).run(produced);
    db.prepare("INSERT INTO artists (node_id, track_count, album_count) VALUES (?, 1, 0)").run(other);
    insertEdge(db, produced, other, "performed_by");
    insertEdge(db, produced, artist, "produced_by");

    recomputeTracksLayout(db);

    expect(pos(db, artist)).toEqual(pos(db, recording));
  });
});

// Issue #592: the map options choose which people the map draws by role, so
// everyone credited with a role has a place on it, not just producers and
// engineers.
describe("seeding people by every role (#592)", () => {
  function track(db: Database, title: string, artist: number): number {
    const r = makeNode(db, "recording", title);
    db.prepare("INSERT INTO recordings (node_id) VALUES (?)").run(r);
    db.prepare(
      "INSERT INTO files (recording_node_id, library_root_id, file_path, file_mtime, file_size) VALUES (?, (SELECT id FROM library_roots LIMIT 1), ?, datetime('now'), 0)",
    ).run(r, `/fake/${r}.flac`);
    insertEdge(db, r, artist, "performed_by");
    return r;
  }

  it("places someone credited only as a mixer, mastering engineer, player, arranger, conductor, remixer or DJ mixer", () => {
    const db = openDb(":memory:");
    db.prepare("INSERT INTO library_roots (path) VALUES ('/fake')").run();
    const { recording } = buildLibrary(db);
    const roles = ["mixed_by", "mastered_by", "performed_credit", "arranged_by", "conducted_by", "remixed_by", "dj_mixed_by"];
    const people = roles.map((role) => {
      const person = makeNode(db, "credit", `Only ${role}`);
      insertEdge(db, recording, person, role);
      return person;
    });

    recomputeTracksLayout(db);

    // Each at the middle of the one track that credits them: the track itself.
    for (const person of people) expect(pos(db, person)).toEqual(pos(db, recording));
  });

  it("seeds a person at the middle of the tracks of every role they hold", () => {
    const db = openDb(":memory:");
    db.prepare("INSERT INTO library_roots (path) VALUES ('/fake')").run();
    const artist = makeNode(db, "artist", "Harbour Lights");
    const person = makeNode(db, "credit", "Mara Quinn");
    const [produced, mixed, played] = ["One", "Two", "Three"].map((title) => track(db, title, artist)) as [number, number, number];
    insertEdge(db, produced, person, "produced_by");
    insertEdge(db, mixed, person, "mixed_by");
    insertEdge(db, played, person, "performed_credit");

    recomputeTracksLayout(db);

    const tracks = [produced, mixed, played].map((r) => pos(db, r)!);
    expect(pos(db, person)!.seed_x).toBeCloseTo(tracks.reduce((sum, p) => sum + p.seed_x, 0) / 3);
    expect(pos(db, person)!.seed_y).toBeCloseTo(tracks.reduce((sum, p) => sum + p.seed_y, 0) / 3);
  });

  // #274: a scan moves nothing the map has already placed.
  it("places a new mixer without moving anything an existing map placed", () => {
    const db = openDb(":memory:");
    db.prepare("INSERT INTO library_roots (path) VALUES ('/fake')").run();
    const { artist, recording } = buildLibrary(db);
    const second = track(db, "Something", artist);
    const producer = makeNode(db, "credit", "George Martin");
    insertEdge(db, recording, producer, "produced_by");
    recomputeEntities(db);
    recomputeTracksLayout(db);
    // The map settled once and saved where everything came to rest.
    db.prepare("UPDATE positions SET settled_x = seed_x + 3, settled_y = seed_y - 2 WHERE granularity = 'tracks'").run();
    const placed = () =>
      db.prepare("SELECT node_id, seed_x, seed_y, seed_version, user_x, user_y, settled_x, settled_y FROM positions ORDER BY node_id").all() as {
        node_id: number;
      }[];
    const before = placed();

    const mixer = makeNode(db, "credit", "Geoff Emerick");
    insertEdge(db, second, mixer, "mixed_by");
    recomputeEntities(db);
    recomputeTracksLayout(db);

    const after = placed();
    expect(after.filter((row) => row.node_id !== mixer)).toEqual(before);
    expect(pos(db, mixer)).toEqual(pos(db, second));
  });

  it("drops a person's place once their last role is gone", () => {
    const db = openDb(":memory:");
    db.prepare("INSERT INTO library_roots (path) VALUES ('/fake')").run();
    const { recording } = buildLibrary(db);
    const player = makeNode(db, "credit", "Billy Preston");
    insertEdge(db, recording, player, "performed_credit");
    recomputeTracksLayout(db);
    expect(pos(db, player)).toBeDefined();

    db.prepare("DELETE FROM edges WHERE to_node = ?").run(player);
    recomputeTracksLayout(db);

    expect(pos(db, player)).toBeUndefined();
  });

  // #273: someone who is also an artist of yours is the artist node.
  it("keeps an artist who also mixed a record at the artist's own seed", () => {
    const db = openDb(":memory:");
    db.prepare("INSERT INTO library_roots (path) VALUES ('/fake')").run();
    const { artist, recording } = buildLibrary(db);
    const other = makeNode(db, "artist", "Billy Preston");
    db.prepare("INSERT INTO artists (node_id, track_count, album_count) VALUES (?, 1, 0)").run(other);
    const mixed = track(db, "That's the Way God Planned It", other);
    insertEdge(db, mixed, artist, "mixed_by");

    recomputeTracksLayout(db);

    expect(pos(db, artist)).toEqual(pos(db, recording));
  });
});

describe("seeding record labels (#679)", () => {
  function track(db: Database, title: string, artist: number): number {
    const r = makeNode(db, "recording", title);
    db.prepare("INSERT INTO recordings (node_id) VALUES (?)").run(r);
    db.prepare(
      "INSERT INTO files (recording_node_id, library_root_id, file_path, file_mtime, file_size) VALUES (?, (SELECT id FROM library_roots LIMIT 1), ?, datetime('now'), 0)",
    ).run(r, `/fake/${r}.flac`);
    insertEdge(db, r, artist, "performed_by");
    return r;
  }

  it("seeds a label at the middle of the tracks it put out", () => {
    const db = openDb(":memory:");
    db.prepare("INSERT INTO library_roots (path) VALUES ('/fake')").run();
    const one = makeNode(db, "artist", "Harbour Lights");
    const two = makeNode(db, "artist", "Velvet Signals");
    const label = makeNode(db, "label", "Iron Coast Records");
    const tracks = [track(db, "One", one), track(db, "Two", one), track(db, "Three", two)];
    for (const t of tracks) insertEdge(db, t, label, "released_on");

    recomputeTracksLayout(db);

    const at = tracks.map((t) => pos(db, t)!);
    expect(pos(db, label)!.seed_x).toBeCloseTo(at.reduce((sum, p) => sum + p.seed_x, 0) / 3);
    expect(pos(db, label)!.seed_y).toBeCloseTo(at.reduce((sum, p) => sum + p.seed_y, 0) / 3);
  });

  it("keeps a label's place while a track names it, and its settled spot with it", () => {
    const db = openDb(":memory:");
    db.prepare("INSERT INTO library_roots (path) VALUES ('/fake')").run();
    const { recording } = buildLibrary(db);
    const label = makeNode(db, "label", "Apple");
    insertEdge(db, recording, label, "released_on");
    recomputeTracksLayout(db);
    db.prepare("UPDATE positions SET settled_x = 40, settled_y = 50 WHERE node_id = ?").run(label);

    recomputeTracksLayout(db);
    expect(db.prepare("SELECT settled_x, settled_y FROM positions WHERE node_id = ?").get(label)).toEqual({ settled_x: 40, settled_y: 50 });

    // The stale sweep takes the place once nothing names the label.
    db.prepare("DELETE FROM edges WHERE to_node = ?").run(label);
    recomputeTracksLayout(db);
    expect(pos(db, label)).toBeUndefined();
  });

  it("places a label no placed track names at the origin, as it does anything else", () => {
    const db = openDb(":memory:");
    db.prepare("INSERT INTO library_roots (path) VALUES ('/fake')").run();
    const fileless = makeNode(db, "recording", "No file");
    const label = makeNode(db, "label", "Philips");
    insertEdge(db, fileless, label, "released_on");

    recomputeTracksLayout(db);

    expect(pos(db, label)).toEqual({ seed_x: 0, seed_y: 0 });
  });
});

describe("nodePositionsLocked setting", () => {
  it("leaves an existing seed position untouched on recompute while locked", () => {
    const db = openDb(":memory:");
    db.prepare("INSERT INTO library_roots (path) VALUES ('/fake')").run();
    const { recording } = buildLibrary(db);

    recomputeTracksLayout(db);
    const before = db
      .prepare("SELECT seed_x, seed_y, seed_version FROM positions WHERE node_id = ? AND granularity = 'tracks'")
      .get(recording) as { seed_x: number; seed_y: number; seed_version: number };

    db.prepare("INSERT INTO settings (key, value) VALUES ('nodePositionsLocked', 'true')").run();

    // A second artist changes what recomputeTracksLayout would otherwise
    // cluster this recording toward — if lock were a no-op, the seed would
    // move and/or seed_version would bump.
    const artistB = makeNode(db, "artist", "Artist B");
    db.prepare("DELETE FROM edges WHERE from_node = ? AND type = 'performed_by'").run(recording);
    insertEdge(db, recording, artistB, "performed_by");
    recomputeTracksLayout(db);

    const after = db
      .prepare("SELECT seed_x, seed_y, seed_version FROM positions WHERE node_id = ? AND granularity = 'tracks'")
      .get(recording) as { seed_x: number; seed_y: number; seed_version: number };
    expect(after).toEqual(before);
  });

  it("still seeds a brand new node while locked, so a rescan can't drop it from the graph", () => {
    const db = openDb(":memory:");
    db.prepare("INSERT INTO library_roots (path) VALUES ('/fake')").run();
    db.prepare("INSERT INTO settings (key, value) VALUES ('nodePositionsLocked', 'true')").run();

    const { recording } = buildLibrary(db);
    recomputeTracksLayout(db);

    const row = pos(db, recording);
    expect(row).toBeDefined();
    expect(Number.isFinite(row!.seed_x)).toBe(true);
  });
});

describe("recomputeAllLayouts", () => {
  it("computes the combined graph's positions in one call", () => {
    const db = openDb(":memory:");
    db.prepare("INSERT INTO library_roots (path) VALUES ('/fake')").run();
    buildLibrary(db);

    recomputeAllLayouts(db);

    const granularities = db
      .prepare("SELECT DISTINCT granularity FROM positions ORDER BY granularity")
      .all() as { granularity: string }[];
    expect(granularities.map((g) => g.granularity)).toEqual(["tracks"]);
  });
});

describe("rebuildLayout (#46 'rebuild map')", () => {
  it("clears a node's user_x/user_y — a manual placement doesn't survive a rebuild", () => {
    const db = openDb(":memory:");
    db.prepare("INSERT INTO library_roots (path) VALUES ('/fake')").run();
    const { recording } = buildLibrary(db);
    recomputeTracksLayout(db);
    db.prepare("UPDATE positions SET user_x = 12345, user_y = 6789 WHERE node_id = ? AND granularity = 'tracks'").run(
      recording,
    );

    rebuildLayout(db);

    const row = db
      .prepare("SELECT user_x, user_y FROM positions WHERE node_id = ? AND granularity = 'tracks'")
      .get(recording) as { user_x: number | null; user_y: number | null };
    expect(row.user_x).toBeNull();
    expect(row.user_y).toBeNull();
  });

  it("regenerates seed positions even while nodePositionsLocked is on", () => {
    const db = openDb(":memory:");
    db.prepare("INSERT INTO library_roots (path) VALUES ('/fake')").run();
    const { recording } = buildLibrary(db);
    recomputeTracksLayout(db);
    const before = db
      .prepare("SELECT seed_x, seed_y FROM positions WHERE node_id = ? AND granularity = 'tracks'")
      .get(recording) as { seed_x: number; seed_y: number };
    db.prepare("INSERT INTO settings (key, value) VALUES ('nodePositionsLocked', 'true')").run();

    // A plain recompute while locked would leave this untouched (see the
    // nodePositionsLocked describe block above) — rebuildLayout must not,
    // since "rebuild map" is an explicit, one-shot override of that lock.
    // Re-clustering to a different artist is enough to move it on its own,
    // but the jitterSeed alone (kept implicit here) would too even with
    // identical clustering inputs — either is proof the lock was bypassed.
    const artistB = db.prepare("INSERT INTO nodes (type, title) VALUES ('artist', 'Artist B') RETURNING id").get() as {
      id: number;
    };
    db.prepare("DELETE FROM edges WHERE from_node = ? AND type = 'performed_by'").run(recording);
    db.prepare("INSERT INTO edges (from_node, to_node, type, source) VALUES (?, ?, 'performed_by', 'local')").run(
      recording,
      artistB.id,
    );

    rebuildLayout(db);

    const after = db
      .prepare("SELECT seed_x, seed_y FROM positions WHERE node_id = ? AND granularity = 'tracks'")
      .get(recording) as { seed_x: number; seed_y: number };
    expect(after).not.toEqual(before);
  });
});
