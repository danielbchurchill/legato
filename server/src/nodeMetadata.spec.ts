import { beforeEach, describe, expect, it } from "bun:test";
import type { Database } from "./sqlite.js";
import { openDb } from "./db.js";
import { nodeMetadata } from "./nodeMetadata.js";

let db: Database;
let rootId = 0;
let nextFile = 0;

beforeEach(() => {
  db = openDb(":memory:");
  rootId = (db.prepare("INSERT INTO library_roots (path) VALUES ('/music') RETURNING id").get() as { id: number }).id;
  nextFile = 0;
});

function makeNode(type: string, title: string, mbid: string | null = null): number {
  return (
    db.prepare("INSERT INTO nodes (type, title, mbid) VALUES (?, ?, ?) RETURNING id").get(type, title, mbid) as {
      id: number;
    }
  ).id;
}

function addEdge(from: number, to: number, type: string): void {
  db.prepare("INSERT INTO edges (from_node, to_node, type, source) VALUES (?, ?, ?, 'local')").run(from, to, type);
}

function addFile(
  recordingNodeId: number,
  tags: { trackNo?: number; releaseDate?: string; releaseType?: string; label?: string; originalYear?: number } = {},
): void {
  db.prepare(
    `INSERT INTO files (recording_node_id, library_root_id, file_path, file_mtime, file_size,
                        track_no, release_date, release_type, label, tags_raw)
     VALUES (?, ?, ?, datetime('now'), 0, ?, ?, ?, ?, ?)`,
  ).run(
    recordingNodeId,
    rootId,
    `/music/${recordingNodeId}-${nextFile++}.flac`,
    tags.trackNo ?? null,
    tags.releaseDate ?? null,
    tags.releaseType ?? null,
    tags.label ?? null,
    JSON.stringify({ releaseDate: tags.releaseDate ?? null, originalYear: tags.originalYear ?? null }),
  );
}

function provenance(
  nodeId: number,
  field: string,
  value: string,
  extra: { confidence?: number; active?: boolean } = {},
): void {
  db.prepare(
    `INSERT INTO field_provenance (node_id, field, value, source, confidence, is_active)
     VALUES (?, ?, ?, 'musicbrainz', ?, ?)`,
  ).run(nodeId, field, value, extra.confidence ?? 1, extra.active === false ? 0 : 1);
}

// An album whose files carry no label or type tags, but which MusicBrainz
// matched: the case that showed "–" on every row.
function untaggedAlbum() {
  const album = makeNode("release", "Blood on the Tracks");
  const first = makeNode("recording", "Tangled Up in Blue", "rec-mbid-1");
  const second = makeNode("recording", "Simple Twist of Fate");
  addEdge(first, album, "appears_on");
  addEdge(second, album, "appears_on");
  addFile(second, { trackNo: 2, releaseDate: "1975-01-20" });
  addFile(first, { trackNo: 1, releaseDate: "1975-01-17" });
  provenance(album, "release_mbid", "release-mbid-1");
  provenance(album, "label_name", "Columbia");
  provenance(album, "first_release_date", "1975-01-20");
  return { album, first, second };
}

describe("nodeMetadata", () => {
  it("returns null for a node that doesn't exist, so the route can 404", () => {
    expect(nodeMetadata(db, 999)).toBeNull();
  });

  it("fills an album's empty tags from MusicBrainz, and says so", () => {
    const { album } = untaggedAlbum();

    expect(nodeMetadata(db, album)).toEqual({
      // From track 1's file, though track 2's was added first.
      releaseDate: { value: "1975-01-17", source: "tags" },
      releaseType: null,
      label: { value: "Columbia", source: "musicbrainz" },
      mbid: { value: "release-mbid-1", source: "musicbrainz" },
      // MusicBrainz's first release is the year the files say.
      firstReleased: null,
    });
  });

  it("lets a track's own tags win, and borrows its album's MusicBrainz label when the tag is empty", () => {
    const { first, second } = untaggedAlbum();
    addFile(makeNode("recording", "unrelated"), { label: "Asylum" });
    db.prepare("UPDATE files SET release_type = 'Album' WHERE recording_node_id = ?").run(first);

    expect(nodeMetadata(db, first)).toMatchObject({
      releaseType: { value: "Album", source: "tags" },
      label: { value: "Columbia", source: "musicbrainz" },
      mbid: { value: "rec-mbid-1", source: "musicbrainz" },
    });
    expect(nodeMetadata(db, second)!.mbid).toBeNull();
  });

  it("prefers a tag over MusicBrainz when both have a value", () => {
    const { album, first } = untaggedAlbum();
    db.prepare("UPDATE files SET label = 'Columbia Records' WHERE recording_node_id = ?").run(first);

    expect(nodeMetadata(db, album)!.label).toEqual({ value: "Columbia Records", source: "tags" });
  });

  it("ignores inactive MusicBrainz rows and picks the most confident of the rest", () => {
    const album = makeNode("release", "Rubber Soul");
    provenance(album, "label_name", "Retracted", { active: false });
    provenance(album, "label_name", "Capitol", { confidence: 0.6 });
    provenance(album, "label_name", "Parlophone", { confidence: 1 });

    expect(nodeMetadata(db, album)!.label).toEqual({ value: "Parlophone", source: "musicbrainz" });
  });

  it("gives an artist its MusicBrainz id and nothing else", () => {
    const artist = makeNode("artist", "Bob Dylan");
    provenance(artist, "artist_mbid", "artist-mbid-1");

    expect(nodeMetadata(db, artist)).toEqual({
      releaseDate: null,
      releaseType: null,
      label: null,
      mbid: { value: "artist-mbid-1", source: "musicbrainz" },
      firstReleased: null,
    });
  });
});

// Issue #594: the album's ID, from a release set by hand, from the files'
// own MUSICBRAINZ_ALBUMID, or from MusicBrainz's match, in that order.
describe("an album's MusicBrainz ID", () => {
  function tagged(recordingNodeId: number, mbReleaseId: string | null): number {
    addFile(recordingNodeId);
    const file = (db.prepare("SELECT id FROM files ORDER BY id DESC LIMIT 1").get() as { id: number }).id;
    db.prepare("UPDATE files SET tags_raw = ? WHERE id = ?").run(JSON.stringify({ title: "t", mbReleaseId }), file);
    return file;
  }

  it("shows the ID the files are tagged with when nothing was matched, as most of them carry it", () => {
    const album = makeNode("release", "Abbey Road");
    for (const id of ["rel-tagged", "rel-tagged", "rel-other", null]) {
      const track = makeNode("recording", "t");
      addEdge(track, album, "appears_on");
      tagged(track, id);
    }
    expect(nodeMetadata(db, album)?.mbid).toEqual({ value: "rel-tagged", source: "tags" });
  });

  it("puts the files' tag ahead of MusicBrainz's match, and a release set by hand ahead of both", () => {
    const album = makeNode("release", "Abbey Road");
    const track = makeNode("recording", "t", "rec-1");
    addEdge(track, album, "appears_on");
    const file = tagged(track, "rel-tagged");
    provenance(album, "release_mbid", "rel-matched");
    expect(nodeMetadata(db, album)?.mbid).toEqual({ value: "rel-tagged", source: "tags" });

    db.prepare("INSERT INTO matches_by_hand (file_id, recording_mbid, release_mbid) VALUES (?, 'rec-1', 'rel-by-hand')").run(file);
    expect(nodeMetadata(db, album)?.mbid).toEqual({ value: "rel-by-hand", source: "hand" });
    expect(nodeMetadata(db, track)?.mbid).toEqual({ value: "rec-1", source: "hand" });
  });

  it("falls back to MusicBrainz's match when the files carry no ID", () => {
    const album = makeNode("release", "Abbey Road");
    const track = makeNode("recording", "t");
    addEdge(track, album, "appears_on");
    tagged(track, null);
    provenance(album, "release_mbid", "rel-matched");
    expect(nodeMetadata(db, album)?.mbid).toEqual({ value: "rel-matched", source: "musicbrainz" });
  });

  // #672: a reissue says when it first came out.
  describe("first released", () => {
    function reissue(dates: { releaseDate?: string; originalYear?: number } = { releaseDate: "2011-03-14" }) {
      const album = makeNode("release", "Northern Fever");
      const track = makeNode("recording", "Rain");
      addEdge(track, album, "appears_on");
      addFile(track, { trackNo: 1, ...dates });
      return { album, track };
    }

    it("comes from the album's MusicBrainz first release, on the album and its tracks", () => {
      const { album, track } = reissue();
      provenance(album, "first_release_date", "1971-11-08");
      expect(nodeMetadata(db, album)).toMatchObject({
        releaseDate: { value: "2011-03-14", source: "tags" },
        firstReleased: 1971,
      });
      expect(nodeMetadata(db, track)?.firstReleased).toBe(1971);
    });

    it("comes from a file's original year, and what the last recompute worked out", () => {
      const { album, track } = reissue({ releaseDate: "2011-03-14", originalYear: 1971 });
      expect(nodeMetadata(db, track)?.firstReleased).toBe(1971);
      db.prepare(
        "INSERT INTO albums (node_id, year_min, year_max, original_year_min) VALUES (?, 2011, 2011, 1969)",
      ).run(album);
      expect(nodeMetadata(db, album)?.firstReleased).toBe(1969);
    });

    it("isn't said when it's the same year, or later, or when the date shown is MusicBrainz's own", () => {
      const same = reissue({ releaseDate: "1971-01-01" });
      provenance(same.album, "first_release_date", "1971-11-08");
      expect(nodeMetadata(db, same.album)?.firstReleased).toBeNull();

      const later = reissue({ releaseDate: "1965" });
      provenance(later.album, "first_release_date", "1990");
      expect(nodeMetadata(db, later.album)?.firstReleased).toBeNull();

      const untagged = reissue({});
      provenance(untagged.album, "first_release_date", "1971-11-08");
      expect(nodeMetadata(db, untagged.album)).toMatchObject({
        releaseDate: { value: "1971-11-08", source: "musicbrainz" },
        firstReleased: null,
      });
    });
  });
});
