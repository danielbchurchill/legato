import type { Database } from "../sqlite.js";
import { coverTargetNode, recordCover, resolveCover } from "../cover/extract.js";
import { storeCover } from "../cover/store.js";
import { computeFingerprint } from "../match/fingerprint.js";
import { stripDiscSuffix } from "../match/albumIdentity.js";
import { matchedByHand, releaseByHand } from "../match/byHand.js";
import { broadcast } from "../ws.js";
import { libraryChanged } from "../libraryRevision.js";
import { ACOUSTID_API_KEY } from "../config.js";
import { lookupFingerprint } from "./acoustid.js";
import { looksLikeMultipleArtists, pickArtistMatch } from "./artistName.js";
import { fetchCaaFrontImage } from "./coverArchive.js";
import { fetchArtistImage } from "./deezer.js";
import { recordDescription } from "./descriptions.js";
import {
  fetchArtistMemberRelations,
  fetchReleaseDetail,
  fetchUrlRelations,
  lookupReleaseGroupForRecording,
  searchArtist,
  searchRecording,
  searchRelease,
  type MbUrlRelation,
  type RecordingSearchInput,
} from "./mbClient.js";
import { fetchDescriptionFromRelations } from "./wikipedia.js";
import { applyCredits, recordIsrc, recordReleaseFields } from "./credits.js";
import { applyMatchedArtistCredit, processArtistCreditLookup } from "./artistCredit.js";
import { releaseSettledLookups } from "./artistCreditQueue.js";
import { processGenreLookup, storeGenres, storeReleaseGenres, takeGenresLanded } from "./genres.js";
import { applyMemberRelations } from "./members.js";
import {
  enqueueArtistImageLookupIfNeeded,
  enqueueArtistMemberLookupIfNeeded,
  enqueueCoverArtLookupIfNeeded,
  enqueueDescriptionLookupIfNeeded,
  isArtistInBound,
  isMemberLookupArtist,
} from "./queue.js";
import { assignTracks, pickBestRelease, scoreReleaseCandidate, type LocalAlbumInput, type LocalTrack } from "./releaseMatch.js";
import { looksSuspicious } from "./sanityCheck.js";
import { pickBestMatch, scoreCandidate, type LocalMatchInput } from "./textSearch.js";
import { recomputeOffThread } from "../recompute.js";

const MAX_BACKOFF_SECONDS = 5 * 60;
// AcoustID's own acoustic-match confidence (0-1), not textSearch.ts's
// weighted field score — provisional, same as the similarity feature
// weights, since this can't be tuned against real results in an
// environment with neither fpcalc nor a client key available (see
// enrich/acoustid.ts). AcoustID/Picard both treat scores below roughly
// this range as too weak to trust unattended.
const MIN_ACOUSTID_SCORE = 0.5;

// An artist MBID resolved from a name and MusicBrainz's own relevance ranking,
// and nothing else. Not 1: unlike recordReleaseFields' release-level facts
// (which MusicBrainz asserts about a release this library has already matched),
// this is the outcome of a search with one weak signal to go on. High enough to
// act on, low enough that a later stronger source should win.
const ARTIST_NAME_MATCH_CONFIDENCE = 0.8;

// Recorded on every descriptions row so a second provider can be added later
// without anything downstream having to guess where existing prose came from.
const DESCRIPTION_SOURCE = "wikipedia";

type EnrichJobType =
  | "recording_lookup"
  | "cover_art_lookup"
  | "artist_image_lookup"
  | "description_lookup"
  | "artist_member_lookup"
  | "artist_credit_lookup"
  | "genre_lookup";

type EnrichJob = { id: number; node_id: number; job_type: EnrichJobType; attempts: number };

function getNextDueJob(db: Database): EnrichJob | undefined {
  return db
    .prepare(
      `SELECT id, node_id, job_type, attempts FROM enrich_jobs
       WHERE status IN ('queued','error') AND next_attempt_at <= datetime('now')
       ORDER BY priority DESC, id ASC
       LIMIT 1`,
    )
    .get() as EnrichJob | undefined;
}

type SearchInput = LocalMatchInput & RecordingSearchInput & { albumartist: string | null; releaseNodeId: number | null };

// M-2: everything the local tags already hold, not just title/artist —
// album, track number, total tracks and date all feed the widened
// MusicBrainz query and, for whatever comes back, M-3's weighted scorer.
// albumartist feeds M-6's release search specifically — the *track*
// artist (a featured guest, say) isn't necessarily who the album search
// should be scoped to. Issue #465: the album is searched for by its title
// without a disc suffix, which is how MusicBrainz titles a release, and
// tryAlbumMatch groups the files on this recording's album node.
function getSearchInput(db: Database, nodeId: number): SearchInput | null {
  const node = db.prepare("SELECT title FROM nodes WHERE id = ?").get(nodeId) as { title: string } | undefined;
  if (!node) return null;

  const file = db
    .prepare("SELECT tags_raw FROM files WHERE recording_node_id = ? ORDER BY id LIMIT 1")
    .get(nodeId) as { tags_raw: string | null } | undefined;
  const tags = file?.tags_raw
    ? (JSON.parse(file.tags_raw) as {
        artist?: string | null;
        album?: string | null;
        albumartist?: string | null;
        trackNo?: number | null;
        totalTracks?: number | null;
        releaseDate?: string | null;
      })
    : null;
  if (!tags?.artist) return null;

  const recording = db.prepare("SELECT canonical_duration_ms FROM recordings WHERE node_id = ?").get(nodeId) as
    | { canonical_duration_ms: number | null }
    | undefined;
  const release = db
    .prepare("SELECT to_node FROM edges WHERE from_node = ? AND type = 'appears_on' ORDER BY source != 'local', id LIMIT 1")
    .get(nodeId) as { to_node: number } | undefined;

  return {
    title: node.title,
    artist: tags.artist,
    albumartist: tags.albumartist ?? null,
    album: tags.album ? stripDiscSuffix(tags.album).title : null,
    releaseNodeId: release?.to_node ?? null,
    trackNo: tags.trackNo ?? null,
    totalTracks: tags.totalTracks ?? null,
    date: tags.releaseDate ?? null,
    durationMs: recording?.canonical_duration_ms ?? null,
  };
}

function recordProvenance(
  db: Database,
  nodeId: number,
  value: string | null,
  confidence: number,
  note: string | null,
): void {
  db.prepare(
    "INSERT INTO field_provenance (node_id, field, value, source, confidence, note) VALUES (?, 'mbid', ?, 'musicbrainz', ?, ?)",
  ).run(nodeId, value, confidence, note);
}

// Mirrors tier 1's local-mbid collapse (match/collapse.ts) but keyed by an
// enrichment-discovered mbid instead of one already embedded in tags: if a
// node already canonical for this mbid exists, repoint every file
// currently on this node to it; otherwise this node becomes canonical.
// Exported for routes/hygiene.ts (M-5): resolving an ambiguous match from
// the maintenance view writes the chosen mbid through this exact path,
// not a separate one — a manually-resolved match should behave
// identically to a confident automatic one everywhere downstream.
//
// Issue #594: except that nothing automatic replaces a match made by hand.
// A recording one of whose files the owner matched by hand
// (match/byHand.ts) is left as it is unless `byHand` says this is another
// decision of theirs. A lookup queued before the decision, or one already
// waiting on MusicBrainz when it was made, lands here and changes nothing.
export function applyMatch(
  db: Database,
  nodeId: number,
  mbid: string,
  confidence: number,
  { byHand = false }: { byHand?: boolean } = {},
): void {
  if (!byHand && matchedByHand(db, nodeId)) return;
  const canonical = db
    .prepare("SELECT id FROM nodes WHERE type = 'recording' AND mbid = ? AND id != ?")
    .get(mbid, nodeId) as { id: number } | undefined;

  if (canonical) {
    db.prepare(
      "UPDATE files SET recording_node_id = ?, match_source = 'mbid', match_confidence = ? WHERE recording_node_id = ?",
    ).run(canonical.id, confidence, nodeId);
    // Two recordings became one, so GET /stats counts one track fewer
    // (libraryRevision.ts). Sent by runDueJobs, below, not here.
    foldsUnsent = true;
  } else {
    db.prepare("UPDATE nodes SET mbid = ?, updated_at = datetime('now') WHERE id = ?").run(mbid, nodeId);
    db.prepare("UPDATE files SET match_source = 'mbid', match_confidence = ? WHERE recording_node_id = ?").run(
      confidence,
      nodeId,
    );
  }

  recordProvenance(db, nodeId, mbid, confidence, null);
  // Any candidates left over from a previous ambiguous attempt no longer
  // apply — this node has a real match now.
  db.prepare("DELETE FROM match_candidates WHERE node_id = ?").run(nodeId);

  // A confident mbid on the recording is the only thing that makes a
  // Cover Art Archive lookup possible at all (it resolves through the
  // release the recording belongs to) — only worth queuing when that
  // release doesn't already have art from a faster source (embedded,
  // folder, or a manual override).
  const releaseNodeId = coverTargetNode(db, nodeId);
  if (releaseNodeId !== nodeId && !resolveCover(db, releaseNodeId)) {
    enqueueCoverArtLookupIfNeeded(db, releaseNodeId);
  }
}

type SiblingFile = { fileId: number; nodeId: number; trackNo: number | null; discNo: number | null; durationMs: number | null };

// Every currently-unmatched file on this album — the group M-6's single
// release lookup resolves at once instead of issuing one independent search
// per file. Issue #465: the files on the album node this recording's
// appears_on edge points at, which match/edges.ts filed by the album rule
// (match/albumIdentity.ts), so every disc of a set is in the group and
// another artist's album of the same title isn't.
function findUnmatchedAlbumSiblings(db: Database, releaseNodeId: number): SiblingFile[] {
  const rows = db
    .prepare(
      `SELECT DISTINCT f.id AS fileId, f.recording_node_id AS nodeId, f.tags_raw AS tagsRaw,
              r.canonical_duration_ms AS durationMs
       FROM edges e
       JOIN files f ON f.recording_node_id = e.from_node
       JOIN recordings r ON r.node_id = f.recording_node_id
       WHERE e.to_node = ? AND e.type = 'appears_on'
         AND f.match_source != 'mbid' AND f.missing_since IS NULL
       ORDER BY f.id`,
    )
    .all(releaseNodeId) as { fileId: number; nodeId: number; tagsRaw: string | null; durationMs: number | null }[];

  const siblings: SiblingFile[] = [];
  for (const row of rows) {
    let tags: { trackNo?: number | null; discNo?: number | null } = {};
    try {
      tags = row.tagsRaw ? (JSON.parse(row.tagsRaw) as typeof tags) : {};
    } catch {}
    siblings.push({
      fileId: row.fileId,
      nodeId: row.nodeId,
      trackNo: tags.trackNo ?? null,
      discNo: tags.discNo ?? null,
      durationMs: row.durationMs,
    });
  }
  return siblings;
}

// M-6: one release lookup instead of N per-recording ones. Only attempted
// when there's an album tag to group on; returns whether the *triggering*
// job's own node got matched this way, so the caller knows whether to
// fall through to the per-recording search still below it. Every sibling
// this resolves along the way (not just the one job that happened to run
// first) gets applied and its own pending job marked done — the actual
// point of grouping by album at all.
async function tryAlbumMatch(db: Database, targetNodeId: number, input: SearchInput): Promise<boolean> {
  if (!input.album || input.releaseNodeId === null) return false;
  // Issue #594: an album whose release the owner set by hand isn't searched
  // for again. A track the release didn't place is looked up on its own, so
  // no other release's details land on the album.
  if (releaseByHand(db, input.releaseNodeId)) return false;

  const siblings = findUnmatchedAlbumSiblings(db, input.releaseNodeId);
  if (siblings.length === 0) return false;

  const releaseCandidates = await searchRelease({
    album: input.album,
    albumartist: input.albumartist ?? input.artist,
    totalTracks: input.totalTracks,
    date: input.date,
  });
  const localAlbum: LocalAlbumInput = {
    album: input.album,
    albumartist: input.albumartist ?? input.artist,
    totalTracks: input.totalTracks,
    releaseType: null,
    date: input.date,
  };
  const best = pickBestRelease(localAlbum, releaseCandidates);
  if (!best) return false;

  const detail = await fetchReleaseDetail(best.mbid);
  if (!detail || detail.tracks.length === 0) return false;

  const localTracks: LocalTrack[] = siblings.map((s) => ({
    fileId: s.fileId,
    trackNo: s.trackNo,
    discNo: s.discNo,
    durationMs: s.durationMs,
  }));
  // Every recording MBID already sitting on a node for this album — the
  // files an earlier pass resolved, which are no longer siblings and so are
  // otherwise invisible to the assignment.
  const alreadyUsedMbids = new Set(
    (
      db
        .prepare(
          `SELECT DISTINCT n.mbid FROM nodes n
             JOIN files f ON f.recording_node_id = n.id
            WHERE n.type = 'recording' AND n.mbid IS NOT NULL AND f.missing_since IS NULL`,
        )
        .all() as { mbid: string }[]
    ).map((r) => r.mbid),
  );
  const assignments = assignTracks(localTracks, detail, alreadyUsedMbids);
  if (assignments.length === 0) return false;

  const confidence = scoreReleaseCandidate(localAlbum, best);
  const fileToNode = new Map(siblings.map((s) => [s.fileId, s.nodeId]));
  // M-8: the same fetchReleaseDetail call that resolves each track's
  // recording MBID already carries its credits/ISRC and the release's own
  // identifiers — join back to it by recording MBID rather than a second
  // request.
  const trackByMbid = new Map(detail.tracks.map((t) => [t.recordingMbid, t]));
  let matchedTarget = false;
  let releaseNodeId: number | null = null;
  for (const { fileId, recordingMbid } of assignments) {
    const nodeId = fileToNode.get(fileId);
    if (nodeId == null) continue;
    applyMatch(db, nodeId, recordingMbid, confidence);
    // Resolved via this album lookup, not its own per-recording search —
    // don't let its own queued job redo the work.
    db.prepare(
      `UPDATE enrich_jobs SET status = 'done', updated_at = datetime('now')
       WHERE node_id = ? AND job_type = 'recording_lookup' AND status IN ('queued','running')`,
    ).run(nodeId);

    const track = trackByMbid.get(recordingMbid);
    if (track) {
      applyCredits(db, nodeId, track.credits);
      recordIsrc(db, nodeId, track.isrc);
      // Issue #273: the artist credit and the credits just applied are what
      // split a line like "Cage The Elephant, Alison Mosshart".
      applyMatchedArtistCredit(db, recordingMbid, track.artistCredit);
    }
    if (releaseNodeId == null) {
      const resolved = coverTargetNode(db, nodeId);
      if (resolved !== nodeId) releaseNodeId = resolved;
    }

    broadcast("hygiene:changed", { nodeId });
    if (nodeId === targetNodeId) matchedTarget = true;
  }

  if (releaseNodeId != null) recordReleaseFields(db, releaseNodeId, detail);
  // #678: the release group's genres and its artists', from the same answer.
  storeReleaseGenres(db, detail);

  return matchedTarget;
}

// M-9: text search's last resort. Reached whenever there was nothing
// useful to search with in the first place (no artist tag, a malformed
// one) or a real search came back with nothing — every case textSearch.ts
// structurally cannot fix, since there's no text signal to weigh. A
// fingerprint doesn't need one: it identifies the recording from the audio
// itself. Quietly returns false (never throws) whenever the tier isn't
// available at all — no local file, fpcalc missing, no duration to send
// AcoustID, no API key configured, or nothing scored high enough to trust.
export async function tryFingerprintMatch(db: Database, nodeId: number): Promise<boolean> {
  const file = db
    .prepare("SELECT file_path FROM files WHERE recording_node_id = ? AND missing_since IS NULL ORDER BY id LIMIT 1")
    .get(nodeId) as { file_path: string } | undefined;
  if (!file) return false;

  const fingerprint = await computeFingerprint(file.file_path);
  if (!fingerprint) return false;

  const recording = db.prepare("SELECT canonical_duration_ms FROM recordings WHERE node_id = ?").get(nodeId) as
    | { canonical_duration_ms: number | null }
    | undefined;
  if (!recording?.canonical_duration_ms) return false; // AcoustID's lookup requires a duration

  const matches = await lookupFingerprint(ACOUSTID_API_KEY, fingerprint, recording.canonical_duration_ms / 1000);
  const best = matches[0];
  if (!best || best.score < MIN_ACOUSTID_SCORE) return false;

  applyMatch(db, nodeId, best.recordingMbid, best.score);
  return true;
}

async function processRecordingLookup(db: Database, job: EnrichJob): Promise<void> {
  // Issue #594: a recording matched by hand since this was queued has its
  // answer, and asking MusicBrainz again could only offer another.
  if (matchedByHand(db, job.node_id)) {
    db.prepare("UPDATE enrich_jobs SET status = 'done', updated_at = datetime('now') WHERE id = ?").run(job.id);
    return;
  }

  const input = getSearchInput(db, job.node_id);
  if (!input) {
    // No artist tag to search with at all — text search structurally can't
    // help, but the audio itself might still identify the file outright.
    if (!(await tryFingerprintMatch(db, job.node_id))) {
      recordProvenance(db, job.node_id, null, 0, "no local artist tag to search with");
    }
    db.prepare("UPDATE enrich_jobs SET status = 'done', updated_at = datetime('now') WHERE id = ?").run(job.id);
    broadcast("hygiene:changed", { nodeId: job.node_id });
    return;
  }

  if (looksSuspicious(input.title) || looksSuspicious(input.artist)) {
    if (!(await tryFingerprintMatch(db, job.node_id))) {
      recordProvenance(db, job.node_id, null, 0, "tag looks malformed — skipped search, needs a hygiene fix first");
    }
    db.prepare("UPDATE enrich_jobs SET status = 'done', updated_at = datetime('now') WHERE id = ?").run(job.id);
    broadcast("hygiene:changed", { nodeId: job.node_id });
    return;
  }

  if (await tryAlbumMatch(db, job.node_id, input)) {
    db.prepare("UPDATE enrich_jobs SET status = 'done', updated_at = datetime('now') WHERE id = ?").run(job.id);
    return;
  }

  const candidates = await searchRecording(input);
  const result = pickBestMatch(candidates, input);

  // Any new attempt supersedes whatever a previous one left behind — a
  // stale candidate list from an earlier, worse-scoring attempt has no
  // business surviving next to this one.
  db.prepare("DELETE FROM match_candidates WHERE node_id = ?").run(job.node_id);

  if (result.outcome === "matched") {
    applyMatch(db, job.node_id, result.mbid, result.confidence);
    applyMatchedArtistCredit(db, result.mbid, candidates.find((c) => c.mbid === result.mbid)?.artistCredit);
  } else if (result.outcome === "ambiguous") {
    // M-5: candidates go in a real table the maintenance view can act on,
    // not just named in the note — the note keeps the count for the log
    // line, since the UUIDs themselves used to be dumped there too, and
    // the frontend was already trimming them back out client-side.
    recordProvenance(db, job.node_id, null, 0, `ambiguous — ${result.candidates.length} tied candidates, needs manual confirmation`);
    const insertCandidate = db.prepare(
      `INSERT INTO match_candidates (node_id, mbid, release_title, release_date, duration_ms, score)
       VALUES (?, ?, ?, ?, ?, ?)`,
    );
    for (const c of result.candidates) {
      const release = c.releases[0];
      // The weighted 0-1 confidence (textSearch.ts's own scoreCandidate),
      // not MusicBrainz's raw 0-100 relevance score — storing the raw
      // score here would both order the picker by exactly the flawed
      // signal M-3 exists to fix (every tied candidate scores 100) and
      // write a nonsense match_confidence if this candidate is later
      // resolved, since applyMatch's confidence parameter is a fraction
      // everywhere else in the app.
      insertCandidate.run(
        job.node_id,
        c.mbid,
        release?.title ?? null,
        release?.date ?? null,
        c.durationMs,
        scoreCandidate(input, c),
      );
    }
  } else if (!(await tryFingerprintMatch(db, job.node_id))) {
    // no_match, and the fingerprint fallback couldn't do any better either.
    recordProvenance(db, job.node_id, null, 0, "no MusicBrainz match found");
  }

  db.prepare("UPDATE enrich_jobs SET status = 'done', updated_at = datetime('now') WHERE id = ?").run(job.id);
  broadcast("hygiene:changed", { nodeId: job.node_id });
}

// job.node_id is a *release* node here, not a recording — see 0014's
// migration note on enrich_jobs.node_id's job_type-dependent meaning.
// Every outcome (already has art, no matched recording to hang a lookup
// off of, no release-group found, CAA has nothing for it) marks the job
// done rather than an error: none of them are transient, so nothing would
// change on a retry.
async function processCoverArtLookup(db: Database, job: EnrichJob): Promise<void> {
  const releaseNodeId = job.node_id;

  if (resolveCover(db, releaseNodeId)) {
    db.prepare("UPDATE enrich_jobs SET status = 'done', updated_at = datetime('now') WHERE id = ?").run(job.id);
    return;
  }

  const recording = db
    .prepare(
      `SELECT n.mbid AS mbid
       FROM edges e JOIN nodes n ON n.id = e.from_node
       WHERE e.to_node = ? AND e.type = 'appears_on' AND n.mbid IS NOT NULL
       LIMIT 1`,
    )
    .get(releaseNodeId) as { mbid: string } | undefined;

  // Issue #594: an album whose release was set by hand takes the cover of
  // that release's group. A recording's first release, which the lookup
  // below goes by, can be another record it's on.
  const releaseGroupMbid =
    releaseByHand(db, releaseNodeId)?.groupMbid ?? (recording ? await lookupReleaseGroupForRecording(recording.mbid) : null);
  const image = releaseGroupMbid ? await fetchCaaFrontImage(releaseGroupMbid) : null;

  if (image) {
    const hash = await storeCover(image.bytes);
    recordCover(db, { nodeId: releaseNodeId, source: "caa", hash, mime: image.mime });
    broadcast("hygiene:changed", { nodeId: releaseNodeId });
  }

  db.prepare("UPDATE enrich_jobs SET status = 'done', updated_at = datetime('now') WHERE id = ?").run(job.id);
}

// Artist MBID, resolved by name and then remembered.
//
// Artist nodes are built from tag text (entities/aggregate.ts) and never carry
// an MBID — only recordings get one, from the match pipeline — so this is the
// hop every artist-level MusicBrainz question has to make first. Stored in
// field_provenance rather than nodes.mbid deliberately: nodes.mbid is identity
// (match/collapse.ts collapses on it), and an MBID resolved from nothing but a
// name is not strong enough to redefine which node a file belongs to. Same
// call recordReleaseFields already makes for release-level identifiers.
//
// Which of the artists sharing a name it actually is comes from
// pickArtistMatch (enrich/artistName.ts), not from taking the first result —
// the note records MusicBrainz's own disambiguation text for whichever one was
// chosen, so the decision is auditable rather than implicit.
async function resolveArtistMbid(db: Database, nodeId: number, name: string): Promise<string | null> {
  const cached = db
    .prepare("SELECT value FROM field_provenance WHERE node_id = ? AND field = 'artist_mbid' ORDER BY id DESC LIMIT 1")
    .get(nodeId) as { value: string | null } | undefined;
  if (cached?.value) return cached.value;

  const match = pickArtistMatch(name, await searchArtist(name));
  if (!match) return null;

  db.prepare(
    "INSERT INTO field_provenance (node_id, field, value, source, confidence, note) VALUES (?, 'artist_mbid', ?, 'musicbrainz', ?, ?)",
  ).run(nodeId, match.mbid, ARTIST_NAME_MATCH_CONFIDENCE, match.disambiguation);
  return match.mbid;
}

// The release-group an album belongs to, which is what carries an album's
// external links (a release is one edition; the article is about the record).
// M-8's album-first match already stores this when it ran, so the common case
// is a table read; otherwise it costs the same recording -> release-group hop
// the Cover Art Archive lookup makes, and is written back so it only ever
// happens once per album.
async function resolveReleaseGroupMbid(db: Database, releaseNodeId: number): Promise<string | null> {
  const cached = db
    .prepare(
      "SELECT value FROM field_provenance WHERE node_id = ? AND field = 'release_group_mbid' ORDER BY id DESC LIMIT 1",
    )
    .get(releaseNodeId) as { value: string | null } | undefined;
  if (cached?.value) return cached.value;

  const recording = db
    .prepare(
      `SELECT n.mbid AS mbid
       FROM edges e JOIN nodes n ON n.id = e.from_node
       WHERE e.to_node = ? AND e.type = 'appears_on' AND n.mbid IS NOT NULL
       LIMIT 1`,
    )
    .get(releaseNodeId) as { mbid: string } | undefined;
  if (!recording) return null;

  const releaseGroupMbid = await lookupReleaseGroupForRecording(recording.mbid);
  if (!releaseGroupMbid) return null;

  db.prepare(
    "INSERT INTO field_provenance (node_id, field, value, source, confidence) VALUES (?, 'release_group_mbid', ?, 'musicbrainz', 1)",
  ).run(releaseNodeId, releaseGroupMbid);
  return releaseGroupMbid;
}

// Issue #321: an artist's photo and description lookups check the bound
// again before any request, as processArtistMemberLookup does. An artist
// can leave it after its lookups were queued, and the prune that removes it
// only runs at the next start, so until then its lookups would still reach
// Deezer and Wikipedia. Its job is deleted, not marked done, so it's queued
// again if the artist comes back inside the bound.
function dropIfPastBound(db: Database, job: EnrichJob): boolean {
  if (isArtistInBound(db, job.node_id)) return false;
  db.prepare("DELETE FROM enrich_jobs WHERE id = ?").run(job.id);
  return true;
}

// job.node_id is an *artist* node here. Every outcome marks the job done:
// a tag that names two artists will still name two artists tomorrow, and
// Deezer not having a photo is an answer, not a failure. Only a thrown
// network error reaches the retry/backoff path below.
async function processArtistImageLookup(db: Database, job: EnrichJob): Promise<void> {
  const finish = () =>
    db.prepare("UPDATE enrich_jobs SET status = 'done', updated_at = datetime('now') WHERE id = ?").run(job.id);

  const node = db.prepare("SELECT title FROM nodes WHERE id = ? AND type = 'artist'").get(job.node_id) as
    | { title: string }
    | undefined;
  if (!node) {
    finish();
    return;
  }

  if (dropIfPastBound(db, job)) return;

  // Art of its own already — a photo from an earlier run, or a manual
  // override, which must never be displaced (cover/extract.ts's PRECEDENCE).
  // The inherited album-art fallback doesn't count: replacing that with a real
  // photograph is the entire point of this job.
  if (resolveCover(db, job.node_id)) {
    finish();
    return;
  }

  if (looksLikeMultipleArtists(node.title)) {
    // Not a failure and not retryable: "Pussy Riot; Slayyyter" is a credit
    // line, and no name search can resolve it to one artist. The done job is
    // the whole record (enqueueOnce never asks again). This used to write a
    // null 'mbid' provenance row, which the hygiene worklist reads as a
    // recording MusicBrainz couldn't match (#272); 0034 removed those rows.
    finish();
    return;
  }

  const image = await fetchArtistImage(node.title);
  if (image) {
    const hash = await storeCover(image.bytes);
    recordCover(db, {
      nodeId: job.node_id,
      source: "artist_image",
      hash,
      mime: image.mime,
      originPath: image.sourceUrl,
    });
    // The canvas is already on screen when this lands, minutes into a queue
    // drain — without an event it would keep drawing the borrowed album cover
    // until the next reload.
    broadcast("enrich:applied", { nodeId: job.node_id, kind: "artist_image" });
  }

  finish();
}

// job.node_id is an artist or release node. Same terminal-outcome policy as
// the artist image above, with the miss written to descriptions (found = 0) so
// nothing re-asks on the next scan.
async function processDescriptionLookup(db: Database, job: EnrichJob): Promise<void> {
  const finish = () =>
    db.prepare("UPDATE enrich_jobs SET status = 'done', updated_at = datetime('now') WHERE id = ?").run(job.id);

  const node = db.prepare("SELECT type, title FROM nodes WHERE id = ?").get(job.node_id) as
    | { type: string; title: string }
    | undefined;
  if (!node) {
    finish();
    return;
  }

  let relations: MbUrlRelation[] = [];
  if (node.type === "artist") {
    if (dropIfPastBound(db, job)) return;
    if (looksLikeMultipleArtists(node.title)) {
      recordDescription(db, job.node_id, DESCRIPTION_SOURCE, null);
      finish();
      return;
    }
    const artistMbid = await resolveArtistMbid(db, job.node_id, node.title);
    // #678: the artist's genres come in the same request.
    if (artistMbid)
      relations = await fetchUrlRelations("artist", artistMbid, (genres) => storeGenres(db, artistMbid, genres));
  } else if (node.type === "release") {
    const releaseGroupMbid = await resolveReleaseGroupMbid(db, job.node_id);
    if (releaseGroupMbid)
      relations = await fetchUrlRelations("release-group", releaseGroupMbid, (genres) =>
        storeGenres(db, releaseGroupMbid, genres),
      );
  } else {
    // Recordings, labels, credits and years get no description: a per-track
    // encyclopedia article rarely exists, and where one does it repeats the
    // album's. Left as an explicit branch rather than a filter at the enqueue
    // site so a job created by hand for the wrong node type does nothing
    // instead of something strange.
    finish();
    return;
  }

  const description = relations.length > 0 ? await fetchDescriptionFromRelations(relations) : null;
  recordDescription(db, job.node_id, DESCRIPTION_SOURCE, description);
  if (description) broadcast("enrich:applied", { nodeId: job.node_id, kind: "description" });

  finish();
}

// job.node_id is an artist node. Every outcome marks the job done, same
// terminal-outcome policy as the artist image/description jobs above: an
// artist tag naming more than one person will still name more than one
// person tomorrow, and MusicBrainz genuinely having no member relations for
// this artist is an answer, not a failure.
//
// Issue #61's confidence call: this reuses resolveArtistMbid's cached
// fuzzy name-match (field_provenance's 'artist_mbid', not the identity-
// grade nodes.mbid a recording match earns) rather than requiring a
// stronger match first. That cache is already how every other artist-level
// MusicBrainz lookup in this file (photo, description) decides which real
// MusicBrainz artist a tag-derived node corresponds to, and a wrong artist
// there produces a wrong photo or a wrong paragraph — a wrong member edge
// is the same class of mistake, not a worse one, so it inherits the same
// tolerance rather than being held to a bar nothing else here meets.
async function processArtistMemberLookup(db: Database, job: EnrichJob): Promise<void> {
  const finish = () =>
    db.prepare("UPDATE enrich_jobs SET status = 'done', updated_at = datetime('now') WHERE id = ?").run(job.id);

  const node = db.prepare("SELECT title FROM nodes WHERE id = ? AND type = 'artist'").get(job.node_id) as
    | { title: string }
    | undefined;
  if (!node) {
    finish();
    return;
  }

  // Issue #269: the bound is checked again here because the library can
  // change between queueing and running. An artist outside it now loses
  // the job rather than having it marked done, so the lookup is queued
  // again if a rescan brings the artist back inside.
  if (!isMemberLookupArtist(db, job.node_id)) {
    db.prepare("DELETE FROM enrich_jobs WHERE id = ?").run(job.id);
    return;
  }

  if (looksLikeMultipleArtists(node.title)) {
    // Same reasoning as the artist image job: a credit-line title like
    // "Pussy Riot; Slayyyter" isn't one artist MusicBrainz can resolve
    // member relations for.
    finish();
    return;
  }

  const artistMbid = await resolveArtistMbid(db, job.node_id, node.title);
  if (!artistMbid) {
    finish();
    return;
  }

  const relations = await fetchArtistMemberRelations(artistMbid, (genres) => storeGenres(db, artistMbid, genres));
  const newArtistNodeIds = applyMemberRelations(db, job.node_id, relations);
  // A member or group discovered just now (findOrCreateNode's node.title
  // collapse means this could also resolve to an *existing* node — one
  // this artist's own recordings already created — in which case nothing
  // new needs enqueueing) gets its photo and description queued
  // immediately, rather than waiting for the next scan's recompute() to
  // notice it. It's inside the bound: this artist passed the check above,
  // and the bound reaches one member_of edge past it.
  for (const newNodeId of newArtistNodeIds) {
    enqueueArtistImageLookupIfNeeded(db, newNodeId);
    enqueueDescriptionLookupIfNeeded(db, newNodeId);
  }
  // Issue #269: of the artists this one is now linked to, only those with a
  // member lookup of their own get one: a performer's members and groups,
  // whose lookups find the second hop (George Harrison's Traveling
  // Wilburys). The second hop's lookups would find a third, so they don't
  // run. Existing nodes count too: a producer already in the library who
  // turns out to be a performer's bandmate is looked up now.
  const linkedArtists = db
    .prepare(
      `SELECT to_node AS id FROM edges WHERE from_node = ? AND type = 'member_of'
       UNION SELECT from_node FROM edges WHERE to_node = ? AND type = 'member_of'`,
    )
    .all(job.node_id, job.node_id) as { id: number }[];
  for (const { id } of linkedArtists) {
    if (isMemberLookupArtist(db, id)) enqueueArtistMemberLookupIfNeeded(db, id);
  }

  // The graph gained nodes/edges outside of a scan — the canvas and any
  // open node panel need telling, the same event an artist photo landing
  // already uses for exactly this reason (see processArtistImageLookup).
  if (relations.length > 0) broadcast("enrich:applied", { nodeId: job.node_id, kind: "members" });

  finish();
}

async function processJob(db: Database, job: EnrichJob): Promise<void> {
  db.prepare("UPDATE enrich_jobs SET status = 'running', updated_at = datetime('now') WHERE id = ?").run(job.id);

  try {
    if (job.job_type === "cover_art_lookup") {
      await processCoverArtLookup(db, job);
    } else if (job.job_type === "artist_image_lookup") {
      await processArtistImageLookup(db, job);
    } else if (job.job_type === "description_lookup") {
      await processDescriptionLookup(db, job);
    } else if (job.job_type === "artist_member_lookup") {
      await processArtistMemberLookup(db, job);
    } else if (job.job_type === "artist_credit_lookup") {
      await processArtistCreditLookup(db, job);
    } else if (job.job_type === "genre_lookup") {
      await processGenreLookup(db, job);
    } else {
      await processRecordingLookup(db, job);
    }
  } catch (err) {
    // Network/API failures are transient — back off and retry, unlike the
    // terminal outcomes above (suspicious/ambiguous/no_match are real
    // answers, not errors).
    const message = err instanceof Error ? err.message : String(err);
    const attempts = job.attempts + 1;
    const backoffSeconds = Math.min(2 ** attempts, MAX_BACKOFF_SECONDS);
    // Computed via SQLite's own datetime() rather than JS's toISOString()
    // — the latter produces "2026-01-01T00:00:00.000Z" while SQLite's
    // datetime('now') (used in the due-job WHERE clause) produces
    // "2026-01-01 00:00:00". Those don't compare correctly as TEXT: 'T'
    // (0x54) sorts after a space, so next_attempt_at <= datetime('now')
    // was silently always false and retries never fired. Real bug, caught
    // by actually waiting for a live retry rather than trusting the code.
    db.prepare(
      `UPDATE enrich_jobs SET status = 'error', attempts = ?,
         next_attempt_at = datetime('now', ? || ' seconds'),
         last_error = ?, updated_at = datetime('now') WHERE id = ?`,
    ).run(attempts, `+${backoffSeconds}`, message, job.id);
  }

  // Issue #607: a recording lookup that finished, or failed once more, may
  // have settled the recordings whose artist-credit lookups wait on it.
  if (job.job_type === "recording_lookup") releaseSettledLookups(db);
}

let running = false;

// A match that folds one recording into another changes the track count GET
// /stats gives the Library header (libraryRevision.ts); one that merges
// nothing changes nothing the header or the Artists tab reads. In a drain a
// fold can be one job in three, every few seconds, and a library:changed
// for each would have an open Library view fetch as often. So a drain sends
// its folds as one library:changed when it ends, or once a minute while it
// lasts. A fold from the hygiene routes goes out at the next poll, within 5 s.
const FOLDS_SENT_EVERY_MS = 60_000;
let foldsUnsent = false;
let foldsSentAt = 0;

function sendFolds({ waitForMinute }: { waitForMinute: boolean }): void {
  if (!foldsUnsent || (waitForMinute && Date.now() - foldsSentAt < FOLDS_SENT_EVERY_MS)) return;
  foldsUnsent = false;
  foldsSentAt = Date.now();
  libraryChanged();
}

// Drains every currently-due job, one at a time (mbClient's own throttle
// enforces the 1req/sec spacing). Safe to call repeatedly/concurrently —
// the `running` guard means overlapping calls (e.g. a poller tick landing
// mid-drain) just no-op instead of double-processing.
export async function runDueJobs(db: Database): Promise<void> {
  if (running) return;
  running = true;
  try {
    for (;;) {
      const job = getNextDueJob(db);
      if (!job) break;
      await processJob(db, job);
      sendFolds({ waitForMinute: true });
    }
  } finally {
    running = false;
    sendFolds({ waitForMinute: false });
    recomputeForGenres(db);
  }
}

// #678: Sounds alike is worked out by recompute (insights/similar.ts), and
// enrichment doesn't start one, so genres a drain kept would wait for the
// next scan. A drain that kept some runs one recompute when it ends, which
// is when the queue has nothing due: once after a library's lookups or a
// backfill's, not once per genre. Not beside a scan, whose own recompute
// reads them.
function recomputeForGenres(db: Database): void {
  if (!takeGenresLanded(db)) return;
  if (db.prepare("SELECT 1 FROM scan_jobs WHERE status = 'running' LIMIT 1").get()) return;
  void recomputeOffThread(db).catch(() => {});
}
