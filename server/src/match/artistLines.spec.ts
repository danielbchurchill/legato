import { mkdirSync, mkdtempSync, rmSync, utimesSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, mock } from "bun:test";
import Fastify, { type FastifyInstance } from "fastify";
import type { Database } from "../sqlite.js";
import { openDb } from "../db.js";
import { mocked } from "../testing.js";
import { runFfmpeg } from "../test-ffmpeg.js";
import * as mbClient from "../enrich/mbClient.js";

// Issue #595, end to end: real files scanned, a joined artist line decided
// by hand (split, or kept whole), then rescanned, every file derived again,
// and a MusicBrainz lookup landing afterwards; and each decision undone.
// MusicBrainz is stubbed.

mock.module("./fingerprint.js", () => ({ computeFingerprint: async () => null }));
mock.module("../enrich/acoustid.js", () => ({ lookupFingerprint: async () => [] }));
mock.module("../enrich/mbClient.js", () => ({
  // #678: never the real one, which would ask MusicBrainz.
  fetchGenres: mock().mockResolvedValue(null),
  fetchRecordingArtistCredit: mock().mockResolvedValue(null),
  searchArtistByAnyName: mock(),
  searchRecording: mock().mockResolvedValue([]),
  searchRelease: mock().mockResolvedValue([]),
  fetchReleaseDetail: mock(),
  lookupRecording: mock(),
  lookupReleaseGroupForRecording: mock().mockResolvedValue(null),
  searchArtist: mock().mockResolvedValue([]),
  fetchArtistMemberRelations: mock().mockResolvedValue([]),
  fetchUrlRelations: mock().mockResolvedValue([]),
}));

const { scanFile } = await import("../scan/scanner.js");
const { hygieneRoutes } = await import("../routes/hygiene.js");
const { enqueueArtistCreditLookups, applyMatchedArtistCredit } = await import("../enrich/artistCredit.js");
const { runDueJobs } = await import("../enrich/worker.js");
const { backfillLocalEdges } = await import("./backfill-edges.js");
const { recordMusicBrainzArtist } = await import("./musicBrainzArtists.js");
const { checkLineChoice } = await import("./artistLines.js");

let db: Database;
let app: FastifyInstance;
let dir: string;
let rootId: number;

beforeEach(async () => {
  db = openDb(":memory:");
  dir = mkdtempSync(path.join(tmpdir(), "legato-artist-lines-"));
  rootId = (db.prepare("INSERT INTO library_roots (path) VALUES (?) RETURNING id").get(dir) as { id: number }).id;
  app = Fastify();
  await app.register(hygieneRoutes(db), { prefix: "/api/v1" });
  mock.clearAllMocks();
  answerSearches({});
});

afterEach(async () => {
  await app.close();
  rmSync(dir, { recursive: true, force: true });
});

// MusicBrainz's artist search: a name in `answers` is found or not as it
// says; any other name is found.
function answerSearches(answers: Record<string, boolean>): void {
  mocked(mbClient.searchArtistByAnyName).mockImplementation(async (name: string) =>
    (answers[name] ?? true) ? [{ mbid: `mb-${name}`, names: [name] }] : [],
  );
}

let files = 0;
async function addFile(tags: { artist: string; title: string; album: string }): Promise<{ path: string; recording: () => number }> {
  const file = path.join(dir, tags.album, `${files++}.flac`);
  mkdirSync(path.dirname(file), { recursive: true });
  runFfmpeg([
    "-f",
    "lavfi",
    "-i",
    "sine=frequency=440:duration=0.2",
    ...["-metadata", `artist=${tags.artist}`, "-metadata", `title=${tags.title}`, "-metadata", `album=${tags.album}`],
    file,
  ]);
  await scanFile(db, rootId, file);
  // The recording's own MusicBrainz lookup found nothing, so the names on
  // its line may be asked about (enrich/artistCreditQueue.ts).
  db.prepare("UPDATE enrich_jobs SET status = 'done' WHERE job_type = 'recording_lookup'").run();
  const recording = () => (db.prepare("SELECT recording_node_id AS id FROM files WHERE file_path = ?").get(file) as { id: number }).id;
  return { path: file, recording };
}

function credited(recording: number, type = "performed_by"): string[] {
  return (
    db
      .prepare(`SELECT n.title FROM edges e JOIN nodes n ON n.id = e.to_node WHERE e.from_node = ? AND e.type = ? ORDER BY e.id`)
      .all(recording, type) as { title: string }[]
  ).map((r) => r.title);
}

function artist(title: string): number | undefined {
  return (db.prepare("SELECT id FROM nodes WHERE type = 'artist' AND title = ?").get(title) as { id: number } | undefined)?.id;
}

// The artist-credit lookups a scan or a recompute queues, run as the worker
// runs them.
async function lookUp(): Promise<void> {
  enqueueArtistCreditLookups(db);
  await runDueJobs(db);
}

async function rescan(file: string): Promise<void> {
  const later = new Date(Date.now() + 60_000 + files * 1000);
  utimesSync(file, later, later);
  expect(await scanFile(db, rootId, file)).toBe("updated");
}

const inject = (method: "GET" | "POST" | "DELETE", url: string, payload?: object) =>
  app.inject({ method, url: `/api/v1${url}`, payload });

describe("a line kept whole by hand", () => {
  it("joins back a line the artist lookup split, and holds against a rescan, a re-derive and a lookup, until undone", async () => {
    const track = await addFile({ artist: "Smith & Jones", title: "Sketch", album: "Duo" });
    expect(credited(track.recording())).toEqual(["Smith & Jones"]);
    db.prepare("INSERT INTO favourites (node_id) VALUES (?)").run(artist("Smith & Jones")!);

    // Not an act MusicBrainz lists, and each word some artist's name: the
    // lookup splits it.
    answerSearches({ "Smith & Jones": false });
    await lookUp();
    expect(credited(track.recording())).toEqual(["Smith", "Jones"]);

    // Smith's details offer to keep the line whole.
    const offered = (await inject("GET", `/hygiene/artist-lines/artist/${artist("Smith")}`)).json();
    expect(offered).toEqual({ joined: null, splitFrom: [{ line: "Smith & Jones" }], splitByHand: [] });

    const review = await inject("POST", "/hygiene/artist-lines/review", { line: "Smith & Jones", kind: "whole" });
    expect(review.json()).toEqual({
      line: "Smith & Jones",
      kind: "whole",
      tracks: 1,
      albums: 1,
      artists: [{ name: "Smith & Jones", existing: false, tracks: 1, albums: 1 }],
      replaces: null,
    });

    const applied = (await inject("POST", "/hygiene/artist-lines", { line: "Smith & Jones", kind: "whole" })).json();
    expect(credited(track.recording())).toEqual(["Smith & Jones"]);
    expect(applied).toMatchObject({ recordings: 1, nodeId: artist("Smith & Jones"), decision: { kind: "whole", names: null } });
    // Smith, which took the line's favourite when it split, gives it back.
    expect(artist("Smith")).toBeUndefined();
    expect(db.prepare("SELECT node_id FROM favourites").all()).toEqual([{ node_id: artist("Smith & Jones")! }]);

    await rescan(track.path);
    expect(credited(track.recording())).toEqual(["Smith & Jones"]);
    backfillLocalEdges(db);
    expect(credited(track.recording())).toEqual(["Smith & Jones"]);
    // A lookup asks nothing more about the line, and MusicBrainz's credit
    // for the recording, naming the two apart, doesn't split it.
    mocked(mbClient.searchArtistByAnyName).mockClear();
    db.prepare("UPDATE enrich_jobs SET status = 'done'").run();
    await lookUp();
    expect(mbClient.searchArtistByAnyName).not.toHaveBeenCalled();
    db.prepare("UPDATE nodes SET mbid = 'rec-sketch' WHERE id = ?").run(track.recording());
    applyMatchedArtistCredit(db, "rec-sketch", [
      { name: "Smith", artist: "Smith", joinphrase: " & " },
      { name: "Jones", artist: "Jones", joinphrase: "" },
    ]);
    expect(credited(track.recording())).toEqual(["Smith & Jones"]);

    // Undone from Library health: the rules decide again.
    const listed = (await inject("GET", "/hygiene/artist-lines")).json();
    expect(listed).toMatchObject([{ line: "Smith & Jones", kind: "whole", names: null }]);
    expect((await inject("DELETE", `/hygiene/artist-lines/${listed[0].id}`)).json()).toMatchObject({ recordings: 1 });
    expect(credited(track.recording())).toEqual(["Smith", "Jones"]);
    expect((await inject("GET", "/hygiene/artist-lines")).json()).toEqual([]);
  });

  it("covers the same line in a title's feature clause (#591)", async () => {
    const track = await addFile({ artist: "Host", title: "Panel Show (feat. Smith & Jones)", album: "Guests" });
    answerSearches({ "Smith & Jones": false });
    await lookUp();
    expect(credited(track.recording(), "featured_artist")).toEqual(["Smith", "Jones"]);

    await inject("POST", "/hygiene/artist-lines", { line: "Smith & Jones", kind: "whole" });

    expect(credited(track.recording(), "featured_artist")).toEqual(["Smith & Jones"]);
    expect(credited(track.recording())).toEqual(["Host"]);
  });
});

describe("a line split by hand", () => {
  it("splits a line nothing else can, and holds against a rescan, a re-derive and a lookup, until undone", async () => {
    await addFile({ artist: "Willie Nelson", title: "On the Road Again", album: "Honeysuckle Rose" });
    const track = await addFile({ artist: "Willie Nelson & Somebody Unheard Of", title: "Duet", album: "Duets" });
    // MusicBrainz has neither the line nor the guest, so it stays whole.
    answerSearches({ "Willie Nelson & Somebody Unheard Of": false, "Somebody Unheard Of": false });
    await lookUp();
    expect(credited(track.recording())).toEqual(["Willie Nelson & Somebody Unheard Of"]);
    const joined = artist("Willie Nelson & Somebody Unheard Of")!;
    db.prepare("INSERT INTO favourites (node_id) VALUES (?)").run(joined);

    // Its details propose the names at the joiner.
    expect((await inject("GET", `/hygiene/artist-lines/artist/${joined}`)).json()).toEqual({
      joined: { line: "Willie Nelson & Somebody Unheard Of", names: ["Willie Nelson", "Somebody Unheard Of"], decision: null },
      splitFrom: [],
      splitByHand: [],
    });

    const choice = { line: "Willie Nelson & Somebody Unheard Of", kind: "split", names: ["Willie Nelson", "Somebody Unheard Of"] };
    expect((await inject("POST", "/hygiene/artist-lines/review", choice)).json()).toEqual({
      line: "Willie Nelson & Somebody Unheard Of",
      kind: "split",
      tracks: 1,
      albums: 1,
      artists: [
        { name: "Willie Nelson", existing: true, tracks: 1, albums: 1 },
        { name: "Somebody Unheard Of", existing: false, tracks: 1, albums: 1 },
      ],
      replaces: null,
    });
    // The review writes nothing.
    expect(credited(track.recording())).toEqual(["Willie Nelson & Somebody Unheard Of"]);

    const applied = (await inject("POST", "/hygiene/artist-lines", choice)).json();
    expect(credited(track.recording())).toEqual(["Willie Nelson", "Somebody Unheard Of"]);
    expect(applied.nodeId).toBe(artist("Willie Nelson")!);
    // The joined artist is retired into the first name, its favourite with it.
    expect(artist("Willie Nelson & Somebody Unheard Of")).toBeUndefined();
    expect(db.prepare("SELECT node_id FROM favourites").all()).toEqual([{ node_id: artist("Willie Nelson")! }]);
    // Somebody's details say it was split by hand, which Library health undoes.
    expect((await inject("GET", `/hygiene/artist-lines/artist/${artist("Somebody Unheard Of")}`)).json()).toMatchObject({
      splitFrom: [],
      splitByHand: [{ line: "Willie Nelson & Somebody Unheard Of", decision: { kind: "split" } }],
    });

    await rescan(track.path);
    expect(credited(track.recording())).toEqual(["Willie Nelson", "Somebody Unheard Of"]);
    backfillLocalEdges(db);
    expect(credited(track.recording())).toEqual(["Willie Nelson", "Somebody Unheard Of"]);
    // MusicBrainz finding the whole line as one act later, by its search or
    // its credit for the recording, doesn't join it back.
    recordMusicBrainzArtist(db, "Willie Nelson & Somebody Unheard Of", "mb-whole");
    db.prepare("UPDATE nodes SET mbid = 'rec-duet' WHERE id = ?").run(track.recording());
    applyMatchedArtistCredit(db, "rec-duet", [
      { name: "Willie Nelson & Somebody Unheard Of", artist: "Willie Nelson & Somebody Unheard Of", joinphrase: "" },
    ]);
    expect(credited(track.recording())).toEqual(["Willie Nelson", "Somebody Unheard Of"]);

    const [decision] = (await inject("GET", "/hygiene/artist-lines")).json();
    expect(decision).toMatchObject({ kind: "split", names: ["Willie Nelson", "Somebody Unheard Of"] });
    await inject("DELETE", `/hygiene/artist-lines/${decision.id}`);
    // MusicBrainz's credit now names the line as one act, so it's whole again.
    expect(credited(track.recording())).toEqual(["Willie Nelson & Somebody Unheard Of"]);
  });

  it("takes the names as the owner edits them", async () => {
    const track = await addFile({ artist: "Earth, Wind & Fire & The Emotions", title: "Boogie Wonderland", album: "I Am" });
    expect(credited(track.recording())).toEqual(["Earth, Wind & Fire & The Emotions"]);

    await inject("POST", "/hygiene/artist-lines", {
      line: "Earth, Wind & Fire & The Emotions",
      kind: "split",
      names: [" Earth, Wind & Fire ", "The Emotions", ""],
    });

    expect(credited(track.recording())).toEqual(["Earth, Wind & Fire", "The Emotions"]);
  });

  it("replaces a line kept whole when it's split later, and the review says so", async () => {
    const track = await addFile({ artist: "Smith & Jones", title: "Sketch", album: "Duo" });
    await inject("POST", "/hygiene/artist-lines", { line: "Smith & Jones", kind: "whole" });
    const choice = { line: "smith  &  jones", kind: "split", names: ["Smith", "Jones"] };

    expect((await inject("POST", "/hygiene/artist-lines/review", choice)).json().replaces).toMatchObject({ kind: "whole" });
    await inject("POST", "/hygiene/artist-lines", choice);

    expect(credited(track.recording())).toEqual(["Smith", "Jones"]);
    expect((await inject("GET", "/hygiene/artist-lines")).json()).toHaveLength(1);
  });
});

describe("checkLineChoice", () => {
  it("refuses a line with no joiner, and a split without two different names", () => {
    expect(checkLineChoice({ line: "Peter Bjorn and John", kind: "split", names: ["Peter Bjorn", "John"] })).toEqual({
      ok: false,
      error: "That name has no “,” or “&” to split at.",
    });
    expect(checkLineChoice({ line: "A & B", kind: "split", names: ["A", " a "] })).toEqual({
      ok: false,
      error: "A split needs at least two different names.",
    });
    expect(checkLineChoice({ line: "A & B", kind: "maybe" })).toMatchObject({ ok: false });
    expect(checkLineChoice({ line: " A  & B ", kind: "whole" })).toEqual({ ok: true, choice: { line: "A & B", kind: "whole", names: null } });
  });

  it("answers 422 from the routes in those words", async () => {
    const res = await inject("POST", "/hygiene/artist-lines", { line: "Solo", kind: "whole" });
    expect(res.statusCode).toBe(422);
    expect(res.json().error).toBe("That name has no “,” or “&” to split at.");
    expect((await inject("DELETE", "/hygiene/artist-lines/99")).statusCode).toBe(404);
  });
});
