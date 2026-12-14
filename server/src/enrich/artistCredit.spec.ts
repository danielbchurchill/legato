import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, mock } from "bun:test";
import { File as TagLibFile, type FlacTag } from "node-taglib-sharp";
import type { Database } from "../sqlite.js";
import { openDb } from "../db.js";
import { mocked } from "../testing.js";
import { deriveLocalEdges } from "../match/edges.js";
import { backfillLocalEdges } from "../match/backfill-edges.js";
import * as mbClient from "./mbClient.js";
import { runFfmpeg } from "../test-ffmpeg.js";

// The real parser, kept before the module is mocked, for the captured
// responses below.
const { parseArtistNameSearch } = mbClient;

mock.module("./mbClient.js", () => ({
  fetchRecordingArtistCredit: mock(),
  searchArtistByAnyName: mock(),
  // #678: never the real one, which would ask MusicBrainz.
  fetchGenres: mock().mockResolvedValue(null),
}));

const { applyMatchedArtistCredit, enqueueArtistCreditLookups, processArtistCreditLookup, showSplitLines } = await import(
  "./artistCredit.js"
);
const { runDueJobs } = await import("./worker.js");
const { recomputeOffThread } = await import("../recompute.js");
const { subscribe } = await import("../ws.js");
const { releaseSettledLookups } = await import("./artistCreditQueue.js");

let db: Database;
let dir: string;

beforeEach(() => {
  db = openDb(":memory:");
  dir = mkdtempSync(path.join(tmpdir(), "legato-artist-credit-test-"));
  mock.clearAllMocks();
  // Unless a spec says otherwise, MusicBrainz has every name asked about as
  // an artist, so a line stays whole.
  answerSearches({});
});

// Issue #607: MusicBrainz's artist search, stubbed. A name in `answers` gets
// that answer: a captured real response (fixtures/artist-search-*.json),
// true for an artist of exactly that name, false for none, or an Error to
// throw. Any other name is found.
type SearchAnswer = string | boolean | Error;
function answerSearches(answers: Record<string, SearchAnswer>): void {
  mocked(mbClient.searchArtistByAnyName).mockImplementation(async (name: string) => {
    const answer = answers[name] ?? true;
    if (answer instanceof Error) throw answer;
    if (typeof answer === "string") {
      const captured = readFileSync(path.join(import.meta.dir, "fixtures", `artist-search-${answer}.json`), "utf8");
      return parseArtistNameSearch(JSON.parse(captured));
    }
    return answer ? [{ mbid: `mb-${name}`, names: [name] }] : [];
  });
}

function searched(): string[] {
  return mocked(mbClient.searchArtistByAnyName).mock.calls.map((call) => call[0] as string);
}

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

// A real FLAC carrying ARTISTS twice, the way Picard writes it. ffmpeg can't
// repeat a tag, so node-taglib-sharp (the tag writer's own library) adds it.
function flacWithArtists(name: string, artist: string, artists: string[]): string {
  const filePath = path.join(dir, name);
  runFfmpeg(["-f", "lavfi", "-i", "sine=frequency=440:duration=0.1", "-metadata", `artist=${artist}`, filePath]);
  const file = TagLibFile.createFromPath(filePath);
  (file.tag as unknown as FlacTag).xiphComment.setFieldAsStrings("ARTISTS", ...artists);
  file.save();
  file.dispose();
  return filePath;
}

// A file as a scan from before #273 left it: no `artists` key in tags_raw,
// the joined node already derived.
function scannedBefore(filePath: string, tags: Record<string, unknown>, mbid: string | null = null): number {
  const node = db
    .prepare("INSERT INTO nodes (type, title, mbid) VALUES ('recording', 'x', ?) RETURNING id")
    .get(mbid) as {
    id: number;
  };
  db.prepare("INSERT INTO recordings (node_id) VALUES (?)").run(node.id);
  const root = db.prepare("INSERT OR IGNORE INTO library_roots (path) VALUES (?) RETURNING id").get(dir) as
    { id: number } | undefined;
  const rootId = root?.id ?? (db.prepare("SELECT id FROM library_roots WHERE path = ?").get(dir) as { id: number }).id;
  const file = db
    .prepare(
      `INSERT INTO files (recording_node_id, library_root_id, file_path, file_mtime, file_size, tags_raw, match_source)
       VALUES (?, ?, ?, datetime('now'), 0, ?, ?) RETURNING id`,
    )
    .get(node.id, rootId, filePath, JSON.stringify(tags), mbid ? "mbid" : "unmatched") as { id: number };
  deriveLocalEdges(db, file.id);
  return node.id;
}

function performers(recording: number): string[] {
  return (
    db
      .prepare(
        `SELECT n.title FROM edges e JOIN nodes n ON n.id = e.to_node
          WHERE e.from_node = ? AND e.type = 'performed_by' ORDER BY e.id`,
      )
      .all(recording) as { title: string }[]
  ).map((r) => r.title);
}

// Runs the queued lookups and nothing else. runDueJobs would go on to the
// photo and description lookups the closing recompute queues, which reach
// Deezer and Wikipedia.
async function runLookups(): Promise<void> {
  const queued = db
    .prepare(
      "SELECT id, node_id FROM enrich_jobs WHERE job_type = 'artist_credit_lookup' AND status = 'queued' ORDER BY id",
    )
    .all() as { id: number; node_id: number }[];
  for (const job of queued) await processArtistCreditLookup(db, job);
}

function jobs(): { node_id: number; status: string; priority: number }[] {
  return db
    .prepare(
      "SELECT node_id, status, priority FROM enrich_jobs WHERE job_type = 'artist_credit_lookup' ORDER BY node_id",
    )
    .all() as { node_id: number; status: string; priority: number }[];
}

describe("enqueueArtistCreditLookups", () => {
  it("queues a recording with a joined line whose file hasn't been read for ARTISTS, or whose credit isn't kept", () => {
    const unread = scannedBefore(path.join(dir, "a.flac"), { artist: "Cage The Elephant, Alison Mosshart" });
    const matched = scannedBefore(path.join(dir, "b.flac"), { artist: "Simon & Garfunkel", artists: null }, "mb-sg");
    scannedBefore(path.join(dir, "c.flac"), { artist: "Bob Dylan" });
    scannedBefore(path.join(dir, "d.flac"), { artist: "Earth, Wind & Fire", artists: null });
    // Issue #591: a title's feature clause is a joined line too.
    const titled = scannedBefore(path.join(dir, "e.flac"), { artist: "JPEGMAFIA", title: "Song (feat. Danny Brown & Kenny Beats)" });
    scannedBefore(path.join(dir, "f.flac"), { artist: "JPEGMAFIA", title: "Song (feat. Danny Brown)" });

    // Issue #607: and a line nothing has split is owed MusicBrainz's
    // answer about it, though its file has been read.
    expect(enqueueArtistCreditLookups(db)).toBe(4);
    const fileOf = db.prepare("SELECT recording_node_id AS id FROM files WHERE file_path LIKE ?");
    const earthWindAndFire = (fileOf.get("%d.flac") as { id: number }).id;
    expect(jobs()).toEqual(
      [unread, matched, earthWindAndFire, titled].sort((a, b) => a - b).map((node_id) => ({ node_id, status: "queued", priority: 1 })),
    );

    // Already waiting: not queued twice.
    expect(enqueueArtistCreditLookups(db)).toBe(0);
  });

  it("queues nothing with enrichment turned off", () => {
    db.prepare("INSERT INTO settings (key, value) VALUES ('enrichmentEnabled', 'false')").run();
    scannedBefore(path.join(dir, "a.flac"), { artist: "Cage The Elephant, Alison Mosshart" });

    expect(enqueueArtistCreditLookups(db)).toBe(0);
  });
});

describe("artist_credit_lookup", () => {
  it("reads the ARTISTS tag again, splits the line, and puts the new artist on the map", async () => {
    const filePath = flacWithArtists("cage.flac", "Cage The Elephant, Alison Mosshart", [
      "Cage The Elephant",
      "Alison Mosshart",
    ]);
    const recording = scannedBefore(filePath, { artist: "Cage The Elephant, Alison Mosshart" });
    enqueueArtistCreditLookups(db);

    await runLookups();

    expect(performers(recording)).toEqual(["Cage The Elephant", "Alison Mosshart"]);
    expect(db.prepare("SELECT id FROM nodes WHERE title = 'Cage The Elephant, Alison Mosshart'").get()).toBeUndefined();
    expect(jobs().map((j) => j.status)).toEqual(["done"]);
    expect(mbClient.fetchRecordingArtistCredit).not.toHaveBeenCalled();
    // The recompute after the last lookup gives the new artist its row and
    // map position without waiting for a scan.
    const alison = db.prepare("SELECT id FROM nodes WHERE type = 'artist' AND title = 'Alison Mosshart'").get() as {
      id: number;
    };
    expect(db.prepare("SELECT track_count FROM artists WHERE node_id = ?").get(alison.id)).toEqual({ track_count: 1 });
    expect(db.prepare("SELECT 1 AS placed FROM positions WHERE node_id = ?").get(alison.id)).toEqual({ placed: 1 });

    // Caught up: the next start queues nothing.
    expect(enqueueArtistCreditLookups(db)).toBe(0);
  });

  it("asks MusicBrainz for a matched recording's credit, once", async () => {
    const filePath = path.join(dir, "missing-artists.flac");
    runFfmpeg(["-f", "lavfi", "-i", "sine=frequency=440:duration=0.1", "-metadata", "artist=x", filePath]);
    const recording = scannedBefore(filePath, { artist: "Cage The Elephant, Alison Mosshart" }, "mb-forever");
    mocked(mbClient.fetchRecordingArtistCredit).mockResolvedValue([
      { name: "Cage the Elephant", artist: "Cage the Elephant", joinphrase: " & " },
      { name: "Alison Mosshart", artist: "Alison Mosshart", joinphrase: "" },
    ]);
    enqueueArtistCreditLookups(db);

    await runLookups();

    expect(mbClient.fetchRecordingArtistCredit).toHaveBeenCalledWith("mb-forever");
    expect(performers(recording)).toEqual(["Cage The Elephant", "Alison Mosshart"]);
    expect(enqueueArtistCreditLookups(db)).toBe(0);
  });

  it("records a recording MusicBrainz has no credit for, so it isn't asked again", async () => {
    const filePath = flacWithArtists("sg.flac", "Simon & Garfunkel", ["Simon & Garfunkel"]);
    const recording = scannedBefore(filePath, { artist: "Simon & Garfunkel" }, "mb-gone");
    mocked(mbClient.fetchRecordingArtistCredit).mockResolvedValue(null);
    enqueueArtistCreditLookups(db);

    await runLookups();

    expect(performers(recording)).toEqual(["Simon & Garfunkel"]);
    // With no credit to decide it, MusicBrainz's search does (#607), once.
    expect(searched()).toEqual(["Simon & Garfunkel"]);
    expect(enqueueArtistCreditLookups(db)).toBe(0);
  });

  // Through the worker, so its dispatch and back-off are covered too.
  it("retries a file it can't reach, leaving the line as it was", async () => {
    const recording = scannedBefore(path.join(dir, "unplugged.flac"), { artist: "Cage The Elephant, Alison Mosshart" });
    enqueueArtistCreditLookups(db);

    await runDueJobs(db);

    expect(jobs().map((j) => j.status)).toEqual(["error"]);
    expect(performers(recording)).toEqual(["Cage The Elephant, Alison Mosshart"]);
  });
});

// Issue #590: a match that splits a line, shown on an open map and Library
// without a reload.
describe("applyMatchedArtistCredit", () => {
  function listen(): { events: { event: string; payload: { kind?: string } }[]; stop: () => void } {
    const events: { event: string; payload: { kind?: string } }[] = [];
    const stop = subscribe((message) => events.push(JSON.parse(message)));
    return { events, stop };
  }

  it("places the artist a split makes, then sends what the Library and the map refetch on", async () => {
    const recording = scannedBefore(path.join(dir, "under-pressure.flac"), { artist: "Queen & David Bowie", artists: null }, "mb-pressure");
    await recomputeOffThread(db);
    const { events, stop } = listen();
    try {
      applyMatchedArtistCredit(db, "mb-pressure", [
        { name: "Queen", artist: "Queen", joinphrase: " & " },
        { name: "David Bowie", artist: "David Bowie", joinphrase: "" },
      ]);
      expect(performers(recording)).toEqual(["Queen", "David Bowie"]);
      await showSplitLines(db);
    } finally {
      stop();
    }

    const bowie = db.prepare("SELECT id FROM nodes WHERE type = 'artist' AND title = 'David Bowie'").get() as { id: number };
    expect(db.prepare("SELECT 1 AS placed FROM positions WHERE node_id = ? AND granularity = 'tracks'").get(bowie.id)).toEqual({
      placed: 1,
    });
    // The track's artist in the Library is the line's first artist now.
    const trackArtist = db.prepare("SELECT n.title FROM recordings r JOIN nodes n ON n.id = r.artist_node_id WHERE r.node_id = ?");
    expect(trackArtist.get(recording)).toEqual({ title: "Queen" });
    expect(events.map((e) => [e.event, e.payload.kind])).toEqual([
      ["library:changed", undefined],
      ["enrich:applied", "artist_credit"],
    ]);
  });

  it("runs one recompute for the tracks an album match splits together", async () => {
    const first = scannedBefore(path.join(dir, "1.flac"), { artist: "Queen & David Bowie", artists: null }, "mb-one");
    const second = scannedBefore(path.join(dir, "2.flac"), { artist: "Queen & David Bowie", artists: null }, "mb-two");
    const credit = [
      { name: "Queen", artist: "Queen", joinphrase: " & " },
      { name: "David Bowie", artist: "David Bowie", joinphrase: "" },
    ];
    const { events, stop } = listen();
    try {
      applyMatchedArtistCredit(db, "mb-one", credit);
      applyMatchedArtistCredit(db, "mb-two", credit);
      await showSplitLines(db);
    } finally {
      stop();
    }

    expect([performers(first), performers(second)]).toEqual([
      ["Queen", "David Bowie"],
      ["Queen", "David Bowie"],
    ]);
    expect(events.filter((e) => e.event === "library:changed")).toHaveLength(1);
    expect(events.filter((e) => e.event === "enrich:applied")).toHaveLength(1);
  });

  // Issue #591: a title's feature clause splits on the same evidence.
  it("splits the guests a title names on the credit a match brings", async () => {
    const title = "Song (feat. Danny Brown & Kenny Beats)";
    const recording = scannedBefore(path.join(dir, "song.flac"), { artist: "JPEGMAFIA", title, artists: null }, "mb-song");
    const { events, stop } = listen();
    try {
      applyMatchedArtistCredit(db, "mb-song", [
        { name: "JPEGMAFIA", artist: "JPEGMAFIA", joinphrase: " feat. " },
        { name: "Danny Brown", artist: "Danny Brown", joinphrase: " & " },
        { name: "Kenny Beats", artist: "Kenny Beats", joinphrase: "" },
      ]);
      await showSplitLines(db);
    } finally {
      stop();
    }

    const guests = db
      .prepare(
        `SELECT n.title FROM edges e JOIN nodes n ON n.id = e.to_node
          WHERE e.from_node = ? AND e.type = 'featured_artist' ORDER BY e.id`,
      )
      .all(recording) as { title: string }[];
    expect(guests.map((g) => g.title)).toEqual(["Danny Brown", "Kenny Beats"]);
    expect(events.map((e) => e.event)).toEqual(["library:changed", "enrich:applied"]);
  });

  it("leaves the map alone when the match splits nothing", async () => {
    const recording = scannedBefore(path.join(dir, "sg.flac"), { artist: "Simon & Garfunkel", artists: null }, "mb-sg");
    const { events, stop } = listen();
    try {
      applyMatchedArtistCredit(db, "mb-sg", [{ name: "Simon & Garfunkel", artist: "Simon & Garfunkel", joinphrase: "" }]);
      await new Promise((resolve) => setTimeout(resolve, 10));
    } finally {
      stop();
    }

    expect(performers(recording)).toEqual(["Simon & Garfunkel"]);
    expect(events).toEqual([]);
  });
});

// Issue #607: a line nothing else splits, asked about in MusicBrainz's
// artist search.
describe("artist_credit_lookup asking MusicBrainz about a line's names", () => {
  // A file a scan read since #273, on a track MusicBrainz didn't match: its
  // own lookup is done.
  function unmatched(name: string, tags: Record<string, unknown>): number {
    const recording = scannedBefore(path.join(dir, name), { artists: null, ...tags });
    db.prepare("INSERT INTO enrich_jobs (node_id, job_type, status) VALUES (?, 'recording_lookup', 'done')").run(recording);
    return recording;
  }

  function guests(recording: number): string[] {
    return (
      db
        .prepare(
          `SELECT n.title FROM edges e JOIN nodes n ON n.id = e.to_node
            WHERE e.from_node = ? AND e.type = 'featured_artist' ORDER BY e.id`,
        )
        .all(recording) as { title: string }[]
    ).map((r) => r.title);
  }

  function kept(): { name_key: string; found: number }[] {
    const rows = db.prepare("SELECT name_key, found FROM musicbrainz_artist_names ORDER BY name_key").all();
    return rows as { name_key: string; found: number }[];
  }

  it("splits a duet the whole of which is no artist and both names are", async () => {
    const duet = unmatched("duet.flac", { artist: "Willie Nelson & Merle Haggard" });
    answerSearches({ "Willie Nelson & Merle Haggard": "willie-nelson-merle-haggard", "Merle Haggard": "merle-haggard" });
    expect(enqueueArtistCreditLookups(db)).toBe(1);

    await runLookups();

    expect(searched()).toEqual(["Willie Nelson & Merle Haggard", "Willie Nelson", "Merle Haggard"]);
    expect(performers(duet)).toEqual(["Willie Nelson", "Merle Haggard"]);
    expect(kept()).toEqual([
      { name_key: "merle haggard", found: 1 },
      { name_key: "willie nelson", found: 1 },
      { name_key: "willie nelson and merle haggard", found: 0 },
    ]);
    expect(jobs().map((j) => j.status)).toEqual(["done"]);
  });

  it("keeps a band whole that MusicBrainz finds by its name, an alias or its sort name, with one search each", async () => {
    const belle = unmatched("belle.flac", { artist: "Belle & Sebastian" });
    const hall = unmatched("hall.flac", { artist: "Hall & Oates" });
    const ochs = unmatched("ochs.flac", { artist: "Ochs, Phil" });
    answerSearches({ "Belle & Sebastian": "belle-sebastian", "Hall & Oates": "hall-oates", "Ochs, Phil": "ochs-phil" });
    enqueueArtistCreditLookups(db);

    await runLookups();

    expect([performers(belle), performers(hall), performers(ochs)]).toEqual([["Belle & Sebastian"], ["Hall & Oates"], ["Ochs, Phil"]]);
    expect(searched().sort()).toEqual(["Belle & Sebastian", "Hall & Oates", "Ochs, Phil"]);
  });

  it("finds a name by an alias spelled as the tag has it", async () => {
    const duet = unmatched("leon.flac", { artist: "Willie Nelson & Leon Russel" });
    answerSearches({ "Willie Nelson & Leon Russel": false, "Leon Russel": "leon-russel" });
    enqueueArtistCreditLookups(db);

    await runLookups();

    expect(performers(duet)).toEqual(["Willie Nelson", "Leon Russel"]);
  });

  it("leaves a line whole when one name on it is no artist", async () => {
    const line = unmatched("nobody.flac", { artist: "Willie Nelson & Nobody Atall" });
    answerSearches({ "Willie Nelson & Nobody Atall": false, "Nobody Atall": false });
    enqueueArtistCreditLookups(db);

    await runLookups();

    expect(performers(line)).toEqual(["Willie Nelson & Nobody Atall"]);
    // Remembered: nothing is owed, so nothing is asked again.
    expect(enqueueArtistCreditLookups(db)).toBe(0);
  });

  it("undoes a split the library made when MusicBrainz has the whole line", async () => {
    unmatched("belle-solo.flac", { artist: "Belle" });
    unmatched("sebastian-solo.flac", { artist: "Sebastian" });
    const band = unmatched("band.flac", { artist: "Belle & Sebastian" });
    expect(performers(band)).toEqual(["Belle", "Sebastian"]);
    answerSearches({ "Belle & Sebastian": "belle-sebastian" });
    enqueueArtistCreditLookups(db);

    await runLookups();

    expect(searched()).toEqual(["Belle & Sebastian"]);
    expect(performers(band)).toEqual(["Belle & Sebastian"]);
  });

  it("lets the library's split stand, with no search for each name, when MusicBrainz hasn't the whole line", async () => {
    unmatched("cage-solo.flac", { artist: "Cage The Elephant" });
    unmatched("alison-solo.flac", { artist: "Alison Mosshart" });
    const line = unmatched("line.flac", { artist: "Cage The Elephant, Alison Mosshart" });
    answerSearches({ "Cage The Elephant, Alison Mosshart": false });
    enqueueArtistCreditLookups(db);

    await runLookups();

    expect(searched()).toEqual(["Cage The Elephant, Alison Mosshart"]);
    expect(performers(line)).toEqual(["Cage The Elephant", "Alison Mosshart"]);
  });

  it("never splits on a failed search, keeps what it had, and asks only the rest when retried", async () => {
    const duet = unmatched("duet.flac", { artist: "Willie Nelson & Merle Haggard" });
    const rateLimited = new Error("MusicBrainz artist search failed: 503 Service Unavailable");
    answerSearches({ "Willie Nelson & Merle Haggard": false, "Merle Haggard": rateLimited });
    enqueueArtistCreditLookups(db);
    const job = db.prepare("SELECT id, node_id FROM enrich_jobs WHERE job_type = 'artist_credit_lookup'").get() as {
      id: number;
      node_id: number;
    };

    await expect(processArtistCreditLookup(db, job)).rejects.toThrow("503");
    expect(performers(duet)).toEqual(["Willie Nelson & Merle Haggard"]);

    mock.clearAllMocks();
    answerSearches({ "Willie Nelson & Merle Haggard": false, "Merle Haggard": "merle-haggard" });
    await processArtistCreditLookup(db, job);

    expect(searched()).toEqual(["Merle Haggard"]);
    expect(performers(duet)).toEqual(["Willie Nelson", "Merle Haggard"]);
  });

  it("splits the line again on a rescan, or a re-derive of every file, with no request", async () => {
    const duet = unmatched("duet.flac", { artist: "Willie Nelson & Merle Haggard" });
    answerSearches({ "Willie Nelson & Merle Haggard": false });
    enqueueArtistCreditLookups(db);
    await runLookups();
    mock.clearAllMocks();

    backfillLocalEdges(db);
    const again = unmatched("same-line-elsewhere.flac", { artist: "Willie Nelson & Merle Haggard" });

    expect([performers(duet), performers(again)]).toEqual([
      ["Willie Nelson", "Merle Haggard"],
      ["Willie Nelson", "Merle Haggard"],
    ]);
    expect(enqueueArtistCreditLookups(db)).toBe(0);
    expect(searched()).toEqual([]);
  });

  it("asks about a name two lines share once", async () => {
    unmatched("haggard.flac", { artist: "Willie Nelson & Merle Haggard" });
    unmatched("price.flac", { artist: "Willie Nelson & Ray Price" });
    answerSearches({ "Willie Nelson & Merle Haggard": false, "Willie Nelson & Ray Price": false });
    enqueueArtistCreditLookups(db);

    await runLookups();

    expect(searched()).toEqual([
      "Willie Nelson & Merle Haggard",
      "Willie Nelson",
      "Merle Haggard",
      "Willie Nelson & Ray Price",
      "Ray Price",
    ]);
  });

  it("splits a title's feature clause the same way", async () => {
    const title = "Really Doe (feat. Kendrick Lamar & Ab-Soul & Earl Sweatshirt)";
    const song = unmatched("really-doe.flac", { artist: "Danny Brown", title });
    answerSearches({
      "Kendrick Lamar & Ab-Soul & Earl Sweatshirt": false,
      "Kendrick Lamar & Ab-Soul": false,
      "Ab-Soul & Earl Sweatshirt": false,
    });
    enqueueArtistCreditLookups(db);

    await runLookups();

    expect(guests(song)).toEqual(["Kendrick Lamar", "Ab-Soul", "Earl Sweatshirt"]);
  });

  // A band with a joiner in its own name, joined to a guest: the runs of
  // names are asked about, longest first, and nothing inside the band once
  // it's found.
  it("keeps a band whole beside its guest, asking only what can still change the line", async () => {
    const line = "Earth, Wind & Fire & The Emotions";
    const song = unmatched("boogie.flac", { artist: line });
    answerSearches({ [line]: false, "Wind & Fire & The Emotions": false, "Fire & The Emotions": false });
    enqueueArtistCreditLookups(db);

    await runLookups();

    expect(searched()).toEqual([line, "Earth, Wind & Fire", "Wind & Fire & The Emotions", "Fire & The Emotions", "The Emotions"]);
    expect(performers(song)).toEqual(["Earth, Wind & Fire", "The Emotions"]);
  });

  it("puts what a split makes on the map and tells open views", async () => {
    const duet = unmatched("duet.flac", { artist: "Willie Nelson & Merle Haggard" });
    answerSearches({ "Willie Nelson & Merle Haggard": false });
    enqueueArtistCreditLookups(db);
    const events: string[] = [];
    const stop = subscribe((message) => events.push((JSON.parse(message) as { event: string }).event));
    try {
      await runLookups();
    } finally {
      stop();
    }

    expect(performers(duet)).toEqual(["Willie Nelson", "Merle Haggard"]);
    const merle = db.prepare("SELECT id FROM nodes WHERE type = 'artist' AND title = 'Merle Haggard'").get() as { id: number };
    expect(db.prepare("SELECT 1 AS placed FROM positions WHERE node_id = ?").get(merle.id)).toEqual({ placed: 1 });
    expect(events).toEqual(["library:changed", "enrich:applied"]);
  });

  // The recording's own match decides first: its credit outranks a search.
  it("waits for the recording's own lookup, then is brought forward when it settles", async () => {
    const duet = scannedBefore(path.join(dir, "duet.flac"), { artist: "Willie Nelson & Merle Haggard", artists: null });
    db.prepare("INSERT INTO enrich_jobs (node_id, job_type, status) VALUES (?, 'recording_lookup', 'queued')").run(duet);
    answerSearches({ "Willie Nelson & Merle Haggard": false });
    enqueueArtistCreditLookups(db);

    await runLookups();
    const deferred = () =>
      db
        .prepare("SELECT status, next_attempt_at > datetime('now') AS later FROM enrich_jobs WHERE job_type = 'artist_credit_lookup'")
        .get();
    expect(searched()).toEqual([]);
    expect(deferred()).toEqual({ status: "queued", later: 1 });

    // Still failing, but not yet given up on: still waiting.
    db.prepare("UPDATE enrich_jobs SET status = 'error', attempts = 2 WHERE job_type = 'recording_lookup'").run();
    releaseSettledLookups(db);
    expect(deferred()).toEqual({ status: "queued", later: 1 });

    // No match after all.
    db.prepare("UPDATE enrich_jobs SET status = 'done' WHERE job_type = 'recording_lookup'").run();
    releaseSettledLookups(db);
    expect(deferred()).toEqual({ status: "queued", later: 0 });

    await runDueLookups();
    expect(performers(duet)).toEqual(["Willie Nelson", "Merle Haggard"]);
  });

  it("counts a recording whose own lookup keeps failing as settled", async () => {
    const duet = scannedBefore(path.join(dir, "duet.flac"), { artist: "Willie Nelson & Merle Haggard", artists: null });
    db.prepare("INSERT INTO enrich_jobs (node_id, job_type, status, attempts) VALUES (?, 'recording_lookup', 'error', 3)").run(duet);
    answerSearches({ "Willie Nelson & Merle Haggard": false });
    enqueueArtistCreditLookups(db);

    await runLookups();

    expect(performers(duet)).toEqual(["Willie Nelson", "Merle Haggard"]);
  });

  it("asks nothing with lookups off", async () => {
    const duet = unmatched("duet.flac", { artist: "Willie Nelson & Merle Haggard" });
    db.prepare("INSERT INTO enrich_jobs (node_id, job_type, status, priority) VALUES (?, 'artist_credit_lookup', 'queued', 1)").run(duet);
    db.prepare("INSERT INTO settings (key, value) VALUES ('enrichmentEnabled', 'false')").run();

    expect(enqueueArtistCreditLookups(db)).toBe(0);
    await runLookups();

    expect(searched()).toEqual([]);
    expect(performers(duet)).toEqual(["Willie Nelson & Merle Haggard"]);
  });
});

// Due lookups of this type, as the worker would take them, and nothing else.
async function runDueLookups(): Promise<void> {
  const due = db
    .prepare(
      `SELECT id, node_id FROM enrich_jobs WHERE job_type = 'artist_credit_lookup' AND status = 'queued'
        AND next_attempt_at <= datetime('now') ORDER BY id`,
    )
    .all() as { id: number; node_id: number }[];
  for (const job of due) await processArtistCreditLookup(db, job);
}

// Issue #619: a guest the title names as "X of Y" or "More X" on a track
// MusicBrainz didn't match. The lookup asks the search about the whole
// phrase, then the name inside it, and links that name once the phrase is
// no artist and the name is.
describe("artist_credit_lookup asking MusicBrainz about a guest named as X of Y or More X", () => {
  const me = "ME! (feat. Brendon Urie of Panic! At The Disco)";
  const urie = "Brendon Urie of Panic! At The Disco";

  function unmatched(name: string, tags: Record<string, unknown>): number {
    const recording = scannedBefore(path.join(dir, name), { artists: null, ...tags });
    db.prepare("INSERT INTO enrich_jobs (node_id, job_type, status) VALUES (?, 'recording_lookup', 'done')").run(recording);
    return recording;
  }

  function guests(recording: number): string[] {
    return (
      db
        .prepare(`SELECT n.title FROM edges e JOIN nodes n ON n.id = e.to_node WHERE e.from_node = ? AND e.type = 'featured_artist'`)
        .all(recording) as { title: string }[]
    ).map((r) => r.title);
  }

  it("asks about the phrase, then the name inside it, and links that name", async () => {
    const song = unmatched("me.flac", { artist: "Headliner", title: me });
    const snow = unmatched("snow.flac", { artist: "Headliner", title: "Snow On The Beach (feat. More Lana Del Rey)" });
    expect(guests(song)).toEqual([urie]);
    answerSearches({ [urie]: false, "More Lana Del Rey": false });
    expect(enqueueArtistCreditLookups(db)).toBe(2);

    await runLookups();

    expect(searched()).toEqual([urie, "Brendon Urie", "More Lana Del Rey", "Lana Del Rey"]);
    expect([guests(song), guests(snow)]).toEqual([["Brendon Urie"], ["Lana Del Rey"]]);
    expect(enqueueArtistCreditLookups(db)).toBe(0);
  });

  it("keeps a band whole that MusicBrainz has by its name, with one search", async () => {
    const song = unmatched("qotsa.flac", { artist: "Somebody", title: "Song (feat. Queens of the Stone Age)" });
    enqueueArtistCreditLookups(db);

    await runLookups();

    expect(searched()).toEqual(["Queens of the Stone Age"]);
    expect(guests(song)).toEqual(["Queens of the Stone Age"]);
    expect(enqueueArtistCreditLookups(db)).toBe(0);
  });

  it("keeps the phrase whole when the name inside it is no artist either", async () => {
    const song = unmatched("me.flac", { artist: "Headliner", title: me });
    answerSearches({ [urie]: false, "Brendon Urie": false });
    enqueueArtistCreditLookups(db);

    await runLookups();

    expect(guests(song)).toEqual([urie]);
    expect(enqueueArtistCreditLookups(db)).toBe(0);
  });

  it("asks nothing when the recording's own match names the artist, and links them when it's matched", async () => {
    const song = scannedBefore(path.join(dir, "me.flac"), { artist: "Headliner", title: me, artists: null }, "mb-me");
    expect(guests(song)).toEqual([urie]);

    applyMatchedArtistCredit(db, "mb-me", [
      { name: "Headliner", artist: "Headliner", joinphrase: " featuring " },
      { name: "Brendon Urie of Panic! at the Disco", artist: "Brendon Urie", joinphrase: "" },
    ]);
    await showSplitLines(db);

    expect(guests(song)).toEqual(["Brendon Urie"]);
    expect(enqueueArtistCreditLookups(db)).toBe(0);
    expect(searched()).toEqual([]);
  });
});
