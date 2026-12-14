import { beforeEach, describe, expect, it } from "bun:test";
import { openDb } from "../db.js";
import { libraryChanged } from "../libraryRevision.js";
import type { Database } from "../sqlite.js";
import { playOutward, RECENT_MS, type OutwardAnswer, type OutwardReach } from "./outward.js";
import { SAME_ARTIST_RUN } from "./score.js";

/* #677's fixture libraries, written straight into the tables a scan and a
 * recompute fill: nodes, the map's lines, files with their genre and tempo,
 * and recordings with the artist the map files them under and the year
 * they first came out. */

let db: Database;
let root: number;
let paths = 0;
const years = new Map<number, number>();

beforeEach(() => {
  db = openDb(":memory:");
  years.clear();
  root = (db.prepare("INSERT INTO library_roots (path) VALUES ('/music') RETURNING id").get() as { id: number }).id;
});

function node(type: string, title: string): number {
  return (db.prepare("INSERT INTO nodes (type, title) VALUES (?, ?) RETURNING id").get(type, title) as { id: number })
    .id;
}

function line(from: number, to: number, type: string): void {
  db.prepare("INSERT INTO edges (from_node, to_node, type, source) VALUES (?, ?, ?, 'local')").run(from, to, type);
}

function yearNode(year: number): number {
  let id = years.get(year);
  if (id == null) years.set(year, (id = node("year", String(year))));
  return id;
}

type TrackTags = { genre?: string[]; year?: number; originalYear?: number; bpm?: number | null; missing?: boolean };

function track(title: string, album: number | null, artist: number, tags: TrackTags = {}): number {
  const id = node("recording", title);
  db.prepare("INSERT INTO recordings (node_id, artist_node_id, original_year) VALUES (?, ?, ?)").run(
    id,
    artist,
    tags.originalYear ?? tags.year ?? null,
  );
  if (album != null) line(id, album, "appears_on");
  line(id, artist, "performed_by");
  if (tags.year != null) line(id, yearNode(tags.year), "released_in");
  db.prepare(
    `INSERT INTO files (recording_node_id, library_root_id, file_path, file_mtime, file_size, genre, bpm, missing_since)
     VALUES (?, ?, ?, 0, 0, ?, ?, ?)`,
  ).run(
    id,
    root,
    `/music/${++paths}.flac`,
    tags.genre ? JSON.stringify(tags.genre) : null,
    tags.bpm ?? null,
    tags.missing ? "2026-12-01T00:00:00.000Z" : null,
  );
  return id;
}

function album(
  title: string,
  artist: number,
  count: number,
  tags: TrackTags,
  prefix = title,
): { id: number; tracks: number[] } {
  const id = node("release", title);
  db.prepare("INSERT INTO albums (node_id, primary_artist_node_id, year_min, year_max) VALUES (?, ?, ?, ?)").run(
    id,
    artist,
    tags.year ?? null,
    tags.year ?? null,
  );
  const tracks = Array.from({ length: count }, (_, i) =>
    track(`${prefix} ${i + 1}`, id, artist, { ...tags, bpm: tags.bpm != null ? tags.bpm + i : tags.bpm }),
  );
  return { id, tracks };
}

function play(recording: number, at: number): void {
  const file = (db.prepare("SELECT id FROM files WHERE recording_node_id = ?").get(recording) as { id: number }).id;
  db.prepare("INSERT INTO plays (recording_node_id, file_id, started_at, ms_played) VALUES (?, ?, ?, 200000)").run(
    recording,
    file,
    new Date(at).toISOString(),
  );
}

function artistOf(id: number): number {
  return (db.prepare("SELECT artist_node_id AS a FROM recordings WHERE node_id = ?").get(id) as { a: number }).a;
}

/** The longest run of one artist in a list of tracks. */
function longestRun(ids: number[]): number {
  let longest = 0;
  let count = 0;
  let last: number | null = null;
  for (const id of ids) {
    const artist = artistOf(id);
    count = artist === last ? count + 1 : 1;
    last = artist;
    longest = Math.max(longest, count);
  }
  return longest;
}

const ids = (answer: OutwardAnswer | null) => answer!.tracks.map((t) => t.id);
const outward = (
  origin: number,
  reach: OutwardReach,
  extra: { limit?: number; exclude?: number[]; seed?: number } = {},
) => playOutward(db, origin, { reach, seed: 7, ...extra });

describe("play outward from an artist with a big catalogue", () => {
  // Mara Quill: 150 tracks on ten albums, rock, 1985 to 1994. She's in
  // The Quills; Ivo Lark guests on one of her tracks; Pell Ostrander
  // produced her first album and Sable Coast's. Iron Coast is jazz from
  // 1959 that nothing links to.
  let mara: number;
  let maraAlbums: { id: number; tracks: number[] }[];
  let band: { id: number; tracks: number[] };
  let guest: { id: number; tracks: number[] };
  let coast: { id: number; tracks: number[] };
  let jazz: { id: number; tracks: number[] };

  beforeEach(() => {
    mara = node("artist", "Mara Quill");
    maraAlbums = Array.from({ length: 10 }, (_, i) =>
      album(`Quill ${i + 1}`, mara, 15, { genre: ["Rock"], year: 1985 + i, bpm: 100 + i * 3 }),
    );
    const quills = node("artist", "The Quills");
    line(mara, quills, "member_of");
    band = album("Feathers", quills, 10, { genre: ["Rock"], year: 1984, bpm: 110 });
    const ivo = node("artist", "Ivo Lark");
    line(maraAlbums[3]!.tracks[2]!, ivo, "featured_artist");
    guest = album("Lark Songs", ivo, 10, { genre: ["Folk Rock"], year: 1990, bpm: 95 });
    const sable = node("artist", "Sable Coast");
    coast = album("Coastal", sable, 10, { genre: ["Rock & Roll"], year: 1988, bpm: 120 });
    const pell = node("credit", "Pell Ostrander");
    for (const t of [...maraAlbums[0]!.tracks, ...coast.tracks]) line(t, pell, "produced_by");
    const iron = node("artist", "Iron Coast");
    jazz = album("Blue Hours", iron, 10, { genre: ["Jazz"], year: 1959, bpm: 70 });
  });

  it("mixes the queue: her tracks, two at a time, with her band, her guest and who she worked with between", () => {
    const answer = outward(mara, "links", { limit: 60 });
    const queue = ids(answer);
    expect(queue).toHaveLength(60);
    const first20 = queue.slice(0, 20);
    const others = first20.filter((id) => artistOf(id) !== mara);
    expect(others.length).toBeGreaterThanOrEqual(6);
    expect(longestRun(queue)).toBeLessThanOrEqual(SAME_ARTIST_RUN);
    // Her links: the band, the guest and the producer's other artist.
    const reached = new Set(queue.map(artistOf));
    expect(reached.has(artistOf(band.tracks[0]!))).toBe(true);
    expect(reached.has(artistOf(guest.tracks[0]!))).toBe(true);
    expect(reached.has(artistOf(coast.tracks[0]!))).toBe(true);
    // Nothing links her to the jazz, so "their links" never plays it.
    const all = ids(outward(mara, "links", { limit: 1000 }));
    expect(all.some((id) => jazz.tracks.includes(id))).toBe(false);
    expect(all).toHaveLength(150 + 10 + 10 + 10);
    expect(new Set(all).size).toBe(all.length);
  });

  it("says what each circle is, for the map's rings and badges", () => {
    const answer = outward(mara, "links")!;
    expect(answer.circles.map((c) => [c.step, c.words, c.anchor])).toEqual([
      [1, "their own tracks", mara],
      [2, "their bands and guests", artistOf(band.tracks[0]!)],
      [3, "the people they worked with", expect.any(Number)],
    ]);
    expect(answer.name).toBe("Mara Quill");
    expect(answer.lead).toBeNull();
  });

  it("from one of her tracks: it first, then the rest by what's alike, her album and her other records mixed", () => {
    const origin = maraAlbums[4]!.tracks[0]!;
    const queue = ids(outward(origin, "artist", { limit: 40 }));
    expect(queue[0]).toBe(origin);
    // Alike first: her records from the years nearest 1989.
    const yearOf = (id: number) => maraAlbums.findIndex((a) => a.tracks.includes(id)) + 1985;
    const firstYears = queue.slice(1, 16).map(yearOf);
    expect(Math.max(...firstYears.map((y) => Math.abs(y - 1989)))).toBeLessThanOrEqual(2);
    expect(new Set(firstYears).size).toBeGreaterThan(1);
  });

  it("an album reach stays one album", () => {
    const origin = maraAlbums[2]!.tracks[5]!;
    const queue = ids(outward(origin, "album", { limit: 100 }));
    expect(queue).toHaveLength(15);
    expect(new Set(queue)).toEqual(new Set(maraAlbums[2]!.tracks));
    expect(queue[0]).toBe(origin);
  });

  it("everything reaches the music nothing links to only once what's linked and alike has played", () => {
    const queue = ids(outward(mara, "everything", { limit: 1000 }));
    expect(queue).toHaveLength(190);
    const firstJazz = queue.findIndex((id) => jazz.tracks.includes(id));
    const lastLinked = Math.max(...[...band.tracks, ...guest.tracks, ...coast.tracks].map((t) => queue.indexOf(t)));
    expect(firstJazz).toBeGreaterThan(lastLinked);
    // Then the artist limit still holds while the jazz lasts: it plays
    // between her tracks rather than after all 150.
    expect(longestRun(queue.slice(0, firstJazz + 25))).toBeLessThanOrEqual(SAME_ARTIST_RUN);
  });

  it("hands its queue out a page at a time, the same as all at once", () => {
    const whole = ids(outward(mara, "links", { limit: 60 }));
    const first = outward(mara, "links", { limit: 25 })!;
    expect(first.more).toBe(true);
    const second = outward(mara, "links", { limit: 35, exclude: ids(first) })!;
    expect([...ids(first), ...ids(second)]).toEqual(whole);
    const last = outward(mara, "links", { limit: 1000, exclude: whole })!;
    expect(last.more).toBe(false);
    expect([...whole, ...ids(last)]).toEqual(ids(outward(mara, "links", { limit: 1000 })));
  });

  it("a different seed shuffles what scores alike", () => {
    const a = ids(outward(maraAlbums[0]!.id, "album", { seed: 1 }));
    const b = ids(outward(maraAlbums[0]!.id, "album", { seed: 2 }));
    expect(new Set(a)).toEqual(new Set(b));
    expect(a).not.toEqual(b);
  });
});

describe("play outward in a lightly enriched library", () => {
  // Only tags: no credits, no bands, no guests. Northern Fever's rock and
  // roll from 1971; Low Tide's "rock and roll" (spelled their way) is a
  // 2011 reissue of 1972's record; Iron Coast is jazz from 1958.
  let fever: number;
  let feverAlbums: { id: number; tracks: number[] }[];
  let tide: { id: number; tracks: number[] };
  let iron: { id: number; tracks: number[] };

  beforeEach(() => {
    fever = node("artist", "Northern Fever");
    feverAlbums = [
      album("Fever One", fever, 6, { genre: ["Rock & Roll"], year: 1971, bpm: 120 }),
      album("Fever Two", fever, 6, { genre: ["Rock & Roll"], year: 1972, bpm: 124 }),
    ];
    tide = album("Low Tide", node("artist", "Low Tide"), 6, {
      genre: ["rock and roll"],
      year: 2011,
      originalYear: 1972,
      bpm: 118,
    });
    iron = album("Iron Hours", node("artist", "Iron Coast"), 6, { genre: ["Jazz"], year: 1958, bpm: 80 });
  });

  it("their links: the album and the artist, then it ends rather than reaching for what nothing links", () => {
    const origin = feverAlbums[0]!.tracks[0]!;
    const answer = outward(origin, "links", { limit: 100 })!;
    expect(ids(answer)).toHaveLength(12);
    expect(answer.more).toBe(false);
    expect(answer.circles[2]!.anchor).toBeNull();
  });

  it("everything: what's alike by genre, year and tempo comes before what isn't, and the artist limit mixes it", () => {
    const origin = feverAlbums[0]!.tracks[0]!;
    const queue = ids(outward(origin, "everything", { limit: 100 }));
    expect(queue).toHaveLength(24);
    expect(queue[0]).toBe(origin);
    const lastTide = Math.max(...tide.tracks.map((t) => queue.indexOf(t)));
    const firstIron = Math.min(...iron.tracks.map((t) => queue.indexOf(t)));
    expect(lastTide).toBeLessThan(firstIron);
    // Low Tide plays among Northern Fever, not after it.
    expect(queue.slice(0, 6).some((t) => tide.tracks.includes(t))).toBe(true);
    expect(longestRun(queue.slice(0, 15))).toBeLessThanOrEqual(SAME_ARTIST_RUN);
  });

  it("reads a reissue by the year it first came out", () => {
    const origin = feverAlbums[0]!.tracks[0]!;
    const scoreOf = (answer: OutwardAnswer, set: number[]) =>
      Math.max(...answer.tracks.filter((t) => set.includes(t.id)).map((t) => t.score));
    const before = outward(origin, "everything", { limit: 100 })!;
    db.prepare(`UPDATE recordings SET original_year = NULL WHERE node_id IN (${tide.tracks.join(",")})`).run();
    // What a recompute does once it has written: "everything" reads the
    // library again.
    libraryChanged();
    const after = outward(origin, "everything", { limit: 100 })!;
    expect(scoreOf(before, tide.tracks)).toBeGreaterThan(scoreOf(after, tide.tracks));
  });

  it("puts what was played in the last hour at the back", () => {
    const origin = feverAlbums[0]!.id;
    const now = Date.now();
    const heard = feverAlbums[0]!.tracks.slice(0, 2);
    for (const t of heard) play(t, now - RECENT_MS / 2);
    play(feverAlbums[0]!.tracks[2]!, now - RECENT_MS * 2);
    const queue = playOutward(db, origin, { reach: "album", seed: 3, now })!.tracks.map((t) => t.id);
    expect(queue).toHaveLength(6);
    expect(new Set(queue.slice(4))).toEqual(new Set(heard));
  });

  it("leaves out a track whose file is missing", () => {
    const gone = track("Gone", feverAlbums[1]!.id, fever, { genre: ["Rock & Roll"], year: 1972, missing: true });
    const queue = ids(outward(fever, "links", { limit: 100 }));
    expect(queue).toHaveLength(12);
    expect(queue).not.toContain(gone);
  });

  it("can't start from a label or a year", () => {
    const label = node("label", "Coast Records");
    expect(outward(label, "links")).toBeNull();
    expect(outward(yearNode(1971), "links")).toBeNull();
    expect(outward(99_999, "links")).toBeNull();
  });
});

describe("play outward from a person", () => {
  it("plays what they're credited on first, then the artists they worked with", () => {
    const pell = node("credit", "Pell Ostrander");
    const a = node("artist", "Mara Quill");
    const b = node("artist", "Sable Coast");
    const one = album("Quill", a, 8, { genre: ["Rock"], year: 1985 });
    const two = album("Coastal", b, 8, { genre: ["Rock"], year: 1986 });
    for (const t of [...one.tracks.slice(0, 2), ...two.tracks.slice(0, 2)]) line(t, pell, "produced_by");
    const answer = outward(pell, "links", { limit: 100 })!;
    const queue = ids(answer);
    expect(queue).toHaveLength(16);
    expect(new Set(queue.slice(0, 4))).toEqual(new Set([...one.tracks.slice(0, 2), ...two.tracks.slice(0, 2)]));
    expect(answer.circles[0]!.anchor).toBe(pell);
  });
});
