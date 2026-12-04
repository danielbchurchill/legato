import { existsSync, lstatSync, readdirSync, realpathSync, statSync } from "node:fs";
import { rm } from "node:fs/promises";
import path from "node:path";
import fg from "fast-glob";
import type { Database } from "../sqlite.js";
import { FAST_GLOB_IGNORE } from "../scan/junk.js";
import { scanFile } from "../scan/scanner.js";
import { isAudioFile } from "../scan/walk.js";
import { forget, gatherMemories, NO_MEMORIES, type Memories } from "./forget.js";
import { checkDeleteMoves, checkRestoreMoves, removeEmptyFolders, renameAll, trashDestinations, type Move } from "./move.js";
import { isInTrash, isWithin, shownPath, TRASH_DAYS, trashFolder } from "./paths.js";
import { isRefusal, planDelete, type DeletePlan } from "./plan.js";
import { startRestoring } from "./restoring.js";

// Issue #593: deleting a track or an album into its library folder's trash,
// putting it back, and emptying the trash, by hand or after 30 days. The
// routes are routes/trash.ts; the plan, the moves and what the database
// loses are plan.ts, move.ts and forget.ts.

export type Refusal = { status: number; reason: string; error: string };

export type TrashItem = {
  id: number;
  kind: "track" | "album";
  title: string;
  artist: string | null;
  deletedAt: string;
  /** When the server empties it on its own. */
  expiresAt: string;
  fileCount: number;
  bytes: number;
  /** Where it was, relative to its library folder: the album's folder, or
   *  the track's file. */
  from: string[];
  /** Why emptying the trash won't remove it, or null when it will (#615):
   *  its row names a place that isn't strictly inside its library folder's
   *  trash. Such an item stays on the disk and in the list, and the owner
   *  can only take it out of the list (forgetTrashItem). */
  refused: ItemRefusal | null;
};

/** Why emptying leaves an item where it is: a sentence for the list, and
 *  the place on the disk it's about, shown under it. */
export type ItemRefusal = { reason: "outside_trash" | "leads_outside" | "unchecked"; error: string; path: string };

export type Deleted = {
  item: TrashItem;
  recordings: number[];
  releases: number[];
  files: number[];
  playlists: number[];
};

/** What the confirmation shows: what goes, where it is, how many files and
 *  how much space, and the refusal the delete would meet, before anyone
 *  says yes. */
export type DeletePreview = {
  kind: "track" | "album";
  nodeId: number;
  title: string;
  artist: string | null;
  /** The library's files that go, each with its size; a track's duplicates
   *  are each one. */
  files: { path: string; bytes: number; present: boolean }[];
  /** Folders that go whole, relative to their library folder. */
  folders: string[];
  otherFiles: number;
  fileCount: number;
  bytes: number;
  refusal: Refusal | null;
};

function moveRows(db: Database, itemId: number): (Move & { id: number })[] {
  return (
    db
      .prepare(
        "SELECT id, root_path, original_path, trash_path, is_dir FROM trash_moves WHERE item_id = ? ORDER BY id",
      )
      .all(itemId) as { id: number; root_path: string; original_path: string; trash_path: string; is_dir: number }[]
  ).map((r) => ({ id: r.id, rootPath: r.root_path, from: r.original_path, to: r.trash_path, isDir: r.is_dir === 1 }));
}

type ItemRow = {
  id: number;
  kind: "track" | "album";
  title: string;
  artist: string | null;
  deleted_at: string;
  expires_at: string;
  file_count: number;
  bytes: number;
};

const ITEM_COLUMNS = `id, kind, title, artist, deleted_at, datetime(deleted_at, '+${TRASH_DAYS} days') AS expires_at, file_count, bytes`;

function toItem(db: Database, row: ItemRow): TrashItem {
  const moves = moveRows(db, row.id);
  return {
    id: row.id,
    kind: row.kind,
    title: row.title,
    artist: row.artist,
    deletedAt: row.deleted_at,
    expiresAt: row.expires_at,
    fileCount: row.file_count,
    bytes: row.bytes,
    from: moves.map((m) => shownPath(m.rootPath, m.from)),
    refused: refusalOf(moves),
  };
}

export function listTrash(db: Database): { items: TrashItem[]; fileCount: number; bytes: number } {
  const rows = db.prepare(`SELECT ${ITEM_COLUMNS} FROM trash_items ORDER BY deleted_at DESC, id DESC`).all() as ItemRow[];
  const items = rows.map((row) => toItem(db, row));
  return {
    items,
    fileCount: items.reduce((n, i) => n + i.fileCount, 0),
    bytes: items.reduce((n, i) => n + i.bytes, 0),
  };
}

function previewOf(plan: DeletePlan, refusal: Refusal | null): DeletePreview {
  return {
    kind: plan.kind,
    nodeId: plan.nodeId,
    title: plan.title,
    artist: plan.artist,
    files: plan.files.map((f) => ({ path: shownPath(f.rootPath, f.path), bytes: f.bytes, present: f.present })),
    folders: plan.moves.filter((m) => m.isDir).map((m) => shownPath(m.rootPath, m.from)),
    otherFiles: plan.otherFiles,
    fileCount: plan.fileCount,
    bytes: plan.bytes,
    refusal,
  };
}

export function previewDelete(db: Database, nodeId: number): DeletePreview | Refusal {
  const plan = planDelete(db, nodeId);
  if (isRefusal(plan)) return plan;
  return previewOf(plan, checkDeleteMoves(trashDestinations(plan.moves)));
}

/** Moves a track's or an album's files into the trash and takes them out of
 *  the library, all in one: the database's changes and the renames commit
 *  together or not at all. */
export function deleteToTrash(db: Database, nodeId: number): Deleted | Refusal {
  const plan = planDelete(db, nodeId);
  if (isRefusal(plan)) return plan;
  const moves = trashDestinations(plan.moves);
  const refusal = checkDeleteMoves(moves);
  if (refusal) return refusal;

  const fileIds = plan.files.map((f) => f.fileId);
  let itemId = 0;
  let playlists: number[] = [];
  try {
    db.transaction(() => {
      // Read again inside the transaction: a scan that added music to a
      // folder since the plan was made keeps that folder where it is.
      const again = planDelete(db, nodeId);
      if (isRefusal(again) || JSON.stringify(again.moves.map((m) => m.from)) !== JSON.stringify(plan.moves.map((m) => m.from))) {
        throw new Changed();
      }
      const memories = gatherMemories(db, fileIds, plan.recordings, plan.releases);
      itemId = (
        db
          .prepare(
            `INSERT INTO trash_items (kind, title, artist, file_count, bytes, memories) VALUES (?, ?, ?, ?, ?, ?) RETURNING id`,
          )
          .get(plan.kind, plan.title, plan.artist, plan.fileCount, plan.bytes, JSON.stringify(memories)) as { id: number }
      ).id;
      const insertMove = db.prepare(
        "INSERT INTO trash_moves (item_id, root_path, original_path, trash_path, is_dir) VALUES (?, ?, ?, ?, ?)",
      );
      for (const move of moves) insertMove.run(itemId, move.rootPath, move.from, move.to, move.isDir ? 1 : 0);
      playlists = forget(db, fileIds, plan.recordings, plan.releases).playlists;
      // Last, so a failure anywhere above moves nothing; a failure here puts
      // back what it moved and the transaction takes back the rest.
      renameAll(moves);
    })();
  } catch (err) {
    if (err instanceof Changed) {
      return { status: 409, reason: "changed", error: "The library changed while this was being deleted. Try again." };
    }
    return { status: 500, reason: "move_failed", error: `Nothing was deleted: ${(err as Error).message}` };
  }

  for (const move of moves) removeEmptyFolders(path.dirname(move.from), move.rootPath);
  const row = db.prepare(`SELECT ${ITEM_COLUMNS} FROM trash_items WHERE id = ?`).get(itemId) as ItemRow;
  return { item: toItem(db, row), recordings: plan.recordings, releases: plan.releases, files: fileIds, playlists };
}

class Changed extends Error {}

const restoring = new Set<number>();

export type Restored = { files: number[]; recordings: number[]; playlists: number[] };

/** The audio files a restored move brings back, by the paths the scan
 *  stores: a file's own, or what a folder holds, as the walker lists it. */
async function restoredAudio(move: Move, memories: Memories): Promise<string[]> {
  if (!move.isDir) return isAudioFile(move.from) ? [move.from] : [];
  const known = memories.files.map((f) => f.path).filter((p) => isWithin(move.from, p));
  const walked = await fg("**/*", {
    cwd: move.from,
    onlyFiles: true,
    absolute: true,
    followSymbolicLinks: true,
    suppressErrors: true,
    ignore: FAST_GLOB_IGNORE,
  });
  const resolvedKnown = new Set(known.map((p) => path.resolve(p)));
  return [...known, ...walked.filter((p) => isAudioFile(p) && !resolvedKnown.has(path.resolve(p)))];
}

function rootIdFor(db: Database, filePath: string): number | null {
  const roots = db.prepare("SELECT id, path FROM library_roots WHERE enabled = 1").all() as { id: number; path: string }[];
  const containing = roots.filter((r) => isWithin(r.path, filePath)).sort((a, b) => b.path.length - a.path.length);
  return containing[0]?.id ?? null;
}

/** Puts a trash item's files back where they were and scans them into the
 *  library again, then gives back their play history, favourites and
 *  playlist entries. Recompute and the broadcasts are the caller's. */
export async function restoreFromTrash(db: Database, itemId: number): Promise<Restored | Refusal> {
  const item = db.prepare("SELECT id, memories FROM trash_items WHERE id = ?").get(itemId) as
    | { id: number; memories: string }
    | undefined;
  if (!item) return { status: 404, reason: "not_found", error: "That isn't in the trash." };
  if (restoring.has(itemId)) return { status: 409, reason: "busy", error: "That's being put back already." };

  const moves = moveRows(db, itemId);
  const roots = new Map<string, number>();
  for (const move of moves) {
    const rootId = rootIdFor(db, move.from);
    if (rootId == null) {
      return {
        status: 409,
        reason: "no_root",
        error: `${move.rootPath} isn't one of Legato's library folders any more, so this can't be put back into the library.`,
      };
    }
    roots.set(move.from, rootId);
  }
  const refusal = checkRestoreMoves(moves);
  if (refusal) return refusal;

  let memories: Memories;
  try {
    memories = { ...NO_MEMORIES, ...(JSON.parse(item.memories) as Partial<Memories>) };
  } catch {
    memories = NO_MEMORIES;
  }

  restoring.add(itemId);
  const restored = startRestoring(moves.map((m) => m.from));
  try {
    try {
      renameAll(moves, true);
    } catch (err) {
      return { status: 500, reason: "move_failed", error: `Nothing was put back: ${(err as Error).message}` };
    }
    for (const move of moves) removeEmptyFolders(path.dirname(move.to), move.rootPath);

    // Back in the library the way copied-in music arrives. The watcher sees
    // the same files arrive and leaves them to this (restoring.ts).
    for (const move of moves) {
      for (const filePath of await restoredAudio(move, memories)) {
        try {
          await scanFile(db, roots.get(move.from)!, filePath);
        } catch (err) {
          console.warn(`[trash] couldn't read ${filePath} back into the library: ${(err as Error).message}`);
        }
      }
    }

    return giveBack(db, itemId, memories);
  } finally {
    restored();
    restoring.delete(itemId);
  }
}

/** The albums these tracks appear on, most of them first. */
function albumsOf(db: Database, recordings: number[]): { id: number }[] {
  return db
    .prepare(
      `SELECT e.to_node AS id FROM edges e JOIN nodes n ON n.id = e.to_node AND n.type = 'release'
        WHERE e.type = 'appears_on' AND e.from_node IN (SELECT value FROM json_each(?))
        GROUP BY e.to_node ORDER BY COUNT(*) DESC, e.to_node`,
    )
    .all(JSON.stringify(recordings)) as { id: number }[];
}

/** Attaches what the delete kept aside to the nodes the files came back as,
 *  and takes the item out of the trash. */
function giveBack(db: Database, itemId: number, memories: Memories): Restored {
  const fileAt = db.prepare("SELECT id, recording_node_id FROM files WHERE file_path = ?");
  const byPath = new Map<string, { id: number; recording: number }>();
  const byOldRecording = new Map<number, { id: number; recording: number }>();
  for (const file of memories.files) {
    const row = fileAt.get(file.path) as { id: number; recording_node_id: number } | undefined;
    if (!row) continue;
    const now = { id: row.id, recording: row.recording_node_id };
    byPath.set(file.path, now);
    if (!byOldRecording.has(file.recording)) byOldRecording.set(file.recording, now);
  }
  const playlists = new Set<number>();

  db.transaction(() => {
    // When each was added, as it was: the scan just added them today.
    const addedBack = db.prepare("UPDATE nodes SET created_at = ? WHERE id = ? AND created_at > ?");
    for (const file of memories.files) {
      const now = byPath.get(file.path);
      if (now && file.addedAt) addedBack.run(file.addedAt, now.recording, file.addedAt);
    }
    const earliestAlbum = (memories.albums ?? []).map((a) => a.addedAt).sort()[0];
    if (earliestAlbum) {
      for (const { id } of albumsOf(db, [...byPath.values()].map((f) => f.recording))) addedBack.run(earliestAlbum, id, earliestAlbum);
    }

    const insertPlay = db.prepare(
      `INSERT INTO plays (recording_node_id, file_id, started_at, ms_played, source, created_at, play_count)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    );
    for (const play of memories.plays) {
      const file = (play.path != null ? byPath.get(play.path) : undefined) ?? byOldRecording.get(play.recording);
      if (!file) continue;
      insertPlay.run(file.recording, file.id, play.startedAt, play.msPlayed, play.source, play.createdAt, play.playCount);
    }

    const insertFavourite = db.prepare("INSERT OR IGNORE INTO favourites (node_id, created_at) VALUES (?, ?)");
    for (const favourite of memories.favourites) {
      if (favourite.recording != null) {
        const file = byOldRecording.get(favourite.recording);
        if (file) insertFavourite.run(file.recording, favourite.createdAt);
        continue;
      }
      // The album: the one most of the restored tracks appear on now.
      const album = albumsOf(db, [...byPath.values()].map((f) => f.recording))[0];
      if (album) insertFavourite.run(album.id, favourite.createdAt);
    }

    const playlistExists = db.prepare("SELECT 1 FROM playlists WHERE id = ?");
    const insertEntry = db.prepare("INSERT INTO playlist_tracks (playlist_id, node_id, position, added_at) VALUES (?, ?, ?, ?)");
    for (const entry of memories.playlistEntries) {
      const file = byOldRecording.get(entry.recording);
      if (!file || !playlistExists.get(entry.playlistId)) continue;
      insertEntry.run(entry.playlistId, file.recording, entry.position, entry.addedAt);
      playlists.add(entry.playlistId);
    }

    const insertFact = db.prepare(
      "INSERT OR IGNORE INTO imported_track_facts (file_id, source, rating, date_added, imported_at) VALUES (?, ?, ?, ?, ?)",
    );
    for (const fact of memories.importedFacts ?? []) {
      const file = byPath.get(fact.path);
      if (file) insertFact.run(file.id, fact.source, fact.rating, fact.dateAdded, fact.importedAt);
    }

    db.prepare("DELETE FROM trash_items WHERE id = ?").run(itemId);
  })();

  return {
    files: [...byPath.values()].map((f) => f.id),
    recordings: [...new Set([...byPath.values()].map((f) => f.recording))],
    playlists: [...playlists],
  };
}

/** Whether a library folder's drive is there to empty its trash on. A
 *  trash folder that's gone from a folder that still holds anything was
 *  removed by hand; one gone from an empty or missing folder may be on a
 *  drive that isn't connected, and waits for it. */
function trashReachable(rootPath: string): "here" | "gone" | "unreachable" {
  try {
    if (statSync(trashFolder(rootPath)).isDirectory()) return "here";
  } catch {}
  try {
    if (statSync(rootPath).isDirectory() && readdirSync(rootPath).length > 0) return "gone";
  } catch {}
  return "unreachable";
}

/** Why emptying won't remove a move's trash path, or null when it may. A
 *  recursive remove mustn't rest on the row being right: one from a restored
 *  backup or edited by hand, a library folder that has moved, or a later
 *  bug could name anything. So the path has to be strictly inside its
 *  library folder's trash, resolved, and so does the folder it's in once
 *  every link on the way is followed: a link inside the trash, or a trash
 *  folder that is itself a link, can't lead the remove somewhere else. A
 *  path with nothing at it has nothing to remove, which is also how one on a
 *  drive that isn't connected looks: that waits for the drive instead. */
function notRemovable(move: Move): ItemRefusal | null {
  const trash = trashFolder(move.rootPath);
  if (!isInTrash(move.rootPath, move.to)) {
    return {
      reason: "outside_trash",
      error: "Legato's record puts it outside the trash, so Legato won't remove anything there or put it back.",
      path: move.to,
    };
  }
  try {
    lstatSync(move.to);
  } catch {
    return null;
  }
  try {
    if (!lstatSync(trash).isDirectory()) {
      return {
        reason: "leads_outside",
        error: "The trash here is a link or a file, not a folder, so Legato won't remove anything through it.",
        path: trash,
      };
    }
    const realTrash = realpathSync(trash);
    if (!isWithin(realTrash, realpathSync(path.dirname(move.to)))) {
      return { reason: "leads_outside", error: "A link in the trash leads out of it, so Legato won't remove anything through it.", path: move.to };
    }
  } catch (err) {
    return { reason: "unchecked", error: `Legato couldn't check where it is (${(err as Error).message}), so it won't remove it.`, path: move.to };
  }
  return null;
}

/** The first of an item's moves that emptying won't remove, if any. Every
 *  path is checked before any is removed, so an item goes whole or not at
 *  all. */
function refusalOf(moves: Move[]): ItemRefusal | null {
  for (const move of moves) {
    const refusal = notRemovable(move);
    if (refusal) return refusal;
  }
  return null;
}

// Items already said to be left alone, so a daily sweep doesn't say so again.
const leftAlone = new Set<number>();

/** What an emptying did: the items it removed, with their files and space;
 *  how many wait for a drive that isn't connected; and how many it refused
 *  (notRemovable), which stay on the disk and in the list, marked, until the
 *  owner takes them out of it (#615). */
export type Emptied = { items: number; fileCount: number; bytes: number; waiting: number; refused: number };

/** Removes trash items' files for good, and their rows: every item, or
 *  those deleted at least `olderThanDays` ago. An item on a drive that isn't
 *  connected waits for it. One with a path emptying won't touch
 *  (notRemovable) is refused: it stays on the disk and in the list. */
export async function emptyTrash(db: Database, { olderThanDays }: { olderThanDays?: number } = {}): Promise<Emptied> {
  const rows = (
    olderThanDays == null
      ? db.prepare(`SELECT ${ITEM_COLUMNS} FROM trash_items ORDER BY id`).all()
      : db
          .prepare(`SELECT ${ITEM_COLUMNS} FROM trash_items WHERE deleted_at <= datetime('now', ?) ORDER BY id`)
          .all(`-${olderThanDays} days`)
  ) as ItemRow[];

  const emptied: Emptied = { items: 0, fileCount: 0, bytes: 0, waiting: 0, refused: 0 };
  const touched = new Set<string>();
  for (const row of rows) {
    const moves = moveRows(db, row.id);
    // Refused before waiting: a row that names a place outside the trash is
    // refused whether or not its drive is there, as the list marks it. One
    // whose paths are right but whose drive is gone has nothing at them yet,
    // which notRemovable lets by, and waits.
    const refusal = refusalOf(moves);
    if (refusal) {
      if (!leftAlone.has(row.id)) {
        leftAlone.add(row.id);
        console.warn(`[trash] left trash item ${row.id} on the disk: ${refusal.error} (${refusal.path})`);
      }
      emptied.refused += 1;
      continue;
    }
    if (moves.some((m) => trashReachable(m.rootPath) === "unreachable")) {
      emptied.waiting += 1;
      continue;
    }
    let failed = false;
    for (const move of moves) {
      try {
        await rm(move.to, { recursive: true, force: true });
        touched.add(move.rootPath);
        removeEmptyFolders(path.dirname(move.to), trashFolder(move.rootPath));
      } catch (err) {
        console.warn(`[trash] couldn't remove ${move.to}: ${(err as Error).message}`);
        failed = true;
      }
    }
    if (failed) {
      emptied.waiting += 1;
      continue;
    }
    db.prepare("DELETE FROM trash_items WHERE id = ?").run(row.id);
    emptied.items += 1;
    emptied.fileCount += row.file_count;
    emptied.bytes += row.bytes;
  }
  // An empty trash folder goes too, so a library folder with nothing in
  // its trash looks as it did before Legato had one.
  for (const rootPath of touched) {
    const folder = trashFolder(rootPath);
    try {
      const real = existsSync(folder) && lstatSync(folder).isDirectory();
      if (real && readdirSync(folder).every((name) => name === ".DS_Store")) await rm(folder, { recursive: true });
    } catch {}
  }
  return emptied;
}

/** Takes a refused item out of the trash's list, and does nothing else
 *  (#615): no file is removed or moved, and its folder in the trash, if it
 *  has one, stays as it is. Only for an item emptying refuses, checked again
 *  now: anything else can be emptied or put back, and taking it out of the
 *  list would leave its files in the trash with nothing to remove them.
 *  What the delete kept aside (plays, favourites, playlist places) goes with
 *  the row, as it does when the trash is emptied. */
export function forgetTrashItem(db: Database, itemId: number): { forgotten: number } | Refusal {
  const item = db.prepare("SELECT id FROM trash_items WHERE id = ?").get(itemId);
  if (!item) return { status: 404, reason: "not_found", error: "That isn't in the trash." };
  if (restoring.has(itemId)) return { status: 409, reason: "busy", error: "That's being put back." };
  if (!refusalOf(moveRows(db, itemId))) {
    return {
      status: 409,
      reason: "not_refused",
      error: "Legato can remove this one or put it back, so it stays in the trash until then.",
    };
  }
  db.prepare("DELETE FROM trash_items WHERE id = ?").run(itemId);
  leftAlone.delete(itemId);
  return { forgotten: itemId };
}

/** The server's own emptying: anything deleted 30 days ago or more. */
export function expireTrash(db: Database): Promise<Emptied> {
  return emptyTrash(db, { olderThanDays: TRASH_DAYS });
}
