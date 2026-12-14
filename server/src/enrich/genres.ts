import type { Database } from "../sqlite.js";
// A namespace import, not a named one: specs replace mbClient with
// mock.module and list only the functions they need, and a named import of
// one a spec didn't list fails every spec that loads this file.
import * as mbClient from "./mbClient.js";
import type { MbGenre, MbReleaseDetail } from "./mbClient.js";

/* #678: MusicBrainz's genres for the artists and albums the library holds,
 * which Insights' Sounds alike pairs artists by (insights/similar.ts).
 *
 * They arrive with lookups enrichment already makes. An artist's or an
 * album's description lookup (worker.ts), an artist's member lookup, and an
 * album's release lookup all ask for genres in the same request, and an
 * album's release lookup brings its credited artists' too. A library looked
 * up before genres were kept gets one 'genre_lookup' per artist and album
 * whose id is known (migration 0069, and enrich/queue.ts after each
 * recompute), one request each through the same queue and rate limit.
 *
 * They're kept by MusicBrainz id (musicbrainz_genres), and a node finds its
 * own through field_provenance: an artist's 'artist_mbid', an album's
 * 'release_group_mbid'. */

export type Genre = MbGenre;

/* ---- The fold ---- */

// Short forms people tag with, for the word MusicBrainz spells out. Both
// sides go through the fold, so "Alt-Rock" meets "alternative rock" and
// "alt-country" meets "Alt Country".
const ALIASES: Record<string, string> = {
  alt: "alternative",
  prog: "progressive",
  rnb: "randb",
};

/** A genre name folded to the key two spellings of one genre share: case,
 *  accents, punctuation and spacing gone, "&", "+" and a lone "n" read as
 *  "and". "Post-Punk", "post punk" and "postpunk" are one key; so are
 *  "Rock & Roll", "rock'n'roll" and "rock and roll", and "R&B" and "RnB". */
export function genreKey(name: string): string {
  return name
    .normalize("NFKD")
    .replace(/\p{M}+/gu, "")
    .toLowerCase()
    .replace(/[&+]/g, " and ")
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean)
    .map((word) => (word === "n" ? "and" : (ALIASES[word] ?? word)))
    .join("");
}

/** The genres one tag value holds. A file can carry several in one field,
 *  "Rock; Pop" or "Rock, Pop" or "Rock | Pop", and a slash between spaces;
 *  "Singer/Songwriter" is one. */
export function splitGenreTag(value: string): string[] {
  return value
    .split(/\s*[;,|]\s*|\s+\/\s+/)
    .map((part) => part.replace(/^(?:&|and)\s+/i, "").trim())
    .filter(Boolean);
}

/* ---- Keeping them ---- */

// The databases a lookup has changed the genres of since this was last
// asked: worker.ts runs one recompute when a drain that changed some ends,
// since Sounds alike is worked out by recompute and enrichment doesn't
// start one.
const landed = new WeakSet<Database>();

/** Whether `db`'s genres changed since the last call, and forgets it. */
export function takeGenresLanded(db: Database): boolean {
  return landed.delete(db);
}

const encode = (genres: Genre[]) => JSON.stringify(genres.map((g) => [g.name, g.count]));

/** Keeps MusicBrainz's genres for one artist or release group, replacing
 *  what was kept for it. An empty list is kept too: it's an answer. */
export function storeGenres(db: Database, mbid: string, genres: Genre[]): void {
  const json = encode(genres);
  const had = db.prepare("SELECT genres FROM musicbrainz_genres WHERE mbid = ?").get(mbid) as
    { genres: string } | undefined;
  if (had?.genres === json) return;
  db.prepare(
    `INSERT INTO musicbrainz_genres (mbid, genres) VALUES (?, ?)
     ON CONFLICT (mbid) DO UPDATE SET genres = excluded.genres, fetched_at = datetime('now')`,
  ).run(mbid, json);
  landed.add(db);
}

/** The genres a release lookup carried: its release group's, and each
 *  credited artist's. */
export function storeReleaseGenres(db: Database, detail: MbReleaseDetail): void {
  if (detail.releaseGroupMbid && detail.genres) storeGenres(db, detail.releaseGroupMbid, detail.genres);
  for (const { mbid, genres } of detail.artistGenres ?? []) storeGenres(db, mbid, genres);
}

function parseStored(json: string): Genre[] {
  try {
    const rows = JSON.parse(json) as unknown;
    if (!Array.isArray(rows)) return [];
    return rows.flatMap((row) =>
      Array.isArray(row) && typeof row[0] === "string" && typeof row[1] === "number"
        ? [{ name: row[0], count: row[1] }]
        : [],
    );
  } catch {
    return [];
  }
}

export type MusicBrainzGenres = {
  /** Each artist node's genres, by the artist id its lookups found. */
  artists: Map<number, Genre[]>;
  /** Each album node's, by its release group. */
  albums: Map<number, Genre[]>;
};

/** Every artist's and album's genres, for recompute's Insights phase. A
 *  node's newest id is the one it goes by, as worker.ts reads it, and a node
 *  whose id has none kept has no entry. */
export function readMusicBrainzGenres(db: Database): MusicBrainzGenres {
  const byMbid = new Map<string, Genre[]>();
  for (const [mbid, json] of db.prepare("SELECT mbid, genres FROM musicbrainz_genres").values() as [string, string][]) {
    byMbid.set(mbid, parseStored(json));
  }
  const artists = new Map<number, Genre[] | null>();
  const albums = new Map<number, Genre[] | null>();
  if (byMbid.size > 0) {
    for (const [node, field, mbid] of db
      .prepare(
        `SELECT node_id, field, value FROM field_provenance
          WHERE field IN ('artist_mbid', 'release_group_mbid') AND value IS NOT NULL ORDER BY id`,
      )
      .values() as [number, string, string][]) {
      (field === "artist_mbid" ? artists : albums).set(node, byMbid.get(mbid) ?? null);
    }
  }
  const kept = (map: Map<number, Genre[] | null>) =>
    new Map([...map].filter((entry): entry is [number, Genre[]] => entry[1] != null && entry[1].length > 0));
  return { artists: kept(artists), albums: kept(albums) };
}

/* ---- The lookup for a library looked up before genres were kept ---- */

function newestId(db: Database, nodeId: number, field: string): string | null {
  const row = db
    .prepare("SELECT value FROM field_provenance WHERE node_id = ? AND field = ? ORDER BY id DESC LIMIT 1")
    .get(nodeId, field) as { value: string | null } | undefined;
  return row?.value ?? null;
}

/** job.node_id is an artist or an album. One request, for the genres of the
 *  id an earlier lookup found, unless another lookup has kept them since it
 *  was queued. Every outcome is done; a network error throws, and the
 *  worker's backoff retries it. */
export async function processGenreLookup(db: Database, job: { id: number; node_id: number }): Promise<void> {
  const node = db.prepare("SELECT type FROM nodes WHERE id = ?").get(job.node_id) as { type: string } | undefined;
  const entity = node?.type === "artist" ? "artist" : node?.type === "release" ? "release-group" : null;
  const mbid = entity ? newestId(db, job.node_id, entity === "artist" ? "artist_mbid" : "release_group_mbid") : null;
  if (entity && mbid && !db.prepare("SELECT 1 FROM musicbrainz_genres WHERE mbid = ?").get(mbid)) {
    const genres = await mbClient.fetchGenres(entity, mbid);
    if (genres) storeGenres(db, mbid, genres);
  }
  db.prepare("UPDATE enrich_jobs SET status = 'done', updated_at = datetime('now') WHERE id = ?").run(job.id);
}
