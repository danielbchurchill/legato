import type { Database } from "../sqlite.js";
import { singlePlay } from "../playCounts.js";
import { canStartFrom, circlesFrom, type Circle } from "./circles.js";
import { hopsFrom, Lines } from "./lines.js";
import { libraryTraits } from "./library.js";
import {
  bpmScore,
  closenessOf,
  genresOf,
  inPlayingOrder,
  profileOf,
  runAfter,
  scoreParts,
  seeded,
  total,
  yearScore,
  JITTER,
  UNKNOWN,
  SAME_ARTIST_RUN,
  type Run,
  type Scored,
  type TrackTraits,
} from "./score.js";

/* #677: play outward, scored. Before it, the client walked its own copy of
 * the graph a step at a time and shuffled each step, so a station from an
 * artist with 150 tracks played all 150 before anything else, a library
 * without credits ran out after the artist, and nothing asked whether the
 * music was alike. Now the server picks: every track the reach allows is a
 * candidate (circles.ts), scored on its closeness on the map, its genre, the
 * year it first came out and its tempo (score.ts), and they play best
 * first, never three in a row by one artist while anyone else is left.
 * Anything played in the last hour goes to the back, as it did.
 *
 * It answers a page at a time. The client asks for the next once it has
 * queued the last, naming everything it already has, so a play since the
 * first page doesn't move what follows. */

export const OUTWARD_REACHES = ["album", "artist", "links", "everything"] as const;
export type OutwardReach = (typeof OUTWARD_REACHES)[number];

/** The circles each reach takes in. */
export const REACH_CIRCLES: Record<OutwardReach, number> = { album: 1, artist: 2, links: 3, everything: Infinity };

/** A page's tracks, unless asked otherwise, and the most one may ask for. */
export const DEFAULT_PAGE = 200;
export const MAX_PAGE = 1000;

/** Played this recently, a track waits at the back. */
export const RECENT_MS = 60 * 60 * 1000;

/** The circle of a track past the three: further out, as "everything"
 *  plays it. */
export const FURTHER = 4;

export type OutwardOptions = {
  reach: OutwardReach;
  /** Fixes the nudges that break ties, so a station's pages agree. */
  seed?: number;
  limit?: number;
  /** Tracks the station already has, in the order it has them: they're
   *  left out, and the last of them say who played last. */
  exclude?: readonly number[];
  now?: number;
};

export type OutwardTrack = {
  id: number;
  title: string;
  /** The circle it's in: 1 to 3, or 4 for further out. */
  circle: number;
  score: number;
};

export type OutwardAnswer = {
  origin: number;
  name: string;
  type: string;
  reach: OutwardReach;
  /** A track started from: it plays first. */
  lead: number | null;
  /** The three circles, for the map's rings and badges. */
  circles: Omit<Circle, "tracks">[];
  /** The next tracks, in the order they play. */
  tracks: OutwardTrack[];
  /** Whether there's more after them. */
  more: boolean;
};

type Traits = TrackTraits & { title: string; artist: number | null };

const CHUNK = 400;

type TraitRow = {
  id: number;
  title: string;
  artist: number | null;
  year: number | null;
  genre: string | null;
  bpm: number | null;
};

/* One row per present track: its first present file's genre and tempo
 * (MIN(f.id) is the only aggregate, so SQLite takes the bare columns from
 * that row, as similarity.ts does), the artist the map files it under and
 * the year it first came out (#672). A track whose files are all missing
 * isn't one. */
const TRAITS_SQL = (where: string) => `
  SELECT pf.rid AS id, n.title, r.artist_node_id AS artist, r.original_year AS year, pf.genre, pf.bpm
    FROM (SELECT f.recording_node_id AS rid, f.genre, f.bpm, MIN(f.id)
            FROM files f WHERE f.missing_since IS NULL ${where}
           GROUP BY f.recording_node_id) pf
    JOIN nodes n ON n.id = pf.rid AND n.type = 'recording'
    LEFT JOIN recordings r ON r.node_id = pf.rid`;

/** Each present track's title, artist and traits, of the ones given. */
function readTraits(db: Database, lines: Lines, ids: readonly number[]): Map<number, Traits> {
  const out = new Map<number, Traits>();
  const list = [...new Set(ids)];
  const parsed = new Map<string, string[]>();
  for (let i = 0; i < list.length; i += CHUNK) {
    const chunk = list.slice(i, i + CHUNK);
    for (const row of db
      .prepare(TRAITS_SQL(`AND f.recording_node_id IN (${chunk.map(() => "?").join(",")})`))
      .all(...chunk) as TraitRow[]) {
      const key = row.genre ?? "";
      let genres = parsed.get(key);
      if (!genres) parsed.set(key, (genres = genresOf(row.genre)));
      out.set(row.id, { title: row.title, artist: row.artist, year: row.year, genres, bpm: row.bpm });
    }
  }
  // A track no recompute has reached yet: its first artist, and the year
  // of its own date.
  const noYear: number[] = [];
  for (const [id, traits] of out) {
    if (traits.artist == null) traits.artist = lines.performersOf(id)[0] ?? null;
    if (traits.year == null) noYear.push(id);
  }
  for (let i = 0; i < noYear.length; i += CHUNK) {
    const chunk = noYear.slice(i, i + CHUNK);
    for (const row of db
      .prepare(
        `SELECT e.from_node AS id, CAST(y.title AS INTEGER) AS year FROM edges e JOIN nodes y ON y.id = e.to_node
          WHERE e.type = 'released_in' AND e.from_node IN (${chunk.map(() => "?").join(",")})`,
      )
      .all(...chunk) as { id: number; year: number | null }[]) {
      const traits = out.get(row.id)!;
      if (row.year != null && row.year > 0 && (traits.year == null || row.year < traits.year)) traits.year = row.year;
    }
  }
  return out;
}

/** The tracks Legato played in the last hour. */
function playedRecently(db: Database, now: number): Set<number> {
  const since = new Date(now - RECENT_MS).toISOString();
  return new Set(
    (
      db
        .prepare(`SELECT DISTINCT p.recording_node_id FROM plays p WHERE ${singlePlay("p")} AND p.started_at >= ?`)
        .values(since) as [number][]
    ).map((r) => r[0]),
  );
}

/** A track's nudge: the same for one seed, whatever else is asked. */
function nudge(seed: number, id: number): number {
  return seeded((seed ^ Math.imul(id, 0x9e3779b1)) >>> 0)() * JITTER;
}

/** "everything" scores the whole library but sorts only this many of the
 *  best, at least, so a page doesn't sort 300,000 tracks to play 200. The
 *  playing order reaches past the best only for the artist limit, which
 *  needs someone else's track among them, and one artist would need more
 *  than this many of the best for that to run out. */
export const POOL = 3000;

/** See fromLibrary in playOutward. */
const LARGE_REACH = 5000;

/** The best `k` of some scored entries, and any that tie the last. */
function best<T extends { score: number }>(entries: T[], k: number): T[] {
  if (entries.length <= k) return entries;
  const scores = Float64Array.from(entries, (e) => e.score).sort();
  const threshold = scores[scores.length - k]!;
  return entries.filter((e) => e.score >= threshold);
}

/** The next tracks play outward plays from a node, or null for a node it
 *  can't start from. */
export function playOutward(db: Database, origin: number, options: OutwardOptions): OutwardAnswer | null {
  const { reach, seed = 0, now = Date.now() } = options;
  const limit = Math.max(1, Math.min(Math.floor(options.limit ?? DEFAULT_PAGE), MAX_PAGE));
  const exclude = options.exclude ?? [];
  const lines = new Lines(db);
  const type = lines.typeOf(origin);
  if (!canStartFrom(type)) return null;
  const found = circlesFrom(lines, origin);
  if (!found) return null;
  const { lead, circles, own } = found;

  // Which circle each track is in, and the candidates the reach allows.
  const circleOf = new Map<number, number>();
  if (lead != null) circleOf.set(lead, 1);
  for (const circle of circles) for (const t of circle.tracks) if (!circleOf.has(t)) circleOf.set(t, circle.step);
  const last = REACH_CIRCLES[reach];
  const everything = last === Infinity;
  const inReach = everything
    ? [...circleOf.keys()]
    : [...circleOf].filter(([, step]) => step <= last).map(([id]) => id);
  const before = exclude.slice(-SAME_ARTIST_RUN);
  // A reach with more candidates than this scores them from the library's
  // traits in memory, as "everything" does, rather than reading them.
  const fromLibrary = everything || inReach.length > LARGE_REACH;
  const traits = readTraits(db, lines, fromLibrary ? [...own, ...before] : [...inReach, ...own, ...before]);

  // What the origin is like, from the tracks it stands for; and how far
  // each candidate is from it on the map. "everything" walks a couple of
  // lines past the three circles, for what's further out but still linked.
  const profile = profileOf(own.flatMap((id) => (traits.has(id) ? [traits.get(id)!] : [])));
  const wanted = new Set(inReach);
  const hops = hopsFrom(lines, origin, everything ? { wanted, extra: 2, budget: 40_000 } : { wanted });
  let nearest = Infinity;
  for (const id of wanted) {
    const h = hops.get(id);
    if (id !== lead && h != null && h > 0 && h < nearest) nearest = h;
  }
  if (nearest === Infinity) nearest = 1;

  const excluded = new Set(exclude);
  const recent = playedRecently(db, now);
  let fresh: Scored[] = [];
  let stale: Scored[] = [];
  const titles = new Map<number, string>();
  if (fromLibrary) {
    const allowed = everything ? null : new Set(inReach);
    const library = libraryTraits(db);
    const genreWeight = library.genreNames.map((name) => profile.genres.get(name) ?? 0);
    const noGenres = profile.genres.size === 0;
    for (let row = 0; row < library.ids.length; row++) {
      const id = library.ids[row]!;
      if (id === lead || excluded.has(id) || (allowed && !allowed.has(id))) continue;
      let genre = UNKNOWN;
      const from = library.genreStart[row]!;
      const to = library.genreStart[row + 1]!;
      if (!noGenres && to > from) {
        genre = 0;
        for (let g = from; g < to; g++) genre = Math.max(genre, genreWeight[library.genreIds[g]!]!);
      }
      const parts = {
        closeness: closenessOf(hops.get(id) ?? null, nearest),
        genre,
        year: yearScore(profile, library.years[row] || null),
        bpm: bpmScore(profile, library.bpms[row] || null),
      };
      (recent.has(id) ? stale : fresh).push({
        id,
        artist: library.artists[row] || null,
        score: total(parts) + nudge(seed, id),
      });
    }
  } else {
    for (const id of inReach) {
      if (id === lead || excluded.has(id)) continue;
      const t = traits.get(id);
      if (!t) continue;
      titles.set(id, t.title);
      const score = total(scoreParts(profile, t, hops.get(id) ?? null, nearest)) + nudge(seed, id);
      (recent.has(id) ? stale : fresh).push({ id, artist: t.artist, score });
    }
  }
  const remaining = fresh.length + stale.length;
  fresh = best(fresh, Math.max(POOL, limit * 3));
  stale = best(stale, Math.max(POOL, limit * 3));

  // Who played last: the end of what the station already has, then the
  // track it started from.
  let run: Run = { artist: null, count: 0 };
  for (const id of before) run = runAfter(run, traits.get(id)?.artist ?? lines.performersOf(id)[0] ?? null);
  const order: Scored[] = [];
  const leads = lead != null && !excluded.has(lead) && traits.has(lead);
  if (leads) {
    const t = traits.get(lead)!;
    titles.set(lead, t.title);
    order.push({ id: lead, artist: t.artist, score: 1 });
    run = runAfter(run, t.artist);
  }
  const first = inPlayingOrder(fresh, limit - order.length, run);
  order.push(...first.order);
  const second = inPlayingOrder(stale, limit - order.length, first.run);
  order.push(...second.order);

  const untitled = order.map((s) => s.id).filter((id) => !titles.has(id));
  for (let i = 0; i < untitled.length; i += CHUNK) {
    const chunk = untitled.slice(i, i + CHUNK);
    for (const [id, title] of db
      .prepare(`SELECT id, title FROM nodes WHERE id IN (${chunk.map(() => "?").join(",")})`)
      .values(...chunk) as [number, string][]) {
      titles.set(id, title);
    }
  }

  return {
    origin,
    name: lines.titleOf(origin),
    type: type!,
    reach,
    lead,
    circles: circles.map(({ step, words, anchor, ringed }) => ({ step, words, anchor, ringed })),
    tracks: order.map((s) => ({
      id: s.id,
      title: titles.get(s.id) ?? "",
      circle: circleOf.get(s.id) ?? FURTHER,
      score: Math.round(s.score * 1000) / 1000,
    })),
    more: remaining + (leads ? 1 : 0) > order.length,
  };
}
