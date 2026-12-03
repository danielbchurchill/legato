import { accessSync, constants, lstatSync, mkdirSync, readdirSync, renameSync, rmdirSync, statSync, unlinkSync } from "node:fs";
import path from "node:path";
import { isInLibraryFolder, isInTrash, isStrictlyWithin, numbered, trashFolder, trashPathFor } from "./paths.js";

// Issue #593: the renames a delete and a restore make, and the checks that
// come before any of them. Every check runs first, for every move, so a
// folder that can't be written refuses with the reason before anything
// moves. Then the renames run one after another, and a rename that fails
// puts back every one made before it, newest first: an album is all in the
// trash or all where it was, never half and half. Each rename is within one
// filesystem (checked), so each is all or nothing itself.

export type Move = { rootPath: string; from: string; to: string; isDir: boolean };

export type MoveRefusal = { status: number; reason: string; error: string };

function errorCode(err: unknown): string | undefined {
  return (err as NodeJS.ErrnoException | undefined)?.code;
}

/** Why a folder can't be written to, in words, or null if it can. */
function unwritable(folder: string): string | null {
  try {
    accessSync(folder, constants.W_OK);
    return null;
  } catch (err) {
    const code = errorCode(err);
    if (code === "EROFS") return `${folder} is on a read-only drive or mount`;
    if (code === "ENOENT") return `${folder} isn't there`;
    return `Legato isn't allowed to change ${folder}`;
  }
}

/** The nearest folder that exists at or above `folder`. */
function nearestExisting(folder: string): string {
  let current = folder;
  for (;;) {
    try {
      if (statSync(current).isDirectory()) return current;
    } catch {}
    const up = path.dirname(current);
    if (up === current) return current;
    current = up;
  }
}

function exists(target: string): boolean {
  try {
    lstatSync(target);
    return true;
  } catch {
    return false;
  }
}

function readOnly(reason: string, doing: "delete" | "restore"): MoveRefusal {
  const what = doing === "delete" ? "nothing was moved to the trash" : "nothing was put back";
  return { status: 409, reason: "read_only", error: `${reason}, so ${what}.` };
}

/** Where each move goes in its library folder's trash: its own path under
 *  `.legato-trash/`, or that with a number when something deleted earlier
 *  is already there. */
export function trashDestinations(moves: { rootPath: string; from: string; isDir: boolean }[]): Move[] {
  const taken = new Set<string>();
  return moves.map((move) => {
    const base = trashPathFor(move.rootPath, move.from);
    let to = base;
    for (let n = 2; exists(to) || taken.has(to); n++) to = numbered(base, n, move.isDir);
    taken.add(to);
    return { ...move, to };
  });
}

/** A move that isn't where a move has to be, in words, or null if it is:
 *  its library side strictly inside its library folder (and not in the
 *  trash), its trash side strictly inside that folder's trash. Checked by
 *  every rename, whichever way it goes, before anything moves: a file the
 *  library has under the wrong root, or a trash row that was edited or
 *  restored from an old backup, never moves anything outside them. */
function outOfPlace(move: Move, doing: "delete" | "restore"): MoveRefusal | null {
  const what = doing === "delete" ? "nothing was moved to the trash" : "nothing was put back";
  if (!isInLibraryFolder(move.rootPath, move.from)) {
    return {
      status: 409,
      reason: "outside_library",
      error: `${move.from} isn't inside its library folder ${move.rootPath}, so ${what}.`,
    };
  }
  if (!isInTrash(move.rootPath, move.to)) {
    return {
      status: 409,
      reason: "outside_trash",
      error: `${move.to} isn't inside ${trashFolder(move.rootPath)}, so ${what}.`,
    };
  }
  return null;
}

/** Everything a delete needs before it moves anything: every move from
 *  inside its library folder into its trash, each library folder there, the
 *  trash and every folder a move leaves writable, and every move on its
 *  library folder's own drive. */
export function checkDeleteMoves(moves: Move[]): MoveRefusal | null {
  for (const move of moves) {
    const misplaced = outOfPlace(move, "delete");
    if (misplaced) return misplaced;
  }
  const roots = [...new Set(moves.map((m) => m.rootPath))];
  for (const root of roots) {
    let rootStat;
    try {
      rootStat = statSync(root);
    } catch {
      return {
        status: 409,
        reason: "root_unreachable",
        error: `${root} isn't there right now. If it's on a drive, check the drive is connected.`,
      };
    }
    const trash = trashFolder(root);
    const problem = unwritable(exists(trash) ? trash : root);
    if (problem) return readOnly(problem, "delete");
    for (const move of moves.filter((m) => m.rootPath === root)) {
      let source;
      try {
        source = lstatSync(move.from);
      } catch {
        return { status: 409, reason: "changed", error: `${move.from} has gone since this was worked out. Try again.` };
      }
      if (source.dev !== rootStat.dev) {
        return {
          status: 409,
          reason: "other_drive",
          error: `${move.from} is on a different drive from ${root}, so it can't be moved into its trash.`,
        };
      }
      const leaving = unwritable(path.dirname(move.from));
      if (leaving) return readOnly(leaving, "delete");
      // Moving a folder to another parent rewrites its "..", which needs
      // the folder itself writable (Linux).
      if (move.isDir) {
        const itself = unwritable(move.from);
        if (itself) return readOnly(itself, "delete");
      }
      const arriving = unwritable(nearestExisting(path.dirname(move.to)));
      if (arriving) return readOnly(arriving, "delete");
    }
  }
  return null;
}

/** Everything a restore needs before it moves anything: every move from
 *  inside the trash back inside its library folder, each library folder
 *  there, each thing still in the trash, nothing in its old place, and every
 *  folder involved writable. */
export function checkRestoreMoves(moves: Move[]): MoveRefusal | null {
  for (const move of moves) {
    const misplaced = outOfPlace(move, "restore");
    if (misplaced) return misplaced;
  }
  for (const move of moves) {
    try {
      if (!statSync(move.rootPath).isDirectory()) throw new Error("not a folder");
    } catch {
      return {
        status: 409,
        reason: "root_unreachable",
        error: `${move.rootPath} isn't there right now. If it's on a drive, check the drive is connected.`,
      };
    }
    if (!exists(move.to)) {
      return { status: 409, reason: "gone_from_trash", error: `${move.to} isn't in the trash any more.` };
    }
    if (exists(move.from)) {
      return {
        status: 409,
        reason: "in_the_way",
        error: `Something is already at ${move.from}, so it can't be put back there.`,
      };
    }
    const leaving = unwritable(path.dirname(move.to));
    if (leaving) return readOnly(leaving, "restore");
    if (move.isDir) {
      const itself = unwritable(move.to);
      if (itself) return readOnly(itself, "restore");
    }
    const arriving = unwritable(nearestExisting(path.dirname(move.from)));
    if (arriving) return readOnly(arriving, "restore");
  }
  return null;
}

/** Folders made for a move, outermost first, so a rollback can take back the
 *  ones it left empty. */
function makeParents(folder: string, made: string[]): void {
  const missing: string[] = [];
  let current = folder;
  while (!exists(current)) {
    missing.unshift(current);
    const up = path.dirname(current);
    if (up === current) break;
    current = up;
  }
  mkdirSync(folder, { recursive: true });
  made.push(...missing);
}

/** Renames each `from` to `to` (or back, `reverse`), all or none: a failure
 *  puts back what was done, newest first, removes any folder it made and
 *  left empty, and throws the first error. */
export function renameAll(moves: Move[], reverse = false): void {
  const done: Move[] = [];
  const made: string[] = [];
  try {
    for (const move of moves) {
      const [source, target] = reverse ? [move.to, move.from] : [move.from, move.to];
      makeParents(path.dirname(target), made);
      renameSync(source, target);
      done.push(move);
    }
  } catch (err) {
    const stuck: string[] = [];
    for (const move of done.reverse()) {
      const [source, target] = reverse ? [move.to, move.from] : [move.from, move.to];
      try {
        renameSync(target, source);
      } catch {
        stuck.push(target);
      }
    }
    for (const folder of made.reverse()) {
      try {
        rmdirSync(folder);
      } catch {}
    }
    if (stuck.length > 0) {
      // Put back as far as it would go. Said in full, since only a person
      // can sort out what the filesystem refused twice.
      throw new Error(`${(err as Error).message}; and couldn't put back ${stuck.join(", ")}`);
    }
    throw err;
  }
}

/** Takes away `folder` and each folder above it that is left empty, up to
 *  `stop` (never `stop` itself). A folder holding only Finder's .DS_Store
 *  counts as empty. "A folder left empty is removed, and its artist folder
 *  after it." */
export function removeEmptyFolders(folder: string, stop: string): void {
  let current = folder;
  while (isStrictlyWithin(stop, current)) {
    let entries: string[];
    try {
      entries = readdirSync(current);
    } catch {
      return;
    }
    if (entries.some((name) => name !== ".DS_Store")) return;
    try {
      if (entries.length > 0) unlinkSync(path.join(current, ".DS_Store"));
      rmdirSync(current);
    } catch {
      return;
    }
    current = path.dirname(current);
  }
}
