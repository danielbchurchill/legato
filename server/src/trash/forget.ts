import type { Database } from "../sqlite.js";

// Issue #593: what a delete takes out of the database, and what it keeps
// aside for a restore.
//
// The library lists a track while its node exists: the Tracks table and
// search list every recording node, the map every node with a position, and
// an album stays while a recording appears on it (entities/aggregate.ts). So
// a deleted track's files rows and its node go, and its album's node with it
// when nothing else is on the album, and the library loses them at once,
// without a rescan. A restore puts the files back and scans them, as music
// copied into the folder is scanned, and they come back as new nodes.
//
// What a person made of them can't be scanned back, so it's kept in the
// trash row first, by the files' paths: the play history, the favourites,
// the playlist entries, when each track and album was added, and a Music
// import's ratings. A restore attaches each to the node its file
// lands on. Everything else derived from the files (edges, lookups, covers,
// waveforms, positions) is derived again by the scan. A connection drawn by
// hand, a match made by hand and a tag write waiting for review are not
// kept. Emptying the trash drops the memories with the files.

export type Memories = {
  /** Each file that went, the track node it was, and when that track was
   *  added to the library, which a restore gives back so a restored album
   *  doesn't lead "Recently added". */
  files: { path: string; recording: number; addedAt?: string }[];
  /** When each album that went was added, for the same reason. */
  albums?: { id: number; addedAt: string }[];
  plays: {
    path: string | null;
    recording: number;
    startedAt: string;
    msPlayed: number;
    source: string;
    createdAt: string;
    playCount: number;
  }[];
  /** A favourite track (recording) or the favourite album (recording null). */
  favourites: { recording: number | null; createdAt: string }[];
  playlistEntries: { playlistId: number; recording: number; position: number; addedAt: string }[];
  /** A Music import's rating and date added for each file (#133). */
  importedFacts?: { path: string; source: string; rating: number | null; dateAdded: string | null; importedAt: string }[];
};

export const NO_MEMORIES: Memories = { files: [], albums: [], plays: [], favourites: [], playlistEntries: [], importedFacts: [] };

const json = (ids: number[]) => JSON.stringify(ids);

export function gatherMemories(db: Database, fileIds: number[], recordings: number[], releases: number[]): Memories {
  const files = db
    .prepare(
      `SELECT f.file_path AS path, f.recording_node_id AS recording, n.created_at AS addedAt
         FROM files f JOIN nodes n ON n.id = f.recording_node_id
        WHERE f.id IN (SELECT value FROM json_each(?)) ORDER BY f.id`,
    )
    .all(json(fileIds)) as Memories["files"];
  const albums = db
    .prepare(`SELECT id, created_at AS addedAt FROM nodes WHERE id IN (SELECT value FROM json_each(?))`)
    .all(json(releases)) as NonNullable<Memories["albums"]>;
  const plays = db
    .prepare(
      `SELECT f.file_path AS path, p.recording_node_id AS recording, p.started_at AS startedAt, p.ms_played AS msPlayed,
              p.source, p.created_at AS createdAt, p.play_count AS playCount
         FROM plays p LEFT JOIN files f ON f.id = p.file_id
        WHERE p.file_id IN (SELECT value FROM json_each(?1)) OR p.recording_node_id IN (SELECT value FROM json_each(?2))
        ORDER BY p.id`,
    )
    .all(json(fileIds), json(recordings)) as Memories["plays"];
  const favourites = db
    .prepare(
      `SELECT CASE WHEN node_id IN (SELECT value FROM json_each(?2)) THEN NULL ELSE node_id END AS recording, created_at AS createdAt
         FROM favourites WHERE node_id IN (SELECT value FROM json_each(?1)) OR node_id IN (SELECT value FROM json_each(?2))`,
    )
    .all(json(recordings), json(releases)) as Memories["favourites"];
  const playlistEntries = db
    .prepare(
      `SELECT playlist_id AS playlistId, node_id AS recording, position, added_at AS addedAt
         FROM playlist_tracks WHERE node_id IN (SELECT value FROM json_each(?)) ORDER BY id`,
    )
    .all(json(recordings)) as Memories["playlistEntries"];
  const importedFacts = db
    .prepare(
      `SELECT f.file_path AS path, t.source, t.rating, t.date_added AS dateAdded, t.imported_at AS importedAt
         FROM imported_track_facts t JOIN files f ON f.id = t.file_id
        WHERE t.file_id IN (SELECT value FROM json_each(?))`,
    )
    .all(json(fileIds)) as NonNullable<Memories["importedFacts"]>;
  return { files, albums, plays, favourites, playlistEntries, importedFacts };
}

type Reference = { table: string; column: string; onDelete: string; notNull: boolean; primaryKey: boolean };

function quote(name: string): string {
  return `"${name.replaceAll('"', '""')}"`;
}

// Every column that points at a table, read from the schema's own foreign
// keys as match/people.ts reads them for a merge, so a table a later
// migration adds is taken care of without anyone remembering to list it.
function referencesTo(db: Database, target: string): Reference[] {
  const tables = db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'")
    .all() as { name: string }[];
  const found: Reference[] = [];
  for (const { name } of tables) {
    const keys = db
      .prepare(`SELECT "table" AS target, "from" AS fromColumn, "to" AS toColumn, on_delete AS onDelete FROM pragma_foreign_key_list(?)`)
      .all(name) as { target: string; fromColumn: string; toColumn: string | null; onDelete: string }[];
    if (keys.length === 0) continue;
    const columns = db.prepare(`SELECT name, "notnull" AS required, pk FROM pragma_table_info(?)`).all(name) as {
      name: string;
      required: number;
      pk: number;
    }[];
    for (const key of keys) {
      if (key.target !== target || (key.toColumn !== null && key.toColumn !== "id")) continue;
      const column = columns.find((c) => c.name === key.fromColumn);
      found.push({
        table: name,
        column: key.fromColumn,
        onDelete: key.onDelete,
        notNull: column?.required === 1,
        primaryKey: (column?.pk ?? 0) > 0,
      });
    }
  }
  return found;
}

// A pointer from something that stays to a node that goes: cleared, not
// the row taken. Everything else that names a gone node is about it, and
// goes with it.
const CLEARED = new Set([
  "files.fuzzy_candidate_node_id",
  "playlist_import_entries.matched_node_id",
  "recordings.work_node_id",
  "albums.primary_artist_node_id",
]);

/** Takes the rows naming `ids` out of every table that points at `target`,
 *  then the rows themselves. What SQLite cascades or clears by itself is
 *  left to it. Forgetting a missing copy (#666, scan/forgetMissing.ts)
 *  takes its file row out the same way, once it has moved what stays. */
export function removeWithReferences(db: Database, target: "files" | "nodes", ids: number[]): void {
  if (ids.length === 0) return;
  const list = json(ids);
  for (const ref of referencesTo(db, target)) {
    if (ref.onDelete === "CASCADE" || ref.onDelete === "SET NULL") continue;
    const where = `${quote(ref.column)} IN (SELECT value FROM json_each(?))`;
    if (CLEARED.has(`${ref.table}.${ref.column}`) && !ref.notNull && !ref.primaryKey) {
      db.prepare(`UPDATE ${quote(ref.table)} SET ${quote(ref.column)} = NULL WHERE ${where}`).run(list);
    } else {
      db.prepare(`DELETE FROM ${quote(ref.table)} WHERE ${where}`).run(list);
    }
  }
  db.prepare(`DELETE FROM ${target} WHERE id IN (SELECT value FROM json_each(?))`).run(list);
}

export type Forgotten = { playlists: number[] };

/** Takes the files and nodes out of the library, in the caller's
 *  transaction. Each recording given must be losing every file it has. */
export function forget(db: Database, fileIds: number[], recordings: number[], releases: number[]): Forgotten {
  const playlists = (
    db
      .prepare("SELECT DISTINCT playlist_id AS id FROM playlist_tracks WHERE node_id IN (SELECT value FROM json_each(?))")
      .all(json(recordings)) as { id: number }[]
  ).map((r) => r.id);

  removeWithReferences(db, "files", fileIds);

  const left = db
    .prepare("SELECT COUNT(*) AS n FROM files WHERE recording_node_id IN (SELECT value FROM json_each(?))")
    .get(json(recordings)) as { n: number };
  if (left.n > 0) throw new Error("a track that's being deleted still has files in the library");

  const nodes = [...recordings, ...releases];
  // The collections' covers name albums by node id with no foreign key
  // (cover/mosaic.ts): a cell naming a node that went is picked again.
  db.prepare("DELETE FROM favourites_mosaic_cells WHERE node_id IN (SELECT value FROM json_each(?))").run(json(nodes));
  db.prepare("DELETE FROM playlist_mosaic_cells WHERE node_id IN (SELECT value FROM json_each(?))").run(json(nodes));
  removeWithReferences(db, "nodes", nodes);
  return { playlists };
}
