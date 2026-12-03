import { afterEach, beforeEach, describe, expect, it, spyOn } from "bun:test";
import type { Database } from "../sqlite.js";
import { openDb } from "../db.js";
import { recompute } from "../recompute.js";
import { deriveLocalEdges } from "../match/edges.js";
import * as queueModule from "./artistCreditQueue.js";
import { enqueueArtistCreditLookups } from "./artistCreditQueue.js";
import { runDueJobs } from "./worker.js";

// Issue #607: when artist-credit lookups are queued, and how they wait on a
// recording's own lookup.

let db: Database;
let rootId: number;

beforeEach(() => {
  db = openDb(":memory:");
  rootId = (db.prepare("INSERT INTO library_roots (path) VALUES ('/music') RETURNING id").get() as { id: number }).id;
});

function addFile(filePath: string, tags: Record<string, unknown> | string): number {
  const recording = (db.prepare("INSERT INTO nodes (type, title) VALUES ('recording', ?) RETURNING id").get(filePath) as { id: number }).id;
  db.prepare("INSERT INTO recordings (node_id) VALUES (?)").run(recording);
  const fileId = (
    db
      .prepare(
        `INSERT INTO files (recording_node_id, library_root_id, file_path, file_mtime, file_size, match_source, tags_raw)
         VALUES (?, ?, ?, datetime('now'), 0, 'unmatched', ?) RETURNING id`,
      )
      .get(recording, rootId, filePath, typeof tags === "string" ? tags : JSON.stringify(tags)) as { id: number }
  ).id;
  deriveLocalEdges(db, fileId);
  return recording;
}

function jobsFor(recording: number): string[] {
  return (db.prepare("SELECT job_type FROM enrich_jobs WHERE node_id = ? ORDER BY id").all(recording) as { job_type: string }[]).map(
    (r) => r.job_type,
  );
}

describe("queueing artist-credit lookups (#607)", () => {
  it("queues a scan's new line at the end of its recompute, after the recording's own lookup", () => {
    const duet = addFile("/music/Duets/1.flac", { artist: "Willie Nelson & Merle Haggard", artists: null, album: "Duets" });
    const solo = addFile("/music/Solo/1.flac", { artist: "Willie Nelson", artists: null, album: "Solo" });

    recompute(db);

    expect(jobsFor(duet)).toEqual(["recording_lookup", "artist_credit_lookup"]);
    expect(jobsFor(solo)).toEqual(["recording_lookup"]);
    // Nothing more is owed on the next run.
    recompute(db);
    expect(jobsFor(duet)).toEqual(["recording_lookup", "artist_credit_lookup"]);
  });

  // A lookup queued at a start, before the recording's own, mustn't stop
  // the recording ever being looked up.
  it("still queues the recording's own lookup when an artist-credit lookup got there first", () => {
    const duet = addFile("/music/Duets/1.flac", { artist: "Willie Nelson & Merle Haggard", artists: null, album: "Duets" });
    expect(enqueueArtistCreditLookups(db)).toBe(1);

    recompute(db);

    expect(jobsFor(duet)).toEqual(["artist_credit_lookup", "recording_lookup"]);
  });

  it("queues nothing for a line with lookups off", () => {
    db.prepare("INSERT INTO settings (key, value) VALUES ('enrichmentEnabled', 'false')").run();
    const duet = addFile("/music/Duets/1.flac", { artist: "Willie Nelson & Merle Haggard", artists: null });

    recompute(db);

    expect(jobsFor(duet)).toEqual([]);
  });

  it("reads past a file whose tags aren't JSON", () => {
    addFile("/music/Broken/1.flac", "not json, & not tags");
    const duet = addFile("/music/Duets/1.flac", { artist: "Willie Nelson & Merle Haggard", artists: null });

    expect(enqueueArtistCreditLookups(db)).toBe(1);
    expect(jobsFor(duet)).toEqual(["artist_credit_lookup"]);
  });
});

describe("the worker and a waiting lookup (#607)", () => {
  let release: ReturnType<typeof spyOn>;
  beforeEach(() => {
    release = spyOn(queueModule, "releaseSettledLookups");
  });
  afterEach(() => release.mockRestore());

  // Settling one recording lookup is what can bring a waiting lookup
  // forward, so the worker checks after each one, found or not.
  it("checks for lookups to bring forward after each recording lookup", async () => {
    const insert = db.prepare("INSERT INTO nodes (type, title) VALUES ('recording', ?) RETURNING id");
    const recording = (insert.get("No file") as { id: number }).id;
    db.prepare("INSERT INTO enrich_jobs (node_id, job_type, status) VALUES (?, 'recording_lookup', 'queued')").run(recording);

    await runDueJobs(db);

    expect(db.prepare("SELECT status FROM enrich_jobs").get()).toEqual({ status: "done" });
    expect(release).toHaveBeenCalledTimes(1);
  });
});
