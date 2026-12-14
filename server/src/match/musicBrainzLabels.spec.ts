import { beforeEach, describe, expect, it } from "bun:test";
import type { Database } from "../sqlite.js";
import { openDb } from "../db.js";
import { recompute } from "../recompute.js";
import { search } from "../routes/search.js";
import { applyCredits, recordReleaseFields } from "../enrich/credits.js";
import type { MbReleaseDetail } from "../enrich/mbClient.js";
import { deriveLocalEdges } from "./edges.js";

// Issue #679: a release whose files name no label takes the one MusicBrainz
// names for it, as a label node with a line from each track, and a label
// nothing names any more goes at the next recompute.

let db: Database;
let rootId: number;

beforeEach(() => {
  db = openDb(":memory:");
  rootId = (db.prepare("INSERT INTO library_roots (path) VALUES ('/music') RETURNING id").get() as { id: number }).id;
});

type Track = { fileId: number; recording: number };

function addTrack(filePath: string, tags: Record<string, unknown>): Track {
  const recording = (db.prepare("INSERT INTO nodes (type, title) VALUES ('recording', ?) RETURNING id").get(String(tags.title)) as { id: number }).id;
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

/** Two tracks of one album, the first one's tags given `first`. */
function album(title: string, first: Record<string, unknown> = {}, second: Record<string, unknown> = {}): { album: number; tracks: Track[] } {
  const tracks = [
    addTrack(`/music/${title}/1.flac`, { title: `${title} 1`, artist: "Harbour Lights", album: title, trackNo: 1, ...first }),
    addTrack(`/music/${title}/2.flac`, { title: `${title} 2`, artist: "Harbour Lights", album: title, trackNo: 2, ...second }),
  ];
  recompute(db);
  return { album: albumOf(tracks[0]!.recording), tracks };
}

function albumOf(recording: number): number {
  return (db.prepare("SELECT to_node AS id FROM edges WHERE from_node = ? AND type = 'appears_on'").get(recording) as { id: number }).id;
}

/** What MusicBrainz says about a release, as a lookup records it. */
function lookedUp(releaseNodeId: number, labelName: string | null): void {
  const detail: MbReleaseDetail = {
    mbid: `release-${releaseNodeId}`,
    status: null,
    country: null,
    barcode: null,
    asin: null,
    disambiguation: null,
    language: null,
    script: null,
    format: null,
    releaseGroupMbid: null,
    firstReleaseDate: null,
    labelName,
    catalogNumber: null,
    tracks: [],
  };
  recordReleaseFields(db, releaseNodeId, detail);
}

/** A recording's labels, by name and where each came from. */
function labels(recording: number): { title: string; source: string }[] {
  return db
    .prepare(
      `SELECT n.title, e.source FROM edges e JOIN nodes n ON n.id = e.to_node
        WHERE e.from_node = ? AND e.type = 'released_on' ORDER BY n.title, e.source`,
    )
    .all(recording) as { title: string; source: string }[];
}

function labelNamed(title: string): number | null {
  return (db.prepare("SELECT id FROM nodes WHERE type = 'label' AND title = ?").get(title) as { id: number } | undefined)?.id ?? null;
}

function retag(track: Track, tags: Record<string, unknown>): void {
  const old = JSON.parse((db.prepare("SELECT tags_raw FROM files WHERE id = ?").get(track.fileId) as { tags_raw: string }).tags_raw);
  db.prepare("UPDATE files SET tags_raw = ? WHERE id = ?").run(JSON.stringify({ ...old, ...tags }), track.fileId);
  deriveLocalEdges(db, track.fileId);
}

const placed = (id: number) => db.prepare("SELECT 1 FROM positions WHERE node_id = ? AND granularity = 'tracks'").get(id) != null;
const searchFinds = (title: string) => search(db, title, { perKind: 20, total: 50 }).some((hit) => hit.type === "label" && hit.title === title);

describe("a release's label from MusicBrainz (#679)", () => {
  it("gives every track of a release whose files name no label the label MusicBrainz names", () => {
    const { album: id, tracks } = album("Low Tide");
    expect(labels(tracks[0]!.recording)).toEqual([]);

    lookedUp(id, "Iron Coast Records");

    for (const track of tracks) expect(labels(track.recording)).toEqual([{ title: "Iron Coast Records", source: "musicbrainz" }]);
    // And so it's on the map and in search, as a label from a tag would be.
    recompute(db);
    expect(placed(labelNamed("Iron Coast Records")!)).toBe(true);
    expect(searchFinds("Iron Coast Records")).toBe(true);
  });

  it("takes no label from MusicBrainz for a release one of whose files names one", () => {
    const { album: id, tracks } = album("Abbey Road", { label: "Apple" });
    lookedUp(id, "Apple Records");
    expect(labels(tracks[0]!.recording)).toEqual([{ title: "Apple", source: "local" }]);
    expect(labels(tracks[1]!.recording)).toEqual([]);
    expect(labelNamed("Apple Records")).toBeNull();
  });

  it("lands on the label a tag of the same name already made", () => {
    const tagged = album("Abbey Road", { label: "Apple" }, { label: "Apple" });
    const { album: id, tracks } = album("Let It Be");
    lookedUp(id, " apple ");
    const apple = labelNamed("Apple")!;
    expect(db.prepare("SELECT COUNT(*) AS n FROM nodes WHERE type = 'label'").get()).toEqual({ n: 1 });
    for (const track of [...tracks, ...tagged.tracks]) {
      expect(db.prepare("SELECT to_node AS id FROM edges WHERE from_node = ? AND type = 'released_on'").all(track.recording)).toEqual([{ id: apple }]);
    }
  });

  it("keeps it through a re-derive of the track and of the track's MusicBrainz credits", () => {
    const { album: id, tracks } = album("Low Tide");
    lookedUp(id, "Iron Coast Records");
    const before = db.prepare("SELECT id FROM edges WHERE type = 'released_on' ORDER BY id").all();

    deriveLocalEdges(db, tracks[0]!.fileId);
    applyCredits(db, tracks[1]!.recording, [{ type: "producer", artistName: "Mara Quinn", attributes: [] }]);
    recompute(db);

    // Not even rewritten: only what changed is written.
    expect(db.prepare("SELECT id FROM edges WHERE type = 'released_on' ORDER BY id").all()).toEqual(before);
  });

  it("gives way once a file of the release names a label, and comes back when that tag goes", () => {
    const { album: id, tracks } = album("Low Tide");
    lookedUp(id, "Iron Coast Records");

    retag(tracks[0]!, { label: "Harbour Sound" });
    expect(labels(tracks[0]!.recording)).toEqual([{ title: "Harbour Sound", source: "local" }]);
    expect(labels(tracks[1]!.recording)).toEqual([]);
    // Nothing names Iron Coast Records now, so it goes at the recompute.
    recompute(db);
    expect(labelNamed("Iron Coast Records")).toBeNull();

    retag(tracks[0]!, { label: null });
    for (const track of tracks) expect(labels(track.recording)).toEqual([{ title: "Iron Coast Records", source: "musicbrainz" }]);
  });

  it("follows the release a match by hand sets, whose label is another", () => {
    const { album: id, tracks } = album("Low Tide");
    lookedUp(id, "Iron Coast Records");
    // As applyReleaseByHand does: the old release's facts go, the new one's
    // are recorded.
    db.prepare("UPDATE field_provenance SET is_active = 0 WHERE node_id = ?").run(id);
    lookedUp(id, "Velvet Records");

    for (const track of tracks) expect(labels(track.recording)).toEqual([{ title: "Velvet Records", source: "musicbrainz" }]);
    recompute(db);
    expect(labelNamed("Iron Coast Records")).toBeNull();
  });

  it("writes nothing for a release MusicBrainz names no label for", () => {
    const { album: id, tracks } = album("Low Tide");
    lookedUp(id, null);
    for (const track of tracks) expect(labels(track.recording)).toEqual([]);
  });
});

describe("unused labels (#679)", () => {
  it("removes a label nothing names at the next recompute, with its place on the map", () => {
    const { tracks } = album("Low Tide", { label: "Old Label" }, { label: "Old Label" });
    const old = labelNamed("Old Label")!;
    expect(placed(old)).toBe(true);
    expect(searchFinds("Old Label")).toBe(true);

    for (const track of tracks) retag(track, { label: "New Label" });
    recompute(db);

    expect(labelNamed("Old Label")).toBeNull();
    expect(placed(old)).toBe(false);
    expect(searchFinds("Old Label")).toBe(false);
    expect(searchFinds("New Label")).toBe(true);
  });

  it("keeps one that carries something of the owner's", () => {
    const { tracks } = album("Low Tide", { label: "Old Label" }, { label: "Old Label" });
    const old = labelNamed("Old Label")!;
    db.prepare("INSERT INTO favourites (node_id) VALUES (?)").run(old);

    for (const track of tracks) retag(track, { label: "New Label" });
    recompute(db);

    expect(labelNamed("Old Label")).toBe(old);
  });

  it("leaves a label search would find but no track with a file names out of search", () => {
    db.prepare("INSERT INTO nodes (type, title) VALUES ('label', 'Danny Records')").run();
    expect(searchFinds("Danny Records")).toBe(false);
  });
});
