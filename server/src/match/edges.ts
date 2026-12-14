import type { Database } from "../sqlite.js";
import {
  extraCreditedArtists,
  guestPhraseMayNameInside,
  isGuestPhrase,
  namesAtJoiners,
  splitArtistCredit,
  splitJoinedNames,
  titleFeaturedArtists,
  titleGuestReadInside,
  withLibrary,
  type ArtistEvidence,
} from "../scan/artist-credit.js";
import { creditEvidence, performerEvidence } from "./evidence.js";
import { retireNodeInto } from "./people.js";
import { markBoundMayHaveShrunk } from "../enrich/members.js";
import { artistNameKey, findArtistByName } from "./artistLookup.js";
import { albumIdentityOf, findOrCreateRelease, type AlbumFolders } from "./releases.js";
import { refreshTrackKeys } from "../entities/aggregate.js";

type LocalTags = {
  title?: string | null;
  artist?: string | null;
  releaseDate?: string | null;
  album?: string | null;
  albumartist?: string | null;
  discNo?: number | null;
  trackNo?: number | null;
  label?: string | null;
  producer?: string[] | null;
  engineer?: string[] | null;
  featuredArtists?: string[] | null;
  artists?: string[] | null;
  mbArtistId?: string | null;
};

// releaseDate is a date string ("1969-09-26", "1969-09", or just "1969") —
// only the leading year matters for the released_in edge.
function extractYear(dateStr: string | null | undefined): number | null {
  if (!dateStr) return null;
  const match = /^(\d{4})/.exec(dateStr);
  return match ? Number(match[1]) : null;
}

function parseTagsRaw(tagsRaw: string | null): LocalTags | null {
  if (!tagsRaw) return null;
  try {
    return JSON.parse(tagsRaw) as LocalTags;
  } catch {
    return null;
  }
}

// Non-recording node types are deduped by (type, title) at the application
// level rather than a DB constraint — a blanket UNIQUE(type, title) index
// would be wrong for 'recording' nodes (two different songs can share a
// title), so this helper is only used for artist/year/label nodes, where
// same-title-means-same-node is the correct v1 collapse rule (albums have a
// rule of their own since #465, match/releases.ts). Matching is
// case/whitespace-insensitive (lower+trim on both sides) so "The Beatles"
// and "the beatles " — the same artist, tagged inconsistently across a
// real library — collapse into one node instead of fragmenting the entity
// aggregates in entities/aggregate.ts. Safe without a transaction/lock:
// better-sqlite3 is fully synchronous, so there's no interleaving between
// the SELECT and the INSERT within one process.
//
// Issue #189: the WHERE clause has to stay character-for-character the
// expression migration 0030 indexes, or SQLite falls back to scanning every
// node — recordings included — on each lookup, and the 'collapse' and
// 'layout' stages go quadratic again. Exported so edges-lookup.spec.ts can
// ask the planner which it gets.
export const NODE_LOOKUP_SQL = "SELECT id FROM nodes WHERE type = ? AND lower(trim(title)) = lower(trim(?))";

function findOrCreateNode(db: Database, type: string, title: string): number {
  const existing = db.prepare(NODE_LOOKUP_SQL).get(type, title) as { id: number } | undefined;
  if (existing) return existing.id;
  const row = db.prepare("INSERT INTO nodes (type, title) VALUES (?, ?) RETURNING id").get(type, title) as {
    id: number;
  };
  return row.id;
}

/** Issue #273: one person, one node. A producer, engineer or performer
 *  credit lands on the artist node of the same name when there is one. A
 *  performer who so far only had a credit node takes that node over,
 *  retyped in place, so it keeps its id, favourite and map position. The
 *  roles are carried by the edges, which is where the details panel reads
 *  them from (nodeCredits.ts). Existing pairs are merged by
 *  match/people.ts. Exported for enrich/credits.ts's MusicBrainz credits. */
export function findOrCreatePerson(db: Database, role: "artist" | "credit", name: string, mbid?: string | null): number {
  // Issue #466: the artist is found by match/artistLookup.ts's rule, so
  // "Traveling Wilburys" in one file and "The Traveling Wilburys" in another
  // are one artist, unless `mbid` (the file's MusicBrainz artist id) and the
  // node's differ.
  const artist = findArtistByName(db, name, mbid);
  if (artist !== undefined) return artist;
  const credit = db.prepare(NODE_LOOKUP_SQL).get("credit", name) as { id: number } | undefined;
  if (!credit) return findOrCreateNode(db, role, name);
  if (role === "artist") {
    db.prepare("UPDATE nodes SET type = 'artist', updated_at = datetime('now') WHERE id = ?").run(credit.id);
  }
  return credit.id;
}

// The person edges this file's tags create, as opposed to the year, album
// and label ones.
const PERSON_EDGE_TYPES = ["performed_by", "featured_artist", "produced_by", "engineered_by"];

function localPersonTargets(db: Database, recordingNodeId: number): number[] {
  return (
    db
      .prepare(
        `SELECT DISTINCT to_node AS id FROM edges
          WHERE from_node = ? AND source = 'local' AND type IN (${PERSON_EDGE_TYPES.map(() => "?").join(",")})`,
      )
      .all(recordingNodeId, ...PERSON_EDGE_TYPES) as { id: number }[]
  ).map((r) => r.id);
}

// Issue #273: when a line like "Cage The Elephant, Alison Mosshart" splits,
// the node named after the whole line loses this recording's edge to it. If
// no other recording still credits it, it is retired into the line's first
// artist (the primary performer), which takes its favourite, user-made
// connections and map position (match/people.ts's retireNodeInto). It's only retired when
// every name its title splits into is among the people this recording now
// credits, so an artist dropped because a tag was edited is left alone, as
// it always has been. The derived types recomputeCollaborationEdges
// (entities/collaboration.ts) rebuilds from scratch don't count as use.
//
// Issue #619: and a guest a title credited whole as "X of Y" or "More X",
// credited now as X, is retired into X the same way. Only when one of the
// recording's own titles still names that phrase and X is among the people
// it now credits: a band whose own name has "of" in it, dropped because a
// tag was edited, is left alone too.
function retireSplitLines(
  db: Database,
  recordingNodeId: number,
  dropped: number[],
  after: Set<number>,
  evidence: ArtistEvidence,
): void {
  for (const id of dropped) {
    const node = db.prepare("SELECT title FROM nodes WHERE id = ? AND type IN ('artist', 'credit')").get(id) as
      | { title: string }
      | undefined;
    if (!node) continue;
    if (isGuestPhrase(node.title)) {
      const titles = db
        .prepare("SELECT tags_raw FROM files WHERE recording_node_id = ? AND missing_since IS NULL")
        .all(recordingNodeId) as { tags_raw: string | null }[];
      const inside = titles.map((file) => titleGuestReadInside(parseTagsRaw(file.tags_raw)?.title, node.title, evidence)).find((name) => name);
      const into = inside ? findArtistByName(db, inside) : undefined;
      if (into !== undefined && after.has(into) && !stillUsed(db, id)) {
        retireNodeInto(db, id, into);
        continue;
      }
    }
    const parts = splitArtistCredit(node.title, evidence).map(
      (name) => (db.prepare(NODE_LOOKUP_SQL).get("artist", name) ?? db.prepare(NODE_LOOKUP_SQL).get("credit", name)) as
        | { id: number }
        | undefined,
    );
    if (parts.length < 2 || !parts.every((part) => part && after.has(part.id))) continue;
    if (stillUsed(db, id)) continue;
    retireNodeInto(db, id, parts[0]!.id);
  }
}

// Whether anything but the derived kinds recomputeCollaborationEdges
// rebuilds still points at a node, or from it.
function stillUsed(db: Database, id: number): boolean {
  return (
    db
      .prepare(
        `SELECT 1 FROM edges WHERE (from_node = ? OR to_node = ?) AND source != 'manual'
           AND type NOT IN ('collaborated_with', 'same_artist', 'same_label')`,
      )
      .get(id, id) != null
  );
}

// Issue #595: the other way round. A line the owner kept whole by hand is
// one artist again, and the node its first name has, which took the whole
// line's favourite, connections and map position when it split (above),
// gives them back, if nothing else still credits it. The line's other
// names are left as they are here. Issue #617: one that nothing credits
// any more goes in the recompute after, unless it carries something of the
// owner's (entities/unusedPeople.ts).
function retireIntoKeptLines(db: Database, dropped: number[], after: Set<number>, evidence: ArtistEvidence): void {
  if (!evidence.byHand) return;
  for (const wholeId of after) {
    const whole = db.prepare("SELECT title FROM nodes WHERE id = ? AND type = 'artist'").get(wholeId) as { title: string } | undefined;
    if (!whole) continue;
    const first = namesAtJoiners(whole.title)[0];
    if (!first || evidence.byHand(whole.title)?.length !== 1) continue;
    for (const id of dropped) {
      const node = db.prepare("SELECT title FROM nodes WHERE id = ? AND type IN ('artist', 'credit')").get(id) as
        | { title: string }
        | undefined;
      if (!node || artistNameKey(node.title) !== artistNameKey(first) || stillUsed(db, id)) continue;
      retireNodeInto(db, id, wholeId);
    }
  }
}

function insertEdge(db: Database, fromNode: number, toNode: number, type: string): void {
  db.prepare("INSERT INTO edges (from_node, to_node, type, source) VALUES (?, ?, ?, 'local')").run(
    fromNode,
    toNode,
    type,
  );
}

// Hard edges derivable from locally embedded tags alone. Session 2 (M2)
// only used performer/year/release — producer/engineer/label/featured-
// artist were assumed to need live MusicBrainz relationship data, but
// music-metadata already exposes all four from local tags alone
// (scan/tags.ts), same as the original three; there was never an M7
// dependency here, just an unexamined assumption.
//
// Re-derives from scratch on every call: deletes the recording's own
// source='local' edges first, then reinserts. The WHERE clause is scoped to
// source='local' specifically — never touches source='manual' rows, which
// is the actual mechanism behind "manual edges survive re-scan" (M5).
//
// Issue #618: a recording's local edges come from every present file it
// has, read together (deriveRecording below), not from the one file asked
// for. Derived one file at a time, a track with two copies took its edges
// from whichever was derived last, so a duplicate without a year tag took
// the year away. Deriving any file of a recording derives the recording.
//
// Issue #281: one transaction per call. recompute() derives files on its own connection
// (recompute.ts) while a scan, the watcher or the enrichment worker can be
// deriving one on the request loop's, and two runs of the delete and the
// inserts interleaving on one recording would leave its edges doubled.
//
// Issue #465: a pass that derives many files (recompute, a scan's collapse
// stage) passes one AlbumFolders, so each album folder is read once.
//
// Issue #383: a file derived on its own (the watcher, "rescan this file", a
// tag write, a merge override) has its track's stored artist, album and
// format follow its edges in the same transaction (entities/aggregate.ts's
// refreshTrackKeys), so the Tracks table shows what its tags say from the
// moment they're read. A pass leaves that to the recompute it ends in,
// whose recomputeEntities decides every track's at once: refreshed one file
// at a time, they cost a 30,000-album recompute about 24 s more.
export function deriveLocalEdges(db: Database, fileId: number, albums?: AlbumFolders): void {
  const file = db.prepare("SELECT recording_node_id AS recording FROM files WHERE id = ?").get(fileId) as
    | { recording: number }
    | undefined;
  if (file) deriveRecordingLocalEdges(db, file.recording, albums);
}

/** Issue #618: derives one recording's local edges from all its present
 *  files, in one transaction. */
export function deriveRecordingLocalEdges(db: Database, recordingNodeId: number, albums?: AlbumFolders): void {
  db.transaction(() => {
    const labelsBefore = labelTagging(db, recordingNodeId);
    deriveRecording(db, recordingNodeId, albums);
    deriveMusicBrainzLabelsAfter(db, recordingNodeId, labelsBefore);
    if (!albums) refreshTrackKeys(db, [recordingNodeId]);
  })();
}

/* Issue #679: the label MusicBrainz names for a release, for a release whose
 * files name none. A label used to come only from a file's label tag (the
 * released_on edges deriveRecording writes), and what MusicBrainz said was
 * kept as text on the album (enrich/credits.ts's label_name), so a library
 * that leaves labels to lookups had no labels at all: none on the map, none
 * in search, nothing to rename.
 *
 * So each track of such a release gets a released_on edge of source
 * 'musicbrainz' to the label node of that name, the same node a tag of the
 * same name would find. The release counts as a whole: once any of its
 * tracks has a label tag, its other tracks take no label from MusicBrainz,
 * so one album never ends up on the label its files spell one way and the
 * one MusicBrainz spells another. A track on two albums (#618) takes each
 * album's. The MusicBrainz label is the one the album's details show
 * (nodeMetadata.ts): the active label_name with the highest confidence,
 * newest first.
 *
 * These edges are written in two places and only ever where something
 * changed: here, after a recording's local edges are derived, and by
 * enrich/credits.ts once a release's facts arrive. applyCredits leaves them
 * alone when it re-derives a recording's MusicBrainz credits. */

const MUSICBRAINZ_LABEL_SQL = `SELECT value FROM field_provenance
  WHERE node_id = ? AND field = 'label_name' AND source = 'musicbrainz' AND is_active = 1
    AND value IS NOT NULL AND trim(value) != ''
  ORDER BY confidence DESC, updated_at DESC, id DESC
  LIMIT 1`;

// Every recording derived is asked this first, so a library where no album
// has a label from MusicBrainz (any library before its lookups, and every
// file a first scan reads) pays an indexed lookup or two a recording, and no
// more: re-deriving every file once costs what it did before this rule.
function prepareLabelStatements(db: Database) {
  return {
    // The albums a recording is on that have a label from MusicBrainz.
    musicBrainzAlbumsOf: db.prepare<{ id: number }>(
      `SELECT DISTINCT a.to_node AS id FROM edges a
        WHERE a.from_node = ? AND a.type = 'appears_on'
          AND EXISTS (SELECT 1 FROM field_provenance p
                       WHERE p.node_id = a.to_node AND p.field = 'label_name' AND p.source = 'musicbrainz' AND p.is_active = 1)`,
    ),
    taggedWithLabel: db.prepare("SELECT 1 FROM edges WHERE from_node = ? AND type = 'released_on' AND source = 'local' LIMIT 1"),
    hasMusicBrainzLabel: db.prepare("SELECT 1 FROM edges WHERE from_node = ? AND type = 'released_on' AND source = 'musicbrainz' LIMIT 1"),
    tracksOf: db.prepare<{ id: number }>("SELECT DISTINCT from_node AS id FROM edges WHERE to_node = ? AND type = 'appears_on'"),
    albumTagged: db.prepare(
      `SELECT 1 FROM edges track JOIN edges label ON label.from_node = track.from_node
          AND label.type = 'released_on' AND label.source = 'local'
        WHERE track.to_node = ? AND track.type = 'appears_on' LIMIT 1`,
    ),
    named: db.prepare<{ value: string }>(MUSICBRAINZ_LABEL_SQL),
    existing: db.prepare<{ id: number; to_node: number }>(
      "SELECT id, to_node FROM edges WHERE from_node = ? AND type = 'released_on' AND source = 'musicbrainz'",
    ),
    remove: db.prepare("DELETE FROM edges WHERE id = ?"),
    insert: db.prepare("INSERT INTO edges (from_node, to_node, type, source) VALUES (?, ?, 'released_on', 'musicbrainz')"),
    findLabel: db.prepare<{ id: number }>(NODE_LOOKUP_SQL),
  };
}

type LabelStatements = ReturnType<typeof prepareLabelStatements>;

// Prepared once per connection: the request loop's and each recompute
// worker's.
const labelStatementsByDb = new WeakMap<Database, LabelStatements>();

function labelStatements(db: Database): LabelStatements {
  let statements = labelStatementsByDb.get(db);
  if (!statements) labelStatementsByDb.set(db, (statements = prepareLabelStatements(db)));
  return statements;
}

/** What a recording's own label tags say about the albums it's on that have
 *  a label from MusicBrainz: which albums, and whether any of its files
 *  names a label. */
type LabelTagging = { albums: Set<number>; tagged: boolean };

function labelTagging(db: Database, recordingNodeId: number): LabelTagging {
  const statements = labelStatements(db);
  const albums = new Set(statements.musicBrainzAlbumsOf.all(recordingNodeId).map((a) => a.id));
  return { albums, tagged: albums.size > 0 && statements.taggedWithLabel.get(recordingNodeId) != null };
}

// After a recording is derived: its own MusicBrainz labels, and, where it
// started or stopped naming a label on an album MusicBrainz names one for
// (a tag edited, the track moved to another album), those of the album's
// other tracks, whose release gained or lost its last label tag. A recording
// on no such album, before or after, with no such label to take away, is
// left as it was.
function deriveMusicBrainzLabelsAfter(db: Database, recordingNodeId: number, before: LabelTagging): void {
  const statements = labelStatements(db);
  const after = labelTagging(db, recordingNodeId);
  if (before.albums.size === 0 && after.albums.size === 0 && statements.hasMusicBrainzLabel.get(recordingNodeId) == null) return;
  const changed = new Set<number>();
  for (const album of before.albums) if (before.tagged && !(after.tagged && after.albums.has(album))) changed.add(album);
  for (const album of after.albums) if (after.tagged && !(before.tagged && before.albums.has(album))) changed.add(album);
  const recordings = new Set([recordingNodeId]);
  for (const album of changed) for (const { id } of statements.tracksOf.all(album)) recordings.add(id);
  deriveMusicBrainzLabels(db, recordings);
}

/** Issue #679: a release's MusicBrainz label, for every track on it. Called
 *  once its facts are recorded (enrich/credits.ts). */
export function deriveReleaseMusicBrainzLabel(db: Database, releaseNodeId: number): void {
  const tracks = labelStatements(db).tracksOf.all(releaseNodeId);
  db.transaction(() => deriveMusicBrainzLabels(db, tracks.map((t) => t.id)))();
}

/** Each recording's released_on edges of source 'musicbrainz': one to the
 *  label MusicBrainz names for each album it's on whose tracks name none.
 *  Writes only the edges that differ. */
function deriveMusicBrainzLabels(db: Database, recordingNodeIds: Iterable<number>): void {
  const { musicBrainzAlbumsOf, albumTagged, named, existing, remove, insert, findLabel } = labelStatements(db);
  for (const recording of recordingNodeIds) {
    // The labels wanted, by node where one has the name already, and by
    // name where it's yet to be made.
    const wantedIds = new Set<number>();
    const toMake = new Map<string, string>();
    for (const { id: album } of musicBrainzAlbumsOf.all(recording)) {
      if (albumTagged.get(album) != null) continue;
      const row = named.get(album);
      if (!row) continue;
      const found = findLabel.get("label", row.value);
      if (found) wantedIds.add(found.id);
      else toMake.set(row.value.trim().toLowerCase(), row.value.trim());
    }
    const had = new Set<number>();
    for (const edge of existing.all(recording)) {
      if (wantedIds.has(edge.to_node) && !had.has(edge.to_node)) had.add(edge.to_node);
      else remove.run(edge.id);
    }
    for (const id of wantedIds) if (!had.has(id)) insert.run(recording, id);
    for (const name of toMake.values()) insert.run(recording, findOrCreateNode(db, "label", name));
  }
}

type CopyRow = {
  id: number;
  file_path: string;
  disc_no: number | null;
  track_no: number | null;
  tags_raw: string | null;
};

type Copy = CopyRow & { tags: LocalTags };

const COPY_COLUMNS = "id, file_path, disc_no, track_no, tags_raw";

// Issue #618: the files a recording's local edges come from, in file id
// order: its present files, or, for a recording with none, every file it
// has, so a recording derived after its last file went (a merge override
// on a missing file) is derived from what it had rather than left with
// nothing. A file whose tags can't be read gives nothing, as it always
// has.
function copiesOf(db: Database, recordingNodeId: number): Copy[] {
  let rows = db
    .prepare(`SELECT ${COPY_COLUMNS} FROM files WHERE recording_node_id = ? AND missing_since IS NULL ORDER BY id`)
    .all(recordingNodeId) as CopyRow[];
  if (rows.length === 0) {
    rows = db.prepare(`SELECT ${COPY_COLUMNS} FROM files WHERE recording_node_id = ? ORDER BY id`).all(recordingNodeId) as CopyRow[];
  }
  return rows.flatMap((row) => {
    const tags = parseTagsRaw(row.tags_raw);
    return tags ? [{ ...row, tags }] : [];
  });
}

// Issue #618: the ARTISTS values of every copy are evidence about the
// recording, not about the copy that carries them, so each copy's line is
// split with all of them. A copy tagged "Smith & Jones" with ARTISTS
// [Smith, Jones] and a copy tagged the same without them credit the same
// two people.
function pooledEvidenceTags(copies: readonly { tags: LocalTags }[]): { artists: string[]; featuredArtists: string[] } {
  return {
    artists: copies.flatMap(({ tags }) => tags.artists ?? []),
    featuredArtists: copies.flatMap(({ tags }) => tags.featuredArtists ?? []),
  };
}

// Issue #618: how a recording's copies combine, which only matters when
// they disagree. A copy with nothing to say about something (no year, no
// producer tag) never takes away what another copy says.
//  - People (performers, featured artists, producers, engineers): everyone
//    any copy credits. A credit on one copy is a credit on the recording,
//    and the person it names is no less on the track for a duplicate that
//    leaves them out. Copies are read in file id order, so the first
//    performer of the oldest copy stays the track's artist (everything that
//    needs one artist takes the first edge).
//  - Album: every album a copy is in. The same recording in two album
//    folders (an album and a compilation, say) is a track of both, and
//    each album lists it. Filed under one, the other album was short of
//    the tracks it shares, and adding the compilation took them off the
//    album. The first edge, the oldest copy's album, is the one the map
//    and the Tracks table file the track under.
//  - Label: every label a copy names, since the track is on each copy's
//    album.
//  - Year: one, the earliest any copy carries. A recording came out once,
//    and a reissue's or a compilation's date is later than that, the same
//    reasoning that has the year read the original date first (M-7, below).
//    The year's readers (the albums' year range, the map, articles) take a
//    recording's one year.
// Identical edges are written once.
function deriveRecording(db: Database, recordingNodeId: number, albums: AlbumFolders | undefined): void {
  const copies = copiesOf(db, recordingNodeId);
  const before = localPersonTargets(db, recordingNodeId);

  db.prepare("DELETE FROM edges WHERE from_node = ? AND source = 'local'").run(recordingNodeId);

  if (copies.length === 0) {
    if (before.length > 0) markBoundMayHaveShrunk(db);
    return;
  }

  const written = new Set<string>();
  const edge = (toNode: number, type: string) => {
    const key = `${type}\0${toNode}`;
    if (written.has(key)) return;
    written.add(key);
    insertEdge(db, recordingNodeId, toNode, type);
  };

  // One edge per artist the credit names, in credit order. A single ARTIST
  // tag routinely carries several artists ("JPEGMAFIA; Danny Brown"), and
  // storing that string as one node's title gave the graph an artist that
  // doesn't exist while giving Danny Brown none. Order matters downstream:
  // everything that needs one artist for a recording takes the first edge,
  // so the primary performer stays primary. See scan/artist-credit.ts for
  // which separators are safe to split on and, more importantly, which
  // aren't.
  //
  // Issue #273: the evidence is what splits a line joined by "," or "&",
  // which the separators alone never do (match/evidence.ts). Issue #590:
  // that includes the library, when every name on the line is already an
  // artist from some other line, so such a line splits as it's scanned.
  const performers = performerEvidence(db, recordingNodeId, pooledEvidenceTags(copies));
  // The artist nodes this recording credits as performer or guest, so a
  // guest its title names again isn't linked twice (#591).
  const performerNodes = new Set<number>();
  for (const { tags } of copies) {
    const credit = splitArtistCredit(tags.artist, performers);
    // The tag's MusicBrainz artist id is the first credited artist's, so it
    // only says who a name is when the credit names one artist.
    const performerMbid = credit.length === 1 ? tags.mbArtistId : null;
    for (const name of credit) {
      const performer = findOrCreatePerson(db, "artist", name, performerMbid);
      edge(performer, "performed_by");
      performerNodes.add(performer);
    }
  }
  // M-7: derived from the same originaldate-first precedence releaseDate
  // itself uses (scan/tags.ts) — previously this read music-metadata's own
  // `common.year`, which tracks the *pressing's* date tag, not the
  // originaldate the release_date column already preferred. A Mobile
  // Fidelity reissue's DATE tag disagreeing with the original recording
  // year is exactly the real case that produced wrong year nodes.
  const years = copies.map(({ tags }) => extractYear(tags.releaseDate)).filter((year): year is number => year != null);
  if (years.length > 0) {
    edge(findOrCreateNode(db, "year", String(Math.min(...years))), "released_in");
  }
  // Issue #465: the album is its title without a disc suffix, by the artist
  // its folder's files agree on, or a compilation in its folder
  // (match/albumIdentity.ts), not the ALBUM tag alone.
  // The same facts match/releases.ts's ALBUM_FILE_COLUMNS reads for its
  // folder's other files.
  for (const copy of copies) {
    const { tags } = copy;
    const album = albumIdentityOf(
      db,
      {
        id: copy.id,
        path: copy.file_path,
        album: tags.album ?? null,
        albumartist: tags.albumartist ?? null,
        artist: tags.artist ?? null,
        discNo: copy.disc_no ?? tags.discNo ?? null,
        trackNo: copy.track_no ?? tags.trackNo ?? null,
      },
      albums,
    );
    if (album) edge(findOrCreateRelease(db, album), "appears_on");
  }
  for (const { tags } of copies) {
    if (tags.label) edge(findOrCreateNode(db, "label", tags.label), "released_on");
  }
  // Producer/engineer are credit-role people, kept as 'credit' nodes rather
  // than 'artist' nodes — a studio engineer isn't a collection entity the
  // artists graph (session 4) should treat the same as a performer. Issue
  // #273: unless they are one. A producer who also performs is the artist
  // node (findOrCreatePerson), and a producer line joined by "," or "&" is
  // split when MusicBrainz credits its people one by one. Only the evidence
  // splits these lines, not the separators: producer tags have never been
  // split on ";" or "feat.", and #273 didn't ask for that.
  const credited = copies.some(({ tags }) => tags.producer || tags.engineer)
    ? creditEvidence(db, recordingNodeId, performers)
    : [];
  for (const { tags } of copies) {
    for (const line of tags.producer ?? []) {
      for (const name of splitJoinedNames(line, credited)) edge(findOrCreatePerson(db, "credit", name), "produced_by");
    }
  }
  for (const { tags } of copies) {
    for (const line of tags.engineer ?? []) {
      for (const name of splitJoinedNames(line, credited)) edge(findOrCreatePerson(db, "credit", name), "engineered_by");
    }
  }
  // Featured artists, unlike producers/engineers, are performers — they get
  // 'artist' nodes so they're the same kind of entity performed_by already
  // creates, which is what lets the collaboration graph (session 4) treat
  // "performed on" and "featured on" as the same kind of tie.
  // Re-filtered against the credit here and not only at scan time, so
  // re-deriving edges repairs a library scanned before the splitter
  // existed: those tags_raw rows still list every ARTISTS value, ensemble
  // fragments included. On a fresh scan this is a no-op, scan/tags.ts
  // having already applied the same rule.
  for (const { tags } of copies) {
    for (const name of extraCreditedArtists(tags.artist, tags.featuredArtists)) {
      const guest = findOrCreatePerson(db, "artist", name);
      edge(guest, "featured_artist");
      performerNodes.add(guest);
    }
  }
  // Issue #591: and the guests the title names, "Song (feat. Danny Brown)",
  // the way plenty of taggers and most store downloads credit them. Each is
  // the artist node of its name, as a guest from any other tag is, and a
  // guest the artist tag or the ARTISTS tag already credits keeps the one
  // edge they gave. The title is only read: the recording keeps it as
  // tagged, and no file is written.
  for (const { tags } of copies) {
    for (const name of titleFeaturedArtists(tags.title, performers)) {
      const guest = findOrCreatePerson(db, "artist", name);
      if (performerNodes.has(guest)) continue;
      edge(guest, "featured_artist");
      performerNodes.add(guest);
    }
  }

  if (before.length === 0) return;
  const after = new Set(localPersonTargets(db, recordingNodeId));
  const dropped = before.filter((id) => !after.has(id));
  if (dropped.length === 0) return;
  // Issue #321: an artist this recording no longer credits may have left
  // the membership bound with it, so the next start prunes.
  markBoundMayHaveShrunk(db);
  const evidence = withLibrary([...performers, ...credited], performers.inLibrary, performers.musicBrainz, performers.byHand);
  retireSplitLines(db, recordingNodeId, dropped, after, evidence);
  retireIntoKeptLines(db, dropped, after, evidence);
}

// Issue #590: the artist nodes named after a whole joined line, with each
// recording whose performer line still credits one, or, from #591, whose
// title's feature clause does. It reads every artist node's title, by an
// index whose first column is the type: there's no index on what a title
// contains, and the titles with a joiner are few. Issue #619: and the
// artist nodes named "X of Y" or "More X", which a title's guest is
// credited as until something knows X.
const JOINED_LINES_SQL = `SELECT DISTINCT n.title, e.from_node AS recording FROM nodes n
    JOIN edges e ON e.to_node = n.id AND e.source = 'local' AND e.type IN ('performed_by', 'featured_artist')
   WHERE n.type = 'artist' AND (instr(n.title, ',') > 0 OR instr(n.title, '&') > 0
     OR instr(lower(n.title), ' of ') > 0 OR lower(n.title) LIKE 'more %')`;

/** Issue #590: the present files of every recording that still credits a
 *  line joined by "," or "&" as one artist, when its line, split again
 *  now, would no longer credit it (its artist line, or since #591 the
 *  guests its title names, "feat. X & Y"): the library has come to know every
 *  name on it since the line was last derived. The order of arrival is why.
 *  "Cage The Elephant, Alison Mosshart", scanned before the albums that
 *  name its artists, splits once they're in, but nothing about the old file
 *  changed, and migration 0057's triggers queue only the files whose own
 *  rows, evidence or names did (match/localEdgesQueue.ts). This finds them
 *  from the other end, at the cost of reading the few artist nodes named
 *  after a whole joined line. Each is first tried against the names that
 *  are artist nodes at all, which costs one index lookup a name, and only
 *  a line that passes is split with its recording's own evidence. The
 *  check reads every present file of the recording, as its edges come
 *  from all of them (#618): a line any of them still credits whole stays,
 *  so a file it picks always changes when it's derived, and a line is
 *  never picked twice. */
export function filesTheLibraryNowSplits(db: Database): number[] {
  const lines = db.prepare(JOINED_LINES_SQL).all() as { title: string; recording: number }[];
  if (lines.length === 0) return [];

  const nodeExists = (name: string) => findArtistByName(db, name) !== undefined;
  const presentTags = db.prepare("SELECT tags_raw FROM files WHERE recording_node_id = ? AND missing_since IS NULL ORDER BY id");

  const recordings = new Set<number>();
  for (const { title, recording } of lines) {
    if (recordings.has(recording)) continue;
    if (splitArtistCredit(title, withLibrary([], nodeExists)).length < 2 && !guestPhraseMayNameInside(title, nodeExists)) continue;
    const copies = (presentTags.all(recording) as { tags_raw: string | null }[]).flatMap((row) => {
      const tags = parseTagsRaw(row.tags_raw);
      return tags ? [{ tags }] : [];
    });
    if (copies.length === 0) continue;
    const evidence = performerEvidence(db, recording, pooledEvidenceTags(copies));
    const credited = copies
      .flatMap(({ tags }) => [
        ...splitArtistCredit(tags.artist, evidence),
        ...extraCreditedArtists(tags.artist, tags.featuredArtists),
        ...titleFeaturedArtists(tags.title, evidence),
      ])
      .map(artistNameKey);
    if (!credited.includes(artistNameKey(title))) recordings.add(recording);
  }

  const files = db.prepare("SELECT id FROM files WHERE recording_node_id = ? AND missing_since IS NULL ORDER BY id");
  return [...recordings].flatMap((recording) => (files.all(recording) as { id: number }[]).map((row) => row.id));
}

/** Re-derives one recording from its present files, for evidence that
 *  arrives after the scan: a MusicBrainz match, or a file's ARTISTS tag
 *  read again (enrich/artistCredit.ts). A recording with no present file
 *  is left as it is. */
export function deriveRecordingEdges(db: Database, recordingNodeId: number): void {
  const present = db.prepare("SELECT 1 FROM files WHERE recording_node_id = ? AND missing_since IS NULL LIMIT 1").get(recordingNodeId);
  if (present) deriveRecordingLocalEdges(db, recordingNodeId);
}
