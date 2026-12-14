/* #677: how alike a track is to where play outward started, and the order
 * the station plays them in. Pure functions over what outward.ts reads, so
 * the rules can be checked without a library.
 *
 * A candidate is scored on four things, each from 0 to 1:
 *
 *   - closeness on the map: the hops from the origin over the map's lines,
 *     counted from the nearest candidate, so a track's album and its
 *     artist's other records (both two lines away) are the closest there is;
 *   - genre: the origin's genres, compared after folding case, accents,
 *     punctuation and "&" against "and";
 *   - year: how near the year it first came out (#672) is to the origin's;
 *   - BPM: how near its tempo is to the origin's.
 *
 * Genre, year and BPM count only where both sides are tagged: a side
 * without one scores halfway on it, neither a match nor a miss. Closeness is
 * always known: a track the map's lines don't reach from the origin scores
 * nothing on it. */

/** How much each part of a score counts. Closeness leads, since it's what
 *  "outward" means; the rest say what's alike. */
export const WEIGHTS = { closeness: 0.4, genre: 0.25, year: 0.2, bpm: 0.15 } as const;

/** What a part scores when one side isn't tagged with it. */
export const UNKNOWN = 0.5;

/** Years this far apart score nothing on year, and nearer ones in step. */
export const YEAR_SPAN = 10;

/** Tempos this many beats a minute apart score nothing on BPM. */
export const BPM_SPAN = 25;

/** The most a score is nudged at random, so equal scores, and nearly equal
 *  ones, don't play in the same order every time. An album whose tracks
 *  are tagged alike plays shuffled, as it did before. */
export const JITTER = 0.03;

/** Never more than this many tracks in a row by one artist, while there's
 *  anyone else to play. */
export const SAME_ARTIST_RUN = 2;

/** A genre as it's compared: lower case, no accents, "&" as "and", and
 *  nothing but letters and digits, so "Rock & Roll" is "rock and roll" and
 *  "Hip-Hop" is "hip hop". */
export function foldGenre(raw: string): string {
  return raw
    .normalize("NFKD")
    .replace(/\p{M}+/gu, "")
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/[^\p{L}\p{N}]+/gu, "");
}

/** A file's genres (a JSON array, files.genre), folded. A tag that holds
 *  several in one value ("Rock; Pop", "Folk/Rock") counts as each. */
export function genresOf(json: string | null | undefined): string[] {
  if (!json) return [];
  let values: unknown;
  try {
    values = JSON.parse(json);
  } catch {
    return [];
  }
  if (!Array.isArray(values)) return [];
  const out = new Set<string>();
  for (const value of values) {
    if (typeof value !== "string") continue;
    for (const part of value.split(/[;,/|]/)) {
      const folded = foldGenre(part);
      if (folded) out.add(folded);
    }
  }
  return [...out];
}

/** What a track brings to scoring. */
export type TrackTraits = {
  genres: readonly string[];
  year: number | null;
  bpm: number | null;
};

/** What the origin is like: a track's own traits, or everything an album,
 *  an artist or a person stands for. */
export type OriginProfile = {
  /** Each genre's weight, 1 for the origin's commonest. */
  genres: ReadonlyMap<string, number>;
  years: readonly number[];
  bpms: readonly number[];
};

/** The profile of the tracks an origin stands for. */
export function profileOf(tracks: Iterable<TrackTraits>): OriginProfile {
  const counts = new Map<string, number>();
  const years = new Set<number>();
  const bpms = new Set<number>();
  for (const track of tracks) {
    for (const genre of track.genres) counts.set(genre, (counts.get(genre) ?? 0) + 1);
    if (track.year != null) years.add(track.year);
    if (track.bpm != null && track.bpm > 0) bpms.add(Math.round(track.bpm));
  }
  const most = Math.max(0, ...counts.values());
  const genres = new Map<string, number>();
  for (const [genre, count] of counts) genres.set(genre, count / most);
  return { genres, years: [...years], bpms: [...bpms] };
}

/** Closeness from hops: 1 for the nearest candidates, falling as the hops
 *  grow (2/3 one line further, 1/2 two further), 0 where the lines don't
 *  reach. */
export function closenessOf(hops: number | null, nearest: number): number {
  if (hops == null) return 0;
  return 2 / (2 + Math.max(0, hops - nearest));
}

/** The weight of a track's best genre in the origin's profile. */
export function genreScore(profile: OriginProfile, genres: readonly string[]): number {
  if (profile.genres.size === 0 || genres.length === 0) return UNKNOWN;
  let best = 0;
  for (const genre of genres) best = Math.max(best, profile.genres.get(genre) ?? 0);
  return best;
}

/** How near the nearest of the origin's values is, over a span. */
function nearness(values: readonly number[], value: number | null, span: number): number {
  if (values.length === 0 || value == null) return UNKNOWN;
  let gap = Infinity;
  for (const v of values) gap = Math.min(gap, Math.abs(v - value));
  return Math.max(0, 1 - gap / span);
}

export function yearScore(profile: OriginProfile, year: number | null): number {
  return nearness(profile.years, year, YEAR_SPAN);
}

export function bpmScore(profile: OriginProfile, bpm: number | null): number {
  return nearness(profile.bpms, bpm != null && bpm > 0 ? bpm : null, BPM_SPAN);
}

export type ScoreParts = { closeness: number; genre: number; year: number; bpm: number };

export function scoreParts(
  profile: OriginProfile,
  traits: TrackTraits,
  hops: number | null,
  nearest: number,
): ScoreParts {
  return {
    closeness: closenessOf(hops, nearest),
    genre: genreScore(profile, traits.genres),
    year: yearScore(profile, traits.year),
    bpm: bpmScore(profile, traits.bpm),
  };
}

export function total(parts: ScoreParts): number {
  return (
    WEIGHTS.closeness * parts.closeness +
    WEIGHTS.genre * parts.genre +
    WEIGHTS.year * parts.year +
    WEIGHTS.bpm * parts.bpm
  );
}

/** A seeded random number generator (mulberry32), so one station's pages
 *  agree on its nudges. */
export function seeded(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** A candidate, scored. */
export type Scored = { id: number; artist: number | null; score: number };

/** Who played last, and how many in a row. */
export type Run = { artist: number | null; count: number };

export function runAfter(run: Run, artist: number | null): Run {
  if (artist != null && artist === run.artist) return { artist, count: run.count + 1 };
  return { artist, count: 1 };
}

/** The order to play scored candidates in: best first, except that a third
 *  in a row by one artist waits while anyone else is left, and the best of
 *  someone else's plays in its place. With nobody else left, the rest play
 *  in order. Stops after `limit`. `run` is who played just before. */
export function inPlayingOrder(
  candidates: readonly Scored[],
  limit: number,
  run: Run = { artist: null, count: 0 },
): {
  order: Scored[];
  run: Run;
} {
  const sorted = [...candidates].sort((a, b) => b.score - a.score || a.id - b.id);
  const taken = new Uint8Array(sorted.length);
  const order: Scored[] = [];
  let start = 0;
  // An artist found to be the only one left: nothing after `start` is
  // anyone else's, and taking tracks never changes that, so it isn't
  // looked for again.
  let alone: number | null = null;
  while (order.length < limit) {
    while (start < sorted.length && taken[start]) start++;
    if (start >= sorted.length) break;
    let pick = start;
    const first = sorted[start]!;
    if (run.count >= SAME_ARTIST_RUN && first.artist != null && first.artist === run.artist && alone !== first.artist) {
      let j = start + 1;
      while (j < sorted.length && (taken[j] || sorted[j]!.artist === run.artist)) j++;
      if (j < sorted.length) pick = j;
      else alone = first.artist;
    }
    taken[pick] = 1;
    const chosen = sorted[pick]!;
    order.push(chosen);
    run = runAfter(run, chosen.artist);
  }
  return { order, run };
}
