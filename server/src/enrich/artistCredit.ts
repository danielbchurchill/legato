import type { Database } from "../sqlite.js";
import { deriveRecordingEdges } from "../match/edges.js";
import { hasArtistCredit, recordArtistCredit } from "../match/evidence.js";
import { musicBrainzNameKey, recordMusicBrainzArtist } from "../match/musicBrainzArtists.js";
import { recomputeOffThread } from "../recompute.js";
import { parseTags } from "../scan/tags.js";
import { broadcast } from "../ws.js";
import {
  ARTIST_CREDIT_JOB,
  deferArtistCreditLookup,
  hasJoinedLine,
  musicBrainzQuestionsFor,
  parseCreditLines,
  recordingLookupSettled,
} from "./artistCreditQueue.js";
import { fetchRecordingArtistCredit, searchArtistByAnyName, type MbArtistCredit, type MbArtistNames } from "./mbClient.js";
import { isEnrichmentEnabled } from "./queue.js";

export { enqueueArtistCreditLookups } from "./artistCreditQueue.js";

// Issue #273: a credit line joined by "," or "&" splits only on evidence
// (match/evidence.ts), and a library scanned before this kept none of it.
// tags_raw dropped the ARTISTS values the credit mentions, and MusicBrainz's
// artist credit was used to pick a match and then thrown away. One
// 'artist_credit_lookup' job per recording that has such a line fills both
// gaps: it reads the file's ARTISTS tag again, and asks MusicBrainz for the
// credit when the recording is matched. Then it re-derives the recording's
// edges, which splits the line and retires the joined node.
//
// Each half records that it ran: tags_raw gains an `artists` key, null or
// not, and the credit is kept in field_provenance, null when MusicBrainz had
// none. A recording is queued while either half is outstanding and no job
// of this type is already waiting for it, so nothing is asked twice, and a
// recording matched later (by fingerprint, or from the maintenance view)
// is picked up at the next start or recompute (artistCreditQueue.ts).
//
// Issue #607: a third half, for a line nothing else splits, most often a
// known artist joined to a guest the library has nothing else by: "Willie
// Nelson & Merle Haggard", on a track MusicBrainz can't match. It asks
// MusicBrainz's artist search whether the whole line is an artist, and only
// if it isn't, whether each name on it is (scan/artist-credit.ts's
// musicBrainzQuestions). Every answer is kept by the name's folded text
// (match/musicBrainzArtists.ts), so each name is asked about once per
// library, and a rescan splits the line again without asking. It waits for
// the recording's own lookup to settle first, since a credit for the
// recording itself decides before a search by name.

// The people this recording's tags credit, to tell whether a lookup moved
// anything.
function personEdges(db: Database, recordingNodeId: number): string {
  return JSON.stringify(
    db
      .prepare(
        `SELECT to_node, type FROM edges WHERE from_node = ? AND source = 'local'
          AND type IN ('performed_by', 'featured_artist', 'produced_by', 'engineered_by') ORDER BY to_node, type`,
      )
      .all(recordingNodeId),
  );
}

// An artist that a split creates has no map position or artists-table row
// until the next recompute. Running one per job would recompute a whole
// library hundreds of times, so it runs once, when the last lookup due now
// finishes having changed something (showSplitLines). A deferred job isn't
// due, so it doesn't hold that back, and runs its own when it lands. A
// restart in between loses this flag, and the next scan's recompute does
// the same work.
let changedSinceRecompute = false;

// Issue #607: whether one of the artists a search found goes by `name`:
// its name, an alias or its sort name, folded the way the answer is kept
// (match/musicBrainzArtists.ts). Never the search's score.
function artistNamed(name: string, artists: MbArtistNames[]): MbArtistNames | undefined {
  const key = musicBrainzNameKey(name);
  if (key === null) return undefined;
  return artists.find((artist) => artist.names.some((candidate) => musicBrainzNameKey(candidate) === key));
}

// Each round answers what the last one raised: the whole lines, then the
// runs of names on the lines MusicBrainz doesn't have whole, a length a
// round, longest first (scan/artist-credit.ts's musicBrainzQuestions). A
// line of six names, the most it asks about, takes six rounds; the rest is
// room for the library changing under the job.
const MOST_QUESTION_ROUNDS = 8;

/** Issue #607: asks MusicBrainz's artist search what this recording's lines
 *  still need, and keeps each answer as it comes. A failed search throws,
 *  so the worker retries the job; the answers kept before it stay, and a
 *  line is never split on part of its answers (splitPart needs them all). */
async function askMusicBrainz(db: Database, recordingNodeId: number): Promise<void> {
  for (let round = 0; round < MOST_QUESTION_ROUNDS; round++) {
    const questions = musicBrainzQuestionsFor(db, recordingNodeId);
    if (questions.length === 0) return;
    for (const name of questions) {
      recordMusicBrainzArtist(db, name, artistNamed(name, await searchArtistByAnyName(name))?.mbid ?? null);
    }
  }
}

/** One recording's lookup. A file that can't be reached (an unmounted
 *  drive) throws, so the worker retries it with back-off. A file that can
 *  be read but not parsed has no ARTISTS tag to give, and is marked read. */
export async function processArtistCreditLookup(db: Database, job: { id: number; node_id: number }): Promise<void> {
  const files = db
    .prepare(
      "SELECT id, file_path, tags_raw FROM files WHERE recording_node_id = ? AND missing_since IS NULL ORDER BY id",
    )
    .all(job.node_id) as { id: number; file_path: string; tags_raw: string | null }[];

  for (const file of files) {
    const tags = parseCreditLines(file.tags_raw);
    if (!tags || "artists" in tags) continue;
    let artists: string[] | null = null;
    try {
      artists = (await parseTags(file.file_path)).tags.artists;
    } catch (err) {
      if (typeof (err as NodeJS.ErrnoException).code === "string") throw err;
    }
    // Only the new field is merged in. The rest of tags_raw stays what the
    // last scan wrote, and a file edited since is read in full by the next.
    db.prepare("UPDATE files SET tags_raw = ? WHERE id = ?").run(JSON.stringify({ ...tags, artists }), file.id);
  }

  const node = db.prepare("SELECT mbid FROM nodes WHERE id = ?").get(job.node_id) as
    { mbid: string | null } | undefined;
  if (node?.mbid && !hasArtistCredit(db, job.node_id)) {
    recordArtistCredit(db, job.node_id, await fetchRecordingArtistCredit(node.mbid));
  }

  // Issue #607: names, once the recording's own lookup has settled and
  // with lookups on. A job that has to wait steps aside (deferred), and the
  // worker brings it forward when the recording's lookup settles.
  let deferred = false;
  if (isEnrichmentEnabled(db) && musicBrainzQuestionsFor(db, job.node_id).length > 0) {
    if (recordingLookupSettled(db, job.node_id)) await askMusicBrainz(db, job.node_id);
    else deferred = true;
  }

  const before = personEdges(db, job.node_id);
  deriveRecordingEdges(db, job.node_id);
  if (personEdges(db, job.node_id) !== before) changedSinceRecompute = true;

  if (deferred) deferArtistCreditLookup(db, job.id);
  else db.prepare("UPDATE enrich_jobs SET status = 'done', updated_at = datetime('now') WHERE id = ?").run(job.id);

  const more = db
    .prepare("SELECT 1 FROM enrich_jobs WHERE job_type = ? AND status = 'queued' AND next_attempt_at <= datetime('now')")
    .get(ARTIST_CREDIT_JOB);
  if (!more && changedSinceRecompute) {
    changedSinceRecompute = false;
    await showSplitLines(db);
  }
}

/** For a recording that has just been matched: keeps the artist credit the
 *  match came with, so it never has to be fetched again, and re-derives the
 *  recording's edges against it and against the MusicBrainz credits just
 *  applied. A joined line splits as soon as MusicBrainz says how; a
 *  recording without one has nothing the evidence can change, and is left
 *  as the scan derived it. The recording is whichever node holds `mbid`
 *  now, since applyMatch (worker.ts) moves files onto an existing node for
 *  the same recording. */
export function applyMatchedArtistCredit(db: Database, mbid: string, credit: MbArtistCredit | null | undefined): void {
  const node = db.prepare("SELECT id FROM nodes WHERE type = 'recording' AND mbid = ?").get(mbid) as
    { id: number } | undefined;
  if (!node) return;
  if (credit) recordArtistCredit(db, node.id, credit);

  const lines = db
    .prepare("SELECT tags_raw FROM files WHERE recording_node_id = ? AND missing_since IS NULL")
    .all(node.id) as { tags_raw: string | null }[];
  if (!lines.some((file) => hasJoinedLine(parseCreditLines(file.tags_raw) ?? {}))) return;
  const before = personEdges(db, node.id);
  deriveRecordingEdges(db, node.id);
  if (personEdges(db, node.id) !== before) void showSplitLines(db);
}

// Issue #590: a match that splits a line used to change the edges and stop
// there. The artist the split made had no place on the map, the albums and
// tracks tables still named the whole line, and nothing told an open map
// or Library to look again, so the split showed after the next scan and a
// reload, or never. A recompute places the new artist and rewrites those
// tables, and ends in the library:changed the Library follows
// (libraryRevision.ts). Then enrich:applied, which the map refetches on
// (src/canvas/useGraphData.ts). processArtistCreditLookup above ends its
// batch of lookups here too.
//
// One recompute for every split the same moment brings: an album match
// splits each of its tracks in one loop, and they share the run this
// schedules for once the loop is done. recomputeOffThread folds what comes
// while one runs into the run after it, so a drain that keeps splitting
// lines recomputes at most back to back, never once a line.
let showing: Promise<void> | null = null;

/** Places what a split just made and tells open views to look again.
 *  Exported for the specs, which wait for it. */
export function showSplitLines(db: Database): Promise<void> {
  showing ??= new Promise<void>((resolve) => setTimeout(resolve, 0)).then(() => {
    showing = null;
    return recomputeOffThread(db).then(
      () => broadcast("enrich:applied", { kind: "artist_credit" }),
      (err: unknown) => console.warn(`[artist-credit] recompute after a split failed: ${err instanceof Error ? err.message : String(err)}`),
    );
  });
  return showing;
}
