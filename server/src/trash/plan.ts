import { existsSync, lstatSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import type { Database } from "../sqlite.js";
import { isStrictlyWithin, isWithin, TRASH_DIR } from "./paths.js";

// Issue #593: what deleting a track or an album would move, worked out
// before anything moves, for the confirmation and for the delete itself.
//
// A track takes every file the library shows as it, duplicates included,
// each on its own. An album takes its tracks' files, and the folder they're
// in with them when that folder is the album's alone: then the folder goes
// in one rename, cover and booklet included. A folder holding music of
// anything else in the library stays, and only the album's own files leave
// it. Never a library folder itself, and never the trash.

export type PlannedFile = {
  fileId: number;
  recordingId: number;
  path: string;
  rootPath: string;
  bytes: number;
  /** On the disk now. A file the library already counts as missing, or that
   *  has gone since it was last seen, has nothing to move, and is only taken
   *  out of the library. */
  present: boolean;
};

export type PlannedMove = {
  rootPath: string;
  from: string;
  isDir: boolean;
  /** Every file under it, the library's and any other (cover, booklet). */
  files: number;
  bytes: number;
};

export type DeletePlan = {
  kind: "track" | "album";
  nodeId: number;
  title: string;
  artist: string | null;
  files: PlannedFile[];
  moves: PlannedMove[];
  /** What moves: every file, the library's and the rest, and their size. */
  fileCount: number;
  bytes: number;
  /** Files that move with an album's folder but the library doesn't list. */
  otherFiles: number;
  /** The track nodes that leave the library: those all of whose files go. */
  recordings: number[];
  /** The album nodes that leave with them. */
  releases: number[];
};

export type PlanRefusal = { status: number; reason: string; error: string };

type FileRow = {
  id: number;
  recording_node_id: number;
  file_path: string;
  file_size: number;
  missing_since: string | null;
  root_path: string;
};

const FILE_COLUMNS = `f.id, f.recording_node_id, f.file_path, f.file_size, f.missing_since, r.path AS root_path
  FROM files f JOIN library_roots r ON r.id = f.library_root_id`;

function filesOf(db: Database, recordingIds: number[]): FileRow[] {
  if (recordingIds.length === 0) return [];
  return db
    .prepare(`SELECT ${FILE_COLUMNS} WHERE f.recording_node_id IN (SELECT value FROM json_each(?)) ORDER BY f.file_path`)
    .all(JSON.stringify(recordingIds)) as FileRow[];
}

function onDisk(filePath: string): boolean {
  try {
    return lstatSync(filePath).isFile();
  } catch {
    return false;
  }
}

function plannedFile(row: FileRow): PlannedFile {
  const present = row.missing_since == null && onDisk(row.file_path);
  return {
    fileId: row.id,
    recordingId: row.recording_node_id,
    path: row.file_path,
    rootPath: row.root_path,
    bytes: row.file_size,
    present,
  };
}

/** Every file and its size under a folder, not following links out of it. */
export function folderContents(folder: string): { files: number; bytes: number } {
  let files = 0;
  let bytes = 0;
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else {
        files += 1;
        try {
          bytes += lstatSync(full).size;
        } catch {}
      }
    }
  };
  walk(folder);
  return { files, bytes };
}

function likePrefix(folder: string): string {
  return `${folder.replace(/[\\%_]/g, (c) => `\\${c}`)}${path.sep === "\\" ? "\\\\" : "/"}%`;
}

/** The library's files on the disk under `folder` (by both separators, as a
 *  scan on Windows stores forward slashes). */
function libraryFilesUnder(db: Database, folder: string): string[] {
  const forward = folder.split(path.sep).join("/");
  const rows = db
    .prepare(
      `SELECT file_path FROM files WHERE missing_since IS NULL
         AND (file_path LIKE ? ESCAPE '\\' OR file_path LIKE ? ESCAPE '\\')`,
    )
    .all(likePrefix(folder), `${forward.replace(/[\\%_]/g, (c) => `\\${c}`)}/%`) as { file_path: string }[];
  return rows.map((r) => r.file_path).filter((p) => isStrictlyWithin(folder, p));
}

/** Whether a folder can go whole: under its library folder (never the
 *  library folder itself), not the trash, holding no other library folder,
 *  and none of the library's music but the album's. */
function folderIsTheAlbums(db: Database, folder: string, rootPath: string, albumPaths: Set<string>): boolean {
  if (!isStrictlyWithin(rootPath, folder)) return false;
  if (isWithin(path.join(rootPath, TRASH_DIR), folder)) return false;
  try {
    if (!statSync(folder).isDirectory()) return false;
  } catch {
    return false;
  }
  const roots = db.prepare("SELECT path FROM library_roots").all() as { path: string }[];
  if (roots.some((r) => isStrictlyWithin(folder, r.path))) return false;
  return libraryFilesUnder(db, folder).every((p) => albumPaths.has(p) || albumPaths.has(path.resolve(p)));
}

/** The deepest folder holding every one of these. */
function commonFolder(folders: string[]): string {
  let common = folders[0]!;
  for (const folder of folders.slice(1)) {
    while (!isWithin(common, folder)) {
      const up = path.dirname(common);
      if (up === common) return common;
      common = up;
    }
  }
  return common;
}

function fileMove(file: PlannedFile): PlannedMove {
  return { rootPath: file.rootPath, from: file.path, isDir: false, files: 1, bytes: file.bytes };
}

function dirMove(rootPath: string, folder: string): PlannedMove {
  return { rootPath, from: folder, isDir: true, ...folderContents(folder) };
}

/** An album's moves: its whole folder where it can, then each disc's folder
 *  where it can, then single files. */
function albumMoves(db: Database, files: PlannedFile[]): PlannedMove[] {
  const present = files.filter((f) => f.present);
  const albumPaths = new Set(present.flatMap((f) => [f.path, path.resolve(f.path)]));
  const moves: PlannedMove[] = [];
  const byRoot = new Map<string, PlannedFile[]>();
  for (const file of present) byRoot.set(file.rootPath, [...(byRoot.get(file.rootPath) ?? []), file]);

  for (const [rootPath, rootFiles] of byRoot) {
    const folders = [...new Set(rootFiles.map((f) => path.dirname(path.resolve(f.path))))];
    const common = commonFolder(folders);
    if (folderIsTheAlbums(db, common, rootPath, albumPaths)) {
      moves.push(dirMove(rootPath, common));
      continue;
    }
    for (const folder of folders) {
      const inFolder = rootFiles.filter((f) => path.dirname(path.resolve(f.path)) === folder);
      if (folderIsTheAlbums(db, folder, rootPath, albumPaths)) moves.push(dirMove(rootPath, folder));
      else moves.push(...inFolder.map(fileMove));
    }
  }
  return moves;
}

/** Releases that no recording but these appears on. */
function releasesLeftEmpty(db: Database, recordingIds: number[]): number[] {
  if (recordingIds.length === 0) return [];
  const ids = JSON.stringify(recordingIds);
  return (
    db
      .prepare(
        `SELECT DISTINCT e.to_node AS id FROM edges e JOIN nodes rel ON rel.id = e.to_node AND rel.type = 'release'
          WHERE e.type = 'appears_on' AND e.from_node IN (SELECT value FROM json_each(?1))
            AND NOT EXISTS (
              SELECT 1 FROM edges o JOIN nodes r ON r.id = o.from_node AND r.type = 'recording'
               WHERE o.to_node = e.to_node AND o.type = 'appears_on'
                 AND o.from_node NOT IN (SELECT value FROM json_each(?1)))`,
      )
      .all(ids) as { id: number }[]
  ).map((r) => r.id);
}

function artistOf(db: Database, nodeId: number, kind: "track" | "album"): string | null {
  const row = (
    kind === "album"
      ? db.prepare(
          `SELECT n.title FROM albums a JOIN nodes n ON n.id = a.primary_artist_node_id WHERE a.node_id = ?`,
        )
      : db.prepare(`SELECT n.title FROM recordings r JOIN nodes n ON n.id = r.artist_node_id WHERE r.node_id = ?`)
  ).get(nodeId) as { title: string } | undefined;
  return row?.title ?? null;
}

export function planDelete(db: Database, nodeId: number): DeletePlan | PlanRefusal {
  const node = db.prepare("SELECT id, type, title FROM nodes WHERE id = ?").get(nodeId) as
    | { id: number; type: string; title: string }
    | undefined;
  if (!node) return { status: 404, reason: "not_found", error: "That track or album isn't in the library." };
  if (node.type !== "recording" && node.type !== "release") {
    return { status: 400, reason: "not_music", error: "Only a track or an album can be deleted." };
  }
  const kind = node.type === "recording" ? "track" : "album";

  let files: PlannedFile[];
  let recordings: number[];
  if (kind === "track") {
    files = filesOf(db, [node.id]).map(plannedFile);
    recordings = [node.id];
  } else {
    const onAlbum = (
      db
        .prepare(
          `SELECT DISTINCT e.from_node AS id FROM edges e JOIN nodes n ON n.id = e.from_node AND n.type = 'recording'
            WHERE e.to_node = ? AND e.type = 'appears_on'`,
        )
        .all(node.id) as { id: number }[]
    ).map((r) => r.id);
    // A track merged with a copy on another album keeps the copy: only its
    // files in this album's folders go, and it stays in the library.
    const elsewhere = new Set(
      (
        db
          .prepare(
            `SELECT DISTINCT e.from_node AS id FROM edges e JOIN nodes rel ON rel.id = e.to_node AND rel.type = 'release'
              WHERE e.type = 'appears_on' AND e.to_node != ? AND e.from_node IN (SELECT value FROM json_each(?))`,
          )
          .all(node.id, JSON.stringify(onAlbum)) as { id: number }[]
      ).map((r) => r.id),
    );
    const rows = filesOf(db, onAlbum);
    const ownFolders = new Set(rows.filter((r) => !elsewhere.has(r.recording_node_id)).map((r) => path.dirname(r.file_path)));
    const taken = rows.filter((r) => !elsewhere.has(r.recording_node_id) || ownFolders.size === 0 || ownFolders.has(path.dirname(r.file_path)));
    files = taken.map(plannedFile);
    const takenIds = new Set(taken.map((r) => r.id));
    recordings = onAlbum.filter((id) => rows.every((r) => r.recording_node_id !== id || takenIds.has(r.id)));
  }
  if (files.length === 0 && recordings.length === 0) {
    return { status: 409, reason: "nothing_to_delete", error: `${node.title} has no files in the library.` };
  }

  const moves = kind === "album" ? albumMoves(db, files) : files.filter((f) => f.present).map(fileMove);
  const libraryFilesMoving = files.filter((f) => f.present).length;
  const fileCount = moves.reduce((n, m) => n + m.files, 0);
  const bytes = moves.reduce((n, m) => n + m.bytes, 0);
  const releases = kind === "album" ? [node.id] : releasesLeftEmpty(db, recordings);

  return {
    kind,
    nodeId: node.id,
    title: node.title,
    artist: artistOf(db, node.id, kind),
    files,
    moves,
    fileCount,
    bytes,
    otherFiles: Math.max(0, fileCount - libraryFilesMoving),
    recordings,
    releases,
  };
}

export function isRefusal(value: unknown): value is PlanRefusal {
  return value != null && typeof value === "object" && "reason" in value && "status" in value;
}

/** Whether a library folder is there to work in: a drive that's gone leaves
 *  its mount point, or nothing. */
export function folderReachable(folder: string): boolean {
  try {
    return existsSync(folder) && statSync(folder).isDirectory();
  } catch {
    return false;
  }
}
