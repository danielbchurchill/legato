import type { Database } from "../sqlite.js";
import { genreKey, splitGenreTag, type Genre, type MusicBrainzGenres } from "../enrich/genres.js";
import type { LibraryEdges } from "./links.js";

/* #468's "Sounds alike", rebuilt on MusicBrainz's genres and original years
 * (#678): two artists who share the genres few of your other artists have,
 * from about the same years, with nothing between them (cards.ts leaves out
 * a pair tied by a person, a label or a band). Each pair says why.
 *
 * An artist's genres are MusicBrainz's: its own list, and its albums', each
 * album counted by how many of the artist's tracks are on it, the two
 * averaged. Each list counts a genre by its share of the list's votes.
 * MusicBrainz is the one place a genre has one name for everyone; file tags
 * are whatever whoever tagged them wrote. So an artist's file tags count
 * only when MusicBrainz has nothing for it, as a share of its tracks, and
 * every name, MusicBrainz's and the tags', goes through the same fold
 * (enrich/genres.ts's genreKey): "Post-Punk" meets "post-punk", "Alt-Rock"
 * meets "alternative rock".
 *
 * A pair scores by the genres it shares, each by the smaller of its two
 * shares, weighted by how rare it is among your artists: one only these two
 * have counts fully, one a quarter of them have counts for nothing. Rock is
 * everywhere in most libraries, and joined unrelated artists when every
 * shared genre counted the same. Then how close the two
 * artists' years are, as years apart rather than where each sits in the
 * library: a track's year is when it first came out (#672). Mean length
 * and tempo don't count; they said nothing about how a record sounds. */

/** How many neighbours each artist keeps. */
export const NEIGHBOURS = 5;
/** A genre this share of your artists have says nothing about two of
 *  them, and counts for nothing. */
export const COMMON_SHARE = 0.25;
/** The least a pair's shared genres must add up to for it to count as
 *  alike: about a sixth of a genre only the two of them have, or, among a
 *  thousand artists, all of one 120 of them have. */
export const MIN_GENRE_SCORE = 0.15;
/** What years count at most, beside the genres' score: a pair sharing
 *  their genres is ranked by how close their years are as well. */
export const YEAR_WEIGHT = 0.3;
/** Years apart at which two artists' years stop counting. */
export const YEARS_APART = 20;
/** The widest span a row names as years, "1979–84". Wider, within one
 *  decade, it names the decade. */
export const YEARS_NAMED = 6;

export type TrackFeatures = {
  artist: number;
  /** The album it's on, for the album's MusicBrainz genres. */
  album: number | null;
  /** Its file's genre tags, as written. */
  genres: string[];
  /** When it first came out. */
  year: number | null;
};

/** Why two artists sound alike: up to two genres they share, most telling
 *  first, by MusicBrainz's name for each when it has one; and the span of
 *  years both are from, when it's narrow enough to say. */
export type AlikeReason = { genres: string[]; years: [number, number] | null };

export type SimilarArtist = { artist: number; other: number; score: number; shared: AlikeReason };

type Profile = {
  artist: number;
  /** Genre key to share, summing to 1. */
  shares: Map<string, number>;
  /** The middle of its tracks' years, and the span most of them are in. */
  middle: number | null;
  span: [number, number] | null;
};

/** A list's genres as shares of its votes, by key. */
function voteShares(genres: Genre[], names: Names): Map<string, number> {
  const shares = new Map<string, number>();
  const total = genres.reduce((n, g) => n + g.count, 0);
  if (total <= 0) return shares;
  for (const g of genres) {
    const key = genreKey(g.name);
    if (!key) continue;
    names.musicBrainz(key, g.name);
    shares.set(key, (shares.get(key) ?? 0) + g.count / total);
  }
  return shares;
}

/** The lists' shares averaged, each list counting `weight` times. */
function average(lists: { shares: Map<string, number>; weight: number }[]): Map<string, number> {
  const total = lists.reduce((n, l) => n + l.weight, 0);
  const out = new Map<string, number>();
  for (const { shares, weight } of lists) {
    for (const [key, share] of shares) out.set(key, (out.get(key) ?? 0) + (share * weight) / total);
  }
  return out;
}

/** What each genre key is called in a row: MusicBrainz's name when any
 *  list of theirs has it, else the spelling the most tags use, the longer
 *  of two as common ("alternative rock" over "alt-rock"). */
class Names {
  private mb = new Map<string, string>();
  private tags = new Map<string, Map<string, number>>();
  musicBrainz(key: string, name: string): void {
    if (!this.mb.has(key)) this.mb.set(key, name.toLowerCase());
  }
  tag(key: string, name: string): void {
    const spellings = this.tags.get(key) ?? new Map<string, number>();
    const spelling = name.toLowerCase();
    spellings.set(spelling, (spellings.get(spelling) ?? 0) + 1);
    this.tags.set(key, spellings);
  }
  of(key: string): string {
    const mb = this.mb.get(key);
    if (mb) return mb;
    const spellings = [...(this.tags.get(key) ?? [])].sort(
      (a, b) => b[1] - a[1] || b[0].length - a[0].length || a[0].localeCompare(b[0]),
    );
    return spellings[0]?.[0] ?? key;
  }
}

/** The year at quantile `q` of sorted `years`, by nearest rank. */
const quantile = (years: number[], q: number) => years[Math.round(q * (years.length - 1))]!;

function buildProfiles(tracks: TrackFeatures[], mb: MusicBrainzGenres, names: Names): Profile[] {
  type Gathered = { tags: Map<string, number>; tagged: number; albums: Map<number, number>; years: number[] };
  const byArtist = new Map<number, Gathered>();
  for (const t of tracks) {
    let g = byArtist.get(t.artist);
    if (!g) byArtist.set(t.artist, (g = { tags: new Map(), tagged: 0, albums: new Map(), years: [] }));
    const keys = new Set<string>();
    for (const value of t.genres) {
      for (const name of splitGenreTag(value)) {
        const key = genreKey(name);
        if (!key) continue;
        names.tag(key, name);
        keys.add(key);
      }
    }
    if (keys.size > 0) g.tagged++;
    // A track's tags share it: two genres on one track are half each.
    for (const key of keys) g.tags.set(key, (g.tags.get(key) ?? 0) + 1 / keys.size);
    if (t.album != null) g.albums.set(t.album, (g.albums.get(t.album) ?? 0) + 1);
    if (t.year != null) g.years.push(t.year);
  }

  const albumShares = new Map<number, Map<string, number>>();
  const sharesOfAlbum = (album: number, genres: Genre[]) => {
    let shares = albumShares.get(album);
    if (!shares) albumShares.set(album, (shares = voteShares(genres, names)));
    return shares;
  };

  const profiles: Profile[] = [];
  for (const [artist, g] of byArtist) {
    const lists: { shares: Map<string, number>; weight: number }[] = [];
    const own = mb.artists.get(artist);
    if (own) lists.push({ shares: voteShares(own, names), weight: 1 });
    // Its albums', each by how many of its tracks are on it.
    const albums: { shares: Map<string, number>; weight: number }[] = [];
    for (const [album, count] of g.albums) {
      const genres = mb.albums.get(album);
      if (genres) albums.push({ shares: sharesOfAlbum(album, genres), weight: count });
    }
    if (albums.length > 0) lists.push({ shares: average(albums), weight: 1 });
    const fromMusicBrainz = lists.filter((l) => l.shares.size > 0);
    let shares: Map<string, number>;
    if (fromMusicBrainz.length > 0) shares = average(fromMusicBrainz);
    else if (g.tagged > 0) shares = new Map([...g.tags].map(([key, n]) => [key, n / g.tagged]));
    else continue;

    const years = g.years.sort((a, b) => a - b);
    profiles.push({
      artist,
      shares,
      middle: years.length > 0 ? quantile(years, 0.5) : null,
      // The middle 80%, so one late live album doesn't stretch it.
      span: years.length > 0 ? [quantile(years, 0.1), quantile(years, 0.9)] : null,
    });
  }
  return profiles;
}

/** How rare each genre is among the artists: 1 for one only two of them
 *  have, falling with the log of how many do, to 0 at COMMON_SHARE of them. */
export function rarity(holders: number, artists: number): number {
  if (holders <= 2) return 1;
  const common = artists * COMMON_SHARE;
  if (common <= 2) return 0;
  return Math.min(1, Math.max(0, Math.log(common / holders) / Math.log(common / 2)));
}

function rarities(profiles: Profile[]): Map<string, number> {
  const holders = new Map<string, number>();
  for (const p of profiles) for (const key of p.shares.keys()) holders.set(key, (holders.get(key) ?? 0) + 1);
  return new Map([...holders].map(([key, count]) => [key, rarity(count, profiles.length)]));
}

/** The span both artists' years are in, when it can be said: the two
 *  spans together if they cover YEARS_NAMED years or fewer, else their
 *  decade if they're in one. */
export function sharedYears(a: [number, number] | null, b: [number, number] | null): [number, number] | null {
  if (!a || !b) return null;
  const from = Math.min(a[0], b[0]);
  const to = Math.max(a[1], b[1]);
  if (to - from <= YEARS_NAMED) return [from, to];
  const decade = Math.floor(from / 10) * 10;
  return Math.floor(to / 10) * 10 === decade ? [decade, decade + 9] : null;
}

/** Each artist's closest NEIGHBOURS among those it shares a telling genre
 *  with, whose shared genres reach MIN_GENRE_SCORE. A pair close to each
 *  other comes out twice, once each way. `mb` is MusicBrainz's genres
 *  (enrich/genres.ts's readMusicBrainzGenres). */
export function computeSimilarArtists(
  tracks: TrackFeatures[],
  mb: MusicBrainzGenres = { artists: new Map(), albums: new Map() },
): SimilarArtist[] {
  const names = new Names();
  const profiles = buildProfiles(tracks, mb, names);
  const rarity = rarities(profiles);

  // Only a genre at least as rare as the least score a pair needs can be
  // what makes one: a pair whose shared genres are all commoner scores
  // under it, since its shares add up to 1 at most. So only those genres
  // put two artists up against each other.
  const byGenre = new Map<string, number[]>();
  profiles.forEach((p, i) => {
    for (const key of p.shares.keys()) {
      if (rarity.get(key)! < MIN_GENRE_SCORE) continue;
      const list = byGenre.get(key) ?? [];
      list.push(i);
      byGenre.set(key, list);
    }
  });

  const best: { other: number; score: number; genres: number }[][] = profiles.map(() => []);
  const keep = (i: number, other: number, score: number, genres: number) => {
    const list = best[i]!;
    if (list.length === NEIGHBOURS && score <= list[NEIGHBOURS - 1]!.score) return;
    list.push({ other, score, genres });
    list.sort((x, y) => y.score - x.score || profiles[x.other]!.artist - profiles[y.other]!.artist);
    if (list.length > NEIGHBOURS) list.pop();
  };

  const seen = new Uint8Array(profiles.length);
  for (let i = 0; i < profiles.length; i++) {
    const a = profiles[i]!;
    const candidates: number[] = [];
    for (const key of a.shares.keys()) {
      for (const j of byGenre.get(key) ?? []) {
        if (j <= i || seen[j]) continue;
        seen[j] = 1;
        candidates.push(j);
      }
    }
    for (const j of candidates) {
      seen[j] = 0;
      const b = profiles[j]!;
      let genres = 0;
      for (const [key, share] of a.shares) {
        const other = b.shares.get(key);
        if (other != null) genres += rarity.get(key)! * Math.min(share, other);
      }
      if (genres < MIN_GENRE_SCORE) continue;
      const close =
        a.middle != null && b.middle != null ? Math.max(0, 1 - Math.abs(a.middle - b.middle) / YEARS_APART) : 0;
      const score = genres + YEAR_WEIGHT * close;
      keep(i, j, score, genres);
      keep(j, i, score, genres);
    }
  }

  const out: SimilarArtist[] = [];
  best.forEach((list, i) => {
    const a = profiles[i]!;
    for (const { other, score } of list) {
      const b = profiles[other]!;
      out.push({
        artist: a.artist,
        other: b.artist,
        score: Math.round(score * 1e4) / 1e4,
        shared: reason(a, b, rarity, names),
      });
    }
  });
  return out;
}

/** Why a pair matches: the shared genres that tell most, the first and a
 *  second if it tells at least a third as much, and their years. */
function reason(a: Profile, b: Profile, rarity: Map<string, number>, names: Names): AlikeReason {
  const telling = [...a.shares]
    .flatMap(([key, share]) => {
      const other = b.shares.get(key);
      return other == null ? [] : [{ key, weight: rarity.get(key)! * Math.min(share, other) }];
    })
    .sort((x, y) => y.weight - x.weight || x.key.localeCompare(y.key));
  const top = telling[0]?.weight ?? 0;
  const genres = telling
    .filter((g, i) => i === 0 || g.weight >= top / 3)
    .slice(0, 2)
    .map((g) => names.of(g.key));
  return { genres, years: sharedYears(a.span, b.span) };
}

/** The features of every track with a file by one of `yours`, filed under
 *  its first credited artist, as the similarity vectors file it. */
export function readTrackFeatures(db: Database, yours: Set<number>, edges: LibraryEdges): TrackFeatures[] {
  // One file per recording, the lowest id, as similarity.ts picks it.
  const rows = db
    .prepare("SELECT f.recording_node_id, f.genre, MIN(f.id) FROM files f GROUP BY f.recording_node_id")
    .values() as [number, string | null][];
  const tracks: TrackFeatures[] = [];
  // Most of a library's tracks share a handful of genre tags, so each is
  // parsed once.
  const parsed = new Map<string, string[]>();
  const genresOf = (genre: string | null): string[] => {
    if (!genre) return [];
    let genres = parsed.get(genre);
    if (!genres) {
      try {
        const value = JSON.parse(genre) as unknown;
        genres = Array.isArray(value) ? value.map((g) => String(g).trim()).filter(Boolean) : [];
      } catch {
        genres = [];
      }
      parsed.set(genre, genres);
    }
    return genres;
  };
  for (const [rec, genre] of rows) {
    const artist = edges.firstPerformer.get(rec);
    if (artist == null || !yours.has(artist)) continue;
    tracks.push({
      artist,
      album: edges.albumOf.get(rec) ?? null,
      genres: genresOf(genre),
      year: edges.yearOf.get(rec) ?? null,
    });
  }
  return tracks;
}
