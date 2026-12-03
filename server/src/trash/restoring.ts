import { isWithin } from "./paths.js";

// Issue #593: what a restore is putting back right now, a file or an album's
// folder. The restore scans those files into the library itself, and the
// watcher sees them arrive too: two scans of one new file can both find no
// row and both insert, and the second fails. So the watcher leaves a file
// under one of these to the restore (scan/watcher.ts). Once the restore has
// finished, an event that arrives late finds the file's row and changes
// nothing.

const restoring = new Set<string>();

export function startRestoring(paths: string[]): () => void {
  for (const p of paths) restoring.add(p);
  return () => {
    for (const p of paths) restoring.delete(p);
  };
}

export function isBeingRestored(filePath: string): boolean {
  for (const p of restoring) if (isWithin(p, filePath)) return true;
  return false;
}
