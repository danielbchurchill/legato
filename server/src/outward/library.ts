import type { Database } from "../sqlite.js";
import { libraryRevision } from "../libraryRevision.js";
import { genresOf } from "./score.js";

/* #677: every present track's traits, for "everything", which scores the
 * whole library. At 30,000 albums that's 300,000 tracks: read as rows and
 * objects on every page it took about 200 ms on a fast Mac, several times
 * that on a Raspberry Pi, all of it on the request loop. So it's read once
 * per revision of the library (a recompute bumps it, and a tag edit, a scan
 * or a merge ends in one) into typed arrays, about 16 bytes a track, and a
 * page only scores them.
 *
 * A track is its first present file's genre and tempo, the artist the map
 * files it under and the year it first came out (#672), else its own. A
 * genre is a number here, an index into `genreNames`, since 300,000 tracks
 * share a few hundred. */

export type LibraryTraits = {
  revision: number;
  /** Row by row: the track, its artist (0 for none), its year (0 for
   *  none) and its tempo, rounded (0 for none). */
  ids: Int32Array;
  artists: Int32Array;
  years: Int16Array;
  bpms: Int16Array;
  /** A track's genres are genreIds[genreStart[row]] up to
   *  genreStart[row + 1]. */
  genreStart: Uint32Array;
  genreIds: Int32Array;
  genreNames: string[];
};

const cache = new WeakMap<Database, LibraryTraits>();

export function libraryTraits(db: Database): LibraryTraits {
  const revision = libraryRevision();
  const had = cache.get(db);
  if (had && had.revision === revision) return had;

  // Each present track's first file, by the file's id, as similarity.ts
  // picks one. A file always belongs to a recording node.
  const files = db
    .prepare(
      `SELECT f.recording_node_id, f.genre, f.bpm FROM files f
        WHERE f.missing_since IS NULL ORDER BY f.recording_node_id, f.id`,
    )
    .values() as [number, string | null, number | null][];
  const recordings = new Map<number, [artist: number | null, year: number | null]>();
  for (const [id, artist, year] of db
    .prepare("SELECT r.node_id, r.artist_node_id, r.original_year FROM recordings r")
    .values() as [number, number | null, number | null][]) {
    recordings.set(id, [artist, year]);
  }

  const ids: number[] = [];
  const artists: number[] = [];
  const years: number[] = [];
  const bpms: number[] = [];
  const genreStart: number[] = [0];
  const genreIds: number[] = [];
  const genreNames: string[] = [];
  const genreIndex = new Map<string, number>();
  const parsed = new Map<string, number[]>();
  const noYear: number[] = [];
  let last = -1;
  for (const [id, genre, bpm] of files) {
    if (id === last) continue;
    last = id;
    const [artist, year] = recordings.get(id) ?? [null, null];
    if (year == null) noYear.push(ids.length);
    ids.push(id);
    artists.push(artist ?? 0);
    years.push(year ?? 0);
    bpms.push(bpm != null && bpm > 0 ? Math.min(32767, Math.round(bpm)) : 0);
    const key = genre ?? "";
    let list = parsed.get(key);
    if (!list) {
      list = genresOf(genre).map((name) => {
        let index = genreIndex.get(name);
        if (index == null) {
          genreIndex.set(name, (index = genreNames.length));
          genreNames.push(name);
        }
        return index;
      });
      parsed.set(key, list);
    }
    genreIds.push(...list);
    genreStart.push(genreIds.length);
  }
  // A track no recompute has given a year yet: the year of its own date.
  const rowOf = new Map(noYear.map((row) => [ids[row]!, row]));
  const pending = [...rowOf.keys()];
  for (let i = 0; i < pending.length; i += 400) {
    const chunk = pending.slice(i, i + 400);
    for (const [id, year] of db
      .prepare(
        `SELECT e.from_node, CAST(y.title AS INTEGER) FROM edges e JOIN nodes y ON y.id = e.to_node
          WHERE e.type = 'released_in' AND e.from_node IN (${chunk.map(() => "?").join(",")})`,
      )
      .values(...chunk) as [number, number | null][]) {
      const row = rowOf.get(id)!;
      if (year != null && year > 0 && (years[row] === 0 || year < years[row]!)) years[row] = year;
    }
  }
  const traits: LibraryTraits = {
    revision,
    ids: Int32Array.from(ids),
    artists: Int32Array.from(artists),
    years: Int16Array.from(years),
    bpms: Int16Array.from(bpms),
    genreStart: Uint32Array.from(genreStart),
    genreIds: Int32Array.from(genreIds),
    genreNames,
  };
  cache.set(db, traits);
  return traits;
}
