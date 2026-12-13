import { afterEach, describe, expect, it } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { Database } from "../sqlite.js";
import { openSqlite } from "../sqlite.js";
import { openDb } from "../db.js";
import { MIGRATIONS } from "../migrations/manifest.generated.js";
import { mergeNodeInto } from "../match/people.js";
import {
  computeAlbumAggregates,
  computeArtistAggregates,
  listArtistReleases,
  recomputeEntities,
  type EdgeRef,
} from "./aggregate.js";

// A recording only has a say in its album's artist while it has a file, as
// only those are on the map (recomputeEntities), so a fixture recording that
// is meant to count gets one.
function giveFile(db: Database, recordingNode: number): void {
  const root = db.prepare("INSERT INTO library_roots (path) VALUES (?) RETURNING id").get(`/fake/${recordingNode}`) as {
    id: number;
  };
  db.prepare(
    `INSERT INTO files (recording_node_id, library_root_id, file_path, file_mtime, file_size)
     VALUES (?, ?, ?, datetime('now'), 0)`,
  ).run(recordingNode, root.id, `/fake/${recordingNode}.flac`);
}

describe("computeAlbumAggregates", () => {
  it("sums duration and spans years across a release's tracks", () => {
    const appearsOn: EdgeRef[] = [
      { fromNode: 1, toNode: 100 },
      { fromNode: 2, toNode: 100 },
    ];
    const performedBy: EdgeRef[] = [
      { fromNode: 1, toNode: 200 },
      { fromNode: 2, toNode: 200 },
    ];
    const durationMs = new Map([
      [1, 200000],
      [2, 180000],
    ]);
    const year = new Map([
      [1, 1969],
      [2, 1970],
    ]);

    const [album] = computeAlbumAggregates(appearsOn, performedBy, durationMs, year);
    expect(album).toEqual({
      nodeId: 100,
      primaryArtistNodeId: 200,
      trackCount: 2,
      totalDurationMs: 380000,
      yearMin: 1969,
      yearMax: 1970,
      // #672: with nothing earlier said, a track first came out in its own year.
      originalYearMin: 1969,
      originalYearMax: 1970,
    });
  });

  it("spans the years its tracks first came out, from the files' tags and the album's MusicBrainz first release (#672)", () => {
    const appearsOn: EdgeRef[] = [
      { fromNode: 1, toNode: 100 },
      { fromNode: 2, toNode: 100 },
      { fromNode: 3, toNode: 101 },
    ];
    const year = new Map([
      [1, 2011],
      [2, 2011],
      [3, 2011],
    ]);
    // Track 1's file says 1971; album 101's MusicBrainz release group first
    // came out in 1969.
    const originals = { recording: new Map([[1, 1971]]), firstRelease: new Map([[101, 1969]]) };
    const albums = computeAlbumAggregates(appearsOn, [], new Map(), year, new Map(), originals);
    expect(albums.map((a) => [a.nodeId, a.yearMin, a.yearMax, a.originalYearMin, a.originalYearMax])).toEqual([
      [100, 2011, 2011, 1971, 2011],
      [101, 2011, 2011, 1969, 1969],
    ]);
  });

  it("picks the artist credited on the most tracks, ties broken by lowest node id", () => {
    const appearsOn: EdgeRef[] = [
      { fromNode: 1, toNode: 100 },
      { fromNode: 2, toNode: 100 },
      { fromNode: 3, toNode: 100 },
    ];
    // Artist 200 on two tracks, artist 300 on one — 200 should win.
    const performedBy: EdgeRef[] = [
      { fromNode: 1, toNode: 200 },
      { fromNode: 2, toNode: 200 },
      { fromNode: 3, toNode: 300 },
    ];

    const [album] = computeAlbumAggregates(appearsOn, performedBy, new Map(), new Map());
    expect(album.primaryArtistNodeId).toBe(200);
  });

  it("treats a compilation with no dominant artist and no duration/year data gracefully", () => {
    const appearsOn: EdgeRef[] = [{ fromNode: 1, toNode: 100 }];
    const [album] = computeAlbumAggregates(appearsOn, [], new Map(), new Map());
    expect(album.primaryArtistNodeId).toBeNull();
    expect(album.totalDurationMs).toBe(0);
    expect(album.yearMin).toBeNull();
    expect(album.yearMax).toBeNull();
  });
});

describe("computeArtistAggregates", () => {
  it("counts distinct tracks and distinct albums per artist", () => {
    const appearsOn: EdgeRef[] = [
      { fromNode: 1, toNode: 100 },
      { fromNode: 2, toNode: 100 },
      { fromNode: 3, toNode: 101 },
    ];
    const performedBy: EdgeRef[] = [
      { fromNode: 1, toNode: 200 },
      { fromNode: 2, toNode: 200 },
      { fromNode: 3, toNode: 200 },
    ];

    const [artist] = computeArtistAggregates(appearsOn, performedBy);
    expect(artist).toEqual({ nodeId: 200, trackCount: 3, albumCount: 2 });
  });

  it("counts a loose track with no release edge toward trackCount but not albumCount", () => {
    const performedBy: EdgeRef[] = [{ fromNode: 1, toNode: 200 }];
    const [artist] = computeArtistAggregates([], performedBy);
    expect(artist).toEqual({ nodeId: 200, trackCount: 1, albumCount: 0 });
  });

  it("creates an entity for an artist credited only as a featured guest, never as the primary performer", () => {
    // Regression: confirmed live on the real library — nodes with a
    // collaborated_with edge (entities/collaboration.ts) but no
    // performed_by credit of their own never got an artists row, so they
    // silently never appeared in GET /nodes?granularity=artists at all.
    // The caller is responsible for passing performed_by + featured_artist
    // combined as performerEdges.
    const appearsOn: EdgeRef[] = [{ fromNode: 1, toNode: 100 }];
    const performerEdges: EdgeRef[] = [
      { fromNode: 1, toNode: 200 }, // primary performer
      { fromNode: 1, toNode: 300 }, // featured guest, never a primary performer anywhere
    ];

    const artists = computeArtistAggregates(appearsOn, performerEdges);
    const featuredGuest = artists.find((a) => a.nodeId === 300);
    expect(featuredGuest).toEqual({ nodeId: 300, trackCount: 1, albumCount: 1 });
  });
});

describe("recomputeEntities", () => {
  let db: Database;

  function makeNode(type: string, title: string): number {
    const row = db.prepare("INSERT INTO nodes (type, title) VALUES (?, ?) RETURNING id").get(type, title) as {
      id: number;
    };
    return row.id;
  }

  it("upserts album/artist rows from real edges and recording durations", () => {
    db = openDb(":memory:");

    const artist = makeNode("artist", "The Beatles");
    const release = makeNode("release", "Abbey Road");
    const year = makeNode("year", "1969");
    const recording = makeNode("recording", "Come Together");
    db.prepare("INSERT INTO recordings (node_id, canonical_duration_ms) VALUES (?, ?)").run(recording, 259000);
    giveFile(db, recording);

    db.prepare("INSERT INTO edges (from_node, to_node, type, source) VALUES (?, ?, 'appears_on', 'local')").run(
      recording,
      release,
    );
    db.prepare("INSERT INTO edges (from_node, to_node, type, source) VALUES (?, ?, 'performed_by', 'local')").run(
      recording,
      artist,
    );
    db.prepare("INSERT INTO edges (from_node, to_node, type, source) VALUES (?, ?, 'released_in', 'local')").run(
      recording,
      year,
    );

    recomputeEntities(db);

    const albumRow = db.prepare("SELECT * FROM albums WHERE node_id = ?").get(release) as {
      primary_artist_node_id: number;
      track_count: number;
      total_duration_ms: number;
      year_min: number;
      year_max: number;
    };
    expect(albumRow.primary_artist_node_id).toBe(artist);
    expect(albumRow.track_count).toBe(1);
    expect(albumRow.total_duration_ms).toBe(259000);
    expect(albumRow.year_min).toBe(1969);
    expect(albumRow.year_max).toBe(1969);

    const artistRow = db.prepare("SELECT * FROM artists WHERE node_id = ?").get(artist) as {
      track_count: number;
      album_count: number;
    };
    expect(artistRow.track_count).toBe(1);
    expect(artistRow.album_count).toBe(1);
  });

  // The exact shape a credit fix produces: "JPEGMAFIA; Danny Brown" was one
  // artist node, re-deriving edges moves its recordings onto two real ones,
  // and the node that started it all must not linger on the graph.
  it("drops an artist row once nothing credits that node any more", () => {
    db = openDb(":memory:");

    const stale = makeNode("artist", "JPEGMAFIA; Danny Brown");
    const real = makeNode("artist", "JPEGMAFIA");
    const release = makeNode("release", "SCARING THE HOES");
    const recording = makeNode("recording", "Lean Beef Patty");
    db.prepare("INSERT INTO recordings (node_id) VALUES (?)").run(recording);
    db.prepare("INSERT INTO edges (from_node, to_node, type, source) VALUES (?, ?, 'appears_on', 'local')").run(
      recording,
      release,
    );
    const creditTo = (artistNode: number) =>
      db
        .prepare("INSERT INTO edges (from_node, to_node, type, source) VALUES (?, ?, 'performed_by', 'local')")
        .run(recording, artistNode);

    creditTo(stale);
    recomputeEntities(db);
    expect(db.prepare("SELECT node_id FROM artists WHERE node_id = ?").get(stale)).toBeTruthy();

    // Re-derive: the combined credit is gone, the real artist takes over.
    db.prepare("DELETE FROM edges WHERE type = 'performed_by'").run();
    creditTo(real);
    recomputeEntities(db);

    expect(db.prepare("SELECT node_id FROM artists WHERE node_id = ?").get(stale)).toBeUndefined();
    expect(db.prepare("SELECT node_id FROM artists WHERE node_id = ?").get(real)).toBeTruthy();
  });

  it("drops an album row once its last recording is gone", () => {
    db = openDb(":memory:");
    const artist = makeNode("artist", "Bob Dylan");
    const release = makeNode("release", "Blonde on Blonde");
    const recording = makeNode("recording", "Visions of Johanna");
    db.prepare("INSERT INTO recordings (node_id) VALUES (?)").run(recording);
    db.prepare("INSERT INTO edges (from_node, to_node, type, source) VALUES (?, ?, 'appears_on', 'local')").run(
      recording,
      release,
    );
    db.prepare("INSERT INTO edges (from_node, to_node, type, source) VALUES (?, ?, 'performed_by', 'local')").run(
      recording,
      artist,
    );

    recomputeEntities(db);
    expect(db.prepare("SELECT node_id FROM albums WHERE node_id = ?").get(release)).toBeTruthy();

    db.prepare("DELETE FROM edges").run();
    recomputeEntities(db);

    expect(db.prepare("SELECT node_id FROM albums WHERE node_id = ?").get(release)).toBeUndefined();
    expect(db.prepare("SELECT node_id FROM artists WHERE node_id = ?").get(artist)).toBeUndefined();
  });

  it("is idempotent — recomputing twice with no data change leaves the same rows", () => {
    db = openDb(":memory:");
    const artist = makeNode("artist", "Genesis Owusu");
    const release = makeNode("release", "Struggler");
    const recording = makeNode("recording", "Freak Boy");
    db.prepare("INSERT INTO recordings (node_id, canonical_duration_ms) VALUES (?, ?)").run(recording, 180000);
    db.prepare("INSERT INTO edges (from_node, to_node, type, source) VALUES (?, ?, 'appears_on', 'local')").run(
      recording,
      release,
    );
    db.prepare("INSERT INTO edges (from_node, to_node, type, source) VALUES (?, ?, 'performed_by', 'local')").run(
      recording,
      artist,
    );

    recomputeEntities(db);
    recomputeEntities(db);

    const count = db.prepare("SELECT COUNT(*) AS n FROM albums").get() as { n: number };
    expect(count.n).toBe(1);
  });

  // The map's rule (src/canvas/clusters.ts), which the Library's Artists tab
  // lists by (#302): the first credit that is an artist, from tracks with a
  // file.
  it("files an album under the first artist its tracks credit, past a credit node ahead of them", () => {
    db = openDb(":memory:");
    const producer = makeNode("credit", "A Producer");
    const artist = makeNode("artist", "The Artist");
    const release = makeNode("release", "Record");
    const recording = makeNode("recording", "Track");
    db.prepare("INSERT INTO recordings (node_id) VALUES (?)").run(recording);
    giveFile(db, recording);
    for (const [to, type] of [
      [release, "appears_on"],
      [producer, "performed_by"],
      [artist, "performed_by"],
    ] as const) {
      db.prepare("INSERT INTO edges (from_node, to_node, type, source) VALUES (?, ?, ?, 'local')").run(recording, to, type);
    }

    recomputeEntities(db);

    expect(db.prepare("SELECT primary_artist_node_id AS id FROM albums WHERE node_id = ?").get(release)).toEqual({ id: artist });
  });

  it("gives an album no artist from recordings without a file, and none at all when that's every one", () => {
    db = openDb(":memory:");
    const artist = makeNode("artist", "Gone");
    const release = makeNode("release", "Orphaned");
    const recording = makeNode("recording", "Left Behind");
    db.prepare("INSERT INTO recordings (node_id) VALUES (?)").run(recording);
    db.prepare("INSERT INTO edges (from_node, to_node, type, source) VALUES (?, ?, 'appears_on', 'local')").run(recording, release);
    db.prepare("INSERT INTO edges (from_node, to_node, type, source) VALUES (?, ?, 'performed_by', 'local')").run(recording, artist);

    recomputeEntities(db);

    // Still a record, and its artist still an artist: only the vote is gone.
    expect(db.prepare("SELECT primary_artist_node_id AS id, track_count AS tracks FROM albums WHERE node_id = ?").get(release)).toEqual({
      id: null,
      tracks: 1,
    });
    expect(db.prepare("SELECT node_id FROM artists WHERE node_id = ?").get(artist)).toBeTruthy();
  });

  it("gives no artist to the row a hand-drawn appears_on gives a node that isn't a release", () => {
    db = openDb(":memory:");
    const artist = makeNode("artist", "The Artist");
    const label = makeNode("label", "Not A Record");
    const recording = makeNode("recording", "Track");
    db.prepare("INSERT INTO recordings (node_id) VALUES (?)").run(recording);
    giveFile(db, recording);
    db.prepare("INSERT INTO edges (from_node, to_node, type, source) VALUES (?, ?, 'appears_on', 'manual')").run(recording, label);
    db.prepare("INSERT INTO edges (from_node, to_node, type, source) VALUES (?, ?, 'performed_by', 'local')").run(recording, artist);

    recomputeEntities(db);

    expect(db.prepare("SELECT primary_artist_node_id AS id FROM albums WHERE node_id = ?").get(label)).toEqual({ id: null });
  });

  it("gives a featured-only artist a real artists table row", () => {
    db = openDb(":memory:");
    const primary = makeNode("artist", "The Beatles");
    const featured = makeNode("artist", "Billy Preston");
    const release = makeNode("release", "Let It Be");
    const recording = makeNode("recording", "Get Back");
    db.prepare("INSERT INTO recordings (node_id) VALUES (?)").run(recording);
    db.prepare("INSERT INTO edges (from_node, to_node, type, source) VALUES (?, ?, 'appears_on', 'local')").run(
      recording,
      release,
    );
    db.prepare("INSERT INTO edges (from_node, to_node, type, source) VALUES (?, ?, 'performed_by', 'local')").run(
      recording,
      primary,
    );
    db.prepare("INSERT INTO edges (from_node, to_node, type, source) VALUES (?, ?, 'featured_artist', 'local')").run(
      recording,
      featured,
    );

    recomputeEntities(db);

    const row = db.prepare("SELECT track_count FROM artists WHERE node_id = ?").get(featured) as
      | { track_count: number }
      | undefined;
    expect(row).toBeDefined();
    expect(row?.track_count).toBe(1);
  });
});

// #383, #359: what the Tracks table names and sorts each track by.
type Keys = { id: number; artist: number | null; album: number | null; format: string | null };
const keysOf = (db: Database) =>
  db
    .prepare("SELECT node_id AS id, artist_node_id AS artist, album_node_id AS album, format FROM recordings ORDER BY node_id")
    .all() as Keys[];

// Every case the rules decide, built as a scan leaves it, edges first.
function library(db: Database) {
  const node = (type: string, title: string) =>
    (db.prepare("INSERT INTO nodes (type, title) VALUES (?, ?) RETURNING id").get(type, title) as { id: number }).id;
  const edge = (from: number, to: number, type: string) =>
    db.prepare("INSERT INTO edges (from_node, to_node, type, source) VALUES (?, ?, ?, 'local')").run(from, to, type);
  const root = (db.prepare("INSERT INTO library_roots (path) VALUES ('/fake') RETURNING id").get() as { id: number }).id;
  const file = (recording: number, format: string | null) =>
    db
      .prepare(
        `INSERT INTO files (recording_node_id, library_root_id, file_path, file_mtime, file_size, format)
         VALUES (?, ?, ?, datetime('now'), 0, ?)`,
      )
      .run(recording, root, `/fake/${recording}-${format}-${Math.random()}.x`, format);
  const track = () => {
    const id = node("recording", "Track");
    db.prepare("INSERT INTO recordings (node_id) VALUES (?)").run(id);
    return id;
  };
  const artist = node("artist", "Artist");
  const featured = node("artist", "Featured");
  const producer = node("credit", "Producer");
  const record = node("release", "Record");
  const label = node("label", "Label");

  const plain = track();
  edge(plain, artist, "performed_by");
  edge(plain, record, "appears_on");
  file(plain, "FLAC");
  // A credit node ahead of the artist, a featured artist after.
  const creditFirst = track();
  edge(creditFirst, producer, "performed_by");
  edge(creditFirst, featured, "performed_by");
  edge(creditFirst, artist, "performed_by");
  file(creditFirst, "MPEG");
  // A hand-drawn appears_on to something that isn't a release, ahead of
  // the record, and a second file in another format.
  const twoOf = track();
  edge(twoOf, label, "appears_on");
  edge(twoOf, record, "appears_on");
  file(twoOf, "MP4");
  file(twoOf, "FLAC");
  // Only a credit node performs it, and it has no file at all.
  const bare = track();
  edge(bare, producer, "performed_by");
  return { artist, featured, record, plain, creditFirst, twoOf, bare };
}

describe("recomputeEntities' track keys", () => {
  it("names each track's artist, album and format by the rules", () => {
    const db = openDb(":memory:");
    const { artist, featured, record, plain, creditFirst, twoOf, bare } = library(db);
    recomputeEntities(db);
    expect(keysOf(db)).toEqual([
      { id: plain, artist, album: record, format: "FLAC" },
      { id: creditFirst, artist: featured, album: null, format: "MPEG" },
      { id: twoOf, artist: null, album: record, format: "MP4" },
      { id: bare, artist: null, album: null, format: null },
    ]);
  });

  it("writes only the tracks whose answer changed, so a recompute with nothing new writes none", () => {
    const db = openDb(":memory:");
    const { featured, plain } = library(db);
    recomputeEntities(db);
    db.exec("CREATE TEMP TABLE written (node_id INTEGER)");
    db.exec("CREATE TEMP TRIGGER count_writes AFTER UPDATE ON recordings BEGIN INSERT INTO written VALUES (new.node_id); END");
    const written = () => (db.prepare("SELECT node_id AS id FROM written").all() as { id: number }[]).map((r) => r.id);

    recomputeEntities(db);
    expect(written()).toEqual([]);

    db.prepare("UPDATE edges SET to_node = ? WHERE from_node = ? AND type = 'performed_by'").run(featured, plain);
    recomputeEntities(db);
    expect(written()).toEqual([plain]);
  });

  // Between recomputes: a merge (match/people.ts) carries every column that
  // names a node over to the survivor, and a deleted node leaves none.
  it("moves to the survivor when the node it names is merged away, and clears when it's deleted", () => {
    const db = openDb(":memory:");
    const { artist, featured, record, plain, twoOf } = library(db);
    recomputeEntities(db);

    mergeNodeInto(db, artist, featured);
    expect(keysOf(db).find((row) => row.id === plain)?.artist).toBe(featured);

    db.prepare("DELETE FROM edges WHERE to_node = ?").run(record);
    db.prepare("DELETE FROM albums WHERE node_id = ?").run(record);
    db.prepare("DELETE FROM nodes WHERE id = ?").run(record);
    expect(keysOf(db).find((row) => row.id === twoOf)?.album).toBeNull();
  });
});

describe("migration 0054 (#383, #359)", () => {
  let dataDir: string | null = null;

  afterEach(() => {
    if (dataDir) rmSync(dataDir, { recursive: true, force: true });
    dataDir = null;
  });

  it("fills in each track's artist, album and format as a recompute would", () => {
    dataDir = mkdtempSync(path.join(tmpdir(), "legato-0054-"));
    const dbPath = path.join(dataDir, "legato.db");
    const old = openSqlite(dbPath);
    old.exec("CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL DEFAULT (datetime('now')))");
    for (const { version, sql } of MIGRATIONS) {
      if (version >= 54) break;
      old.exec(sql);
      old.prepare("INSERT INTO schema_migrations (version) VALUES (?)").run(version);
    }
    old.exec("PRAGMA foreign_keys = ON");
    // library() writes only what 0053's schema already has.
    const ids = library(old);
    old.close();

    const upgraded = openDb(dbPath, { log: () => {} });
    const migrated = keysOf(upgraded);
    expect(migrated.find((row) => row.id === ids.creditFirst)).toEqual({
      id: ids.creditFirst,
      artist: ids.featured,
      album: null,
      format: "MPEG",
    });
    // The SQL agrees with aggregate.ts: a recompute changes nothing.
    recomputeEntities(upgraded);
    expect(keysOf(upgraded)).toEqual(migrated);
    upgraded.close();
  });
});

describe("listArtistReleases", () => {
  let db: Database;

  function makeNode(type: string, title: string): number {
    const row = db.prepare("INSERT INTO nodes (type, title) VALUES (?, ?) RETURNING id").get(type, title) as {
      id: number;
    };
    return row.id;
  }

  function credit(recordingNode: number, artistNode: number, type = "performed_by"): void {
    db.prepare(`INSERT INTO edges (from_node, to_node, type, source) VALUES (?, ?, ?, 'local')`).run(
      recordingNode,
      artistNode,
      type,
    );
  }

  function appearsOn(recordingNode: number, releaseNode: number): void {
    db.prepare("INSERT INTO edges (from_node, to_node, type, source) VALUES (?, ?, 'appears_on', 'local')").run(
      recordingNode,
      releaseNode,
    );
  }

  it("returns an artist's real releases, oldest first, with track count and year span", () => {
    db = openDb(":memory:");
    const artist = makeNode("artist", "Bob Dylan");

    const laterRelease = makeNode("release", "Blood on the Tracks");
    const laterRecording = makeNode("recording", "Tangled Up in Blue");
    db.prepare("INSERT INTO recordings (node_id, canonical_duration_ms) VALUES (?, ?)").run(laterRecording, 320000);
    giveFile(db, laterRecording);
    appearsOn(laterRecording, laterRelease);
    credit(laterRecording, artist);
    const laterYear = makeNode("year", "1975");
    db.prepare("INSERT INTO edges (from_node, to_node, type, source) VALUES (?, ?, 'released_in', 'local')").run(
      laterRecording,
      laterYear,
    );

    const earlierRelease = makeNode("release", "Highway 61 Revisited");
    const earlierRecording = makeNode("recording", "Like a Rolling Stone");
    db.prepare("INSERT INTO recordings (node_id, canonical_duration_ms) VALUES (?, ?)").run(
      earlierRecording,
      370000,
    );
    giveFile(db, earlierRecording);
    appearsOn(earlierRecording, earlierRelease);
    credit(earlierRecording, artist);
    const earlierYear = makeNode("year", "1965");
    db.prepare("INSERT INTO edges (from_node, to_node, type, source) VALUES (?, ?, 'released_in', 'local')").run(
      earlierRecording,
      earlierYear,
    );

    recomputeEntities(db);

    const releases = listArtistReleases(db, artist);
    expect(releases.map((r) => r.title)).toEqual(["Highway 61 Revisited", "Blood on the Tracks"]);
    expect(releases[0]).toEqual({
      id: earlierRelease,
      title: "Highway 61 Revisited",
      trackCount: 1,
      totalDurationMs: 370000,
      yearMin: 1965,
      yearMax: 1965,
    });
  });

  it("excludes a release this artist only features on, never leads", () => {
    db = openDb(":memory:");
    const primary = makeNode("artist", "The Beatles");
    const featured = makeNode("artist", "Billy Preston");
    const release = makeNode("release", "Let It Be");
    const recording = makeNode("recording", "Get Back");
    db.prepare("INSERT INTO recordings (node_id) VALUES (?)").run(recording);
    giveFile(db, recording);
    appearsOn(recording, release);
    credit(recording, primary);
    credit(recording, featured, "featured_artist");

    recomputeEntities(db);

    expect(listArtistReleases(db, primary).map((r) => r.title)).toEqual(["Let It Be"]);
    expect(listArtistReleases(db, featured)).toEqual([]);
  });

  it("returns an empty array for an artist whose recordings never appeared on a release", () => {
    db = openDb(":memory:");
    const artist = makeNode("artist", "A Loose Single");
    const recording = makeNode("recording", "One-Off");
    db.prepare("INSERT INTO recordings (node_id) VALUES (?)").run(recording);
    credit(recording, artist);

    recomputeEntities(db);

    expect(listArtistReleases(db, artist)).toEqual([]);
  });
});

// Nothing recomputes on upgrade, so the albums rows an older server wrote
// would keep its answers until the next rescan, and the Library's Artists
// tab and header would disagree with the map until then.
describe("migration 0042 (#302)", () => {
  let dataDir: string | null = null;

  afterEach(() => {
    if (dataDir) rmSync(dataDir, { recursive: true, force: true });
    dataDir = null;
  });

  it("brings the albums an older server filed up to the map's rule", () => {
    dataDir = mkdtempSync(path.join(tmpdir(), "legato-0042-"));
    const dbPath = path.join(dataDir, "legato.db");
    const old = openSqlite(dbPath);
    old.exec("CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL DEFAULT (datetime('now')))");
    for (const { version, sql } of MIGRATIONS) {
      if (version >= 42) break;
      old.exec(sql);
      old.prepare("INSERT INTO schema_migrations (version) VALUES (?)").run(version);
    }
    const root = (old.prepare("INSERT INTO library_roots (path) VALUES ('/fake') RETURNING id").get() as { id: number }).id;
    const node = (type: string, title: string) =>
      (old.prepare("INSERT INTO nodes (type, title) VALUES (?, ?) RETURNING id").get(type, title) as { id: number }).id;
    const edge = (from: number, to: number, type: string) =>
      old.prepare("INSERT INTO edges (from_node, to_node, type, source) VALUES (?, ?, ?, 'local')").run(from, to, type);
    // A track on `record`, credited to `performers` in edge id order.
    const track = (record: number, performers: number[], file: "present" | "missing" | "none" = "present") => {
      const id = node("recording", "Track");
      old.prepare("INSERT INTO recordings (node_id) VALUES (?)").run(id);
      if (file !== "none") {
        old.prepare(
          `INSERT INTO files (recording_node_id, library_root_id, file_path, file_mtime, file_size, missing_since)
           VALUES (?, ?, ?, datetime('now'), 0, ?)`,
        ).run(id, root, `/fake/${id}.flac`, file === "missing" ? "2026-01-01 00:00:00" : null);
      }
      edge(id, record, "appears_on");
      for (const performer of performers) edge(id, performer, "performed_by");
    };
    // The row the older recompute left: its answer, and a time to show
    // whether the migration touched it.
    const filed = (record: number, artist: number | null) =>
      old.prepare(
        `INSERT INTO albums (node_id, primary_artist_node_id, track_count, updated_at)
         VALUES (?, ?, 7, '2020-01-01 00:00:00')`,
      ).run(record, artist);

    // A credit node credited ahead of the artist: the old rule took it.
    const producer = node("credit", "A Producer");
    const artist = node("artist", "The Artist");
    const creditFirst = node("release", "Credit First");
    track(creditFirst, [producer, artist]);
    track(creditFirst, [producer, artist]);
    filed(creditFirst, producer);

    // Recordings a collapse left without a file outvoted the one that has.
    const kept = node("artist", "Kept");
    const orphaned = node("artist", "Orphaned");
    const outvoted = node("release", "Outvoted");
    track(outvoted, [kept]);
    track(outvoted, [orphaned], "none");
    track(outvoted, [orphaned], "none");
    filed(outvoted, orphaned);

    // Every recording left without a file: no artist at all.
    const allOrphaned = node("release", "All Orphaned");
    track(allOrphaned, [orphaned], "none");
    filed(allOrphaned, orphaned);

    // A hand-drawn appears_on to a node that isn't a release.
    const label = node("label", "Not A Record");
    track(label, [artist]);
    filed(label, artist);

    // A file gone missing still counts, as the map still draws it.
    const missing = node("artist", "Missing");
    const stillDrawn = node("release", "Still Drawn");
    track(stillDrawn, [kept]);
    track(stillDrawn, [missing], "missing");
    track(stillDrawn, [missing], "missing");
    filed(stillDrawn, kept);

    // A tie goes to the lower id.
    const tie = node("release", "Tie");
    track(tie, [missing]);
    track(tie, [kept]);
    filed(tie, missing);

    // Already right.
    const unchanged = node("release", "Unchanged");
    track(unchanged, [artist]);
    filed(unchanged, artist);
    old.close();

    const upgraded = openDb(dbPath, { log: () => {} });
    const rows = upgraded
      .prepare("SELECT node_id AS id, primary_artist_node_id AS artist, track_count AS tracks, updated_at AS at FROM albums")
      .all() as { id: number; artist: number | null; tracks: number; at: string }[];
    upgraded.close();
    const after = new Map(rows.map((r) => [r.id, r]));

    expect(after.get(creditFirst)?.artist).toBe(artist);
    expect(after.get(outvoted)?.artist).toBe(kept);
    expect(after.get(allOrphaned)?.artist).toBeNull();
    expect(after.get(label)?.artist).toBeNull();
    expect(after.get(stillDrawn)?.artist).toBe(missing);
    expect(after.get(tie)?.artist).toBe(kept);
    expect(after.get(unchanged)).toEqual({ id: unchanged, artist, tracks: 7, at: "2020-01-01 00:00:00" });
    // Only the artist changes: a row keeps its counts.
    expect(rows.every((r) => r.tracks === 7)).toBe(true);
    expect(after.get(creditFirst)?.at).not.toBe("2020-01-01 00:00:00");
  });
});
