import type { Database } from "../sqlite.js";

// Issue #594: MusicBrainz matches the owner made by hand, kept file by file
// in migration 0059's table. A rescan honours them before any other tier
// (match/collapse.ts), and no automatic match replaces them
// (enrich/worker.ts's applyMatch).

/** A release set on an album by hand: what each of its tracks' rows carry. */
export type ReleaseByHand = { mbid: string; groupMbid: string | null; title: string | null };

/** The recording a match made by hand gave this file, or null. */
export function recordingByHand(db: Database, fileId: number): string | null {
  const row = db.prepare("SELECT recording_mbid FROM matches_by_hand WHERE file_id = ?").get(fileId) as
    | { recording_mbid: string }
    | undefined;
  return row?.recording_mbid ?? null;
}

/** Whether a file on this recording was matched by hand. */
export function matchedByHand(db: Database, recordingNodeId: number): boolean {
  return (
    db
      .prepare("SELECT 1 FROM matches_by_hand h JOIN files f ON f.id = h.file_id WHERE f.recording_node_id = ? LIMIT 1")
      .get(recordingNodeId) != null
  );
}

/** The release set by hand on an album, read through its tracks' files,
 *  the newest decision first. Null when none of its tracks has one. */
export function releaseByHand(db: Database, releaseNodeId: number): ReleaseByHand | null {
  const row = db
    .prepare(
      `SELECT h.release_mbid AS mbid, h.release_group_mbid AS groupMbid, h.release_title AS title
         FROM edges e JOIN files f ON f.recording_node_id = e.from_node
         JOIN matches_by_hand h ON h.file_id = f.id
        WHERE e.to_node = ? AND e.type = 'appears_on' AND h.release_mbid IS NOT NULL
        ORDER BY h.decided_at DESC, h.rowid DESC
        LIMIT 1`,
    )
    .get(releaseNodeId) as ReleaseByHand | undefined;
  return row ?? null;
}

/** Keeps a match made by hand for each file, replacing one it had. */
export function recordMatchesByHand(
  db: Database,
  matches: readonly { fileId: number; recordingMbid: string }[],
  release: ReleaseByHand | null,
): void {
  const upsert = db.prepare(
    `INSERT INTO matches_by_hand (file_id, recording_mbid, release_mbid, release_group_mbid, release_title)
     VALUES (?, ?, ?, ?, ?)
     ON CONFLICT (file_id) DO UPDATE SET
       recording_mbid = excluded.recording_mbid, release_mbid = excluded.release_mbid,
       release_group_mbid = excluded.release_group_mbid, release_title = excluded.release_title,
       decided_at = datetime('now')`,
  );
  for (const { fileId, recordingMbid } of matches) {
    upsert.run(fileId, recordingMbid, release?.mbid ?? null, release?.groupMbid ?? null, release?.title ?? null);
  }
}

/** Forgets the matches made by hand of these files. */
export function forgetMatchesByHand(db: Database, fileIds: readonly number[]): void {
  const remove = db.prepare("DELETE FROM matches_by_hand WHERE file_id = ?");
  for (const fileId of fileIds) remove.run(fileId);
}
