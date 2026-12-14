import type { Lines } from "./lines.js";

/* #677: what each reach takes in. Before #677 these were the walk's steps,
 * worked out on the client (src/canvas/outward.ts) and played in order; now
 * they only say which tracks are candidates at a reach, and what the map
 * rings and numbers. They're the steps #640 drew, read from the server's
 * lines:
 *
 *   circle  from a track          from an album   from an artist           from a person
 *   1       the rest of its album its tracks      their own tracks         tracks they're credited on
 *   2       the artist's other records (both)     their bands and guests   the rest of those records,
 *                                                                          by the artists they worked with
 *   3       bands the artist is in, guests, and   the people they worked   those artists' other records
 *           the people credited on circle 1       with, and who the bands
 *           (both)                                and guests link to
 *
 * Reach takes circles 1 (album), 1–2 (artist), 1–3 (their links) or the
 * whole library (everything). */

export type Circle = {
  /** 1 to 3. */
  step: number;
  /** What it is, as up next and the map have said it: "this album". */
  words: string;
  /** The node its numbered badge sits on. */
  anchor: number | null;
  /** The nodes ringed on the map. */
  ringed: number[];
  /** The tracks it adds, each in the first circle that has it. */
  tracks: number[];
};

export type Circles = {
  /** A track started from plays first. */
  lead: number | null;
  circles: Circle[];
  /** The tracks the origin stands for: what its profile is drawn from. */
  own: number[];
};

const unique = (ids: Iterable<number>): number[] => [...new Set(ids)];

/** Ids by how often they come up, most first, then first seen. */
function byCount(ids: Iterable<number>): number[] {
  const counts = new Map<number, number>();
  for (const id of ids) counts.set(id, (counts.get(id) ?? 0) + 1);
  return [...counts].sort((a, b) => b[1] - a[1]).map(([id]) => id);
}

/** An album's artist: whoever performs most of its tracks. */
function albumArtist(lines: Lines, album: number): number | null {
  return byCount(lines.loaded(lines.tracksOn(album)).flatMap((t) => lines.performersOf(t)))[0] ?? null;
}

/** The tracks a node stands for: a track itself, an album's, an artist's
 *  own (or, for someone only credited, the ones they're credited on), and a
 *  person's. */
export function tracksOf(lines: Lines, id: number): number[] {
  switch (lines.typeOf(id)) {
    case "recording":
      return [id];
    case "release":
      return lines.tracksOn(id);
    case "artist": {
      const own = lines.tracksBy(id);
      return own.length > 0 ? own : lines.creditedOn(id);
    }
    case "credit":
      return lines.creditedOn(id);
    default:
      return [];
  }
}

function albumsBy(lines: Lines, artist: number): number[] {
  return unique(lines.loaded(lines.tracksBy(artist)).flatMap((t) => lines.albumsOf(t)));
}

/** The artists an artist links to: the bands they're in, a band's members,
 *  and their guests (featured on their tracks, sharing a track with them, or
 *  having them as a guest), bands first. */
function linkedArtists(lines: Lines, artist: number): { bands: number[]; guests: number[] } {
  const tracks = lines.loaded(lines.tracksBy(artist));
  lines.load(lines.guestOn(artist));
  const bands = unique([...lines.bandsOf(artist), ...lines.membersOf(artist)]);
  const guests = byCount([
    ...tracks.flatMap((t) => lines.guestsOf(t)),
    ...tracks.flatMap((t) => lines.performersOf(t)),
    ...lines.guestOn(artist).flatMap((t) => lines.performersOf(t)),
  ]).filter((id) => id !== artist && !bands.includes(id));
  return { bands: bands.filter((id) => id !== artist), guests };
}

function peopleOn(lines: Lines, tracks: number[]): number[] {
  return byCount(lines.loaded(tracks).flatMap((t) => lines.creditsOf(t)));
}

/** The artists and people a node is one link from: an artist's bands,
 *  guests and the people credited on their tracks; a person's artists; an
 *  album's artist. */
function linkedTo(lines: Lines, id: number): number[] {
  const type = lines.typeOf(id);
  if (type === "artist") {
    const { bands, guests } = linkedArtists(lines, id);
    return unique([...bands, ...guests, ...peopleOn(lines, lines.tracksBy(id))]);
  }
  if (type === "credit") return byCount(lines.loaded(lines.creditedOn(id)).flatMap((t) => lines.performersOf(t)));
  if (type === "release") {
    const artist = albumArtist(lines, id);
    return artist != null ? [artist] : [];
  }
  return [];
}

/** Whether play outward can start from a node of this type. */
export function canStartFrom(type: string | null): boolean {
  return type === "recording" || type === "release" || type === "artist" || type === "credit";
}

/** The three circles around a node, or null for one it can't start from
 *  (a label, a year, or one that isn't there). */
export function circlesFrom(lines: Lines, origin: number): Circles | null {
  const type = lines.typeOf(origin);
  if (!canStartFrom(type)) return null;

  const seen = new Set<number>();
  const visited = new Set<number>([origin]);
  const circles: Circle[] = [];
  const add = (step: number, words: string, anchor: number | null, ringed: number[], candidates: Iterable<number>) => {
    const tracks: number[] = [];
    for (const t of candidates) {
      if (seen.has(t)) continue;
      seen.add(t);
      tracks.push(t);
    }
    circles.push({ step, words, anchor, ringed, tracks });
  };
  const tracksOfAll = (ids: number[]) => lines.loaded(ids).flatMap((id) => tracksOf(lines, id));
  const name = (id: number | null) => (id != null ? lines.titleOf(id) : "");

  let lead: number | null = null;
  let own: number[];

  if (type === "recording" || type === "release") {
    const album = type === "release" ? origin : (lines.albumsOf(origin)[0] ?? null);
    if (type === "recording") {
      lead = origin;
      seen.add(origin);
    }
    const artist = type === "recording" ? (lines.performersOf(origin)[0] ?? null) : albumArtist(lines, origin);
    const albumTracks = album != null ? lines.tracksOn(album) : type === "recording" ? [origin] : [];
    own = type === "recording" ? [origin] : albumTracks;
    if (album != null) visited.add(album);
    add(1, "this album", origin, albumTracks, albumTracks);
    if (artist != null) {
      visited.add(artist);
      add(
        2,
        `more from ${name(artist)}`,
        artist,
        albumsBy(lines, artist).filter((a) => a !== album),
        lines.tracksBy(artist),
      );
    } else {
      add(2, "more from the artist", null, [], []);
    }
    const { bands, guests } = artist != null ? linkedArtists(lines, artist) : { bands: [], guests: [] };
    const people = peopleOn(lines, albumTracks);
    const third = unique([...bands, ...guests, ...people]).filter((id) => !visited.has(id));
    add(3, "the bands and people they link to", third[0] ?? null, third, tracksOfAll(third));
  } else if (type === "artist") {
    own = lines.tracksBy(origin);
    if (own.length === 0) own = lines.creditedOn(origin);
    add(1, "their own tracks", origin, own, own);
    const { bands, guests } = linkedArtists(lines, origin);
    const second = unique([...bands, ...guests]).filter((id) => !visited.has(id));
    for (const id of second) visited.add(id);
    lines.load(second);
    add(2, "their bands and guests", second[0] ?? null, second, tracksOfAll(second));
    const third = unique([...peopleOn(lines, own), ...second.flatMap((id) => linkedTo(lines, id))]).filter(
      (id) => !visited.has(id),
    );
    add(3, "the people they worked with", third[0] ?? null, third, tracksOfAll(third));
  } else {
    const credited = lines.loaded(lines.creditedOn(origin));
    own = credited;
    add(1, "tracks they're credited on", origin, credited, credited);
    const artists = byCount(credited.flatMap((t) => lines.performersOf(t))).filter((id) => id !== origin);
    const records = unique(credited.flatMap((t) => lines.albumsOf(t)));
    const onRecords = lines
      .loaded(lines.loaded(records).flatMap((album) => lines.tracksOn(album)))
      .filter((t) => lines.performersOf(t).some((a) => artists.includes(a)));
    add(2, "the artists they worked with", artists[0] ?? null, records, onRecords);
    lines.load(artists);
    const otherRecords = unique(artists.flatMap((id) => albumsBy(lines, id))).filter(
      (album) => !records.includes(album),
    );
    add(
      3,
      "those artists' other records",
      otherRecords[0] ?? null,
      otherRecords,
      artists.flatMap((id) => lines.tracksBy(id)),
    );
  }
  return { lead, circles, own: unique(own) };
}
