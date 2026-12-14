import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, mock } from "bun:test";
import Fastify, { type FastifyInstance } from "fastify";
import { parseFile } from "music-metadata";
import type { Database } from "../sqlite.js";
import { openDb } from "../db.js";
import { runFfmpeg } from "../test-ffmpeg.js";
import type { FieldDiff } from "./diff.js";

// Every fixture is a copy of one tone, so the scan's AcoustID tier would fold
// them into one recording wherever fpcalc is installed (tag-writes.spec.ts).
mock.module("../match/fingerprint.js", () => ({ computeFingerprint: async () => null }));
const { scanFile } = await import("../scan/scanner.js");
const { tagWritesRoutes } = await import("../routes/tag-writes.js");
const { hygieneRoutes } = await import("../routes/hygiene.js");
const { recordMusicBrainzArtist } = await import("../match/musicBrainzArtists.js");

// Issue #614, end to end: real FLAC, MP3 and M4A files made with ffmpeg,
// scanned, a joined artist line decided by hand (#595) or split by the
// library (#590) or MusicBrainz's artist search (#607), then an artist on
// it renamed through the routes the details panel uses (#464), written,
// read back, and reverted from Library health. Nothing asks MusicBrainz:
// its search's answers are recorded straight into the database.

type Format = "flac" | "mp3" | "m4a" | "wav" | "ogg";

let templates: Record<Format, string>;
let templateDir: string | undefined;
let db: Database;
let app: FastifyInstance;
let dir: string;
let rootId: number;

beforeAll(() => {
  const made = mkdtempSync(path.join(tmpdir(), "legato-rename-decisions-templates-"));
  templateDir = made;
  const make = (format: Format) => {
    const out = path.join(made, `t.${format}`);
    // An Ogg is Opus, the writer's example of a format it can't write.
    runFfmpeg(["-f", "lavfi", "-i", "sine=frequency=440:duration=0.2", ...(format === "ogg" ? ["-c:a", "libopus"] : []), out]);
    return out;
  };
  templates = { flac: make("flac"), mp3: make("mp3"), m4a: make("m4a"), wav: make("wav"), ogg: make("ogg") };
});

afterAll(() => {
  if (templateDir) rmSync(templateDir, { recursive: true, force: true });
});

beforeEach(async () => {
  db = openDb(":memory:");
  dir = mkdtempSync(path.join(tmpdir(), "legato-rename-decisions-"));
  rootId = (db.prepare("INSERT INTO library_roots (path) VALUES (?) RETURNING id").get(dir) as { id: number }).id;
  app = Fastify();
  await app.register(tagWritesRoutes(db), { prefix: "/api/v1" });
  await app.register(hygieneRoutes(db), { prefix: "/api/v1" });
});

afterEach(async () => {
  await app.close();
  rmSync(dir, { recursive: true, force: true });
});

type Track = { fileId: number; recordingId: number; path: string };

/** A file of `format`, tagged by ffmpeg, scanned. `name` is its path under
 *  the library, without the extension. */
async function addFile(format: Format, name: string, tags: { artist: string; title: string; album: string }): Promise<Track> {
  const file = path.join(dir, `${name}.${format}`);
  mkdirSync(path.dirname(file), { recursive: true });
  const metadata = Object.entries(tags).flatMap(([key, value]) => ["-metadata", `${key}=${value}`]);
  runFfmpeg(["-i", templates[format], "-map_metadata", "-1", ...metadata, "-c", "copy", file]);
  await scanFile(db, rootId, file);
  const row = db.prepare("SELECT id, recording_node_id FROM files WHERE file_path = ?").get(file) as {
    id: number;
    recording_node_id: number;
  };
  return { fileId: row.id, recordingId: row.recording_node_id, path: file };
}

// The artists a track credits as its performers, in credit order.
function credited(track: Track): { id: number; title: string }[] {
  const recording = (db.prepare("SELECT recording_node_id AS id FROM files WHERE id = ?").get(track.fileId) as { id: number }).id;
  return db
    .prepare(
      `SELECT n.id, n.title FROM edges e JOIN nodes n ON n.id = e.to_node
        WHERE e.from_node = ? AND e.type = 'performed_by' AND e.source = 'local' ORDER BY e.id`,
    )
    .all(recording) as { id: number; title: string }[];
}

function artistNamed(title: string): number | null {
  return (db.prepare("SELECT id FROM nodes WHERE type = 'artist' AND title = ?").get(title) as { id: number } | undefined)?.id ?? null;
}

type Decision = { id: number; line: string; kind: "split" | "whole"; names: string[] | null; decidedAt: string };

async function decisions(): Promise<Decision[]> {
  return (await app.inject({ method: "GET", url: "/api/v1/hygiene/artist-lines" })).json();
}

async function decide(line: string, kind: "split" | "whole", names?: string[]): Promise<Decision> {
  const res = await app.inject({ method: "POST", url: "/api/v1/hygiene/artist-lines", payload: { line, kind, names } });
  expect(res.statusCode).toBe(200);
  return res.json().decision;
}

type Review = { noop: boolean; editId: number; writeIds: number[]; fileCount: number; formats: string[]; skipped: unknown[] };

async function review(nodeId: number, name: string): Promise<Review> {
  const res = await app.inject({ method: "POST", url: "/api/v1/tag-writes", payload: { nodeId, changes: { name } } });
  expect(res.statusCode).toBe(200);
  return res.json();
}

async function approveEdit(editId: number): Promise<void> {
  const res = await app.inject({ method: "POST", url: `/api/v1/tag-writes/edits/${editId}/approve` });
  expect(res.statusCode).toBe(200);
}

async function approveOne(writeId: number): Promise<void> {
  const res = await app.inject({ method: "POST", url: `/api/v1/tag-writes/${writeId}/approve` });
  expect(res.statusCode).toBe(200);
}

async function revert(writeId: number): Promise<void> {
  const res = await app.inject({ method: "POST", url: `/api/v1/tag-writes/${writeId}/revert` });
  expect(res.statusCode).toBe(200);
}

// What the review will write to a file, field by field.
function writes(writeId: number): Record<string, unknown> {
  const { diff_json } = db.prepare("SELECT diff_json FROM tag_writes WHERE id = ?").get(writeId) as { diff_json: string };
  return Object.fromEntries((JSON.parse(diff_json) as FieldDiff[]).map((d) => [d.field, d.newValue]));
}

function writeFor(r: Review, track: Track): number {
  const id = r.writeIds.find(
    (w) => (db.prepare("SELECT file_id FROM tag_writes WHERE id = ?").get(w) as { file_id: number }).file_id === track.fileId,
  );
  if (id == null) throw new Error(`the review writes nothing to ${track.path}`);
  return id;
}

const FORMAT_WORD: Record<Format, string> = { flac: "FLAC", mp3: "MP3", m4a: "M4A", wav: "WAV", ogg: "OGG" };

describe.each(["flac", "mp3", "m4a", "wav"] as const)("renaming an artist a joined line names (%s)", (format) => {
  // The issue's first case: the review found nothing to write, and the
  // file kept the old line.
  it("writes their part of a line the owner split, and the split follows the rename and comes back on revert", async () => {
    const duet = await addFile(format, "Duets/01", { artist: "Willie Nelson & Somebody Unheard Of", title: "Duet", album: "Duets" });
    await addFile("flac", "Willie Nelson/01", { artist: "Willie Nelson", title: "Alone", album: "Alone" });
    const willie = artistNamed("Willie Nelson")!;
    const before = await decide("Willie Nelson & Somebody Unheard Of", "split", ["Willie Nelson", "Somebody Unheard Of"]);
    const somebody = artistNamed("Somebody Unheard Of")!;
    expect(credited(duet)).toEqual([
      { id: willie, title: "Willie Nelson" },
      { id: somebody, title: "Somebody Unheard Of" },
    ]);

    const r = await review(somebody, "Somebody Else");
    expect(r).toMatchObject({ noop: false, fileCount: 1, formats: [FORMAT_WORD[format]] });
    // Only the line: the decision carries the split, so no ARTISTS list.
    expect(writes(r.writeIds[0]!)).toEqual({ artist: "Willie Nelson & Somebody Else" });
    await approveEdit(r.editId);

    expect((await parseFile(duet.path)).common.artist).toBe("Willie Nelson & Somebody Else");
    expect(await decisions()).toEqual([
      {
        id: expect.any(Number),
        line: "Willie Nelson & Somebody Else",
        kind: "split",
        names: ["Willie Nelson", "Somebody Else"],
        decidedAt: before.decidedAt,
      },
    ]);
    expect(credited(duet)).toEqual([
      { id: willie, title: "Willie Nelson" },
      { id: somebody, title: "Somebody Else" },
    ]);
    expect(artistNamed("Willie Nelson & Somebody Else")).toBeNull();

    await revert(r.writeIds[0]!);
    expect((await parseFile(duet.path)).common.artist).toBe("Willie Nelson & Somebody Unheard Of");
    expect(await decisions()).toEqual([before]);
    expect(credited(duet)).toEqual([
      { id: willie, title: "Willie Nelson" },
      { id: somebody, title: "Somebody Unheard Of" },
    ]);
  });

  // The issue's second case: the decision stayed keyed to the old line,
  // and the new one was left to the rules.
  it("rewrites a line the owner kept whole, keeps it whole under its new text, and puts it back on revert", async () => {
    const sketch = await addFile(format, "Duo/01", { artist: "Smith & Jones", title: "Sketch", album: "Duo" });
    // The library knows a Smith and a Jones Band from their own records,
    // so the rules alone would split the new line.
    await addFile("flac", "Smith/01", { artist: "Smith", title: "Solo", album: "Smith" });
    await addFile("flac", "Jones Band/01", { artist: "Jones Band", title: "Band", album: "Jones Band" });
    const before = await decide("Smith & Jones", "whole");
    const duo = artistNamed("Smith & Jones")!;
    expect(credited(sketch)).toEqual([{ id: duo, title: "Smith & Jones" }]);

    const r = await review(duo, "Smith & Jones Band");
    expect(r).toMatchObject({ noop: false, fileCount: 1, formats: [FORMAT_WORD[format]] });
    expect(writes(r.writeIds[0]!)).toEqual({ artist: "Smith & Jones Band" });
    await approveEdit(r.editId);

    expect((await parseFile(sketch.path)).common.artist).toBe("Smith & Jones Band");
    expect(await decisions()).toEqual([
      { id: expect.any(Number), line: "Smith & Jones Band", kind: "whole", names: null, decidedAt: before.decidedAt },
    ]);
    expect(credited(sketch)).toEqual([{ id: duo, title: "Smith & Jones Band" }]);

    await revert(r.writeIds[0]!);
    expect((await parseFile(sketch.path)).common.artist).toBe("Smith & Jones");
    expect(await decisions()).toEqual([before]);
    expect(credited(sketch)).toEqual([{ id: duo, title: "Smith & Jones" }]);
  });

  it("writes their part of a line the library split, with the ARTISTS list that keeps it split", async () => {
    await addFile("flac", "Ada Lark/01", { artist: "Ada Lark", title: "Alone", album: "Ada Lark" });
    const solo = await addFile("flac", "Ben Moss/01", { artist: "Ben Moss", title: "Apart", album: "Ben Moss" });
    const together = await addFile(format, "Lark and Moss/01", {
      artist: "Ada Lark & Ben Moss",
      title: "Together",
      album: "Lark and Moss",
    });
    const ada = artistNamed("Ada Lark")!;
    const ben = artistNamed("Ben Moss")!;
    expect(credited(together)).toEqual([
      { id: ada, title: "Ada Lark" },
      { id: ben, title: "Ben Moss" },
    ]);

    const r = await review(ben, "Ben Moss Trio");
    expect(r).toMatchObject({ noop: false, fileCount: 2 });
    expect(r.formats).toContain(FORMAT_WORD[format]);
    expect(writes(writeFor(r, together))).toEqual({ artist: "Ada Lark & Ben Moss Trio", artists: ["Ada Lark", "Ben Moss Trio"] });
    expect(writes(writeFor(r, solo))).toEqual({ artist: "Ben Moss Trio" });
    await approveEdit(r.editId);

    const tags = (await parseFile(together.path)).common;
    expect(tags.artist).toBe("Ada Lark & Ben Moss Trio");
    expect(tags.artists).toEqual(["Ada Lark", "Ben Moss Trio"]);
    expect(credited(together)).toEqual([
      { id: ada, title: "Ada Lark" },
      { id: ben, title: "Ben Moss Trio" },
    ]);
    expect(credited(solo)).toEqual([{ id: ben, title: "Ben Moss Trio" }]);
    expect(await decisions()).toEqual([]);

    for (const id of r.writeIds) await revert(id);
    expect((await parseFile(together.path)).common.artist).toBe("Ada Lark & Ben Moss");
    expect(credited(together)).toEqual([
      { id: ada, title: "Ada Lark" },
      { id: ben, title: "Ben Moss" },
    ]);
  });

  it("writes their part of a line MusicBrainz's artist search split, with the ARTISTS list", async () => {
    recordMusicBrainzArtist(db, "Willie Nelson & Merle Haggard", null);
    recordMusicBrainzArtist(db, "Willie Nelson", "mb-willie");
    recordMusicBrainzArtist(db, "Merle Haggard", "mb-merle");
    const duet = await addFile(format, "Duets/01", { artist: "Willie Nelson & Merle Haggard", title: "Pancho", album: "Duets" });
    const willie = artistNamed("Willie Nelson")!;
    const merle = artistNamed("Merle Haggard")!;
    expect(credited(duet).map((n) => n.id)).toEqual([willie, merle]);

    const r = await review(merle, "Merle Haggard Jr");
    expect(r).toMatchObject({ noop: false, fileCount: 1, formats: [FORMAT_WORD[format]] });
    expect(writes(r.writeIds[0]!)).toEqual({ artist: "Willie Nelson & Merle Haggard Jr", artists: ["Willie Nelson", "Merle Haggard Jr"] });
    await approveEdit(r.editId);

    expect((await parseFile(duet.path)).common.artists).toEqual(["Willie Nelson", "Merle Haggard Jr"]);
    expect(credited(duet)).toEqual([
      { id: willie, title: "Willie Nelson" },
      { id: merle, title: "Merle Haggard Jr" },
    ]);
  });
});

describe("a decision a rename moved, while some files still carry the old line", () => {
  it("keeps the old decision for a file the writer can't write", async () => {
    const flac = await addFile("flac", "Duets/01", { artist: "Willie Nelson & Somebody Unheard Of", title: "Duet", album: "Duets" });
    const ogg = await addFile("ogg", "Live/01", { artist: "Willie Nelson & Somebody Unheard Of", title: "Duet (Live)", album: "Live" });
    const before = await decide("Willie Nelson & Somebody Unheard Of", "split", ["Willie Nelson", "Somebody Unheard Of"]);
    const somebody = artistNamed("Somebody Unheard Of")!;

    const r = await review(somebody, "Somebody Else");
    expect(r).toMatchObject({ fileCount: 1, skipped: [{ fileId: ogg.fileId }] });
    await approveEdit(r.editId);

    // The Ogg still says the old line, and the owner's split of it still
    // holds there, on a node of the old name, as any file a rename can't
    // write lands on.
    expect((await decisions()).map((d) => [d.line, d.names])).toEqual([
      ["Willie Nelson & Somebody Else", ["Willie Nelson", "Somebody Else"]],
      ["Willie Nelson & Somebody Unheard Of", ["Willie Nelson", "Somebody Unheard Of"]],
    ]);
    expect(credited(flac).map((n) => n.title)).toEqual(["Willie Nelson", "Somebody Else"]);
    expect(credited(ogg).map((n) => n.title)).toEqual(["Willie Nelson", "Somebody Unheard Of"]);

    await revert(r.writeIds[0]!);
    expect(await decisions()).toEqual([before]);
    expect(credited(flac).map((n) => n.id)).toEqual(credited(ogg).map((n) => n.id));
  });

  it("follows Library health's writes one at a time, and their reverts", async () => {
    const one = await addFile("mp3", "Duets/01", { artist: "Willie Nelson & Somebody Unheard Of", title: "Duet", album: "Duets" });
    const two = await addFile("m4a", "Duets/02", { artist: "Willie Nelson & Somebody Unheard Of", title: "Another Duet", album: "Duets" });
    const before = await decide("Willie Nelson & Somebody Unheard Of", "split", ["Willie Nelson", "Somebody Unheard Of"]);
    const somebody = artistNamed("Somebody Unheard Of")!;
    const r = await review(somebody, "Somebody Else");
    const lines = async () => (await decisions()).map((d) => d.line).sort();

    await approveOne(writeFor(r, one));
    expect(await lines()).toEqual(["Willie Nelson & Somebody Else", "Willie Nelson & Somebody Unheard Of"]);
    await approveOne(writeFor(r, two));
    expect(await lines()).toEqual(["Willie Nelson & Somebody Else"]);
    for (const track of [one, two]) expect(credited(track).map((n) => n.title)).toEqual(["Willie Nelson", "Somebody Else"]);

    await revert(writeFor(r, two));
    expect(await lines()).toEqual(["Willie Nelson & Somebody Else", "Willie Nelson & Somebody Unheard Of"]);
    expect(credited(two).map((n) => n.title)).toEqual(["Willie Nelson", "Somebody Unheard Of"]);
    await revert(writeFor(r, one));
    expect(await decisions()).toEqual([before]);
    for (const track of [one, two]) expect(credited(track)).toEqual([expect.anything(), { id: somebody, title: "Somebody Unheard Of" }]);
  });

  it("forgets a line kept whole once its new name has nothing to decide, and brings it back on revert", async () => {
    const sketch = await addFile("flac", "Duo/01", { artist: "Smith & Jones", title: "Sketch", album: "Duo" });
    const before = await decide("Smith & Jones", "whole");
    const duo = artistNamed("Smith & Jones")!;
    const r = await review(duo, "Smith and Jones");
    await approveEdit(r.editId);
    expect(await decisions()).toEqual([]);
    expect(credited(sketch)).toEqual([{ id: duo, title: "Smith and Jones" }]);

    await revert(r.writeIds[0]!);
    expect(await decisions()).toEqual([before]);
    expect(credited(sketch)).toEqual([{ id: duo, title: "Smith & Jones" }]);
  });
});
