import type { Database } from "../sqlite.js";
import { hasArtistCredit, performerEvidence } from "../match/evidence.js";
import {
  guestInsideQuestions,
  joinedParts,
  musicBrainzQuestions,
  titleFeatureClauses,
  titleFeaturedArtists,
  titleHasGuestPhrase,
} from "../scan/artist-credit.js";
import { isEnrichmentEnabled } from "./queue.js";

// Which recordings an 'artist_credit_lookup' job is owed for, and when one
// may ask MusicBrainz about names (enrich/artistCredit.ts runs the job).
// Kept apart from the job itself so recompute() can queue lookups without
// the job's imports, recompute.ts among them.
//
// Issue #273: a recording with a line joined by "," or "&" whose evidence
// hasn't been gathered: the file read again for its ARTISTS tag, and
// MusicBrainz's credit for a matched recording. Issue #607: or one whose
// line nothing has split yet, and whose names MusicBrainz's artist search
// hasn't been asked about (scan/artist-credit.ts's musicBrainzQuestions).
// Issue #619: or one whose title names a guest as "X of Y" or "More X",
// which the same evidence and answers decide (guestInsideQuestions).

export const ARTIST_CREDIT_JOB = "artist_credit_lookup";

// Ahead of the membership crawl, whose queue can run to six figures on a
// large library (#269), and of the recording lookups: these are a few
// hundred requests that fix names the map is already showing wrong. A job
// whose names have to wait for its recording's own lookup steps aside
// (deferArtistCreditLookup).
const PRIORITY = 1;

const JOINED_LINE = /[,&]/;

type CreditLines = {
  title?: string | null;
  artist?: string | null;
  producer?: string[] | null;
  engineer?: string[] | null;
  artists?: string[] | null;
  featuredArtists?: string[] | null;
};

export function parseCreditLines(tagsRaw: string | null): CreditLines | null {
  if (!tagsRaw) return null;
  try {
    return JSON.parse(tagsRaw) as CreditLines;
  } catch {
    return null;
  }
}

// Issue #591: a title's feature clause ("feat. X & Y") is a line its
// guests split from by the artist line's rules, so it gathers the same
// evidence. Issue #619: so is a guest it names as "X of Y" or "More X".
export function hasJoinedLine(tags: CreditLines): boolean {
  return (
    [tags.artist, ...(tags.producer ?? []), ...(tags.engineer ?? []), ...titleFeaturedArtists(tags.title)].some(
      (line) => line && JOINED_LINE.test(line),
    ) || titleHasGuestPhrase(tags.title)
  );
}

/** Issue #607: the names this recording's lines need MusicBrainz's artist
 *  search to answer next, once each, whole lines before the names on them.
 *  Its artist line and its title's feature clauses, which split by the same
 *  function; producer and engineer lines are #319's. Issue #619: and the
 *  guests its title names as "X of Y" or "More X", whole phrase first. */
export function musicBrainzQuestionsFor(db: Database, recordingNodeId: number): string[] {
  const files = db
    .prepare("SELECT tags_raw FROM files WHERE recording_node_id = ? AND missing_since IS NULL ORDER BY id")
    .all(recordingNodeId) as { tags_raw: string | null }[];
  const questions = new Map<string, string>();
  for (const file of files) {
    const tags = parseCreditLines(file.tags_raw);
    if (!tags) continue;
    const parts = [...joinedParts(tags.artist), ...titleFeatureClauses(tags.title).flatMap(joinedParts)];
    if (parts.length === 0 && !titleHasGuestPhrase(tags.title)) continue;
    const evidence = performerEvidence(db, recordingNodeId, tags);
    for (const part of parts) {
      for (const name of musicBrainzQuestions(part, evidence)) questions.set(name.toLowerCase(), name);
    }
    for (const name of guestInsideQuestions(tags.title, evidence)) questions.set(name.toLowerCase(), name);
  }
  return [...questions.values()];
}

// How many times a recording's own lookup may fail before its names are
// asked about anyway. The recording lookup keeps retrying (worker.ts), and
// if it matches later, its credit decides first when the recording is
// derived again (applyMatchedArtistCredit), so asking early costs requests,
// never a wrong split.
const SETTLED_AFTER_FAILURES = 3;

// Whether a recording's own MusicBrainz lookup has settled: it matched, or
// nothing is still to come from it (it found no match, was ambiguous, never
// ran, or has failed SETTLED_AFTER_FAILURES times).
const SETTLED_SQL = (recording: string) => `(
  (SELECT mbid FROM nodes WHERE id = ${recording}) IS NOT NULL
  OR NOT EXISTS (SELECT 1 FROM enrich_jobs r WHERE r.node_id = ${recording} AND r.job_type = 'recording_lookup'
                   AND (r.status IN ('queued', 'running') OR (r.status = 'error' AND r.attempts < ${SETTLED_AFTER_FAILURES}))))`;

/** Issue #607: whether this recording's names may be asked about. Its own
 *  match decides first: a credit from MusicBrainz for the recording itself
 *  outranks a search by name. */
export function recordingLookupSettled(db: Database, recordingNodeId: number): boolean {
  return (db.prepare(`SELECT ${SETTLED_SQL("?1")} AS settled`).get(recordingNodeId) as { settled: number }).settled === 1;
}

// A deferred job's own retry, should nothing release it sooner.
const DEFER_SECONDS = 600;

/** Puts a job whose recording's lookup hasn't settled back in the queue,
 *  out of the way, until releaseSettledLookups brings it forward. */
export function deferArtistCreditLookup(db: Database, jobId: number): void {
  db.prepare(
    `UPDATE enrich_jobs SET status = 'queued', next_attempt_at = datetime('now', '+${DEFER_SECONDS} seconds'),
       updated_at = datetime('now') WHERE id = ?`,
  ).run(jobId);
}

/** Brings forward every deferred job whose recording's lookup has settled.
 *  The worker calls it after each recording lookup, which is what settles
 *  one; an album match settles its other tracks' lookups too. */
export function releaseSettledLookups(db: Database): void {
  db.prepare(
    `UPDATE enrich_jobs SET next_attempt_at = datetime('now')
      WHERE job_type = '${ARTIST_CREDIT_JOB}' AND status = 'queued' AND next_attempt_at > datetime('now')
        AND ${SETTLED_SQL("enrich_jobs.node_id")}`,
  ).run();
}

// The present files whose artist or title, or a producer or engineer line,
// holds "," or "&", or whose title holds " of " or "more " (#619). In SQL,
// so a recompute doesn't parse every file's tags to find the few that have
// one. Producer and engineer are arrays, whose JSON text has a comma
// between any two values, and most titles with "of" in them name no guest:
// a superset, which hasJoinedLine narrows.
const JOINED_FILES_SQL = `SELECT f.recording_node_id AS nodeId, f.tags_raw AS tagsRaw, n.mbid
    FROM files f JOIN nodes n ON n.id = f.recording_node_id
   WHERE f.missing_since IS NULL AND CASE WHEN json_valid(f.tags_raw) THEN
     instr(coalesce(json_extract(f.tags_raw, '$.artist'), ''), ',') + instr(coalesce(json_extract(f.tags_raw, '$.artist'), ''), '&')
     + instr(coalesce(json_extract(f.tags_raw, '$.title'), ''), ',') + instr(coalesce(json_extract(f.tags_raw, '$.title'), ''), '&')
     + instr(lower(coalesce(json_extract(f.tags_raw, '$.title'), '')), ' of ') + instr(lower(coalesce(json_extract(f.tags_raw, '$.title'), '')), 'more ')
     + instr(coalesce(json_extract(f.tags_raw, '$.producer'), ''), ',') + instr(coalesce(json_extract(f.tags_raw, '$.producer'), ''), '&')
     + instr(coalesce(json_extract(f.tags_raw, '$.engineer'), ''), ',') + instr(coalesce(json_extract(f.tags_raw, '$.engineer'), ''), '&')
     > 0 ELSE 0 END`;

/** Queues a lookup for every recording with a joined line that's owed one
 *  and has none waiting. Called on every start (index.ts) and at the end of
 *  every recompute, so a scan's new lines are queued after their
 *  recordings' own lookups; a library already caught up queues nothing.
 *  With lookups off, nothing. Returns how many it queued. */
export function enqueueArtistCreditLookups(db: Database): number {
  if (!isEnrichmentEnabled(db)) return 0;

  const rows = db.prepare(JOINED_FILES_SQL).all() as { nodeId: number; tagsRaw: string | null; mbid: string | null }[];
  const recordings = new Map<number, { joined: boolean; unread: boolean; mbid: string | null }>();
  for (const row of rows) {
    const tags = parseCreditLines(row.tagsRaw);
    if (!tags) continue;
    const recording = recordings.get(row.nodeId) ?? { joined: false, unread: false, mbid: row.mbid };
    recording.joined ||= hasJoinedLine(tags);
    recording.unread ||= !("artists" in tags);
    recordings.set(row.nodeId, recording);
  }

  const waiting = db.prepare(
    "SELECT 1 FROM enrich_jobs WHERE node_id = ? AND job_type = ? AND status IN ('queued','running','error')",
  );
  const insert = db.prepare("INSERT INTO enrich_jobs (node_id, job_type, status, priority) VALUES (?, ?, 'queued', ?)");
  let queued = 0;
  db.transaction(() => {
    for (const [nodeId, { joined, unread, mbid }] of recordings) {
      if (!joined || waiting.get(nodeId, ARTIST_CREDIT_JOB)) continue;
      const owed = unread || (mbid && !hasArtistCredit(db, nodeId)) || musicBrainzQuestionsFor(db, nodeId).length > 0;
      if (!owed) continue;
      insert.run(nodeId, ARTIST_CREDIT_JOB, PRIORITY);
      queued++;
    }
  })();
  return queued;
}
