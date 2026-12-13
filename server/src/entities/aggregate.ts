import type { Database } from "../sqlite.js";
import { writeInChunks } from "../writeInChunks.js";
import { albumFolder } from "../match/albumIdentity.js";
import { pickMode } from "./mode.js";
import { findBridgeMembers, MEMBER_EDGES_SQL, type MemberEdge } from "./bridges.js";
import { COPY_DATES_SQL, copyOriginalYear, earliest, fileOriginalYears, firstReleaseYears, type CopyDates } from "./originalYears.js";

export type EdgeRef = { fromNode: number; toNode: number };

export type AlbumAggregate = {
  nodeId: number;
  primaryArtistNodeId: number | null;
  trackCount: number;
  totalDurationMs: number;
  yearMin: number | null;
  yearMax: number | null;
  /** #672: the earliest and latest year its tracks first came out
   *  (originalYears.ts), which Insights reads where the others are the
   *  album's own. */
  originalYearMin: number | null;
  originalYearMax: number | null;
};

/** #672: what the original years are worked out from. `recording` is each
 *  track's earliest year by its files' tags (fileOriginalYears), and
 *  `firstRelease` each album's MusicBrainz first-release year. */
export type OriginalYearSources = { recording: Map<number, number>; firstRelease: Map<number, number> };

const NO_ORIGINALS: OriginalYearSources = { recording: new Map(), firstRelease: new Map() };

export type ArtistAggregate = {
  nodeId: number;
  trackCount: number;
  albumCount: number;
};

// Issue #359: a track's artist, the one rule everything that names it reads.
// A recording can carry several performed_by edges — deriveLocalEdges
// creates one per artist named in the credit, so "JPEGMAFIA; Danny Brown"
// produces two. First-seen wins, and since match/edges.ts inserts in credit
// order that is the primary performer. recomputeEntities passes only credits
// to artist nodes, in edge id order (see there), so a 'credit' node credited
// ahead of the artist is passed over. The map clusters a track by the same
// rule (src/canvas/clusters.ts), each album is filed under the artist most
// of its tracks have (computeAlbumAggregates below), and recomputeEntities
// stores each track's answer as recordings.artist_node_id, which the Tracks
// table, the track's subtitle on the map (routes/nodes.ts) and the layout's
// seed (layout/seed.ts) read.
export function trackArtists(performedBy: EdgeRef[]): Map<number, number> {
  const artistByRecording = new Map<number, number>();
  for (const e of performedBy) {
    if (!artistByRecording.has(e.fromNode)) artistByRecording.set(e.fromNode, e.toNode);
  }
  return artistByRecording;
}

// Pure aggregation over the same 'appears_on'/'performed_by' hard edges
// match/edges.ts derives per file — split out from the DB-reading orchestrator
// below so the aggregation logic (mode, sums, min/max) is unit-testable
// without a real database, matching layout/cluster.ts's computeClusteredSeeds/
// layout/seed.ts orchestrator split.
export function computeAlbumAggregates(
  appearsOn: EdgeRef[],
  performedBy: EdgeRef[],
  recordingDurationMs: Map<number, number | null>,
  recordingYear: Map<number, number | null>,
  copyYears: AlbumCopyYears = new Map(),
  originals: OriginalYearSources = NO_ORIGINALS,
): AlbumAggregate[] {
  const recordingsByRelease = new Map<number, number[]>();
  for (const e of appearsOn) {
    const list = recordingsByRelease.get(e.toNode);
    if (list) list.push(e.fromNode);
    else recordingsByRelease.set(e.toNode, [e.fromNode]);
  }

  // Each track votes for its artist (trackArtists above), so an album stays
  // filed under JPEGMAFIA rather than under whoever the mode happened to
  // favour. recomputeEntities passes only the credits of tracks the map
  // draws (see there), so a recording missing from them has no vote.
  const artistByRecording = trackArtists(performedBy);

  const result: AlbumAggregate[] = [];
  for (const [releaseNodeId, recordingIds] of recordingsByRelease) {
    const totalDurationMs = recordingIds.reduce((sum, id) => sum + (recordingDurationMs.get(id) ?? 0), 0);

    // Issue #618: a track with copies on more than one album counts the
    // year its copies on this album carry (albumCopyYears below).
    const ownYears = copyYears.get(releaseNodeId);
    const known = (y: number | null | undefined): y is number => y != null && !Number.isNaN(y);
    const years = recordingIds.map((id) => (ownYears?.has(id) ? ownYears.get(id)!.year : recordingYear.get(id))).filter(known);
    // #672: and the year it first came out, by the same copies, or else by
    // all of its files, then this album's MusicBrainz first release.
    const firstRelease = originals.firstRelease.get(releaseNodeId);
    const originalYears = recordingIds
      .map((id) => {
        const own = ownYears?.get(id);
        const tagged = own ? own.original : earliest(originals.recording.get(id), recordingYear.get(id));
        return earliest(tagged, firstRelease);
      })
      .filter(known);

    const artistCounts = new Map<number, number>();
    for (const id of recordingIds) {
      const artistId = artistByRecording.get(id);
      if (artistId == null) continue;
      artistCounts.set(artistId, (artistCounts.get(artistId) ?? 0) + 1);
    }
    result.push({
      nodeId: releaseNodeId,
      // Mode, ties broken by lowest node id — deterministic across
      // recomputes when a compilation has no single dominant artist.
      primaryArtistNodeId: pickMode(artistCounts),
      trackCount: recordingIds.length,
      totalDurationMs,
      yearMin: years.length > 0 ? Math.min(...years) : null,
      yearMax: years.length > 0 ? Math.max(...years) : null,
      originalYearMin: originalYears.length > 0 ? Math.min(...originalYears) : null,
      originalYearMax: originalYears.length > 0 ? Math.max(...originalYears) : null,
    });
  }
  return result;
}

// performerEdges is performed_by + featured_artist combined — an artist
// credited only as a featured guest, never as the primary performer on any
// track, is still a real artist entity. Missing this made such an artist
// invisible everywhere downstream: no albums/artists table row, so no
// layout/seed.ts position, so they silently vanished from the artists
// graph despite having real entities/collaboration.ts collaborated_with
// edges pointing at them — confirmed live: nodes 410/411/412 had
// collaborated_with edges but never appeared in GET /nodes?granularity=
// artists, because they'd never once been the primary performed_by
// credit on a track, only a featured one.
export function computeArtistAggregates(appearsOn: EdgeRef[], performerEdges: EdgeRef[]): ArtistAggregate[] {
  const releaseByRecording = new Map<number, number>();
  for (const e of appearsOn) {
    if (!releaseByRecording.has(e.fromNode)) releaseByRecording.set(e.fromNode, e.toNode);
  }

  const tracksByArtist = new Map<number, Set<number>>();
  const albumsByArtist = new Map<number, Set<number>>();
  for (const e of performerEdges) {
    const artistId = e.toNode;
    const recordingId = e.fromNode;

    let tracks = tracksByArtist.get(artistId);
    if (!tracks) {
      tracks = new Set();
      tracksByArtist.set(artistId, tracks);
    }
    tracks.add(recordingId);

    const releaseId = releaseByRecording.get(recordingId);
    if (releaseId != null) {
      let albums = albumsByArtist.get(artistId);
      if (!albums) {
        albums = new Set();
        albumsByArtist.set(artistId, albums);
      }
      albums.add(releaseId);
    }
  }

  return [...tracksByArtist.entries()].map(([nodeId, tracks]) => ({
    nodeId,
    trackCount: tracks.size,
    albumCount: albumsByArtist.get(nodeId)?.size ?? 0,
  }));
}

/** Issue #618: album → track → the year that track's copies on that album
 *  carry, or null when they carry none, and (#672) the earliest year those
 *  copies say its music came out. Only for tracks with copies on more than
 *  one album. */
export type AlbumCopyYears = Map<number, Map<number, { year: number | null; original: number | null }>>;

// Issue #618: a track's year (its released_in edge, match/edges.ts) is the
// earliest any of its copies carries, the year it first came out, and a
// track whose copies are in two album folders is on both albums. An album's
// year is when that album came out, which is what its own files say: a 1976
// compilation that shares a track with a 1966 album is still 1976, as it
// was when each track was on one album. So for a track on several albums,
// each album counts the year of the copies in its own album folders, the
// folders its node is keyed by (match/releases.ts's folder keys). A copy
// none of whose folders it is, as when another album holds the folder key,
// leaves the album the track's year.
//
// Only recordings with more than one file are read, found from the index on
// files.recording_node_id alone, so a library without copies reads no file.
function albumCopyYears(db: Database, appearsOn: EdgeRef[]): AlbumCopyYears {
  const shared = (
    db.prepare("SELECT recording_node_id AS id FROM files GROUP BY recording_node_id HAVING COUNT(*) > 1").all() as { id: number }[]
  ).map((r) => r.id);
  const result: AlbumCopyYears = new Map();
  if (shared.length === 0) return result;

  const albumsOf = new Map<number, number[]>();
  for (const e of appearsOn) albumsOf.set(e.fromNode, [...(albumsOf.get(e.fromNode) ?? []), e.toNode]);
  const copiesOf = db.prepare(
    `SELECT f.file_path AS path, ${COPY_DATES_SQL}
       FROM files f WHERE f.recording_node_id = ? AND f.missing_since IS NULL`,
  );
  const folderKeys = db.prepare(`SELECT key FROM release_keys WHERE node_id = ? AND key LIKE '["folder",%'`);
  const foldersOf = new Map<number, Set<string>>();
  const albumFolders = (album: number) => {
    let folders = foldersOf.get(album);
    if (!folders) {
      folders = new Set(
        (folderKeys.all(album) as { key: string }[]).flatMap(({ key }) => {
          try {
            const folder = (JSON.parse(key) as unknown[])[2];
            return typeof folder === "string" ? [folder] : [];
          } catch {
            return [];
          }
        }),
      );
      foldersOf.set(album, folders);
    }
    return folders;
  };

  for (const recording of shared) {
    const albums = albumsOf.get(recording);
    if (!albums || albums.length < 2) continue;
    const copies = (copiesOf.all(recording) as ({ path: string } & CopyDates)[]).map((copy) => ({
      folder: albumFolder(copy.path),
      year:
        typeof copy.releaseDate === "string" && /^\d{4}/.test(copy.releaseDate) ? Number(copy.releaseDate.slice(0, 4)) : null,
      original: copyOriginalYear(copy),
    }));
    for (const album of albums) {
      const folders = albumFolders(album);
      const own = copies.filter((copy) => folders.has(copy.folder));
      if (own.length === 0) continue;
      const years = own.map((copy) => copy.year).filter((year): year is number => year != null);
      let byRecording = result.get(album);
      if (!byRecording) result.set(album, (byRecording = new Map()));
      byRecording.set(recording, {
        year: years.length > 0 ? Math.min(...years) : null,
        original: own.reduce<number | null>((min, copy) => earliest(min, copy.original), null),
      });
    }
  }
  return result;
}

export type ArtistRelease = {
  id: number;
  title: string;
  trackCount: number;
  totalDurationMs: number;
  yearMin: number | null;
  yearMax: number | null;
};

// Issue #33: an artist's discography, read straight from the albums table
// this file recomputes wholesale after every scan — the real release
// entities primary_artist_node_id already ties to this artist, not a
// client-side regrouping of the flattened recording list GET /nodes/:id
// also returns. Ordered oldest-first (undated releases last) since a
// discography reads chronologically by default.
export function listArtistReleases(db: Database, artistNodeId: number): ArtistRelease[] {
  return db
    .prepare(
      `SELECT n.id AS id, n.title AS title, al.track_count AS trackCount,
              al.total_duration_ms AS totalDurationMs, al.year_min AS yearMin, al.year_max AS yearMax
       FROM albums al JOIN nodes n ON n.id = al.node_id
       WHERE al.primary_artist_node_id = ?
       ORDER BY al.year_min IS NULL, al.year_min, n.title`,
    )
    .all(artistNodeId) as ArtistRelease[];
}

// Recomputed wholesale after every scan (called from scan/scanner.ts
// alongside recomputeAllLayouts) rather than maintained incrementally —
// cheap at real-library scale and avoids keeping running aggregates in
// sync across collapse, re-scan, and manual-edge flows. Rows for entities
// that no longer have any tracks are left stale rather than deleted, the
// same tolerance layout/seed.ts's positions table already has.
// Entities are recomputed as a complete set every run, so a row already in
// the table that this run didn't produce has stopped being one: a release
// whose last file left the library, or — far more common — an artist node
// that only existed because a multi-artist credit was once stored verbatim
// as a single name. Upsert-only left those behind forever, and a stale
// artists row keeps a stale positions row alive with it (layout/seed.ts),
// which is all it takes to leave a ghost sitting on the graph long after
// every edge that justified it is gone.
//
// Prunes against the ids this run computed rather than a SQL rewrite of the
// same rule — two expressions of "what counts as an artist" would drift,
// and the one in SQL would be the one nobody remembered to update.
function pruneEntities(db: Database, table: "albums" | "artists", keep: number[]): void {
  db.prepare("CREATE TEMP TABLE IF NOT EXISTS entity_keep (node_id INTEGER PRIMARY KEY)").run();
  db.prepare("DELETE FROM entity_keep").run();
  const insert = db.prepare("INSERT OR IGNORE INTO entity_keep (node_id) VALUES (?)");
  for (const id of keep) insert.run(id);
  // Table name is a literal union, not caller input — no injection surface.
  db.prepare(`DELETE FROM ${table} WHERE node_id NOT IN (SELECT node_id FROM entity_keep)`).run();
}

// What the Tracks table names and sorts each track by, stored on its
// recordings row so a read finds each with one lookup and a sort can walk an
// index (#383). Worked out from the edges and files on every read, a
// 300,000-track table cost each row several lookups, and a sort by artist,
// album or format, or a search, did that for every row.
//  - artist: the track's artist (trackArtists, #359);
//  - album: its first appears_on edge, by id, to a release node, the edge
//    the map's clusters count (src/canvas/clusters.ts);
//  - format: its first file's format, by file id.
// Each recompute decides every track's here, from the same rows it files
// the albums from. Between recomputes, whatever derives one file's edges
// again (a file the watcher saw change, "rescan this file", a tag write, a
// merge override) refreshes its track's along with them (refreshTrackKeys),
// as these were always read fresh. Only the rows whose answer changed are
// written, so a recompute that changes nothing writes nothing.
type TrackKeys = { artist: number | null; album: number | null; format: string | null };

type TrackKeySources = {
  credits: (EdgeRef & { hasFile: number })[];
  appearsOn: (EdgeRef & { toRelease: number })[];
  files: { recordingNodeId: number; format: string | null }[];
};

// What the rules read, for every track, or for the given ones only. Each in
// id order, which is what "first" means in every rule.
//
// credits: a track's first performed_by credit by edge id that is an artist
// node, past a 'credit' node credited ahead of it, is its artist
// (trackArtists). Only a track the map draws, one with a file, votes for
// its album's artist: the recordings a collapse leaves behind keep their
// edges and could otherwise outvote the tracks that are there. Every track
// still has an artist, file or not, as the Tracks table lists them all.
function trackKeySources(db: Database, only: number[] | null): TrackKeySources {
  const of = (column: string) => (only ? `AND ${column} IN (SELECT value FROM json_each(?))` : "");
  const params = only ? [JSON.stringify(only)] : [];
  return {
    credits: db
      .prepare(
        `SELECT e.from_node AS fromNode, e.to_node AS toNode,
                EXISTS (SELECT 1 FROM files f WHERE f.recording_node_id = e.from_node) AS hasFile
         FROM edges e
         JOIN nodes r ON r.id = e.from_node AND r.type = 'recording'
         JOIN nodes a ON a.id = e.to_node AND a.type = 'artist'
         WHERE e.type = 'performed_by' ${of("e.from_node")}
         ORDER BY e.id`,
      )
      .all(...params) as TrackKeySources["credits"],
    appearsOn: db
      .prepare(
        `SELECT e.from_node AS fromNode, e.to_node AS toNode, t.type = 'release' AS toRelease
         FROM edges e JOIN nodes t ON t.id = e.to_node
         WHERE e.type = 'appears_on' ${of("e.from_node")}
         ORDER BY e.id`,
      )
      .all(...params) as TrackKeySources["appearsOn"],
    files: db
      .prepare(`SELECT recording_node_id AS recordingNodeId, format FROM files WHERE 1 ${of("recording_node_id")} ORDER BY id`)
      .all(...params) as TrackKeySources["files"],
  };
}

function decideTrackKeys({ credits, appearsOn, files }: TrackKeySources): (nodeId: number) => TrackKeys {
  const artistOf = trackArtists(credits);
  const albumOf = new Map<number, number>();
  for (const e of appearsOn) if (e.toRelease && !albumOf.has(e.fromNode)) albumOf.set(e.fromNode, e.toNode);
  const formatOf = new Map<number, string | null>();
  for (const f of files) if (!formatOf.has(f.recordingNodeId)) formatOf.set(f.recordingNodeId, f.format);
  return (nodeId) => ({ artist: artistOf.get(nodeId) ?? null, album: albumOf.get(nodeId) ?? null, format: formatOf.get(nodeId) ?? null });
}

// The rows whose stored keys differ from what keysOf decides, for every
// track or for the given ones.
function changedTrackKeys(db: Database, keysOf: (nodeId: number) => TrackKeys, only: number[] | null) {
  const current = db
    .prepare(
      `SELECT node_id AS nodeId, artist_node_id AS artist, album_node_id AS album, format FROM recordings
       ${only ? "WHERE node_id IN (SELECT value FROM json_each(?))" : ""}`,
    )
    .all(...(only ? [JSON.stringify(only)] : [])) as (TrackKeys & { nodeId: number })[];
  return current.flatMap(({ nodeId, artist, album, format }) => {
    const keys = keysOf(nodeId);
    return keys.artist === artist && keys.album === album && keys.format === format ? [] : [{ nodeId, keys }];
  });
}

const UPDATE_TRACK_KEYS = "UPDATE recordings SET artist_node_id = ?, album_node_id = ?, format = ? WHERE node_id = ?";

/** Decides the given tracks' keys again and writes the ones that changed.
 *  For a single file's edges, derived outside a recompute (match/edges.ts):
 *  a handful of rows, written in the caller's transaction. */
export function refreshTrackKeys(db: Database, recordingNodeIds: number[]): void {
  const keysOf = decideTrackKeys(trackKeySources(db, recordingNodeIds));
  const changed = changedTrackKeys(db, keysOf, recordingNodeIds);
  if (changed.length === 0) return;
  const update = db.prepare(UPDATE_TRACK_KEYS);
  for (const { nodeId, keys } of changed) update.run(keys.artist, keys.album, keys.format, nodeId);
}

/** #672: each track's original year: the earliest of its files' (fileOriginalYears),
 *  its own year (released_in) and the MusicBrainz first release of every
 *  album it's on. */
export function trackOriginalYears(
  appearsOn: EdgeRef[],
  recordingYear: Map<number, number | null>,
  originals: OriginalYearSources,
): Map<number, number | null> {
  const out = new Map<number, number | null>();
  for (const [id, year] of recordingYear) out.set(id, earliest(originals.recording.get(id), year));
  for (const [id, year] of originals.recording) if (!out.has(id)) out.set(id, year);
  for (const e of appearsOn) {
    const firstRelease = originals.firstRelease.get(e.toNode);
    if (firstRelease != null) out.set(e.fromNode, earliest(out.get(e.fromNode), firstRelease));
  }
  return out;
}

// recordings.original_year, which the similarity features and Sounds alike
// read after this (similarity/similarity.ts, insights/links.ts). Only the
// rows whose answer changed are written, as the track keys are.
function writeTrackOriginalYears(
  db: Database,
  appearsOn: EdgeRef[],
  recordingYear: Map<number, number | null>,
  originals: OriginalYearSources,
): void {
  const wanted = trackOriginalYears(appearsOn, recordingYear, originals);
  const changed = (
    db.prepare("SELECT node_id AS nodeId, original_year AS year FROM recordings").all() as { nodeId: number; year: number | null }[]
  ).flatMap(({ nodeId, year }) => {
    const want = wanted.get(nodeId) ?? null;
    return want === year ? [] : [{ nodeId, year: want }];
  });
  const update = db.prepare("UPDATE recordings SET original_year = ? WHERE node_id = ?");
  writeInChunks(db, changed, ({ nodeId, year }) => update.run(year, nodeId));
}

export function recomputeEntities(db: Database): void {
  // An album's artist is the one the map clusters it under
  // (src/canvas/clusters.ts), which is also how the Library's Artists tab
  // decides who has records of their own (#302): the artist most of its
  // tracks with a file have (trackKeySources, computeAlbumAggregates).
  const sources = trackKeySources(db, null);
  const { credits, appearsOn } = sources;
  const performedBy = credits.filter((credit) => credit.hasFile);

  const changed = changedTrackKeys(db, decideTrackKeys(sources), null);
  const update = db.prepare(UPDATE_TRACK_KEYS);
  // Issue #281: in pieces (writeInChunks.ts), so recompute's worker never
  // holds the write lock for long.
  writeInChunks(db, changed, ({ nodeId, keys }) => update.run(keys.artist, keys.album, keys.format, nodeId));

  // Album primary-artist selection (computeAlbumAggregates) deliberately
  // stays performed_by-only — a featured guest on a couple of tracks
  // shouldn't contend for "primary artist of this album" against the
  // actual album artist. Artist *entity* membership (computeArtistAggregates)
  // is the opposite case: a featured-only artist is still a real artist.
  const performerEdges = db
    .prepare("SELECT from_node AS fromNode, to_node AS toNode FROM edges WHERE type IN ('performed_by', 'featured_artist')")
    .all() as EdgeRef[];

  const durationRows = db.prepare("SELECT node_id AS nodeId, canonical_duration_ms AS durationMs FROM recordings").all() as {
    nodeId: number;
    durationMs: number | null;
  }[];
  const recordingDurationMs = new Map(durationRows.map((r) => [r.nodeId, r.durationMs]));

  const yearRows = db
    .prepare(
      `SELECT e.from_node AS nodeId, CAST(n.title AS INTEGER) AS year
       FROM edges e JOIN nodes n ON n.id = e.to_node
       WHERE e.type = 'released_in'`,
    )
    .all() as { nodeId: number; year: number | null }[];
  const recordingYear = new Map(yearRows.map((r) => [r.nodeId, r.year]));

  // #672: when each track and album first came out (originalYears.ts).
  const originals: OriginalYearSources = { recording: fileOriginalYears(db), firstRelease: firstReleaseYears(db) };
  writeTrackOriginalYears(db, appearsOn, recordingYear, originals);

  const albums = computeAlbumAggregates(
    appearsOn,
    performedBy,
    recordingDurationMs,
    recordingYear,
    albumCopyYears(db, appearsOn),
    originals,
  );
  const artists = computeArtistAggregates(appearsOn, performerEdges);
  // Issue #466: a member with no tracks who links two of these artists gets
  // a row with none, which places them on the map (entities/bridges.ts).
  const onMap = new Set(artists.map((a) => a.nodeId));
  const memberEdges = db.prepare(MEMBER_EDGES_SQL).all() as MemberEdge[];
  for (const nodeId of findBridgeMembers(memberEdges, onMap).keys()) artists.push({ nodeId, trackCount: 0, albumCount: 0 });

  // The map clusters release nodes only, so the row a hand-drawn appears_on
  // gives any other node has no artist either. Decided here, once per
  // recompute, rather than checked by every read of the Artists tab and
  // /stats: that join cost each of them about 16 ms at 30,000 albums.
  const releaseIds = new Set(
    (db.prepare("SELECT id FROM nodes WHERE type = 'release'").all() as { id: number }[]).map((r) => r.id),
  );
  for (const album of albums) if (!releaseIds.has(album.nodeId)) album.primaryArtistNodeId = null;

  const upsertAlbum = db.prepare(
    `INSERT INTO albums (node_id, primary_artist_node_id, track_count, total_duration_ms, year_min, year_max,
                         original_year_min, original_year_max)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(node_id) DO UPDATE SET
       primary_artist_node_id = excluded.primary_artist_node_id,
       track_count = excluded.track_count,
       total_duration_ms = excluded.total_duration_ms,
       year_min = excluded.year_min,
       year_max = excluded.year_max,
       original_year_min = excluded.original_year_min,
       original_year_max = excluded.original_year_max,
       updated_at = datetime('now')`,
  );
  const upsertArtist = db.prepare(
    `INSERT INTO artists (node_id, track_count, album_count)
     VALUES (?, ?, ?)
     ON CONFLICT(node_id) DO UPDATE SET
       track_count = excluded.track_count,
       album_count = excluded.album_count,
       updated_at = datetime('now')`,
  );

  // Issue #281: in pieces (writeInChunks.ts), so recompute's worker never
  // holds the write lock for long.
  writeInChunks(db, albums, (a) =>
    upsertAlbum.run(
      a.nodeId,
      a.primaryArtistNodeId,
      a.trackCount,
      a.totalDurationMs,
      a.yearMin,
      a.yearMax,
      a.originalYearMin,
      a.originalYearMax,
    ),
  );
  writeInChunks(db, artists, (a) => upsertArtist.run(a.nodeId, a.trackCount, a.albumCount));
  db.transaction(() => {
    pruneEntities(db, "albums", albums.map((a) => a.nodeId));
    pruneEntities(db, "artists", artists.map((a) => a.nodeId));
  })();
}
