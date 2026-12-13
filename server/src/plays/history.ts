import type { Database } from "../sqlite.js";
import { resolveCoverForNode } from "../cover/extract.js";
import { playedAt, playTotal, singlePlay } from "../playCounts.js";

/* #642: what Legato knows about plays over time. History in the rail lists
 * sessions and the most played tracks from here, the listening trail (W06)
 * and the phone's History page (W11) read the same sessions, and the
 * details panel's play stats come from nodePlayStats.
 *
 * Only Legato's own plays have a time. An imported total (#133,
 * playCounts.ts) is one row standing for many plays at times nobody knows,
 * so it is never in a session; it counts in every play count, and in "most
 * played" over all time, where a total belongs.
 *
 * Times are what the client sent, ISO 8601 in UTC (usePlayback.ts's
 * toISOString()), so they sort and compare as text. That is what the
 * started_at index (migration 0066) orders. */

/** A session is a run of plays where each starts less than this long after
 *  the one before it ended. The listening trail says the same (DESIGN.md,
 *  "Legato v4"). */
export const SESSION_GAP_MS = 30 * 60 * 1000;

/** How many plays a page of all history holds unless asked otherwise, and
 *  the most it may be asked for. A page is then finished to the end of its
 *  oldest session, so it can run over. */
export const DEFAULT_PAGE_PLAYS = 200;
export const MAX_PAGE_PLAYS = 1000;

/** The most plays one answer carries, whatever its scope: a week of music
 *  played around the clock is about 2,500. A session that runs past it is
 *  cut there, and the next page carries on from the cut. */
export const MAX_ANSWER_PLAYS = 5000;

export const HISTORY_SCOPES = ["session", "today", "week", "all"] as const;
export type HistoryScope = (typeof HISTORY_SCOPES)[number];

export const TOP_RANGES = ["30d", "year", "all"] as const;
export type TopRange = (typeof TOP_RANGES)[number];

const TOP_RANGE_DAYS: Record<Exclude<TopRange, "all">, number> = { "30d": 30, year: 365 };
export const DEFAULT_TOP_TRACKS = 50;
export const MAX_TOP_TRACKS = 500;
/** #672: the most played artists and albums, as many as Insights' card had. */
export const TOP_GROUPS = 5;
/** #672: "on repeat": this many plays or more in the last ON_REPEAT_DAYS,
 *  whatever the range, at most ON_REPEAT_ROWS tracks. */
export const ON_REPEAT_DAYS = 30;
export const ON_REPEAT_MIN_PLAYS = 3;
export const ON_REPEAT_ROWS = 5;

/** One play, as ORCHESTRATOR.md's contract between W09, W06 and W11 has it. */
export type HistoryPlay = {
  id: number;
  recordingNodeId: number;
  fileId: number;
  title: string;
  artistTitle: string | null;
  releaseNodeId: number | null;
  coverHash: string | null;
  startedAt: string;
  /** Every play of the track, imported totals included (SUM(play_count)). */
  playCount: number;
};

/** A session, its plays newest first. Its id is its first play's start, as
 *  stored: it doesn't change as the session goes on, two sessions can't
 *  share one, and it says when the session was, so "replaying tonight" can
 *  be worded from it alone. durationMs is the time listened, the sum of its
 *  plays' lengths, not the time from start to end. */
export type HistorySession = {
  id: string;
  startedAt: string;
  endedAt: string;
  durationMs: number;
  plays: HistoryPlay[];
};

export type TopTrack = {
  recordingNodeId: number;
  title: string;
  artistTitle: string | null;
  releaseNodeId: number | null;
  coverHash: string | null;
  /** Plays in the range: Legato's own, and imported totals only over all time. */
  playCount: number;
  /** The newest play counted, or null for an imported total with no date. */
  lastPlayedAt: string | null;
};

/** #672: an artist or an album by plays in the range. An artist counts every
 *  track it's credited as performing (performed_by), as Insights' card did,
 *  so a track two artists share counts for both. */
export type TopArtist = { nodeId: number; title: string; playCount: number; lastPlayedAt: string | null };
export type TopAlbum = TopArtist & { artistTitle: string | null };

/** GET /plays/top's answer. */
export type TopPlays = { tracks: TopTrack[]; artists: TopArtist[]; albums: TopAlbum[]; onRepeat: TopTrack[] };

export type NodePlayStats = {
  count: number;
  lastPlayedAt: string | null;
  /** A track's three newest plays of Legato's own, newest first. */
  recent?: string[];
};

type RawPlay = { id: number; recordingNodeId: number; fileId: number; startedAt: string; msPlayed: number; at: number };

/** Midnight at the start of the server's local day, `daysBack` days ago. */
export function localDayStart(now: Date, daysBack = 0): Date {
  const day = new Date(now.getFullYear(), now.getMonth(), now.getDate() - daysBack);
  day.setHours(0, 0, 0, 0);
  return day;
}

/** Legato's own plays, newest first, older than `before` (a play's start, or
 *  a start and id when several plays share it) and no older than `since`.
 *  Read a batch at a time through the started_at index, so a caller stops
 *  reading where it stops needing them. A play whose track has gone, or
 *  whose time doesn't parse, is skipped: it can be neither shown nor placed. */
function* playsBackwards(
  db: Database,
  before: { startedAt: string; id: number } | null,
  since: string | null,
): Generator<RawPlay> {
  const batch = 256;
  const statement = db.prepare(
    `SELECT p.id, p.recording_node_id, p.file_id, p.started_at, p.ms_played
     FROM plays p
     JOIN nodes n ON n.id = p.recording_node_id
     WHERE ${singlePlay("p")}
       AND (p.started_at, p.id) < (?, ?)
       AND p.started_at >= ?
     ORDER BY p.started_at DESC, p.id DESC
     LIMIT ?`,
  );
  // Past every ISO time, and before every one: the bounds when none is given.
  let cursor = before ?? { startedAt: "\u{10FFFF}", id: Number.MAX_SAFE_INTEGER };
  const floor = since ?? "";
  for (;;) {
    const rows = statement.values(cursor.startedAt, cursor.id, floor, batch) as [
      number,
      number,
      number,
      string,
      number,
    ][];
    for (const [id, recordingNodeId, fileId, startedAt, msPlayed] of rows) {
      const at = Date.parse(startedAt);
      if (Number.isNaN(at)) continue;
      yield { id, recordingNodeId, fileId, startedAt, msPlayed: Math.max(0, msPlayed), at };
    }
    if (rows.length < batch) return;
    const last = rows[rows.length - 1]!;
    cursor = { startedAt: last[3], id: last[0] };
  }
}

/** Groups plays read newest first into sessions, newest first. `stop` says
 *  when to finish: after the first session, or once a page has enough plays,
 *  in which case the session under way is finished first. */
function collectSessions(plays: Iterable<RawPlay>, stop: { sessions?: number; plays?: number }): RawPlay[][] {
  const sessions: RawPlay[][] = [];
  let current: RawPlay[] = [];
  let total = 0;
  for (const play of plays) {
    const newer = current[current.length - 1];
    // The play before the newer one is this one, so the gap is from this
    // one's end to the newer one's start.
    if (newer && newer.at - (play.at + play.msPlayed) >= SESSION_GAP_MS) {
      sessions.push(current);
      current = [];
      if (stop.sessions != null && sessions.length >= stop.sessions) return sessions;
      if (stop.plays != null && total >= stop.plays) return sessions;
    }
    if (total >= MAX_ANSWER_PLAYS) break;
    current.push(play);
    total++;
  }
  if (current.length > 0) sessions.push(current);
  return sessions;
}

/** Each track's title, artist, album, cover and total plays, once per track. */
function describeTracks(db: Database, ids: number[]) {
  const out = new Map<
    number,
    {
      title: string;
      artistTitle: string | null;
      releaseNodeId: number | null;
      coverHash: string | null;
      playCount: number;
    }
  >();
  const unique = [...new Set(ids)];
  for (let i = 0; i < unique.length; i += 500) {
    const chunk = unique.slice(i, i + 500);
    const marks = chunk.map(() => "?").join(",");
    const counts = new Map(
      (
        db
          .prepare(
            `SELECT recording_node_id, ${playTotal()} FROM plays WHERE recording_node_id IN (${marks}) GROUP BY recording_node_id`,
          )
          .values(...chunk) as [number, number][]
      ).map(([id, n]) => [id, n]),
    );
    const rows = db
      .prepare(
        `SELECT n.id, n.title, artist.title, r.album_node_id
         FROM nodes n
         LEFT JOIN recordings r ON r.node_id = n.id
         LEFT JOIN nodes artist ON artist.id = r.artist_node_id
         WHERE n.id IN (${marks})`,
      )
      .values(...chunk) as [number, string, string | null, number | null][];
    for (const [id, title, artistTitle, releaseNodeId] of rows) {
      out.set(id, {
        title,
        artistTitle,
        releaseNodeId,
        coverHash: resolveCoverForNode(db, id)?.hash ?? null,
        playCount: counts.get(id) ?? 0,
      });
    }
  }
  return out;
}

function toSessions(db: Database, groups: RawPlay[][]): HistorySession[] {
  const tracks = describeTracks(
    db,
    groups.flatMap((group) => group.map((p) => p.recordingNodeId)),
  );
  return groups.map((group) => {
    const first = group[group.length - 1]!;
    let end = 0;
    let listened = 0;
    for (const play of group) {
      end = Math.max(end, play.at + play.msPlayed);
      listened += play.msPlayed;
    }
    return {
      id: first.startedAt,
      startedAt: first.startedAt,
      endedAt: new Date(end).toISOString(),
      durationMs: listened,
      plays: group.map((play) => {
        const track = tracks.get(play.recordingNodeId);
        return {
          id: play.id,
          recordingNodeId: play.recordingNodeId,
          fileId: play.fileId,
          title: track?.title ?? "",
          artistTitle: track?.artistTitle ?? null,
          releaseNodeId: track?.releaseNodeId ?? null,
          coverHash: track?.coverHash ?? null,
          startedAt: play.startedAt,
          playCount: track?.playCount ?? 1,
        };
      }),
    };
  });
}

export type HistoryQuery = {
  scope: HistoryScope;
  /** `all` only: pages back from here, a session's startedAt. */
  before?: string | null;
  /** `all` only: about this many plays, finished to a session's start. */
  limit?: number;
  now?: Date;
};

/** GET /plays/history. `session` is the newest session; `today` and `week`
 *  are the plays since the server's local midnight, today's and six days
 *  before it, so a session that ran over midnight is cut there; `all` pages
 *  back through everything. */
export function playHistory(db: Database, query: HistoryQuery): { sessions: HistorySession[] } {
  const now = query.now ?? new Date();
  switch (query.scope) {
    case "session":
      return { sessions: toSessions(db, collectSessions(playsBackwards(db, null, null), { sessions: 1 })) };
    case "today":
    case "week": {
      const since = localDayStart(now, query.scope === "today" ? 0 : 6).toISOString();
      return { sessions: toSessions(db, collectSessions(playsBackwards(db, null, since), {})) };
    }
    case "all": {
      const limit = Math.min(Math.max(1, Math.floor(query.limit ?? DEFAULT_PAGE_PLAYS)), MAX_PAGE_PLAYS);
      // A session's start is its oldest play's, so every play older than
      // it, and no play of it, is strictly before it.
      const before = query.before ? { startedAt: query.before, id: 0 } : null;
      return { sessions: toSessions(db, collectSessions(playsBackwards(db, before, null), { plays: limit })) };
    }
  }
}

/** GET /plays/top: tracks, artists and albums by plays in the range, most
 *  first, each with its last play, and the tracks on repeat. 30 days and a
 *  year count Legato's own plays in them; all time counts every play,
 *  imported totals included. On repeat is always the last 30 days of
 *  Legato's own plays: a total whose last play fell inside them can't say
 *  how many others did (playCounts.ts). */
export function topPlays(db: Database, range: TopRange, limit = DEFAULT_TOP_TRACKS, now = new Date()): TopPlays {
  const take = Math.min(Math.max(1, Math.floor(limit)), MAX_TOP_TRACKS);
  const windowed = range !== "all";
  const since = windowed ? new Date(now.getTime() - TOP_RANGE_DAYS[range] * 86_400_000).toISOString() : null;
  const window = windowed ? `WHERE ${singlePlay("p")} AND p.started_at >= ?` : "";
  const params = since != null ? [since] : [];
  const rows = db
    .prepare(
      `SELECT p.recording_node_id, ${playTotal("p")} AS play_total, MAX(${playedAt("p")}) AS last_played
       FROM plays p
       JOIN nodes n ON n.id = p.recording_node_id
       ${window}
       GROUP BY p.recording_node_id
       ORDER BY play_total DESC, (last_played IS NULL) ASC, last_played DESC, p.recording_node_id ASC
       LIMIT ?`,
    )
    .values(...params, take) as [number, number, string | null][];

  // Each played track's plays in the range first, then the artists and
  // albums they're on, so the edges read are only those of played tracks.
  const grouped = (edgeType: string, nodeType: string) =>
    db
      .prepare(
        `WITH played AS (
           SELECT p.recording_node_id AS rec, ${playTotal("p")} AS plays, MAX(${playedAt("p")}) AS last
             FROM plays p ${window} GROUP BY p.recording_node_id
         )
         SELECT n.id, n.title, SUM(played.plays) AS play_total, MAX(played.last) AS last_played
           FROM played
           JOIN edges e ON e.from_node = played.rec AND e.type = ?
           JOIN nodes n ON n.id = e.to_node AND n.type = ?
          GROUP BY n.id
          ORDER BY play_total DESC, (last_played IS NULL) ASC, last_played DESC, n.id ASC
          LIMIT ?`,
      )
      .values(...params, edgeType, nodeType, TOP_GROUPS) as [number, string, number, string | null][];

  const albums = grouped("appears_on", "release");
  const albumArtists = new Map(
    (
      db
        .prepare(
          `SELECT al.node_id, a.title FROM albums al JOIN nodes a ON a.id = al.primary_artist_node_id
            WHERE al.node_id IN (${albums.map(() => "?").join(",") || "NULL"})`,
        )
        .values(...albums.map(([id]) => id)) as [number, string][]
    ).map(([id, title]) => [id, title]),
  );

  return {
    tracks: describeTopTracks(db, rows),
    artists: grouped("performed_by", "artist").map(([nodeId, title, playCount, lastPlayedAt]) => ({
      nodeId,
      title,
      playCount,
      lastPlayedAt,
    })),
    albums: albums.map(([nodeId, title, playCount, lastPlayedAt]) => ({
      nodeId,
      title,
      artistTitle: albumArtists.get(nodeId) ?? null,
      playCount,
      lastPlayedAt,
    })),
    onRepeat: onRepeat(db, now),
  };
}

/** The tracks played ON_REPEAT_MIN_PLAYS times or more in the last
 *  ON_REPEAT_DAYS, most first. */
function onRepeat(db: Database, now: Date): TopTrack[] {
  const since = new Date(now.getTime() - ON_REPEAT_DAYS * 86_400_000).toISOString();
  const rows = db
    .prepare(
      `SELECT p.recording_node_id, ${playTotal("p")} AS play_total, MAX(${playedAt("p")}) AS last_played
       FROM plays p
       JOIN nodes n ON n.id = p.recording_node_id
       WHERE ${singlePlay("p")} AND p.started_at >= ?
       GROUP BY p.recording_node_id
       HAVING play_total >= ?
       ORDER BY play_total DESC, last_played DESC, p.recording_node_id ASC
       LIMIT ?`,
    )
    .values(since, ON_REPEAT_MIN_PLAYS, ON_REPEAT_ROWS) as [number, number, string | null][];
  return describeTopTracks(db, rows);
}

function describeTopTracks(db: Database, rows: [number, number, string | null][]): TopTrack[] {
  const tracks = describeTracks(
    db,
    rows.map(([id]) => id),
  );
  return rows.map(([id, plays, last]) => {
    const track = tracks.get(id);
    return {
      recordingNodeId: id,
      title: track?.title ?? "",
      artistTitle: track?.artistTitle ?? null,
      releaseNodeId: track?.releaseNodeId ?? null,
      coverHash: track?.coverHash ?? null,
      playCount: plays,
      lastPlayedAt: last,
    };
  });
}

/** The tracks whose plays a node's plays are: a track's own, an album's
 *  tracks, an artist's (the tracks it performs, as its top album on the
 *  node card counts them, summary.ts). Null for any other kind of node. */
function playedRecordings(type: string): string | null {
  switch (type) {
    case "recording":
      return "?";
    case "release":
      return "SELECT e.from_node FROM edges e WHERE e.to_node = ? AND e.type = 'appears_on'";
    case "artist":
      return "SELECT e.from_node FROM edges e WHERE e.to_node = ? AND e.type = 'performed_by'";
    default:
      return null;
  }
}

/** GET /nodes/:id/summary's `plays`: every play of the node's tracks, and the
 *  newest of their last plays. A track also gets its three newest plays of
 *  Legato's own. Null for a node that isn't a track, an album or an artist.
 *
 *  IN, with the node's own tracks as the list, so the query starts from
 *  them and reaches their plays through the (recording_node_id, started_at)
 *  index, for the reason summary.ts's topAlbumForArtist gives (#354). */
export function nodePlayStats(db: Database, nodeId: number, type: string): NodePlayStats | null {
  const recordings = playedRecordings(type);
  if (recordings == null) return null;
  const row = db
    .prepare(
      `SELECT COALESCE(${playTotal("p")}, 0), MAX(${playedAt("p")})
       FROM plays p
       WHERE p.recording_node_id IN (${recordings})`,
    )
    .values(nodeId)[0] as [number, string | null] | undefined;
  const stats: NodePlayStats = { count: row?.[0] ?? 0, lastPlayedAt: row?.[1] ?? null };
  if (type === "recording") {
    stats.recent = (
      db
        .prepare(
          `SELECT p.started_at FROM plays p
           WHERE p.recording_node_id = ? AND ${singlePlay("p")}
           ORDER BY p.started_at DESC, p.id DESC
           LIMIT 3`,
        )
        .values(nodeId) as [string][]
    ).map(([at]) => at);
  }
  return stats;
}

/** When a node came into the library, as the library's "date added" sort
 *  has it (nodes.created_at, routes/library.ts), in ISO 8601: SQLite's
 *  datetime() writes it as "2026-09-16 10:04:31" in UTC, which a browser
 *  reads as local time or not at all. */
export function addedAt(db: Database, nodeId: number): string | null {
  const row = db.prepare("SELECT created_at FROM nodes WHERE id = ?").get(nodeId) as
    { created_at: string | null } | undefined;
  const value = row?.created_at;
  if (!value) return null;
  return /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(value) ? `${value.replace(" ", "T")}Z` : value;
}
