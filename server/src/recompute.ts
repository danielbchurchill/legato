import type { Database } from "./sqlite.js";
import { deriveChangedLocalEdges } from "./match/localEdgesQueue.js";
import { applyPathTagsIfOwed } from "./scan/pathTagsPass.js";
import { mergeDuplicatePeople } from "./match/people.js";
import { enqueueEnrichmentIfNeeded, enqueueLookupsInBound } from "./enrich/queue.js";
import { enqueueArtistCreditLookups } from "./enrich/artistCreditQueue.js";
import { recomputeEntities } from "./entities/aggregate.js";
import { recomputeCollaborationEdges } from "./entities/collaboration.js";
import { removeUnusedPeople } from "./entities/unusedPeople.js";
import { recomputeAllLayouts } from "./layout/seed.js";
import { recomputeSimilarityFeatures, refreshSimilarityVectors } from "./similarity/similarity.js";
import { recomputeArticles } from "./articles/recompute.js";
import { recomputeInsights } from "./insights/recompute.js";
import { writeInChunks } from "./writeInChunks.js";
import { libraryChanged } from "./libraryRevision.js";
import { refreshPlannerStatistics, reloadPlannerStatistics } from "./db.js";

// B-1: three sessions in a row hit the same bug shape and each got its own
// one-off backfill script — scanFile()'s unchanged-mtime/size short-circuit
// (scan/scanner.ts) is what makes an incremental re-scan cheap, but it also
// means anything computed only from inside that per-file path silently
// never runs again for a file that was already scanned before the logic
// existed. Scan answers "what files exist and what do their tags say" and
// keeps that short-circuit; this answers "given what's currently in the
// files table, what should be derived from it" and runs unconditionally,
// for every file currently in the library — not just the ones that
// changed this run. Meant to be the last one of these ever needed: the
// next derived field lands here, not in a fifth backfill script.
//
// Issue #323: except the local edges, the one phase whose cost grew with
// every file whether or not it changed (53 s of 136 s at 30,000 albums).
// Those are derived for the files a change since the last run can move,
// which migration 0057's triggers queue, and for every file once whenever
// the rules they're derived by change (match/localEdgesQueue.ts). So the
// guarantee above still holds for them, without a script.
//
// Issue #281: callers run this through recomputeOffThread() below, never
// directly, so that the request loop keeps answering while it works.
export function recompute(db: Database): void {
  // Issue #682: rows stored before the path's fields (scan/pathTags.ts) get
  // them, once per version of its rules. First, so the local edges its
  // changes queue are derived just below.
  applyPathTagsIfOwed(db);
  deriveChangedLocalEdges(db);

  // Issue #273: one node per person. New credits already land on the artist
  // (match/edges.ts's findOrCreatePerson); this catches an artist node the
  // membership crawl created for someone who was already a credit node.
  mergeDuplicatePeople(db);

  // Only recordings that have genuinely never had a lookup attempted —
  // enqueueEnrichmentIfNeeded's own queued/running check exists to stop a
  // duplicate of an in-flight job, not to gate a wholesale sweep, so
  // calling it unconditionally here for every recording on every recompute
  // would re-queue a fresh MusicBrainz request for every file that already
  // came back ambiguous or unmatched — hammering the API on every no-op
  // re-scan. Re-trying those is a deliberate, one-time action (Phase 3's
  // own "re-run and count" step, or M-5's candidate picker), not something
  // that should happen silently on every scan.
  const neverAttempted = db
    .prepare(
      `SELECT DISTINCT f.recording_node_id AS id
       FROM files f
       WHERE f.missing_since IS NULL
         AND f.match_source != 'mbid'
         AND NOT EXISTS (SELECT 1 FROM enrich_jobs ej WHERE ej.node_id = f.recording_node_id AND ej.job_type = 'recording_lookup')`,
    )
    .all() as { id: number }[];
  // In pieces, like everything recompute writes: a first scan of a large
  // library queues a lookup for every recording (writeInChunks.ts).
  writeInChunks(db, neverAttempted, ({ id }) => enqueueEnrichmentIfNeeded(db, id));

  // Issue #607: the lines a scan or a tag edit brought that are owed an
  // artist-credit lookup, queued after the recordings' own lookups above,
  // which they wait on (enrich/artistCreditQueue.ts). A recording lookup,
  // not any job, is what "never attempted" asks after: one of these queued
  // before the recording's own lookup, at a start, mustn't stop it ever
  // being queued.
  enqueueArtistCreditLookups(db);

  // Same order scanner.ts's executeScan already established: entities before
  // collaboration edges (collaboration reads albums.primary_artist_node_id)
  // and layout (it seeds releases and artists from the albums and artists
  // tables), collaboration edges before similarity (its artist-cluster
  // feature group reads them), and articles last (reads all of the above).
  recomputeEntities(db);
  // Issue #617: the artists and credits nothing credits any more, once the
  // entities no longer name them and before anything after reads them.
  removeUnusedPeople(db);
  recomputeCollaborationEdges(db);
  recomputeAllLayouts(db);
  recomputeSimilarityFeatures(db);
  // #468: who your artists are tied to, and which sound alike. After the
  // entities (it reads the albums table) and with everything it joins
  // already derived above.
  recomputeInsights(db);
  recomputeArticles(db);

  // Artist photos, members and encyclopedia descriptions — queued after
  // recomputeEntities, because artist and release nodes are what it creates.
  // Each is one-shot per node (see enrich/queue.ts), so running this on
  // every recompute costs three statements rather than a network request.
  // Issue #269: only for artists inside the membership crawl's bound.
  enqueueLookupsInBound(db);

  // Issue #354: last, once everything above has written what it changed.
  // A first scan takes edges from nothing to over a million rows, and a
  // statistic from before that plans as if the library were empty. On the
  // worker, the request loop's writes wait while this holds the write lock.
  // At 30,000 albums the longest wait was 46 ms, on the run that gathered
  // everything, and under a millisecond on the runs after.
  // runRecompute() then has the request loop's connection read what this
  // wrote.
  refreshPlannerStatistics(db);
}

// Issue #281: recompute() is synchronous, as bun:sqlite is, and it used to
// run on the request loop: for four minutes on the Pi, with nothing
// answering, not /health and not a stream. It now runs on a Worker
// (recomputeWorker.ts) with a connection of its own. WAL lets the request
// loop go on reading while it works, and every write transaction it holds
// is short (writeInChunks.ts), so a write here waits a few milliseconds at
// most for one to finish (db.ts's BUSY_TIMEOUT_MS).
//
// The promise resolves once every write has been committed, so what a
// caller broadcasts after awaiting it (scan:done, enrich:applied) sends
// clients to refetch data that's already there. Each run ends with one
// library:changed (libraryRevision.ts), sent whether it finished or failed
// partway, since a failed run may still have committed some of its pieces.
// Issue #382: then the similarity vectors the request loop keeps in memory
// are read again, if anything has asked for them and the run changed them.
//
// One runs at a time. A call made while one is running gets the run after
// it, shared with every other call made meanwhile: a recompute derives
// from what the database holds when it starts, so the one already running
// may have read too early for this caller, and one more run covers them all.
export type RecomputeRequest = { dbPath: string };
export type RecomputeResult = { ok: true } | { ok: false; message: string };

let running: Promise<void> | null = null;
let queued: Promise<void> | null = null;

/** Whether a recompute is running or queued. Issue #551's cover sweep waits
 *  for it (cover/sweepSchedule.ts). */
export function recomputeBusy(): boolean {
  return running !== null || queued !== null;
}

export function recomputeOffThread(db: Database): Promise<void> {
  if (queued) return queued;
  if (running) {
    queued = running
      .catch(() => {})
      .then(() => {
        queued = null;
        return recomputeOffThread(db);
      });
    return queued;
  }
  running = runRecompute(db).finally(() => {
    running = null;
    libraryChanged();
    refreshSimilarityVectors(db);
  });
  return running;
}

function runRecompute(db: Database): Promise<void> {
  // An in-memory database, which is what the specs use, can't be opened a
  // second time, so it's recomputed here.
  if (db.filename === ":memory:" || db.filename === "") {
    try {
      recompute(db);
      return Promise.resolve();
    } catch (err) {
      return Promise.reject(err);
    }
  }

  // A new Worker for each run, ended once it reports: the heap a large
  // library's recompute builds goes with it rather than staying resident.
  // The compiled binary finds it through scripts/compile.ts, which embeds
  // it at the place this URL points to inside the binary.
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL("./recomputeWorker.ts", import.meta.url).href);
    let settled = false;
    const settle = (error?: Error) => {
      if (settled) return;
      settled = true;
      worker.terminate();
      if (error) return reject(error);
      // Issue #354: the statistics recompute() gathered, read into this
      // connection now, while nothing else writes: the worker closed its
      // connection before it reported, and the next run starts only once
      // this one has settled. If something outside the server does hold the
      // lock, this connection keeps the statistics it had until the next
      // run or start, which is no reason to call the run a failure.
      try {
        reloadPlannerStatistics(db);
      } catch {}
      resolve();
    };
    worker.onmessage = (event: MessageEvent<RecomputeResult>) =>
      settle(event.data.ok ? undefined : new Error(event.data.message));
    worker.onerror = (event) => settle(new Error(`recompute worker failed: ${event.message}`));
    worker.addEventListener("close", () => settle(new Error("recompute worker exited before it finished")));
    worker.postMessage({ dbPath: db.filename } satisfies RecomputeRequest);
  });
}
