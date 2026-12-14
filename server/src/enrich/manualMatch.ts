import { randomUUID } from "node:crypto";
import path from "node:path";
import type { Database } from "../sqlite.js";
import { resolveCover } from "../cover/extract.js";
import { forgetMatchesByHand, recordMatchesByHand, releaseByHand, type ReleaseByHand } from "../match/byHand.js";
import { recordArtistCredit } from "../match/evidence.js";
import { recomputeOffThread } from "../recompute.js";
import { computeDiff, type FieldDiff } from "../tagwrite/diff.js";
import { unwritableReason, type TagFields } from "../tagwrite/fields.js";
import { refreshAfterWrite } from "../tagwrite/refresh.js";
import { writeTagWriteRow } from "../tagwrite/rows.js";
import { broadcast } from "../ws.js";
import { applyMatchedArtistCredit } from "./artistCredit.js";
import { applyCredits, recordIsrc, recordReleaseFields } from "./credits.js";
import { storeReleaseGenres } from "./genres.js";
import { fetchReleaseDetail, lookupRecording, type MbReleaseDetail, type MbReleaseTrack } from "./mbClient.js";
import { enqueueCoverArtLookupIfNeeded } from "./queue.js";
import { pairAlbumWithRelease, type AlbumFile, type Pairing } from "./releasePairing.js";
import { applyMatch } from "./worker.js";

// Issue #272: the way out for a recording MusicBrainz couldn't match on its
// own. Nothing was saved to pick from, so the person finds the track on
// musicbrainz.org and pastes its link (or bare MBID) into the maintenance
// view. One lookup confirms the recording exists, and then it goes through
// applyMatch, the same write a confident automatic match and a resolved
// ambiguous one already use.
//
// Recordings only. A release link would mean guessing which of its tracks
// this file is, and assignTracks' duration fallback has no tolerance, so a
// wrong guess would be written as silently as a right one. Issue #594 takes
// a release on an album's details instead, below, where the owner sees the
// pairing before anything is written.

const MBID = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
const BARE_MBID = new RegExp(`^${MBID}$`, "i");
// Any musicbrainz.org host (beta., www.), scheme optional, and anything
// after the MBID ignored: the recording page's own tabs (/fingerprints) and
// tracking queries land there too.
const MB_URL = new RegExp(`^(?:https?://)?(?:[a-z0-9-]+\\.)*musicbrainz\\.org/([a-z-]+)/(${MBID})(?:[/?#].*)?$`, "i");

export type MusicBrainzReference = { entity: string; mbid: string };

// A bare MBID is taken to be what the caller asks for: a recording, unless
// it says otherwise. If it's really another entity's ID, the lookup simply
// finds nothing.
export function parseMusicBrainzReference(input: string, bareAs = "recording"): MusicBrainzReference | null {
  const text = input.trim();
  if (BARE_MBID.test(text)) return { entity: bareAs, mbid: text.toLowerCase() };
  const url = MB_URL.exec(text);
  return url ? { entity: url[1].toLowerCase(), mbid: url[2].toLowerCase() } : null;
}

/** `nodeId` is the recording the track is on now: its own, or one that
 *  already had the ID, which applyMatch folds it into (#667). */
export type ManualMatchResult = { ok: true; mbid: string; nodeId: number } | { ok: false; status: 400 | 404 | 422; error: string };

function presentFilesOn(db: Database, recordingNodeId: number): number[] {
  return (
    db.prepare("SELECT id FROM files WHERE recording_node_id = ? AND missing_since IS NULL").all(recordingNodeId) as { id: number }[]
  ).map((r) => r.id);
}

/** Issue #594: a match the owner picked from Library health, a candidate
 *  or a pasted recording, kept as theirs, so a rescan doesn't undo it and
 *  no automatic match replaces it (match/byHand.ts). The track keeps the
 *  album's release, if one was set by hand.
 *
 *  Returns the recording the files are on afterwards (#667): this one, or
 *  the one applyMatch moved them to because it already had the ID. */
export function applyRecordingByHand(db: Database, nodeId: number, mbid: string, confidence: number): number {
  return db.transaction(() => {
    const files = presentFilesOn(db, nodeId);
    // Every file, a missing one included: applyMatch moves them all.
    const anyFile = db.prepare("SELECT id FROM files WHERE recording_node_id = ? ORDER BY id LIMIT 1").get(nodeId) as
      | { id: number }
      | undefined;
    applyMatch(db, nodeId, mbid, confidence, { byHand: true });
    const kept = db
      .prepare(
        `SELECT file_id AS fileId, release_mbid AS mbid, release_group_mbid AS groupMbid, release_title AS title
           FROM matches_by_hand WHERE file_id = ?`,
      )
      .get(files[0] ?? -1) as ({ fileId: number } & ReleaseByHand) | undefined;
    recordMatchesByHand(
      db,
      files.map((fileId) => ({ fileId, recordingMbid: mbid })),
      kept?.mbid ? { mbid: kept.mbid, groupMbid: kept.groupMbid, title: kept.title } : null,
    );
    if (!anyFile) return nodeId;
    return (db.prepare("SELECT recording_node_id AS id FROM files WHERE id = ?").get(anyFile.id) as { id: number }).id;
  })();
}

// The error strings are shown on the card as they are.
export async function matchRecordingByHand(db: Database, nodeId: number, input: string): Promise<ManualMatchResult> {
  const reference = parseMusicBrainzReference(input);
  if (!reference) return { ok: false, status: 400, error: "That isn't a MusicBrainz recording link or ID." };
  if (reference.entity === "release" || reference.entity === "release-group") {
    return {
      ok: false,
      status: 422,
      error: "That's a release link. Open the track on that release and paste its recording link.",
    };
  }
  if (reference.entity !== "recording") {
    return { ok: false, status: 422, error: `That links to a MusicBrainz ${reference.entity}, not a recording.` };
  }

  // Throws on a network failure or a MusicBrainz error, which the route
  // reports as such rather than as "no such recording".
  const recording = await lookupRecording(reference.mbid);
  if (!recording) return { ok: false, status: 404, error: "MusicBrainz has no recording with that ID." };

  // Confidence 1: a person looked at it and said so, which is as sure as
  // this pipeline ever gets.
  const landed = applyRecordingByHand(db, nodeId, recording.mbid, 1);
  return { ok: true, mbid: recording.mbid, nodeId: landed };
}

/* ---- Issue #594: an album's release, set by hand -------------------------- */

/* The owner pastes a release link (or a bare ID) into an album's details.
 * The release is fetched once (the click's one MusicBrainz request) and its
 * tracks paired with the album's files (releasePairing.ts). The review shows
 * the pairing, the IDs it will write and the files it can't write to, and
 * nothing changes until it's applied. Applying asks MusicBrainz nothing
 * more: the release kept from the review gives every placed track its
 * recording, credits, ISRC and artist credit, and the album its release
 * details, and only the cover is left to the queue.
 *
 * Titles and artist names stay as tagged. The IDs go into the files through
 * tag writes listed under Library health → Tag writes, where each can be
 * reverted; a file in a format Legato can't write keeps its match in the
 * database alone. #135's question, whether an automatic match's IDs belong
 * in the files, stays open: only a match made by hand writes them. */

type AlbumFileRow = {
  id: number;
  file_path: string;
  recording_node_id: number;
  disc_no: number | null;
  track_no: number | null;
  duration_ms: number | null;
  tags_raw: string | null;
  node_title: string;
};

function albumFiles(db: Database, albumId: number): AlbumFileRow[] {
  return db
    .prepare(
      `SELECT DISTINCT f.id, f.file_path, f.recording_node_id, f.disc_no, f.track_no, f.duration_ms, f.tags_raw, n.title AS node_title
         FROM edges e JOIN files f ON f.recording_node_id = e.from_node JOIN nodes n ON n.id = f.recording_node_id
        WHERE e.to_node = ? AND e.type = 'appears_on' AND f.missing_since IS NULL
        ORDER BY f.disc_no, f.track_no, f.id`,
    )
    .all(albumId) as AlbumFileRow[];
}

function taggedTitle(row: AlbumFileRow): string {
  try {
    const tags = JSON.parse(row.tags_raw ?? "null") as { title?: string | null } | null;
    if (tags?.title) return tags.title;
  } catch {}
  return row.node_title;
}

// The IDs one placed file is written: its recording and its artists, the
// release, its group and the album's artists. Left out where MusicBrainz
// has none.
function idsFor(detail: MbReleaseDetail, track: MbReleaseTrack): TagFields {
  const ids: TagFields = { mbRecordingId: track.recordingMbid, mbReleaseId: detail.mbid };
  if (detail.releaseGroupMbid) ids.mbReleaseGroupId = detail.releaseGroupMbid;
  if (track.artistIds && track.artistIds.length > 0) ids.mbArtistIds = track.artistIds;
  if (detail.artistIds && detail.artistIds.length > 0) ids.mbAlbumArtistIds = detail.artistIds;
  return ids;
}

function formatWord(filePath: string): string {
  const ext = path.extname(filePath).slice(1).toUpperCase();
  return ext === "MP4" ? "M4A" : ext;
}

type PlannedWrite = { fileId: number; diff: FieldDiff[] };
type SkippedFile = { fileId: number; path: string; reason: string };

// The IDs each placed file takes, as tag writes, and the files left out
// and why. A file that already carries every ID needs no write.
function planWrites(files: Map<number, AlbumFileRow>, detail: MbReleaseDetail, pairing: Pairing) {
  const writes: PlannedWrite[] = [];
  const skipped: SkippedFile[] = [];
  for (const { fileId, track } of pairing.placed) {
    const file = files.get(fileId)!;
    const unwritable = unwritableReason(file.file_path);
    if (unwritable) {
      skipped.push({ fileId, path: file.file_path, reason: `${unwritable}, so its match is kept in Legato alone` });
      continue;
    }
    try {
      const diff = computeDiff(file.file_path, idsFor(detail, track));
      if (diff.length > 0) writes.push({ fileId, diff });
    } catch (err) {
      skipped.push({
        fileId,
        path: file.file_path,
        reason: `Its tags couldn't be read (${err instanceof Error ? err.message : String(err)}), so its match is kept in Legato alone`,
      });
    }
  }
  return { writes, skipped };
}

/** The release an album has now: one set by hand, else the one an
 *  automatic match recorded. */
function currentRelease(db: Database, albumId: number): { mbid: string; title: string | null; byHand: boolean } | null {
  const hand = releaseByHand(db, albumId);
  if (hand) return { mbid: hand.mbid, title: hand.title, byHand: true };
  const row = db
    .prepare(
      `SELECT value FROM field_provenance
        WHERE node_id = ? AND field = 'release_mbid' AND is_active = 1 AND value IS NOT NULL
        ORDER BY id DESC LIMIT 1`,
    )
    .get(albumId) as { value: string } | undefined;
  return row ? { mbid: row.value, title: null, byHand: false } : null;
}

export type ReleaseReview = {
  token: string;
  release: {
    mbid: string;
    title: string | null;
    artist: string | null;
    date: string | null;
    discs: number;
    tracks: number;
  };
  /** The release this replaces, when the album has one. */
  replaces: { mbid: string; title: string | null; byHand: boolean } | null;
  placed: {
    fileId: number;
    title: string;
    disc: number;
    position: number;
    releaseTitle: string | null;
    durationMs: number | null;
    fileDurationMs: number | null;
    by: "number" | "title";
    titleAgrees: boolean;
  }[];
  unplaced: { fileId: number; title: string; disc: number | null; trackNo: number | null; reason: string }[];
  missing: { disc: number; position: number; title: string | null; durationMs: number | null }[];
  writes: { fileCount: number; formats: string[]; skipped: SkippedFile[] };
};

type Proposal = {
  albumId: number;
  detail: MbReleaseDetail;
  pairing: Pairing;
  writes: PlannedWrite[];
  at: number;
};

// A review is kept until it's applied or for half an hour, so applying it
// asks MusicBrainz nothing more. A restart forgets it, and the owner looks
// the release up again.
const REVIEW_KEPT_MS = 30 * 60_000;
const MOST_REVIEWS_KEPT = 20;
const proposals = new Map<string, Proposal>();

function keepProposal(proposal: Proposal): string {
  const now = Date.now();
  for (const [token, kept] of proposals) if (now - kept.at > REVIEW_KEPT_MS) proposals.delete(token);
  while (proposals.size >= MOST_REVIEWS_KEPT) proposals.delete(proposals.keys().next().value!);
  const token = randomUUID();
  proposals.set(token, proposal);
  return token;
}

export type ReleaseReviewResult = { ok: true; review: ReleaseReview } | { ok: false; status: 400 | 404 | 422; error: string };

/** The review of a release pasted into an album's details: one request to
 *  MusicBrainz, and nothing written. */
export async function reviewReleaseByHand(db: Database, albumId: number, input: string): Promise<ReleaseReviewResult> {
  const reference = parseMusicBrainzReference(input, "release");
  if (!reference) {
    return { ok: false, status: 400, error: "That isn't a MusicBrainz release link or ID. Paste a link that starts musicbrainz.org/release/." };
  }
  if (reference.entity === "release-group") {
    return {
      ok: false,
      status: 422,
      error: "That's a release group, which is every edition at once. Open the edition you have and paste its release link.",
    };
  }
  if (reference.entity === "recording") {
    return { ok: false, status: 422, error: "That's a single recording. Open the release this album is and paste its link." };
  }
  if (reference.entity !== "release") {
    return { ok: false, status: 422, error: `That links to a MusicBrainz ${reference.entity}. Paste the link of the release this album is.` };
  }

  const files = albumFiles(db, albumId);
  if (files.length === 0) return { ok: false, status: 422, error: "This album has no files to match." };

  // Throws on a network failure or a MusicBrainz error, which the route
  // reports as such.
  const detail = await fetchReleaseDetail(reference.mbid);
  if (!detail) {
    return {
      ok: false,
      status: 404,
      error: "MusicBrainz has no release with that ID. If you copied a recording's or a release group's ID, paste the release's link instead.",
    };
  }
  if (detail.tracks.length === 0) return { ok: false, status: 422, error: "MusicBrainz lists no tracks on that release." };

  const byId = new Map(files.map((f) => [f.id, f]));
  const albumTracks: AlbumFile[] = files.map((f) => ({
    fileId: f.id,
    title: taggedTitle(f),
    discNo: f.disc_no,
    trackNo: f.track_no,
    durationMs: f.duration_ms,
  }));
  const pairing = pairAlbumWithRelease(albumTracks, detail.tracks, detail.mediumCount ?? 1);
  const { writes, skipped } = planWrites(byId, detail, pairing);
  const discs = Math.max(detail.mediumCount ?? 1, 1);

  const token = keepProposal({ albumId, detail, pairing, writes, at: Date.now() });
  const titleOf = new Map(albumTracks.map((t) => [t.fileId, t.title]));
  return {
    ok: true,
    review: {
      token,
      release: {
        mbid: detail.mbid,
        title: detail.title ?? null,
        artist: detail.artistCredit ?? null,
        date: detail.date ?? null,
        discs,
        tracks: detail.tracks.length,
      },
      replaces: currentRelease(db, albumId),
      // In the release's order, whichever way each was placed.
      placed: [...pairing.placed]
        .sort((a, b) => a.track.absolutePosition - b.track.absolutePosition)
        .map(({ fileId, track, by, titleAgrees }) => ({
          fileId,
          title: titleOf.get(fileId)!,
          disc: track.mediumPosition,
          position: track.position,
          releaseTitle: track.title ?? null,
          durationMs: track.durationMs,
          fileDurationMs: byId.get(fileId)!.duration_ms,
          by,
          titleAgrees,
        })),
      unplaced: pairing.unplaced.map(({ fileId, reason }) => ({
        fileId,
        title: titleOf.get(fileId)!,
        disc: byId.get(fileId)!.disc_no,
        trackNo: byId.get(fileId)!.track_no,
        reason,
      })),
      missing: pairing.missing.map((t) => ({ disc: t.mediumPosition, position: t.position, title: t.title ?? null, durationMs: t.durationMs })),
      writes: {
        fileCount: writes.length,
        formats: [...new Set(writes.map((w) => formatWord(byId.get(w.fileId)!.file_path)))],
        skipped,
      },
    },
  };
}

export type ReleaseApplied = {
  placed: number;
  written: number;
  failed: { fileId: number; path: string; error: string }[];
  /** Files whose IDs, read back after the write, weren't what was written. */
  notReadBack: { fileId: number; path: string }[];
};
export type ReleaseApplyResult = { ok: true; applied: ReleaseApplied } | { ok: false; status: 404 | 409 | 410; error: string };

// The release-level facts recordReleaseFields keeps. An album given another
// release stops showing the old one's.
const RELEASE_FIELDS = [
  "release_mbid",
  "release_group_mbid",
  "status",
  "country",
  "barcode",
  "asin",
  "disambiguation",
  "language",
  "script",
  "format",
  "label_name",
  "catalog_number",
  "first_release_date",
];

/** Applies a review: every placed track's recording, as a match made by
 *  hand, the album's release, and the IDs written into the files. */
export async function applyReleaseByHand(db: Database, albumId: number, token: string): Promise<ReleaseApplyResult> {
  const proposal = proposals.get(token);
  if (!proposal || Date.now() - proposal.at > REVIEW_KEPT_MS) {
    proposals.delete(token);
    return { ok: false, status: 410, error: "That review has expired. Look the release up again." };
  }
  if (proposal.albumId !== albumId) return { ok: false, status: 409, error: "That review is for another album." };
  proposals.delete(token);

  const { detail, pairing } = proposal;
  const release: ReleaseByHand = { mbid: detail.mbid, groupMbid: detail.releaseGroupMbid, title: detail.title ?? null };

  // Files can go missing or leave the album between the review and now.
  const present = new Map(albumFiles(db, albumId).map((f) => [f.id, f]));
  const placed = pairing.placed.filter((p) => present.has(p.fileId));
  if (placed.length === 0) return { ok: false, status: 409, error: "None of the files the review placed are on this album now." };

  // A cover the Cover Art Archive gave for the release the album had.
  const archiveCoverOf = resolveCover(db, albumId)?.source === "caa" ? (currentRelease(db, albumId)?.mbid ?? null) : undefined;

  db.transaction(() => {
    for (const { fileId, track } of placed) {
      const nodeId = (db.prepare("SELECT recording_node_id AS id FROM files WHERE id = ?").get(fileId) as { id: number }).id;
      applyMatch(db, nodeId, track.recordingMbid, 1, { byHand: true });
      // Its own lookup, should one still be waiting, has nothing to add.
      db.prepare(
        `UPDATE enrich_jobs SET status = 'done', updated_at = datetime('now')
          WHERE node_id = ? AND job_type = 'recording_lookup' AND status IN ('queued', 'error')`,
      ).run(nodeId);
    }
    // A release set before, on a file this one doesn't place, no longer
    // says what that file is. A track matched on its own keeps its match.
    const placedIds = new Set(placed.map((p) => p.fileId));
    const replaced = (
      db
        .prepare(
          `SELECT h.file_id AS id FROM matches_by_hand h
            WHERE h.release_mbid IS NOT NULL AND h.file_id IN (${[...present.keys()].map(() => "?").join(",")})`,
        )
        .all(...present.keys()) as { id: number }[]
    )
      .map((r) => r.id)
      .filter((id) => !placedIds.has(id));
    forgetMatchesByHand(db, replaced);
    recordMatchesByHand(
      db,
      placed.map((p) => ({ fileId: p.fileId, recordingMbid: p.track.recordingMbid })),
      release,
    );

    db.prepare(
      `UPDATE field_provenance SET is_active = 0, updated_at = datetime('now')
        WHERE node_id = ? AND is_active = 1 AND field IN (${RELEASE_FIELDS.map(() => "?").join(",")})`,
    ).run(albumId, ...RELEASE_FIELDS);
    recordReleaseFields(db, albumId, detail);
    // #678: the release group's genres and its artists', from the same answer.
    storeReleaseGenres(db, detail);
  })();

  // What the release says about each recording, from the same response.
  for (const { track } of placed) {
    const node = db.prepare("SELECT id FROM nodes WHERE type = 'recording' AND mbid = ?").get(track.recordingMbid) as
      | { id: number }
      | undefined;
    if (!node) continue;
    db.transaction(() => {
      applyCredits(db, node.id, track.credits);
      recordIsrc(db, node.id, track.isrc);
      recordArtistCredit(db, node.id, track.artistCredit ?? null);
    })();
    // Splits a joined artist line by the credit just kept (#273), and
    // leaves the names as tagged.
    applyMatchedArtistCredit(db, track.recordingMbid, undefined);
    broadcast("hygiene:changed", { nodeId: node.id });
  }

  // The cover: an album with art of its own keeps it. One whose cover came
  // from the Cover Art Archive for another release gets this one's instead,
  // through the queue at its usual rate (worker.ts reads this release's
  // group first).
  if (archiveCoverOf !== undefined && archiveCoverOf !== detail.mbid) {
    db.prepare("DELETE FROM cover_art WHERE node_id = ? AND source = 'caa'").run(albumId);
  }
  if (!resolveCover(db, albumId)) enqueueCoverArtLookupIfNeeded(db, albumId);

  // The IDs, into every file the review planned a write for. Each write is
  // a row under Library health → Tag writes, written at once (the review
  // was the album's), and revertable there.
  const insert = db.prepare("INSERT INTO tag_writes (file_id, status, diff_json) VALUES (?, 'pending_review', ?) RETURNING id");
  const written: number[] = [];
  const failed: ReleaseApplied["failed"] = [];
  for (const write of proposal.writes) {
    if (!present.has(write.fileId)) continue;
    const diffJson = JSON.stringify(write.diff);
    const row = { id: (insert.get(write.fileId, diffJson) as { id: number }).id, file_id: write.fileId, diff_json: diffJson };
    const result = await writeTagWriteRow(db, row);
    if (result.ok) written.push(write.fileId);
    else failed.push({ fileId: write.fileId, path: present.get(write.fileId)!.file_path, error: result.error });
  }

  // Read back as the scanner reads them (music-metadata), which also stores
  // the files' new tags and keeps their matches (match/collapse.ts).
  if (written.length > 0) {
    await refreshAfterWrite(db, written);
    broadcast("tag-write:written", { fileIds: written });
  } else {
    recomputeOffThread(db)
      .then(() => broadcast("enrich:applied", { kind: "release_match" }))
      .catch((err: unknown) => console.warn(`[release-match] recompute failed: ${err instanceof Error ? err.message : String(err)}`));
  }
  const expected = new Map(placed.map((p) => [p.fileId, p.track.recordingMbid]));
  const notReadBack: ReleaseApplied["notReadBack"] = [];
  for (const fileId of written) {
    const row = db.prepare("SELECT file_path, tags_raw FROM files WHERE id = ?").get(fileId) as { file_path: string; tags_raw: string | null };
    let tags: { mbRecordingId?: string | null; mbReleaseId?: string | null } = {};
    try {
      tags = JSON.parse(row.tags_raw ?? "{}") as typeof tags;
    } catch {}
    if (tags.mbRecordingId !== expected.get(fileId) || tags.mbReleaseId !== detail.mbid) notReadBack.push({ fileId, path: row.file_path });
  }

  broadcast("hygiene:changed", { nodeId: albumId });
  return { ok: true, applied: { placed: placed.length, written: written.length, failed, notReadBack } };
}

/** For the specs: forget every review kept. */
export function forgetReviews(): void {
  proposals.clear();
}
