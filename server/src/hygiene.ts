import { existsSync } from "node:fs";
import type { Database } from "./sqlite.js";
import { parseFile } from "music-metadata";
import { PLAYBACK_FILE_ORDER } from "./playbackFile.js";
import { cachePath } from "./waveform/store.js";

export type WorklistItem =
  | {
      type: "fuzzy_pending";
      fileId: number;
      filePath: string;
      nodeId: number;
      nodeTitle: string;
      candidateNodeId: number;
      candidateTitle: string;
    }
  | {
      type: "enrichment_flag";
      nodeId: number;
      nodeTitle: string;
      /** #667: the track's artist and album, by the rule the rest of the app
       *  names them (the lowest performed_by and appears_on edges), so the
       *  row can search MusicBrainz for it. */
      artist: string | null;
      album: string | null;
      albumId: number | null;
      note: string | null;
      updatedAt: string;
    }
  | {
      type: "missing_file";
      fileId: number;
      filePath: string;
      nodeId: number;
      nodeTitle: string;
      missingSince: string;
      /** How many of the track's other files are on the disk (#666): with
       *  one or more, this file can be forgotten; with none, it's the
       *  track's last copy, and the track's own delete is the way out. */
      copiesOnDisk: number;
    }
  | { type: "wont_decode"; fileId: number; filePath: string; nodeId: number; nodeTitle: string; error: string; updatedAt: string };

// Aggregates every "needs a human" signal already produced elsewhere in
// the pipeline: tier-3 fuzzy candidates (M2, never auto-merged),
// enrichment ambiguity/no-match/malformed-tag flags (M7, recorded via
// field_provenance), and files that vanished from disk (M1, marked
// rather than deleted, until someone forgets them: scan/forgetMissing.ts).
export function getWorklist(db: Database, typeFilter?: string): WorklistItem[] {
  const items: WorklistItem[] = [];

  if (!typeFilter || typeFilter === "fuzzy_pending") {
    const rows = db
      .prepare(
        `SELECT f.id AS file_id, f.file_path, n.id AS node_id, n.title AS node_title,
                c.id AS candidate_node_id, c.title AS candidate_title
         FROM files f
         JOIN nodes n ON n.id = f.recording_node_id
         JOIN nodes c ON c.id = f.fuzzy_candidate_node_id
         WHERE f.match_source = 'fuzzy_pending'`,
      )
      .all() as {
      file_id: number;
      file_path: string;
      node_id: number;
      node_title: string;
      candidate_node_id: number;
      candidate_title: string;
    }[];
    for (const r of rows) {
      items.push({
        type: "fuzzy_pending",
        fileId: r.file_id,
        filePath: r.file_path,
        nodeId: r.node_id,
        nodeTitle: r.node_title,
        candidateNodeId: r.candidate_node_id,
        candidateTitle: r.candidate_title,
      });
    }
  }

  if (!typeFilter || typeFilter === "enrichment_flag") {
    // Only the latest mbid provenance row per node — enrichment can retry,
    // and an old flag shouldn't linger after a newer attempt superseded
    // it. Filtered on value IS NULL, not a confidence threshold: M-3's
    // weighted scorer means a genuinely successful match's own confidence
    // is now anywhere from ~0.35 (textSearch.ts's MIN_CONFIDENCE floor) to
    // 1.0, not a clean always-exactly-1 — a `confidence < 1` filter here
    // would flag most real matches as needing attention. applyMatch always
    // writes a real mbid as `value`; every "needs a human" outcome
    // (ambiguous/no_match/malformed tag/no artist tag) always writes null.
    //
    // #272: only recordings, and only ones still without an MBID. This list
    // is for matching tracks, so an artist or release node has nothing to
    // act on here, and a recording that has since got nodes.mbid (a rescan
    // that read an MBID tag, say) is already matched whatever its last
    // enrichment attempt said.
    //
    // #667: with the track's artist and album, which the row's MusicBrainz
    // search needs, named as GET /nodes and the gaps list name them.
    const rows = db
      .prepare(
        `SELECT fp.node_id, n.title AS node_title, fp.note, fp.updated_at,
                (SELECT an.title FROM edges e JOIN nodes an ON an.id = e.to_node
                  WHERE e.from_node = fp.node_id AND e.type = 'performed_by'
                  ORDER BY e.id LIMIT 1) AS artist,
                al.id AS album_id, al.title AS album
         FROM field_provenance fp
         JOIN nodes n ON n.id = fp.node_id
         LEFT JOIN nodes al ON al.id = (
           SELECT e.to_node FROM edges e
            WHERE e.from_node = fp.node_id AND e.type = 'appears_on'
            ORDER BY e.id LIMIT 1
         )
         WHERE fp.field = 'mbid' AND fp.value IS NULL
           AND n.type = 'recording' AND n.mbid IS NULL
           AND fp.id = (
             SELECT MAX(fp2.id) FROM field_provenance fp2
             WHERE fp2.node_id = fp.node_id AND fp2.field = 'mbid'
           )`,
      )
      .all() as {
      node_id: number;
      node_title: string;
      note: string | null;
      updated_at: string;
      artist: string | null;
      album_id: number | null;
      album: string | null;
    }[];
    for (const r of rows) {
      items.push({
        type: "enrichment_flag",
        nodeId: r.node_id,
        nodeTitle: r.node_title,
        artist: r.artist,
        album: r.album,
        albumId: r.album_id,
        note: r.note,
        updatedAt: r.updated_at,
      });
    }
  }

  if (!typeFilter || typeFilter === "missing_file") {
    const rows = db
      .prepare(
        `SELECT f.id AS file_id, f.file_path, n.id AS node_id, n.title AS node_title, f.missing_since,
                (SELECT COUNT(*) FROM files o
                  WHERE o.recording_node_id = f.recording_node_id AND o.missing_since IS NULL) AS copies_on_disk
         FROM files f JOIN nodes n ON n.id = f.recording_node_id
         WHERE f.missing_since IS NOT NULL`,
      )
      .all() as {
      file_id: number;
      file_path: string;
      node_id: number;
      node_title: string;
      missing_since: string;
      copies_on_disk: number;
    }[];
    for (const r of rows) {
      items.push({
        type: "missing_file",
        fileId: r.file_id,
        filePath: r.file_path,
        nodeId: r.node_id,
        nodeTitle: r.node_title,
        missingSince: r.missing_since,
        copiesOnDisk: r.copies_on_disk,
      });
    }
  }

  if (!typeFilter || typeFilter === "wont_decode") items.push(...wontDecode(db));

  return items;
}

/* B-4: a real ffmpeg decode failure (waveform/backfill.ts) used to only
 * reach a console.warn — a file that scans fine and will not play was
 * invisible to the one screen built to surface exactly that. Same
 * latest-row-per-node-per-field pattern as enrichment_flag above, just
 * filtered the other direction: a failure writes the error as `value`, a
 * later successful decode writes NULL, so the most recent row is whichever
 * actually happened last.
 *
 * The row is the track's, but the failure was one file's (#666). A track
 * merged from two copies, whose bad copy was then deleted, used to show its
 * error against the good copy for good: the backfill skips a file whose
 * waveform is cached, so nothing wrote the NULL. So the row is shown
 * against a file of the track that's on the disk and has no cached waveform
 * (a cached one is proof it decoded), and only the one that failed when the
 * row names it: since #666 the backfill keeps the failed file's path as the
 * note. An older row's note is its error again, and names no file. With no
 * such file, there's no row. */
function decodedBefore(fileHash: string | null): boolean {
  return fileHash != null && existsSync(cachePath(fileHash));
}

function wontDecode(db: Database): WorklistItem[] {
  const flagged = db
    .prepare(
      `SELECT fp.node_id, n.title AS node_title, fp.value, fp.note, fp.updated_at
       FROM field_provenance fp
       JOIN nodes n ON n.id = fp.node_id
       WHERE fp.field = 'decode_error' AND fp.value IS NOT NULL
         AND fp.id = (
           SELECT MAX(fp2.id) FROM field_provenance fp2
           WHERE fp2.node_id = fp.node_id AND fp2.field = 'decode_error'
         )`,
    )
    .all() as { node_id: number; node_title: string; value: string; note: string | null; updated_at: string }[];
  const onDisk = db.prepare("SELECT id, file_path, file_hash FROM files WHERE recording_node_id = ? AND missing_since IS NULL ORDER BY id");

  const items: WorklistItem[] = [];
  for (const r of flagged) {
    const named = r.note != null && r.note !== r.value ? r.note : null;
    const files = onDisk.all(r.node_id) as { id: number; file_path: string; file_hash: string | null }[];
    const file = files.find((f) => (named == null || f.file_path === named) && !decodedBefore(f.file_hash));
    if (!file) continue;
    items.push({
      type: "wont_decode",
      fileId: file.id,
      filePath: file.file_path,
      nodeId: r.node_id,
      nodeTitle: r.node_title,
      error: r.value,
      updatedAt: r.updated_at,
    });
  }
  return items;
}

/* ---- A possible duplicate, side by side (#469) ------------------------------ */

export type DuplicateFile = {
  id: number;
  path: string;
  format: string | null;
  bitrate: number | null;
  sampleRate: number | null;
  /** Read from the file's header when asked: the scan doesn't keep it. Null
   *  for a lossy file, which has none, or a file that can't be read. */
  bitDepth: number | null;
  size: number;
  missing: boolean;
};

export type DuplicatePair = {
  /** The file a merge would move onto the other track. */
  file: DuplicateFile;
  /** The files already on the track it would join. */
  candidate: DuplicateFile[];
  /** The file the merged track would play, by playbackFile.ts's rule; null
   *  when none of them is on disk. */
  playsAfterMerge: number | null;
  /** Why that one: its bitrate is the highest, the bitrates tie (or aren't
   *  known) and it's the one Legato found first, or it's the only one on
   *  disk. */
  reason: "bitrate" | "first" | "only" | null;
};

export type ReadBitDepth = (path: string) => Promise<number | null>;

/* music-metadata reads only the header for this: no duration scan, no
 * cover. */
export async function readBitDepth(path: string): Promise<number | null> {
  try {
    const { format } = await parseFile(path, { duration: false, skipCovers: true });
    return format.bitsPerSample ?? null;
  } catch {
    return null;
  }
}

type FileRow = {
  id: number;
  file_path: string;
  format: string | null;
  bitrate: number | null;
  sample_rate: number | null;
  file_size: number;
  missing_since: string | null;
};

/** The two sides of a possible duplicate, for the card that asks whether to
 * merge them. Null when the file isn't a pending fuzzy match any more. */
export async function getDuplicatePair(
  db: Database,
  fileId: number,
  bitDepthOf: ReadBitDepth = readBitDepth,
): Promise<DuplicatePair | null> {
  const pending = db
    .prepare("SELECT fuzzy_candidate_node_id AS candidate FROM files WHERE id = ? AND match_source = 'fuzzy_pending'")
    .get(fileId) as { candidate: number | null } | undefined;
  if (!pending || pending.candidate == null) return null;

  const columns = "id, file_path, format, bitrate, sample_rate, file_size, missing_since";
  const file = db.prepare(`SELECT ${columns} FROM files WHERE id = ?`).get(fileId) as FileRow;
  const candidate = db
    .prepare(`SELECT ${columns} FROM files WHERE recording_node_id = ? AND id != ? ORDER BY ${PLAYBACK_FILE_ORDER}`)
    .all(pending.candidate, fileId) as FileRow[];

  // The same ORDER BY POST /queue/resolve plays by, over the files the
  // merged track would have.
  const all = [file, ...candidate];
  const ranked = db
    .prepare(
      `SELECT id, bitrate FROM files WHERE id IN (${all.map(() => "?").join(", ")}) AND missing_since IS NULL
       ORDER BY ${PLAYBACK_FILE_ORDER}`,
    )
    .all(...all.map((f) => f.id)) as { id: number; bitrate: number | null }[];
  const winner = ranked[0] ?? null;
  const runnerUp = ranked[1] ?? null;
  const reason =
    winner == null
      ? null
      : runnerUp == null
        ? "only"
        : winner.bitrate != null && (runnerUp.bitrate == null || winner.bitrate > runnerUp.bitrate)
          ? "bitrate"
          : "first";

  const describe = async (row: FileRow): Promise<DuplicateFile> => ({
    id: row.id,
    path: row.file_path,
    format: row.format,
    bitrate: row.bitrate,
    sampleRate: row.sample_rate,
    bitDepth: row.missing_since == null ? await bitDepthOf(row.file_path) : null,
    size: row.file_size,
    missing: row.missing_since != null,
  });
  return {
    file: await describe(file),
    candidate: await Promise.all(candidate.map(describe)),
    playsAfterMerge: winner?.id ?? null,
    reason,
  };
}
