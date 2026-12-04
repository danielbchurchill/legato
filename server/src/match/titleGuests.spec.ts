import { beforeEach, describe, expect, it } from "bun:test";
import type { Database } from "../sqlite.js";
import { openDb } from "../db.js";
import { recompute } from "../recompute.js";
import { deriveLocalEdges } from "./edges.js";
import { deriveChangedLocalEdges } from "./localEdgesQueue.js";
import { recordArtistCredit } from "./evidence.js";
import { recordMusicBrainzArtist } from "./musicBrainzArtists.js";

// Issue #619: a guest the title names as "X of Y" or "More X" is linked as
// X when something knows X and nothing knows the whole phrase
// (scan/artist-credit.ts's guestInside), and stays whole otherwise.

let db: Database;

beforeEach(() => {
  db = openDb(":memory:");
});

function insertFile(tags: Record<string, unknown>): number {
  const node = db.prepare("INSERT INTO nodes (type, title) VALUES ('recording', 'x') RETURNING id").get() as { id: number };
  db.prepare("INSERT INTO recordings (node_id) VALUES (?)").run(node.id);
  const root = db.prepare("INSERT INTO library_roots (path) VALUES (?) RETURNING id").get(`/fake/${node.id}`) as { id: number };
  return (
    db
      .prepare(
        `INSERT INTO files (recording_node_id, library_root_id, file_path, file_mtime, file_size, tags_raw)
         VALUES (?, ?, ?, datetime('now'), 0, ?) RETURNING id`,
      )
      .get(node.id, root.id, `/fake/${node.id}.flac`, JSON.stringify(tags)) as { id: number }
  ).id;
}

function recordingOf(fileId: number): number {
  return (db.prepare("SELECT recording_node_id AS id FROM files WHERE id = ?").get(fileId) as { id: number }).id;
}

function derived(tags: Record<string, unknown>): number {
  const fileId = insertFile(tags);
  deriveLocalEdges(db, fileId);
  return recordingOf(fileId);
}

function guests(recording: number): string[] {
  return (
    db
      .prepare(
        `SELECT n.title FROM edges e JOIN nodes n ON n.id = e.to_node
          WHERE e.from_node = ? AND e.type = 'featured_artist' AND e.source = 'local' ORDER BY n.title`,
      )
      .all(recording) as { title: string }[]
  ).map((r) => r.title);
}

const ME = "ME! (feat. Brendon Urie of Panic! At The Disco)";
const URIE = "Brendon Urie of Panic! At The Disco";
const SNOW = "Snow On The Beach (feat. More Lana Del Rey)";

describe("deriveLocalEdges — a guest the title names as X of Y or More X (#619)", () => {
  it("links the artist the recording's MusicBrainz credit names behind the phrase", () => {
    const fileId = insertFile({ artist: "Headliner", title: ME });
    // MusicBrainz's real credit for the recording, as its match keeps it.
    recordArtistCredit(db, recordingOf(fileId), [
      { name: "Headliner", artist: "Headliner", joinphrase: " featuring " },
      { name: "Brendon Urie of Panic! at the Disco", artist: "Brendon Urie", joinphrase: "" },
    ]);
    deriveLocalEdges(db, fileId);
    const snow = insertFile({ artist: "Headliner", title: SNOW });
    recordArtistCredit(db, recordingOf(snow), [
      { name: "Headliner", artist: "Headliner", joinphrase: " feat. more " },
      { name: "Lana Del Rey", artist: "Lana Del Rey", joinphrase: "" },
    ]);
    deriveLocalEdges(db, snow);

    expect(guests(recordingOf(fileId))).toEqual(["Brendon Urie"]);
    expect(guests(recordingOf(snow))).toEqual(["Lana Del Rey"]);
  });

  it("links the name the library knows, the artist node it already has", () => {
    derived({ artist: "Brendon Urie", title: "Solo Song" });
    derived({ artist: "Lana Del Rey", title: "Her Own Song" });
    const me = derived({ artist: "Headliner", title: ME });
    const snow = derived({ artist: "Headliner", title: SNOW });

    expect([guests(me), guests(snow)]).toEqual([["Brendon Urie"], ["Lana Del Rey"]]);
    const nodes = db.prepare("SELECT title FROM nodes WHERE type = 'artist' AND title IN (?, ?, ?)").all("Brendon Urie", URIE, "More Lana Del Rey");
    expect(nodes).toEqual([{ title: "Brendon Urie" }]);
  });

  it("links the name MusicBrainz's search found once it said the phrase is no artist", () => {
    recordMusicBrainzArtist(db, URIE, null);
    recordMusicBrainzArtist(db, "Brendon Urie", "mbid-urie");

    expect(guests(derived({ artist: "Headliner", title: ME }))).toEqual(["Brendon Urie"]);
  });

  it("keeps the phrase whole when nothing knows the name inside it, as it always has", () => {
    expect(guests(derived({ artist: "Headliner", title: ME }))).toEqual([URIE]);
    expect(guests(derived({ artist: "Headliner", title: SNOW }))).toEqual(["More Lana Del Rey"]);
  });

  it("keeps a band with of in its name whole when the library knows it, though it knows a name inside it too", () => {
    derived({ artist: "Daughter", title: "Youth" });
    derived({ artist: "Daughter of Swords", title: "Gem" });

    expect(guests(derived({ artist: "Somebody", title: "Song (feat. Daughter of Swords)" }))).toEqual(["Daughter of Swords"]);
  });

  it("keeps a band whole that MusicBrainz's search has, though the library knows a name inside it", () => {
    derived({ artist: "Daughter", title: "Youth" });
    recordMusicBrainzArtist(db, "Daughter of Swords", "mbid-dos");

    expect(guests(derived({ artist: "Somebody", title: "Song (feat. Daughter of Swords)" }))).toEqual(["Daughter of Swords"]);
  });

  // Two titles that name the same phrase, derived when nothing knew him,
  // each credit the phrase whole. Neither may keep the other whole once the
  // library knows him: a phrase is counted toward what the library knows
  // only when the recording's own evidence decides it.
  it("never lets two titles naming one phrase keep each other whole", () => {
    const first = insertFile({ artist: "Headliner", title: ME });
    const second = insertFile({ artist: "Headliner", title: `${ME} [Remix]` });
    deriveLocalEdges(db, first);
    deriveLocalEdges(db, second);
    expect([guests(recordingOf(first)), guests(recordingOf(second))]).toEqual([[URIE], [URIE]]);

    derived({ artist: "Brendon Urie", title: "Solo Song" });
    deriveLocalEdges(db, first);
    deriveLocalEdges(db, second);

    expect([guests(recordingOf(first)), guests(recordingOf(second))]).toEqual([["Brendon Urie"], ["Brendon Urie"]]);
  });

  it("goes back to the phrase when what knew the name inside it goes", () => {
    const solo = insertFile({ artist: "Brendon Urie", title: "Solo Song" });
    deriveLocalEdges(db, solo);
    const fileId = insertFile({ artist: "Headliner", title: ME });
    deriveLocalEdges(db, fileId);
    expect(guests(recordingOf(fileId))).toEqual(["Brendon Urie"]);

    db.prepare("UPDATE files SET missing_since = datetime('now') WHERE id = ?").run(solo);
    deriveLocalEdges(db, fileId);

    expect(guests(recordingOf(fileId))).toEqual([URIE]);
  });
});

// What makes the name inside the phrase known is another file arriving, and
// nothing about the title's own file changes, so no trigger queues it. With
// lookups off, no answer from MusicBrainz's search derives it again either:
// #590's sweep after each pass (filesTheLibraryNowSplits) finds it.
describe("a recompute's local edges — a phrase scanned before the album naming its guest (#619)", () => {
  let rootId: number;

  beforeEach(() => {
    rootId = (db.prepare("INSERT INTO library_roots (path) VALUES ('/music') RETURNING id").get() as { id: number }).id;
    db.prepare("INSERT INTO settings (key, value) VALUES ('enrichmentEnabled', 'false')").run();
  });

  function addFile(filePath: string, tags: Record<string, unknown>): { fileId: number; recording: number } {
    const recording = (db.prepare("INSERT INTO nodes (type, title) VALUES ('recording', ?) RETURNING id").get(filePath) as { id: number }).id;
    db.prepare("INSERT INTO recordings (node_id) VALUES (?)").run(recording);
    const fileId = (
      db
        .prepare(
          `INSERT INTO files (recording_node_id, library_root_id, file_path, file_mtime, file_size, match_source, tags_raw)
           VALUES (?, ?, ?, datetime('now'), 0, 'mbid', ?) RETURNING id`,
        )
        .get(recording, rootId, filePath, JSON.stringify(tags)) as { id: number }
    ).id;
    return { fileId, recording };
  }

  it("links the name inside once the album that names it arrives", () => {
    const me = addFile("/music/Headliner/First/1.flac", { artist: "Headliner", title: ME, album: "First" });
    const snow = addFile("/music/Headliner/Second/1.flac", { artist: "Headliner", title: SNOW, album: "Second" });
    recompute(db);
    expect([guests(me.recording), guests(snow.recording)]).toEqual([[URIE], ["More Lana Del Rey"]]);

    // A later scan reads their own albums, deriving each file as it goes.
    for (const [filePath, artist] of [
      ["/music/Brendon/Solo/1.flac", "Brendon Urie"],
      ["/music/Lana/Born/1.flac", "Lana Del Rey"],
    ] as const) {
      deriveLocalEdges(db, addFile(filePath, { artist, album: filePath.split("/")[3] }).fileId);
    }
    expect([guests(me.recording), guests(snow.recording)]).toEqual([[URIE], ["More Lana Del Rey"]]);

    expect(deriveChangedLocalEdges(db)).toEqual({ files: 4, everyFile: false });

    expect([guests(me.recording), guests(snow.recording)]).toEqual([["Brendon Urie"], ["Lana Del Rey"]]);
    expect(db.prepare("SELECT title FROM nodes WHERE title IN (?, ?)").all(URIE, "More Lana Del Rey")).toEqual([]);
    expect(db.prepare("SELECT COUNT(*) AS jobs FROM enrich_jobs").get()).toEqual({ jobs: 0 });
    // Found once: the next run has nothing to derive.
    expect(deriveChangedLocalEdges(db)).toEqual({ files: 0, everyFile: false });
  });

  // A band named "X of Y" whose X is an artist passes the sweep's first
  // test, and is read with its recording's own evidence, which keeps it.
  it("derives no band with of in its name again, though the library knows a name inside it", () => {
    addFile("/music/Daughter of Swords/Dawnbreaker/1.flac", { artist: "Daughter of Swords", album: "Dawnbreaker" });
    addFile("/music/Somebody/Song/1.flac", { artist: "Somebody", title: "Song (feat. Daughter of Swords)", album: "Song" });
    addFile("/music/Daughter/Youth/1.flac", { artist: "Daughter", album: "Youth" });
    recompute(db);

    addFile("/music/Other/1.flac", { artist: "Someone Else", album: "Other" });
    expect(deriveChangedLocalEdges(db)).toEqual({ files: 1, everyFile: false });
  });
});

// The artist node the phrase was credited as is retired into the name
// inside it, as a split line's is (match/edges.ts's retireSplitLines), once
// nothing else credits it.
describe("deriveLocalEdges — the node a guest phrase was credited as (#619)", () => {
  function nodeOf(title: string): number | undefined {
    return (db.prepare("SELECT id FROM nodes WHERE title = ?").get(title) as { id: number } | undefined)?.id;
  }

  it("folds it into the artist the title now credits, favourite and all", () => {
    const me = insertFile({ artist: "Headliner", title: ME });
    deriveLocalEdges(db, me);
    const phrase = nodeOf(URIE)!;
    db.prepare("INSERT INTO favourites (node_id) VALUES (?)").run(phrase);

    derived({ artist: "Brendon Urie", title: "Solo Song" });
    deriveLocalEdges(db, me);

    expect(guests(recordingOf(me))).toEqual(["Brendon Urie"]);
    expect(nodeOf(URIE)).toBeUndefined();
    expect(db.prepare("SELECT node_id AS id FROM favourites").all()).toEqual([{ id: nodeOf("Brendon Urie")! }]);
  });

  it("keeps it while something else still credits it", () => {
    // An artist line names the act as written: never read as a phrase.
    const act = derived({ artist: URIE, title: "Another Song" });
    const me = insertFile({ artist: "Headliner", title: ME });
    deriveLocalEdges(db, me);
    const phrase = nodeOf(URIE)!;
    expect(guests(recordingOf(me))).toEqual([URIE]);
    db.prepare("INSERT INTO favourites (node_id) VALUES (?)").run(phrase);

    // The recording's own credit, once matched, names the artist behind it.
    recordArtistCredit(db, recordingOf(me), [
      { name: "Headliner", artist: "Headliner", joinphrase: " featuring " },
      { name: URIE, artist: "Brendon Urie", joinphrase: "" },
    ]);
    deriveLocalEdges(db, me);

    expect(guests(recordingOf(me))).toEqual(["Brendon Urie"]);
    expect(nodeOf(URIE)).toBe(phrase);
    expect(db.prepare("SELECT to_node AS id FROM edges WHERE from_node = ? AND type = 'performed_by'").all(act)).toEqual([{ id: phrase }]);
    expect(db.prepare("SELECT node_id AS id FROM favourites").all()).toEqual([{ id: phrase }]);
  });

  it("leaves a band with of in its name alone when a tag edit drops it", () => {
    derived({ artist: "Daughter", title: "Youth" });
    const song = insertFile({ artist: "Daughter of Swords", title: "Gem" });
    deriveLocalEdges(db, song);
    const band = nodeOf("Daughter of Swords")!;
    db.prepare("INSERT INTO favourites (node_id) VALUES (?)").run(band);

    db.prepare("UPDATE files SET tags_raw = ? WHERE id = ?").run(JSON.stringify({ artist: "Daughter", title: "Gem" }), song);
    deriveLocalEdges(db, song);

    expect(nodeOf("Daughter of Swords")).toBe(band);
    expect(db.prepare("SELECT node_id AS id FROM favourites").all()).toEqual([{ id: band }]);
  });
});
