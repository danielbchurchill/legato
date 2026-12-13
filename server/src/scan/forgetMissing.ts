import { lstatSync } from "node:fs";
import type { Database } from "../sqlite.js";
import { PLAYBACK_FILE_ORDER } from "../playbackFile.js";
import { playTotal } from "../playCounts.js";
import { removeWithReferences } from "../trash/forget.js";
import { folderReachable } from "../trash/plan.js";

// Issue #666: a missing file whose track still has a copy on the disk,
// taken out of the library.
//
// A scan marks a file that's gone as missing and never removes its row, so
// a file that comes back (a drive plugged in again) is the same file, with
// its plays. That leaves no way out for a copy that's gone for good: after
// "Possible duplicates → Merge" put two copies on one track and the weaker
// one was deleted by hand, the track plays the copy that's left and the dead
// row stays on Library health's Missing files for good. A delete can't help,
// because it takes the whole track with every copy (trash/plan.ts).
//
// Forgetting takes only the file's row. What points at it moves to the copy
// that's left, the one playback picks first (playbackFile.ts), or goes with
// it, by what it means:
//
//   plays                 move: they're the track's, so its count holds
//   imported_track_facts  move, unless that copy has its own for the source
//   matches_by_hand       move, unless that copy has its own: the match was
//                         made for the track, and the track is still matched
//                         by hand only while one of its files carries one
//   tag_writes            go: an edit of a file that's gone, which can be
//                         neither written nor reverted
//   merge_overrides       go: which track this file belongs on
//   cover_art             stays, its origin_file_id cleared by SQLite: the
//                         art is kept by its hash, and the track keeps it
//
// Anything a later migration points at a file goes with it, as a delete's
// does (trash/forget.ts). The track, its favourites and its playlist entries
// are keyed by node and aren't touched. A track whose only copies are
// missing isn't forgotten here: that's the track's own delete, which keeps
// what a person made of it for a restore.
//
// Nothing on the disk changes. A file that's back where it was, or one
// whose library folder can't be reached (a drive that isn't connected), is
// refused: it may only be away.

export type ForgetReason = "not_found" | "not_missing" | "back_on_disk" | "folder_away" | "last_copy";
export type ForgetRefusal = { status: number; reason: ForgetReason; error: string };

export type ForgottenCopy = {
  fileId: number;
  recordingId: number;
  /** The copy that's left, which its plays and facts moved to. */
  keptFileId: number;
  /** How many plays moved: an imported total counts in full (playCounts.ts). */
  plays: number;
};

export type Skipped = { fileId: number; reason: ForgetReason; error: string };

export type ForgetOutcome = { forgotten: ForgottenCopy[]; skipped: Skipped[] };

const REFUSALS: Record<ForgetReason, Omit<ForgetRefusal, "reason">> = {
  not_found: { status: 404, error: "That file isn't in the library." },
  not_missing: { status: 409, error: "Legato still finds that file, so there's nothing to forget." },
  back_on_disk: { status: 409, error: "It's back where Legato last saw it. Rescan its folder and it leaves the list." },
  folder_away: {
    status: 409,
    error: "Its library folder can't be reached, so it may only be on a drive that isn't connected. Connect it and rescan instead.",
  },
  last_copy: { status: 409, error: "It's the track's only copy. Delete the track instead." },
};

function refusal(reason: ForgetReason): ForgetRefusal {
  return { reason, ...REFUSALS[reason] };
}

export function isForgetRefusal(value: unknown): value is ForgetRefusal {
  return value != null && typeof value === "object" && "reason" in value && "status" in value;
}

type MissingRow = { id: number; recording_node_id: number; file_path: string; root_path: string };

const MISSING_ROWS = `SELECT f.id, f.recording_node_id, f.file_path, r.path AS root_path
  FROM files f JOIN library_roots r ON r.id = f.library_root_id
  WHERE f.missing_since IS NOT NULL`;

const HAS_COPY_ON_DISK = `EXISTS (SELECT 1 FROM files o WHERE o.recording_node_id = f.recording_node_id AND o.missing_since IS NULL)`;

function onDisk(filePath: string): boolean {
  try {
    return lstatSync(filePath).isFile();
  } catch {
    return false;
  }
}

/** Why the disk says not to forget this file now, or null. The folder's
 *  reachability is asked once per folder. */
function diskSays(row: MissingRow, reachable: Map<string, boolean>): ForgetReason | null {
  let folder = reachable.get(row.root_path);
  if (folder === undefined) {
    folder = folderReachable(row.root_path);
    reachable.set(row.root_path, folder);
  }
  if (!folder) return "folder_away";
  if (onDisk(row.file_path)) return "back_on_disk";
  return null;
}

/** Forgets the rows the disk agreed to, in one transaction. Each is read
 *  again inside it, since a scan may have found the file or its copy went
 *  missing since. */
function forgetRows(db: Database, rows: MissingRow[]): ForgetOutcome {
  const current = db.prepare("SELECT recording_node_id, missing_since FROM files WHERE id = ?");
  const copyLeft = db.prepare(
    `SELECT id FROM files WHERE recording_node_id = ? AND missing_since IS NULL ORDER BY ${PLAYBACK_FILE_ORDER} LIMIT 1`,
  );
  const countPlays = db.prepare(`SELECT COALESCE(${playTotal()}, 0) AS n FROM plays WHERE file_id = ?`);
  const movePlays = db.prepare("UPDATE plays SET file_id = ? WHERE file_id = ?");
  const moveFacts = db.prepare(
    `INSERT OR IGNORE INTO imported_track_facts (file_id, source, rating, date_added, imported_at)
     SELECT ?, source, rating, date_added, imported_at FROM imported_track_facts WHERE file_id = ?`,
  );
  const moveMatch = db.prepare(
    `INSERT OR IGNORE INTO matches_by_hand (file_id, recording_mbid, release_mbid, release_group_mbid, release_title, decided_at)
     SELECT ?, recording_mbid, release_mbid, release_group_mbid, release_title, decided_at FROM matches_by_hand WHERE file_id = ?`,
  );

  return db.transaction((): ForgetOutcome => {
    const forgotten: ForgottenCopy[] = [];
    const skipped: Skipped[] = [];
    for (const row of rows) {
      const now = current.get(row.id) as { recording_node_id: number; missing_since: string | null } | undefined;
      const reason: ForgetReason | null = !now ? "not_found" : now.missing_since == null ? "not_missing" : null;
      const kept = now && !reason ? (copyLeft.get(now.recording_node_id) as { id: number } | undefined) : undefined;
      if (reason || !now || !kept) {
        const why = reason ?? "last_copy";
        skipped.push({ fileId: row.id, reason: why, error: REFUSALS[why].error });
        continue;
      }
      const plays = (countPlays.get(row.id) as { n: number }).n;
      movePlays.run(kept.id, row.id);
      moveFacts.run(kept.id, row.id);
      moveMatch.run(kept.id, row.id);
      forgotten.push({ fileId: row.id, recordingId: now.recording_node_id, keptFileId: kept.id, plays });
    }
    removeWithReferences(
      db,
      "files",
      forgotten.map((f) => f.fileId),
    );
    return { forgotten, skipped };
  })();
}

/** Forgets one missing file whose track has another copy on the disk. */
export function forgetMissingCopy(db: Database, fileId: number): ForgottenCopy | ForgetRefusal {
  const row = db.prepare(`SELECT f.id, f.recording_node_id, f.file_path, f.missing_since, r.path AS root_path
      FROM files f JOIN library_roots r ON r.id = f.library_root_id WHERE f.id = ?`).get(fileId) as
    | (MissingRow & { missing_since: string | null })
    | undefined;
  if (!row) return refusal("not_found");
  if (row.missing_since == null) return refusal("not_missing");
  const fromDisk = diskSays(row, new Map());
  if (fromDisk) return refusal(fromDisk);
  const outcome = forgetRows(db, [row]);
  return outcome.forgotten[0] ?? refusal(outcome.skipped[0]?.reason ?? "not_found");
}

/** Every missing file whose track has another copy on the disk, worked out
 *  now: what "forget N missing copies" forgets after a duplicate clean-up.
 *  One that's back on the disk, or whose folder can't be reached, is
 *  skipped and said. */
export function forgetEveryMissingCopy(db: Database): ForgetOutcome {
  const rows = db.prepare(`${MISSING_ROWS} AND ${HAS_COPY_ON_DISK} ORDER BY f.id`).all() as MissingRow[];
  const reachable = new Map<string, boolean>();
  const skipped: Skipped[] = [];
  const agreed: MissingRow[] = [];
  for (const row of rows) {
    const reason = diskSays(row, reachable);
    if (reason) skipped.push({ fileId: row.id, reason, error: REFUSALS[reason].error });
    else agreed.push(row);
  }
  if (agreed.length === 0) return { forgotten: [], skipped };
  const outcome = forgetRows(db, agreed);
  return { forgotten: outcome.forgotten, skipped: [...skipped, ...outcome.skipped] };
}
