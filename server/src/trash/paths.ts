import path from "node:path";

// Issue #593: where a deleted track or album waits. One folder at the top of
// each library folder, so a delete is a rename on the filesystem the music is
// already on, never a copy, and the trash is wherever the music is: on the
// external drive with it, or inside the Docker volume it's mounted from.
//
// The name is in scan/junk.ts's list, so the scanner, the watcher and the
// folder suggestions never read it. The folder picker and add music's
// survey already leave out every hidden folder.
export const TRASH_DIR = ".legato-trash";

/** How long something stays in the trash before the server empties it on
 *  its own (cover/sweepSchedule.ts). */
export const TRASH_DAYS = 30;

export function trashFolder(rootPath: string): string {
  return path.join(rootPath, TRASH_DIR);
}

/** Whether `child` is `parent` itself or somewhere under it. */
export function isWithin(parent: string, child: string): boolean {
  const relative = path.relative(parent, child);
  return relative === "" || (!relative.startsWith("..") && !path.isAbsolute(relative));
}

/** Whether `child` is under `parent`, and not `parent` itself. */
export function isStrictlyWithin(parent: string, child: string): boolean {
  return isWithin(parent, child) && path.relative(parent, child) !== "";
}

/** Whether `target`, resolved, is strictly inside `rootPath`'s trash: never
 *  the trash folder itself, and never a path that climbs out of it with
 *  `..`. Everything a delete puts in the trash, everything a restore takes
 *  out of it and everything emptying removes has to be (move.ts,
 *  trash.ts). */
export function isInTrash(rootPath: string, target: string): boolean {
  return isStrictlyWithin(path.resolve(trashFolder(rootPath)), path.resolve(target));
}

/** Whether `target`, resolved, is strictly inside the library folder
 *  `rootPath` and not in its trash: where a delete may take music from and
 *  a restore may put it back. */
export function isInLibraryFolder(rootPath: string, target: string): boolean {
  const resolved = path.resolve(target);
  return isStrictlyWithin(path.resolve(rootPath), resolved) && !isWithin(path.resolve(trashFolder(rootPath)), resolved);
}

/** Where `original` goes in its library folder's trash: the same path under
 *  `.legato-trash/`. */
export function trashPathFor(rootPath: string, original: string): string {
  return path.join(trashFolder(rootPath), path.relative(rootPath, original));
}

/** `name (2).flac`, `Album (3)`: the same place with a number added, for
 *  when something deleted earlier already has the path. */
export function numbered(target: string, n: number, isDir: boolean): string {
  const dir = path.dirname(target);
  const base = path.basename(target);
  const ext = isDir ? "" : path.extname(base);
  const stem = ext ? base.slice(0, -ext.length) : base;
  return path.join(dir, `${stem} (${n})${ext}`);
}

/** A path relative to its library folder, with forward slashes, for the
 *  screen. */
export function shownPath(rootPath: string, filePath: string): string {
  return path.relative(rootPath, filePath).split(path.sep).join("/");
}
