import { beforeEach, describe, expect, it } from "bun:test";
import type { Database } from "../sqlite.js";
import { openDb } from "../db.js";
import { deriveLocalEdges, deriveRecordingEdges, filesTheLibraryNowSplits } from "./edges.js";
import { LOCAL_EDGE_RULES_HASH } from "./localEdgeRules.js";
import { deriveChangedLocalEdges } from "./localEdgesQueue.js";
import { recompute } from "../recompute.js";

// Issue #618: a recording with several files (copies a collapse put on one
// recording) takes its local edges from all of its present files together,
// so the order its files are derived in changes nothing.

let db: Database;
let rootId: number;

beforeEach(() => {
  db = openDb(":memory:");
  rootId = (db.prepare("INSERT INTO library_roots (path) VALUES ('/music') RETURNING id").get() as { id: number }).id;
});

function newRecording(): number {
  const id = (db.prepare("INSERT INTO nodes (type, title) VALUES ('recording', 'Song') RETURNING id").get() as { id: number }).id;
  db.prepare("INSERT INTO recordings (node_id) VALUES (?)").run(id);
  return id;
}

function addCopy(recording: number, filePath: string, tags: Record<string, unknown>): number {
  return (
    db
      .prepare(
        `INSERT INTO files (recording_node_id, library_root_id, file_path, file_mtime, file_size, match_source, track_no, tags_raw)
         VALUES (?, ?, ?, datetime('now'), 0, 'mbid', ?, ?) RETURNING id`,
      )
      .get(recording, rootId, filePath, (tags.trackNo as number | undefined) ?? null, JSON.stringify(tags)) as { id: number }
  ).id;
}

// A recording's local edges by type and target title, in edge id order.
function edgesOf(recording: number): string[] {
  return (
    db
      .prepare(
        `SELECT e.type, n.title FROM edges e JOIN nodes n ON n.id = e.to_node
          WHERE e.from_node = ? AND e.source = 'local' ORDER BY e.id`,
      )
      .all(recording) as { type: string; title: string }[]
  ).map((e) => `${e.type} ${e.title}`);
}

function linked(recording: number, type: string): string[] {
  return edgesOf(recording)
    .filter((edge) => edge.startsWith(`${type} `))
    .map((edge) => edge.slice(type.length + 1));
}

const TAGGED = { title: "Acadia", artist: "Pearl", album: "Pearl Live", trackNo: 5, releaseDate: "2009" };
const UNTAGGED = { title: "Acadia", artist: "Pearl", album: "Pearl Live", trackNo: 5 };

describe("a recording's local edges come from all its present files (#618)", () => {
  // The library in the issue: two copies of a track in one album folder,
  // one with a year tag and a duplicate without. Built both ways round, so
  // the copy without a year is the later file once and the earlier once,
  // and derived in both orders each time.
  for (const yearFirst of [true, false]) {
    it(`keeps the year whichever copy is derived last (the copy with a year is the ${yearFirst ? "earlier" : "later"} file)`, () => {
      const recording = newRecording();
      const first = addCopy(recording, "/music/Pearl Live/05 - Acadia.mp3", yearFirst ? TAGGED : UNTAGGED);
      const second = addCopy(recording, "/music/Pearl Live/05 Acadia.mp3", yearFirst ? UNTAGGED : TAGGED);

      deriveLocalEdges(db, first);
      deriveLocalEdges(db, second);
      const inFileOrder = edgesOf(recording);
      deriveLocalEdges(db, second);
      deriveLocalEdges(db, first);
      const inReverse = edgesOf(recording);

      expect(inFileOrder).toEqual(["performed_by Pearl", "released_in 2009", "appears_on Pearl Live"]);
      expect(inReverse).toEqual(inFileOrder);
    });
  }

  it("credits a producer, an engineer, a label and a guest that only one copy carries", () => {
    const recording = newRecording();
    const plain = addCopy(recording, "/music/Pearl Live/05 Acadia.mp3", UNTAGGED);
    const full = addCopy(recording, "/music/Pearl Live/05 - Acadia.mp3", {
      ...TAGGED,
      title: "Acadia (feat. Opal)",
      producer: ["Ruby"],
      engineer: ["Jet"],
      label: "Gem Records",
    });
    for (const order of [
      [plain, full],
      [full, plain],
    ]) {
      for (const id of order) deriveLocalEdges(db, id);
      expect(linked(recording, "produced_by")).toEqual(["Ruby"]);
      expect(linked(recording, "engineered_by")).toEqual(["Jet"]);
      expect(linked(recording, "released_on")).toEqual(["Gem Records"]);
      expect(linked(recording, "featured_artist")).toEqual(["Opal"]);
    }
  });

  it("credits everyone the copies credit when they disagree, the oldest copy's artist first", () => {
    const recording = newRecording();
    const older = addCopy(recording, "/music/A/1.flac", { title: "Song", artist: "Pearl", album: "A", trackNo: 1, producer: ["Ruby"] });
    const newer = addCopy(recording, "/music/A/1 (2).flac", {
      title: "Song",
      artist: "Pearl; Opal",
      album: "A",
      trackNo: 1,
      producer: ["Jet"],
    });
    deriveLocalEdges(db, newer);
    expect(linked(recording, "performed_by")).toEqual(["Pearl", "Opal"]);
    expect(linked(recording, "produced_by")).toEqual(["Ruby", "Jet"]);
    deriveLocalEdges(db, older);
    expect(linked(recording, "performed_by")).toEqual(["Pearl", "Opal"]);
    expect(linked(recording, "produced_by")).toEqual(["Ruby", "Jet"]);
  });

  it("splits every copy's line with the ARTISTS tag any copy carries", () => {
    const recording = newRecording();
    addCopy(recording, "/music/A/1.flac", { title: "Song", artist: "Pearl & Opal", album: "A", trackNo: 1 });
    const tagged = addCopy(recording, "/music/A/1 (2).flac", {
      title: "Song",
      artist: "Pearl & Opal",
      artists: ["Pearl", "Opal"],
      album: "A",
      trackNo: 1,
    });
    deriveLocalEdges(db, tagged);
    expect(linked(recording, "performed_by")).toEqual(["Pearl", "Opal"]);
  });

  it("puts a track on every album a copy is in, filed first under the oldest copy's", () => {
    const recording = newRecording();
    const album = addCopy(recording, "/music/Pearl - Shore/03 Tide.flac", {
      title: "Tide",
      artist: "Pearl",
      album: "Shore",
      trackNo: 3,
      releaseDate: "1966",
    });
    const compilation = addCopy(recording, "/music/Pearl - Best Of/07 Tide.flac", {
      title: "Tide",
      artist: "Pearl",
      album: "Best Of",
      trackNo: 7,
      releaseDate: "1969",
    });
    for (const order of [
      [album, compilation],
      [compilation, album],
    ]) {
      for (const id of order) deriveLocalEdges(db, id);
      expect(linked(recording, "appears_on")).toEqual(["Shore", "Best Of"]);
      // One year: the earliest, when the recording first came out.
      expect(linked(recording, "released_in")).toEqual(["1966"]);
    }
  });

  it("derives every copy once from deriveRecordingEdges, and leaves a recording with no present file alone", () => {
    const recording = newRecording();
    addCopy(recording, "/music/Pearl Live/05 - Acadia.mp3", TAGGED);
    addCopy(recording, "/music/Pearl Live/05 Acadia.mp3", UNTAGGED);
    deriveRecordingEdges(db, recording);
    expect(edgesOf(recording)).toEqual(["performed_by Pearl", "released_in 2009", "appears_on Pearl Live"]);

    db.prepare("UPDATE files SET missing_since = datetime('now') WHERE recording_node_id = ?").run(recording);
    db.prepare("DELETE FROM edges WHERE from_node = ? AND type = 'released_in'").run(recording);
    deriveRecordingEdges(db, recording);
    expect(edgesOf(recording)).toEqual(["performed_by Pearl", "appears_on Pearl Live"]);
  });

  it("takes nothing from a copy that's missing", () => {
    const recording = newRecording();
    const present = addCopy(recording, "/music/Pearl Live/05 Acadia.mp3", UNTAGGED);
    addCopy(recording, "/music/Pearl Live/05 - Acadia.mp3", { ...TAGGED, producer: ["Ruby"] });
    db.prepare("UPDATE files SET missing_since = datetime('now') WHERE id != ?").run(present);
    deriveLocalEdges(db, present);
    expect(edgesOf(recording)).toEqual(["performed_by Pearl", "appears_on Pearl Live"]);
  });
});

describe("a recompute's local edges when a copy comes or goes (#618)", () => {
  // Every file derived by this build's rules, and nothing queued.
  function settle(): void {
    deriveChangedLocalEdges(db);
    expect(db.prepare("SELECT hash FROM local_edges_rules WHERE id = 1").get()).toEqual({ hash: LOCAL_EDGE_RULES_HASH });
    expect(db.prepare("SELECT COUNT(*) AS n FROM local_edges_pending").get()).toEqual({ n: 0 });
  }

  function twoAlbums(): { recording: number; album: number; compilation: number } {
    const recording = newRecording();
    const album = addCopy(recording, "/music/Pearl - Shore/03 Tide.flac", {
      title: "Tide",
      artist: "Pearl",
      album: "Shore",
      trackNo: 3,
      releaseDate: "1966",
    });
    const compilation = addCopy(recording, "/music/Pearl - Best Of/07 Tide.flac", {
      title: "Tide",
      artist: "Pearl",
      album: "Best Of",
      trackNo: 7,
      releaseDate: "1964",
      producer: ["Ruby"],
    });
    return { recording, album, compilation };
  }

  it("derives a new copy's recording with the copies it already had", () => {
    const recording = newRecording();
    addCopy(recording, "/music/Pearl - Shore/03 Tide.flac", { title: "Tide", artist: "Pearl", album: "Shore", trackNo: 3 });
    settle();
    expect(linked(recording, "released_in")).toEqual([]);
    addCopy(recording, "/music/Pearl - Best Of/07 Tide.flac", {
      title: "Tide",
      artist: "Pearl",
      album: "Best Of",
      trackNo: 7,
      releaseDate: "1964",
    });
    expect(deriveChangedLocalEdges(db).everyFile).toBe(false);
    expect(linked(recording, "appears_on")).toEqual(["Shore", "Best Of"]);
    expect(linked(recording, "released_in")).toEqual(["1964"]);
  });

  for (const how of ["goes missing", "moves to another recording", "is deleted"] as const) {
    it(`takes away what a copy in another album folder said once it ${how}`, () => {
      const { recording, compilation } = twoAlbums();
      settle();
      expect(linked(recording, "appears_on")).toEqual(["Shore", "Best Of"]);

      if (how === "goes missing") db.prepare("UPDATE files SET missing_since = datetime('now') WHERE id = ?").run(compilation);
      if (how === "moves to another recording")
        db.prepare("UPDATE files SET recording_node_id = ? WHERE id = ?").run(newRecording(), compilation);
      if (how === "is deleted") db.prepare("DELETE FROM files WHERE id = ?").run(compilation);
      // The copy left behind is in an album folder the leaving file's path
      // doesn't name, so migration 0063's triggers queue it.
      expect(db.prepare("SELECT file_path FROM local_edges_pending ORDER BY file_path").all()).toContainEqual({
        file_path: "/music/Pearl - Shore/03 Tide.flac",
      });

      deriveChangedLocalEdges(db);
      expect(edgesOf(recording)).toEqual(["performed_by Pearl", "released_in 1966", "appears_on Shore"]);
    });
  }

  it("gives back, on the first recompute after the rules change, the edges a copy derived last took away", () => {
    const recording = newRecording();
    addCopy(recording, "/music/Pearl Live/05 - Acadia.mp3", { ...TAGGED, producer: ["Ruby"] });
    addCopy(recording, "/music/Pearl Live/05 Acadia.mp3", UNTAGGED);
    settle();
    // What deriving one file at a time left: the later copy's tags alone.
    db.prepare("DELETE FROM edges WHERE from_node = ? AND type IN ('released_in', 'produced_by')").run(recording);
    db.prepare("UPDATE local_edges_rules SET hash = 'rules before #618' WHERE id = 1").run();

    expect(deriveChangedLocalEdges(db)).toEqual({ files: 2, everyFile: true });
    expect(edgesOf(recording)).toEqual(["performed_by Pearl", "released_in 2009", "appears_on Pearl Live", "produced_by Ruby"]);
  });
});

describe("albums that share a track (#618)", () => {
  it("lists the track on both, each with the year its own copies carry, the track itself the earliest", () => {
    const shared = newRecording();
    addCopy(shared, "/music/Pearl - Shore/03 Tide.flac", {
      title: "Tide",
      artist: "Pearl",
      album: "Shore",
      trackNo: 3,
      releaseDate: "1966",
    });
    addCopy(shared, "/music/Pearl - Best Of/07 Tide.flac", {
      title: "Tide",
      artist: "Pearl",
      album: "Best Of",
      trackNo: 7,
      releaseDate: "1976",
    });
    addCopy(newRecording(), "/music/Pearl - Shore/01 Sand.flac", {
      title: "Sand",
      artist: "Pearl",
      album: "Shore",
      trackNo: 1,
      releaseDate: "1966",
    });
    addCopy(newRecording(), "/music/Pearl - Best Of/01 Late.flac", {
      title: "Late",
      artist: "Pearl",
      album: "Best Of",
      trackNo: 1,
      releaseDate: "1976",
    });
    recompute(db);

    expect(linked(shared, "released_in")).toEqual(["1966"]);
    const albums = db
      .prepare(
        `SELECT n.title, a.track_count AS tracks, a.year_min AS yearMin, a.year_max AS yearMax
           FROM albums a JOIN nodes n ON n.id = a.node_id ORDER BY n.title`,
      )
      .all();
    expect(albums).toEqual([
      { title: "Best Of", tracks: 2, yearMin: 1976, yearMax: 1976 },
      { title: "Shore", tracks: 2, yearMin: 1966, yearMax: 1966 },
    ]);
    // The track is filed under the album of its oldest copy.
    expect(db.prepare("SELECT n.title FROM recordings r JOIN nodes n ON n.id = r.album_node_id WHERE r.node_id = ?").get(shared)).toEqual({
      title: "Shore",
    });
  });
});

describe("the joined lines the library now splits, across copies (#618)", () => {
  function knownArtist(name: string, filePath: string): void {
    const recording = newRecording();
    addCopy(recording, filePath, { title: "Other", artist: name, album: name, trackNo: 1 });
    deriveRecordingEdges(db, recording);
  }

  it("leaves a recording one of whose copies still credits the line whole, so it isn't derived on every pass", () => {
    const recording = newRecording();
    // An ARTISTS tag naming the line whole keeps it whole, and the one copy
    // that has it is the earlier file.
    addCopy(recording, "/music/A/1.flac", { title: "Song", artist: "Pearl, Opal", artists: ["Pearl, Opal"], album: "A", trackNo: 1 });
    addCopy(recording, "/music/A/1 (2).flac", { title: "Song", artist: "Pearl, Opal", album: "A", trackNo: 1 });
    deriveRecordingEdges(db, recording);
    expect(linked(recording, "performed_by")).toEqual(["Pearl, Opal"]);

    knownArtist("Pearl", "/music/Pearl/1.flac");
    knownArtist("Opal", "/music/Opal/1.flac");
    expect(filesTheLibraryNowSplits(db)).toEqual([]);
  });

  it("picks a recording none of whose copies credits the line whole any more", () => {
    const recording = newRecording();
    const first = addCopy(recording, "/music/A/1.flac", { title: "Song", artist: "Pearl, Opal", album: "A", trackNo: 1 });
    const second = addCopy(recording, "/music/A/1 (2).flac", { title: "Song", artist: "Pearl, Opal", album: "A", trackNo: 1 });
    deriveRecordingEdges(db, recording);
    expect(linked(recording, "performed_by")).toEqual(["Pearl, Opal"]);

    knownArtist("Pearl", "/music/Pearl/1.flac");
    knownArtist("Opal", "/music/Opal/1.flac");
    expect(filesTheLibraryNowSplits(db)).toEqual([first, second]);
    deriveRecordingEdges(db, recording);
    expect(linked(recording, "performed_by")).toEqual(["Pearl", "Opal"]);
    expect(filesTheLibraryNowSplits(db)).toEqual([]);
  });
});
