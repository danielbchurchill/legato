import { beforeEach, describe, expect, it } from "bun:test";
import type { Database } from "./sqlite.js";
import { openDb } from "./db.js";
import { nodeWorks } from "./nodeWorks.js";

let db: Database;
let root: number;

beforeEach(() => {
  db = openDb(":memory:");
  root = (db.prepare("INSERT INTO library_roots (path) VALUES ('/music') RETURNING id").get() as { id: number }).id;
});

function makeNode(type: string, title: string): number {
  return (db.prepare("INSERT INTO nodes (type, title) VALUES (?, ?) RETURNING id").get(type, title) as { id: number })
    .id;
}

function addEdge(
  from: number,
  to: number,
  type: string,
  { source = "local", label = null as string | null } = {},
): void {
  db.prepare("INSERT INTO edges (from_node, to_node, type, source, label) VALUES (?, ?, ?, ?, ?)").run(
    from,
    to,
    type,
    source,
    label,
  );
}

let files = 0;
function addFile(
  recording: number,
  trackNo: number | null,
  { missing = false, discNo = null as number | null } = {},
): void {
  db.prepare(
    `INSERT INTO files (recording_node_id, library_root_id, file_path, file_mtime, file_size, track_no, disc_no, missing_since)
     VALUES (?, ?, ?, 0, 0, ?, ?, ?)`,
  ).run(recording, root, `/music/${++files}.flac`, trackNo, discNo, missing ? "2026-12-01 00:00:00" : null);
}

function makeAlbum(title: string, artist: number, year: number | null): number {
  const album = makeNode("release", title);
  db.prepare("INSERT INTO albums (node_id, primary_artist_node_id, year_min, year_max) VALUES (?, ?, ?, ?)").run(
    album,
    artist,
    year,
    year,
  );
  return album;
}

/** A track on an album, by an artist, with a file and a length. */
function makeTrack(
  title: string,
  album: number | null,
  artist: number,
  trackNo: number | null,
  durationMs = 200_000,
): number {
  const track = makeNode("recording", title);
  db.prepare("INSERT INTO recordings (node_id, canonical_duration_ms, artist_node_id) VALUES (?, ?, ?)").run(
    track,
    durationMs,
    artist,
  );
  if (album != null) addEdge(track, album, "appears_on");
  addEdge(track, artist, "performed_by");
  addFile(track, trackNo);
  return track;
}

function addCover(nodeId: number, hash: string): void {
  db.prepare("INSERT INTO cover_art (node_id, source, hash) VALUES (?, 'embedded', ?)").run(nodeId, hash);
}

// Jeff Lynne, cut down: he produced three tracks of Full Moon Fever and
// played on two, and produced one of the Wilburys' Vol. 1.
function lynne() {
  const petty = makeNode("artist", "Tom Petty");
  const wilburys = makeNode("artist", "The Traveling Wilburys");
  const campbell = makeNode("credit", "Mike Campbell");
  const jeff = makeNode("credit", "Jeff Lynne");
  const fmf = makeAlbum("Full Moon Fever", petty, 1989);
  const vol1 = makeAlbum("Vol. 1", wilburys, 1988);
  addCover(fmf, "fmf-cover");
  const freeFallin = makeTrack("Free Fallin’", fmf, petty, 1, 254_000);
  const wontBackDown = makeTrack("I Won’t Back Down", fmf, petty, 2);
  const longRoad = makeTrack("Love Is a Long Road", fmf, petty, 3);
  const handle = makeTrack("Handle with Care", vol1, wilburys, 1);
  for (const track of [freeFallin, wontBackDown, longRoad]) {
    addEdge(track, jeff, "produced_by", { source: "musicbrainz" });
    addEdge(track, campbell, "produced_by", { source: "musicbrainz" });
  }
  addEdge(freeFallin, jeff, "performed_credit", { source: "musicbrainz", label: "guitar" });
  addEdge(freeFallin, jeff, "performed_credit", { source: "musicbrainz", label: "bass" });
  addEdge(freeFallin, jeff, "performed_credit", { source: "musicbrainz", label: "keys" });
  addEdge(wontBackDown, jeff, "performed_credit", { source: "musicbrainz", label: "instrument" });
  addEdge(handle, jeff, "produced_by");
  return { petty, wilburys, campbell, jeff, fmf, vol1, freeFallin, wontBackDown, longRoad, handle };
}

describe("nodeWorks", () => {
  it("returns null for a node that doesn't exist", () => {
    expect(nodeWorks(db, 999)).toBeNull();
  });

  it("counts a person's tracks, albums and the artists whose tracks they are", () => {
    const { jeff } = lynne();
    expect(nodeWorks(db, jeff)!.totals).toEqual({ tracks: 4, albums: 2, artists: 2 });
  });

  it("lists roles most tracks first, and each track's in the Words table's order", () => {
    const { jeff, freeFallin } = lynne();
    const works = nodeWorks(db, jeff)!;
    expect(works.roles).toEqual([
      { role: "producer", count: 4 },
      { role: "player", count: 2 },
    ]);
    expect(works.albums[0].tracks.find((t) => t.id === freeFallin)!.roles).toEqual(["producer", "player"]);
  });

  it("breaks a tie between roles by the Words table's order", () => {
    const petty = makeNode("artist", "Tom Petty");
    const person = makeNode("credit", "Someone");
    const a = makeTrack("A", null, petty, 1);
    const b = makeTrack("B", null, petty, 2);
    addEdge(a, person, "mixed_by");
    addEdge(b, person, "engineered_by");
    expect(nodeWorks(db, person)!.roles.map((r) => r.role)).toEqual(["engineer", "mixer"]);
  });

  it("orders albums by how many of their tracks the person is on, then newest first, and tracks in album order", () => {
    const { jeff, fmf, vol1, freeFallin, wontBackDown, longRoad, petty } = lynne();
    const newer = makeAlbum("Into the Great Wide Open", petty, 1991);
    const learning = makeTrack("Learning to Fly", newer, petty, 1);
    addEdge(learning, jeff, "produced_by");
    const works = nodeWorks(db, jeff)!;
    expect(works.albums.map((a) => a.release.id)).toEqual([fmf, newer, vol1]);
    expect(works.albums[0].tracks.map((t) => t.id)).toEqual([freeFallin, wontBackDown, longRoad]);
  });

  it("puts discs before track numbers", () => {
    const petty = makeNode("artist", "Tom Petty");
    const person = makeNode("credit", "Someone");
    const album = makeAlbum("Double", petty, 2000);
    const second = makeNode("recording", "Disc two, track one");
    addEdge(second, album, "appears_on");
    addFile(second, 1, { discNo: 2 });
    const first = makeNode("recording", "Disc one, track nine");
    addEdge(first, album, "appears_on");
    addFile(first, 9, { discNo: 1 });
    for (const t of [second, first]) addEdge(t, person, "produced_by");
    expect(nodeWorks(db, person)!.albums[0].tracks.map((t) => t.title)).toEqual([
      "Disc one, track nine",
      "Disc two, track one",
    ]);
  });

  it("describes each album with its year, artist and cover, and each track with its number and length", () => {
    const { jeff, fmf, petty, freeFallin } = lynne();
    const [first] = nodeWorks(db, jeff)!.albums;
    expect(first.release).toEqual({
      id: fmf,
      title: "Full Moon Fever",
      year: 1989,
      artistId: petty,
      artistTitle: "Tom Petty",
      coverHash: "fmf-cover",
    });
    expect(first.tracks[0]).toEqual({
      id: freeFallin,
      title: "Free Fallin’",
      trackNo: 1,
      durationMs: 254_000,
      roles: ["producer", "player"],
      roleDetail: "guitar, bass, keys",
    });
  });

  it("leaves roleDetail out where MusicBrainz names no part", () => {
    const { jeff, wontBackDown, longRoad } = lynne();
    const tracks = nodeWorks(db, jeff)!.albums[0].tracks;
    expect(tracks.find((t) => t.id === wontBackDown)).not.toHaveProperty("roleDetail");
    expect(tracks.find((t) => t.id === longRoad)).not.toHaveProperty("roleDetail");
  });

  it("leaves out a track whose only file is missing, and a recording with no file at all", () => {
    const { jeff, petty, fmf } = lynne();
    const gone = makeNode("recording", "Gone");
    addEdge(gone, fmf, "appears_on");
    addEdge(gone, petty, "performed_by");
    addFile(gone, 4, { missing: true });
    addEdge(gone, jeff, "produced_by");
    const orphan = makeNode("recording", "Collapsed away");
    addEdge(orphan, jeff, "produced_by");
    const works = nodeWorks(db, jeff)!;
    expect(works.totals.tracks).toBe(4);
    expect(works.albums.flatMap((a) => a.tracks).map((t) => t.title)).not.toContain("Gone");
    expect(works.roles[0]).toEqual({ role: "producer", count: 4 });
  });

  it("lists a person's tracks on no album as loose, by title", () => {
    const petty = makeNode("artist", "Tom Petty");
    const person = makeNode("credit", "Session player");
    const zebra = makeTrack("Zebra", null, petty, null);
    const apple = makeTrack("apple", null, petty, null);
    addEdge(zebra, person, "performed_credit", { label: "drums" });
    addEdge(apple, person, "performed_credit", { label: "drums" });
    const works = nodeWorks(db, person)!;
    expect(works.albums).toEqual([]);
    expect(works.loose.map((t) => t.id)).toEqual([apple, zebra]);
    expect(works.totals).toEqual({ tracks: 2, albums: 0, artists: 1 });
    expect(works.years).toBeNull();
  });

  it("serves an artist who is also credited: their own tracks as artist, and the others they worked on", () => {
    const { petty, fmf } = lynne();
    const dylan = makeNode("artist", "Bob Dylan");
    const h61 = makeAlbum("Highway 61 Revisited", dylan, 1965);
    const tombstone = makeTrack("Tombstone Blues", h61, dylan, 2);
    addEdge(tombstone, dylan, "produced_by");
    const someone = makeNode("artist", "Someone Else");
    const theirs = makeAlbum("Their Record", someone, 1970);
    const guest = makeTrack("Guest Spot", theirs, someone, 1);
    addEdge(guest, dylan, "performed_credit", { label: "harmonica" });
    addEdge(guest, dylan, "featured_artist");

    const works = nodeWorks(db, dylan)!;
    expect(works.totals).toEqual({ tracks: 2, albums: 2, artists: 1 });
    expect(works.elsewhere).toBe(1);
    const tracks = works.albums.flatMap((a) => a.tracks);
    expect(tracks.find((t) => t.id === tombstone)!.roles).toEqual(["producer", "artist"]);
    expect(tracks.find((t) => t.id === guest)).toMatchObject({
      roles: ["player", "featured"],
      roleDetail: "harmonica",
    });
    // An artist borrows their record's cover: they have an image.
    addCover(h61, "h61-cover");
    expect(nodeWorks(db, dylan)!.hasImage).toBe(true);
    // Tom Petty has his own record and credits nobody: nothing elsewhere.
    expect(nodeWorks(db, petty)!.elsewhere).toBe(0);
    expect(nodeWorks(db, petty)!.albums.map((a) => a.release.id)).toEqual([fmf]);
  });

  it("says who they worked with, most shared tracks first, and how", () => {
    const { jeff, petty, campbell, wilburys, fmf } = lynne();
    const works = nodeWorks(db, jeff)!;
    expect(works.with).toEqual([
      {
        id: campbell,
        title: "Mike Campbell",
        type: "credit",
        role: "producer",
        roles: ["producer"],
        count: 3,
        hasImage: false,
        album: null,
        member: false,
      },
      {
        id: petty,
        title: "Tom Petty",
        type: "artist",
        role: "artist",
        roles: ["artist"],
        count: 3,
        hasImage: true,
        album: { id: fmf, title: "Full Moon Fever" },
        member: false,
      },
      {
        id: wilburys,
        title: "The Traveling Wilburys",
        type: "artist",
        role: "artist",
        roles: ["artist"],
        count: 1,
        hasImage: false,
        album: { id: expect.any(Number), title: "Vol. 1" },
        member: false,
      },
    ]);
  });

  it("marks a band the person is a member of", () => {
    const { jeff, wilburys } = lynne();
    addEdge(jeff, wilburys, "member_of");
    expect(nodeWorks(db, jeff)!.with.find((w) => w.id === wilburys)!.member).toBe(true);
  });

  it("lists twelve people at most", () => {
    const petty = makeNode("artist", "Tom Petty");
    const person = makeNode("credit", "Producer");
    const track = makeTrack("Busy", null, petty, 1);
    addEdge(track, person, "produced_by");
    for (let i = 0; i < 20; i++) addEdge(track, makeNode("credit", `Player ${i}`), "performed_credit");
    expect(nodeWorks(db, person)!.with).toHaveLength(12);
  });

  it("says where the credits came from and which years they span", () => {
    const { jeff } = lynne();
    const works = nodeWorks(db, jeff)!;
    expect(works.sources).toEqual(["local", "musicbrainz"]);
    expect(works.years).toEqual({ from: 1988, to: 1989 });
  });

  it("knows a person with a picture of their own", () => {
    const { jeff } = lynne();
    expect(nodeWorks(db, jeff)!.hasImage).toBe(false);
    db.prepare("INSERT INTO cover_art (node_id, source, hash) VALUES (?, 'artist_image', 'jeff')").run(jeff);
    expect(nodeWorks(db, jeff)!.hasImage).toBe(true);
  });

  it("answers an empty list for someone credited on nothing with a file", () => {
    const person = makeNode("credit", "Nobody");
    expect(nodeWorks(db, person)).toEqual({
      totals: { tracks: 0, albums: 0, artists: 0 },
      roles: [],
      albums: [],
      loose: [],
      with: [],
      hasImage: false,
      elsewhere: 0,
      sources: [],
      years: null,
    });
  });
});
