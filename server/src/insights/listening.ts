import type { Database } from "../sqlite.js";
import { libraryRevision } from "../libraryRevision.js";
import type { Ref } from "./model.js";
import { playedAt, playTotal } from "../playCounts.js";
import { earliest, firstReleaseYearSql } from "../entities/originalYears.js";

/* #468: the cards read from plays and the albums table.
 *
 * Plays holds one row per listen, with when it began (started_at, an ISO
 * time the client sends), so "haven't played for months" can be answered.
 * Every listening card comes from one pass over it: the plays grouped by
 * recording first, then only the played recordings' artist and album edges,
 * found by index. Going from each play to its edges instead, as GET /stats
 * does for its one top artist, took about 100 ms a card at 20,000 plays.
 *
 * #672: Most played and On repeat moved to History (plays/history.ts's
 * topPlays), which refetches as plays land. Rediscover and Waiting for you
 * stay here.
 *
 * Plays imported from Apple Music (#133) are one total per track, with
 * Music's last play date when it has one (playCounts.ts). They count in
 * full towards rediscover's "played a lot", and their date is when the
 * track was last played. An artist whose plays have no date at all is never
 * "gone quiet", since nobody knows when it was last played.
 *
 * The answer is kept until a play lands or the library changes, and for ten
 * minutes at most, since "three months ago" moves on by itself. */

const ROWS = 5;
const KEEP_MS = 10 * 60_000;

/** How long since an artist was last played before it counts as gone
 *  quiet, and how many plays count as having played it a lot. */
export const REDISCOVER_AFTER_DAYS = 90;
export const REDISCOVER_MIN_PLAYS = 5;

export type RediscoverRow = { artist: Ref; plays: number; lastPlayed: string; focus: number[] };
export type WaitingRow = { album: Ref; by: Ref | null; year: number | null; addedAt: string; focus: number[] };

export type Listening = {
  rediscover: RediscoverRow[];
  waiting: { albums: WaitingRow[]; total: number };
};

const cache = new WeakMap<Database, { key: string; at: number; value: Listening }>();

/** The later of two last-played days, either of which may be unknown. */
function later(a: number | null, b: number | null): number | null {
  return a == null ? b : b == null ? a : Math.max(a, b);
}

/** A Julian day as an ISO time. */
function fromJulian(day: number): string {
  return new Date(Math.round((day - 2440587.5) * 86_400_000)).toISOString().replace(/\.\d{3}Z$/, "Z");
}

export function listening(db: Database): Listening {
  // The total too: an import that only took totals away adds no row.
  const plays = db
    .prepare(`SELECT COALESCE(MAX(id), 0) AS id, COALESCE(${playTotal()}, 0) AS total FROM plays`)
    .get() as {
    id: number;
    total: number;
  };
  const newestEdge = (db.prepare("SELECT COALESCE(MAX(id), 0) AS id FROM edges").get() as { id: number }).id;
  const key = `${libraryRevision()}:${newestEdge}:${plays.id}:${plays.total}`;
  const cached = cache.get(db);
  if (cached && cached.key === key && Date.now() - cached.at < KEEP_MS) return cached.value;
  const value = readListening(db);
  cache.set(db, { key, at: Date.now(), value });
  return value;
}

function readListening(db: Database): Listening {
  const now = (db.prepare("SELECT julianday('now') AS day").get() as { day: number }).day;
  const recordings = db
    .prepare(`SELECT recording_node_id, ${playTotal()}, MAX(julianday(${playedAt()})) FROM plays GROUP BY recording_node_id`)
    .values() as [number, number, number | null][];
  const byRecording = new Map(recordings.map(([rec, plays, last]) => [rec, { plays, last }]));

  const artistPlays = new Map<number, { plays: number; last: number | null }>();
  const playedAlbums = new Set<number>();
  for (const [rec, to, type] of db
    .prepare(
      `SELECT from_node, to_node, type FROM edges
        WHERE from_node IN (SELECT DISTINCT recording_node_id FROM plays) AND type IN ('performed_by', 'appears_on')
        ORDER BY id`,
    )
    .values() as [number, number, string][]) {
    const played = byRecording.get(rec);
    if (!played) continue;
    if (type === "appears_on") {
      playedAlbums.add(to);
      continue;
    }
    const had = artistPlays.get(to);
    if (had) {
      had.plays += played.plays;
      had.last = later(had.last, played.last);
    } else artistPlays.set(to, { plays: played.plays, last: played.last });
  }

  // Only artists: some performed_by edges point at a credit, which isn't one.
  const artists = db.prepare("SELECT id, title FROM nodes WHERE id = ? AND type = 'artist'");
  const rediscover: RediscoverRow[] = [];
  for (const [id, a] of [...artistPlays].sort((x, y) => y[1].plays - x[1].plays || x[0] - y[0])) {
    if (rediscover.length === ROWS) break;
    if (a.last == null || a.plays < REDISCOVER_MIN_PLAYS || now - a.last < REDISCOVER_AFTER_DAYS) continue;
    const artist = artists.get(id) as { id: number; title: string } | undefined;
    if (!artist) continue;
    rediscover.push({ artist: { ...artist, type: "artist" }, plays: a.plays, lastPlayed: fromJulian(a.last), focus: [id] });
  }

  return { rediscover, waiting: waiting(db, playedAlbums) };
}

const WAITING_ROWS = 8;
const WAITING_PAGE = 64;

/** Albums with no track ever played, newest added first, and how many. */
function waiting(db: Database, played: Set<number>): { albums: WaitingRow[]; total: number } {
  const page = db.prepare(
    `SELECT n.id, n.title, n.created_at, al.year_min, a.id, a.title
       FROM albums al
       JOIN nodes n ON n.id = al.node_id AND n.type = 'release'
       LEFT JOIN nodes a ON a.id = al.primary_artist_node_id
      ORDER BY n.created_at DESC, n.id DESC
      LIMIT ? OFFSET ?`,
  );
  const albums: WaitingRow[] = [];
  // A page at a time, so a library whose newest albums have all been played
  // reads on only as far as it has to.
  for (let offset = 0; albums.length < WAITING_ROWS; offset += WAITING_PAGE) {
    const rows = page.values(WAITING_PAGE, offset) as [
      number,
      string,
      string,
      number | null,
      number | null,
      string | null,
    ][];
    for (const [id, title, addedAt, year, byId, byTitle] of rows) {
      if (played.has(id) || albums.length === WAITING_ROWS) continue;
      albums.push({
        album: { id, title, type: "release" },
        by: byId != null && byTitle != null ? { id: byId, title: byTitle, type: "artist" } : null,
        year,
        addedAt,
        focus: [id],
      });
    }
    if (rows.length < WAITING_PAGE) break;
  }
  const all = db
    .prepare("SELECT al.node_id FROM albums al JOIN nodes n ON n.id = al.node_id AND n.type = 'release'")
    .values() as [number][];
  return { albums, total: all.filter(([id]) => !played.has(id)).length };
}

export type Decade = { decade: number; albums: number };

/** #672: every album's earliest and latest year its tracks first came out,
 *  and whose it is. Recompute keeps them (entities/originalYears.ts); the
 *  album's MusicBrainz first release is folded in again here, since one
 *  that lands after the recompute would otherwise wait for the next scan.
 *  An album recompute hasn't reached since migration 0068 has its own
 *  years meanwhile. */
function albumOriginalYears(db: Database): { artist: number | null; first: number | null; last: number | null }[] {
  const rows = db
    .prepare(
      `SELECT al.primary_artist_node_id AS artist,
              COALESCE(al.original_year_min, al.year_min) AS first,
              COALESCE(al.original_year_max, al.original_year_min, al.year_max, al.year_min) AS last,
              ${firstReleaseYearSql("al.node_id")} AS firstRelease
         FROM albums al JOIN nodes n ON n.id = al.node_id AND n.type = 'release'`,
    )
    .all() as { artist: number | null; first: number | null; last: number | null; firstRelease: number | null }[];
  const year = (y: number | null) => (y != null && y >= 1000 && y <= 9999 ? y : null);
  // Folding a later date in is a min, so it applies to both ends: the
  // latest track can't have come out after the album first did.
  return rows.map((r) => ({
    artist: r.artist,
    first: earliest(year(r.first), year(r.firstRelease)),
    last: earliest(year(r.last), year(r.firstRelease)),
  }));
}

/** Your albums by the decade their earliest track first came out, and how
 *  many have no year at all. */
export function decades(db: Database): { decades: Decade[]; undated: number } {
  const counts = new Map<number, number>();
  let undated = 0;
  for (const { first } of albumOriginalYears(db)) {
    if (first == null) undated++;
    else counts.set(Math.floor(first / 10) * 10, (counts.get(Math.floor(first / 10) * 10) ?? 0) + 1);
  }
  return {
    decades: [...counts].sort((a, b) => a[0] - b[0]).map(([decade, albums]) => ({ decade, albums })),
    undated,
  };
}

export type CareerRow = { artist: Ref; first: number; last: number; albums: number; focus: number[] };

/** The artists whose albums span the most years, ten or more, by when
 *  their music first came out, so a reissue doesn't stretch a career. */
export function careers(db: Database): CareerRow[] {
  const spans = new Map<number, { first: number; last: number; albums: number }>();
  for (const { artist, first, last } of albumOriginalYears(db)) {
    if (artist == null || first == null) continue;
    const span = spans.get(artist);
    const end = last ?? first;
    if (!span) spans.set(artist, { first, last: end, albums: 1 });
    else {
      span.first = Math.min(span.first, first);
      span.last = Math.max(span.last, end);
      span.albums++;
    }
  }
  // The longest first, and names for only as many as could be shown: an
  // album's artist is always an artist node, but one merged away since the
  // recompute has none.
  const long = [...spans]
    .filter(([, s]) => s.albums >= 2 && s.last - s.first >= 10)
    .sort(([a, x], [b, y]) => y.last - y.first - (x.last - x.first) || y.albums - x.albums || a - b)
    .slice(0, ROWS * 4);
  if (long.length === 0) return [];
  const names = new Map(
    (
      db
        .prepare(`SELECT id, title FROM nodes WHERE type = 'artist' AND id IN (${long.map(() => "?").join(",")})`)
        .all(...long.map(([id]) => id)) as { id: number; title: string }[]
    ).map((r) => [r.id, r.title]),
  );
  return long
    .filter(([id]) => names.has(id))
    .slice(0, ROWS)
    .map(([id, s]) => ({
      artist: { id, title: names.get(id)!, type: "artist" },
      first: s.first,
      last: s.last,
      albums: s.albums,
      focus: [id],
    }));
}
