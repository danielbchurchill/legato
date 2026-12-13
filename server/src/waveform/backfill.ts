import type { Database } from "../sqlite.js";
import { isCached, writePeaks } from "./store.js";
import { computePeaks } from "./decode.js";

export type WaveformBackfillProgress = {
  filesConsidered: number;
  peaksComputed: number;
  skipped: number;
  failures: number;
};

// A real ffmpeg decode of the whole track — 0.5-2.5s per file measured
// against the real /mnt/music library, not the cheap embedded-picture read
// cover art needed. Running that inline for every already-scanned file the
// first time this feature ships would add minutes to what's normally an
// instant no-op re-scan. scan/scanner.ts's inline ensurePeaksForFile call
// stays (a single newly-added file is a fine cost to pay inline, same as
// cover art), but backfilling an *existing* library needs the same
// separate, resumable, non-blocking tool cover/backfill.ts already
// established the shape for.
// B-4: a real ffmpeg decode failure (Leopard-Skin Pill-Box Hat.flac, noted
// in session 6) only ever reached a console.warn — a file that scans fine
// and will not play was invisible to the one screen built to surface
// exactly that. Persisted through field_provenance the same way
// worker.ts's recordProvenance already tracks per-node state: a failure
// writes the error as `value`, a later success writes NULL, and
// hygiene.ts's worklist query (MAX(id) per node) reads whichever happened
// most recently — self-clearing if Daniel re-encodes the file and backfill
// runs again, with no separate "is this still broken" check needed.
//
// #666: the row is the track's, but a track merged from two copies has two
// files, and the failure is one of them. So the outcome is the track's,
// over all its files on the disk: a failure of any one is kept, with that
// file's path as the note so the worklist shows it against the right file,
// and a later copy decoding in the same run doesn't hide it. A track whose
// files all have cached waveforms (proof each decoded) clears a failure it
// still carries: that's a bad copy deleted, or re-encoded and scanned, and
// before this the skip left its error standing for good.
function recordDecodeOutcome(db: Database, recordingNodeId: number, failure: { error: string; filePath: string } | null): void {
  db.prepare(
    "INSERT INTO field_provenance (node_id, field, value, source, note) VALUES (?, 'decode_error', ?, 'local', ?)",
  ).run(recordingNodeId, failure?.error ?? null, failure?.filePath ?? null);
}

function carriesFailure(db: Database, recordingNodeId: number): boolean {
  const latest = db
    .prepare("SELECT value FROM field_provenance WHERE node_id = ? AND field = 'decode_error' ORDER BY id DESC LIMIT 1")
    .get(recordingNodeId) as { value: string | null } | undefined;
  return latest?.value != null;
}

type BackfillFile = { id: number; file_path: string; file_hash: string; recording_node_id: number };

export async function backfillWaveforms(
  db: Database,
  onProgress?: (progress: WaveformBackfillProgress) => void,
): Promise<WaveformBackfillProgress> {
  // A track's files together, so its outcome is written once they're all
  // done.
  const files = db
    .prepare(
      `SELECT id, file_path, file_hash, recording_node_id FROM files
        WHERE missing_since IS NULL AND file_hash IS NOT NULL ORDER BY recording_node_id, id`,
    )
    .all() as BackfillFile[];

  const progress: WaveformBackfillProgress = { filesConsidered: 0, peaksComputed: 0, skipped: 0, failures: 0 };

  let track: { nodeId: number; decoded: boolean; failure: { error: string; filePath: string } | null } | null = null;
  const finishTrack = () => {
    if (!track) return;
    if (track.failure) recordDecodeOutcome(db, track.nodeId, track.failure);
    else if (track.decoded || carriesFailure(db, track.nodeId)) recordDecodeOutcome(db, track.nodeId, null);
  };

  for (const file of files) {
    if (track == null || track.nodeId !== file.recording_node_id) {
      finishTrack();
      track = { nodeId: file.recording_node_id, decoded: false, failure: null };
    }
    const current = track;
    progress.filesConsidered++;

    if (await isCached(file.file_hash)) {
      progress.skipped++;
      onProgress?.(progress);
      continue;
    }

    try {
      const peaks = await computePeaks(file.file_path);
      await writePeaks(file.file_hash, peaks);
      current.decoded = true;
      progress.peaksComputed++;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      current.failure ??= { error: message, filePath: file.file_path };
      progress.failures++;
      console.warn(`waveform backfill failed for ${file.file_path}: ${message}`);
    }

    onProgress?.(progress);
  }
  finishTrack();

  return progress;
}
