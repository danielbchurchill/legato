import { readdirSync, statSync, type Dirent } from "node:fs";
import path from "node:path";
import { TRASH_DIR } from "../trash/paths.js";
import { nfc, type RootSurvey } from "./plan.js";

// What's already in a library root, for import planning (#529): its artist
// folders and their album folders, and the files in an album folder an
// import would add to. Hidden folders are left out, as the scan leaves them
// out, and so is the trash (#593) by name, in case a library's own folders
// are ever shown hidden ones: a deleted album waiting in it is gone, and
// mustn't count as already there.

function isFolder(parent: string, entry: Dirent): boolean {
  if (entry.isDirectory()) return true;
  if (!entry.isSymbolicLink()) return false;
  try {
    return statSync(path.join(parent, entry.name)).isDirectory();
  } catch {
    return false;
  }
}

function subfolders(folder: string): string[] {
  let entries: Dirent[];
  try {
    entries = readdirSync(folder, { withFileTypes: true });
  } catch {
    return [];
  }
  return entries
    .filter((entry) => !entry.name.startsWith(".") && entry.name !== TRASH_DIR && isFolder(folder, entry))
    .map((entry) => nfc(entry.name))
    .sort();
}

export function surveyRoot(rootPath: string): RootSurvey {
  return new Map(subfolders(rootPath).map((artist) => [artist, subfolders(path.join(rootPath, artist))]));
}

/** Every file under `<root>/<destination>`, relative to it with forward
 * slashes. `destination` is an "Artist/Album" pair from surveyRoot, so it
 * can't climb out of the root; this checks anyway. */
export function albumContents(rootPath: string, destination: string): string[] {
  const base = path.resolve(rootPath, destination);
  if (!base.startsWith(path.resolve(rootPath) + path.sep)) return [];
  if (path.relative(rootPath, base).split(path.sep)[0] === TRASH_DIR) return [];
  const found: string[] = [];
  const walk = (folder: string, prefix: string) => {
    let entries: Dirent[];
    try {
      entries = readdirSync(folder, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (entry.name === TRASH_DIR) continue;
      const relative = prefix ? `${prefix}/${entry.name}` : entry.name;
      if (entry.isDirectory()) walk(path.join(folder, entry.name), relative);
      else found.push(nfc(relative));
    }
  };
  walk(base, "");
  return found;
}
