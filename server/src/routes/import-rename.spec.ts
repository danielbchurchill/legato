import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import cookie from "@fastify/cookie";
import Fastify, { type FastifyInstance } from "fastify";
import { parseFile } from "music-metadata";
import type { Database } from "../sqlite.js";
import { openDb } from "../db.js";
import { installClientAddress } from "../auth/clientAddress.js";
import { installAuthGate } from "../auth/gate.js";
import { createOwnerForTest } from "../auth/test-app.js";
import { unwatchLibraryRoot } from "../scan/watcher.js";
import { runFfmpeg } from "../test-ffmpeg.js";
import { authRoutes } from "./auth.js";
import { importRoutes } from "./import.js";

// Issue #587: a rename in add music's review step reaches the copies' tags,
// so the scan the copy starts files the album under the new names. Real
// FLAC, MP3 and M4A files made by ffmpeg, formats tag write-back covers,
// and an Opus file in an Ogg, which it leaves out. Planned, copied and finished through the
// routes, then scanned for real.

let db: Database;
let app: FastifyInstance;
let token: string;
let base: string;
let here: string;
let root: string;
let rootId: number;

const auth = () => ({ authorization: `Bearer ${token}` });

type Track = { file: string; artist: string; extra?: string[] };

// The person's own folder: "Old Album" by "Old Artist", one track with a guest.
const TRACKS: Track[] = [
  { file: "01 One.flac", artist: "Old Artist" },
  { file: "02 Two.mp3", artist: "Old Artist feat. Guest" },
  { file: "03 Three.m4a", artist: "Old Artist", extra: ["-c:a", "aac"] },
];

function makeTrack(folder: string, track: Track, index: number) {
  const file = path.join(folder, track.file);
  mkdirSync(folder, { recursive: true });
  runFfmpeg([
    "-f",
    "lavfi",
    "-i",
    `sine=frequency=${330 + index * 110}:duration=0.4`,
    ...(track.extra ?? []),
    "-metadata",
    `artist=${track.artist}`,
    "-metadata",
    "album_artist=Old Artist",
    "-metadata",
    "album=Old Album",
    "-metadata",
    `title=${track.file.replace(/^\d+ |\.\w+$/g, "")}`,
    "-metadata",
    `track=${index + 1}`,
    file,
  ]);
}

beforeEach(async () => {
  db = openDb(":memory:");
  app = Fastify();
  await app.register(cookie);
  installClientAddress(app);
  installAuthGate(app, db);
  await app.register(authRoutes(db), { prefix: "/api/v1" });
  await app.register(importRoutes(db), { prefix: "/api/v1" });
  await app.ready();
  token = (await createOwnerForTest(app)).token;
  base = mkdtempSync(path.join(tmpdir(), "legato-import-rename-"));
  here = path.join(base, "this computer");
  root = path.join(base, "library");
  mkdirSync(root, { recursive: true });
  rootId = (db.prepare("INSERT INTO library_roots (path) VALUES (?) RETURNING id").get(root) as { id: number }).id;
});

afterEach(async () => {
  unwatchLibraryRoot(rootId);
  await app.close();
  rmSync(base, { recursive: true, force: true });
});

/** The chosen folder as the desktop app reads it: each file's path, size
 * and the three tags the plan names albums from. */
function chosen(album: string, files: string[]) {
  return [
    {
      name: "Downloads",
      files: files.map((file) => {
        const track = TRACKS.find((t) => t.file === file);
        return {
          path: `${album}/${file}`,
          size: statSync(path.join(here, album, file)).size,
          tags:
            track || file.endsWith(".ogg")
              ? { artist: track?.artist ?? "Old Artist", albumArtist: "Old Artist", album: "Old Album" }
              : undefined,
        };
      }),
    },
  ];
}

const RENAME = [{ folder: 0, source: "Old Album", artist: "New Artist", album: "New Album" }];

type SessionFile = { n: number; path: string; target: string };

/** Plans, opens a session, sends every file's bytes and finishes, as the app
 * does, then waits for the scan the finish starts. */
async function addMusic(album: string, files: string[]) {
  const payload = { libraryRootId: rootId, folders: chosen(album, files), overrides: RENAME };
  const plan = (await app.inject({ method: "POST", url: "/api/v1/import/plan", headers: auth(), payload })).json();
  const opened = await app.inject({ method: "POST", url: "/api/v1/import/sessions", headers: auth(), payload });
  expect(opened.statusCode).toBe(200);
  const session = opened.json() as { sessionId: string; files: SessionFile[] };
  for (const file of session.files) {
    const res = await app.inject({
      method: "PUT",
      url: `/api/v1/import/sessions/${session.sessionId}/files/${file.n}`,
      headers: { ...auth(), "content-type": "application/octet-stream" },
      payload: readFileSync(path.join(here, file.path)),
    });
    expect(res.json()).toEqual({ status: "copied" });
  }
  const finished = (
    await app.inject({ method: "POST", url: `/api/v1/import/sessions/${session.sessionId}/finish`, headers: auth() })
  ).json() as { copied: number; scanJobId: number; untagged: { target: string; reason: string }[] };
  const deadline = Date.now() + 20_000;
  while ((db.prepare("SELECT status FROM scan_jobs WHERE id = ?").get(finished.scanJobId) as { status: string }).status === "running") {
    if (Date.now() > deadline) throw new Error("the scan after the copy didn't finish");
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  return { plan, session, finished };
}

function titles(type: string): string[] {
  return (db.prepare("SELECT title FROM nodes WHERE type = ? ORDER BY title").all(type) as { title: string }[]).map((n) => n.title);
}

async function tagsOf(target: string) {
  const { common } = await parseFile(path.join(root, target));
  return { artist: common.artist, albumArtist: common.albumArtist, album: common.album };
}

describe("a rename in add music's review step", () => {
  it("writes the new names into FLAC, MP3 and M4A copies, and the scan files the album under them", async () => {
    TRACKS.forEach((track, i) => makeTrack(path.join(here, "Old Album"), track, i));
    writeFileSync(path.join(here, "Old Album", "cover.jpg"), "not really a jpeg");
    const originals = TRACKS.map((t) => readFileSync(path.join(here, "Old Album", t.file)));

    const { plan, finished } = await addMusic("Old Album", [...TRACKS.map((t) => t.file), "cover.jpg"]);
    expect(plan.albums[0]).toMatchObject({
      artist: "New Artist",
      album: "New Album",
      destination: "New Artist/New Album",
      retag: { artist: { from: "Old Artist", to: "New Artist" }, album: "New Album" },
    });
    expect(finished).toMatchObject({ copied: 4, untagged: [] });

    // The copies on the server say the new names; the guest keeps their part.
    const renamed = { artist: "New Artist", albumArtist: "New Artist", album: "New Album" };
    expect(await tagsOf("New Artist/New Album/01 One.flac")).toEqual(renamed);
    expect(await tagsOf("New Artist/New Album/02 Two.mp3")).toEqual({
      artist: "New Artist feat. Guest",
      albumArtist: "New Artist",
      album: "New Album",
    });
    expect(await tagsOf("New Artist/New Album/03 Three.m4a")).toEqual(renamed);
    // A file that isn't a track is copied as it came.
    expect(readFileSync(path.join(root, "New Artist/New Album/cover.jpg"), "utf8")).toBe("not really a jpeg");
    // The person's own files are never touched.
    TRACKS.forEach((t, i) => expect(readFileSync(path.join(here, "Old Album", t.file)).equals(originals[i]!)).toBe(true));

    // The first time the library has the album, it's under the new names.
    expect(titles("release")).toEqual(["New Album"]);
    expect(titles("artist")).toEqual(["Guest", "New Artist"]);
    expect(titles("recording")).toEqual(["One", "Three", "Two"]);
    const files = db.prepare("SELECT file_path FROM files WHERE missing_since IS NULL ORDER BY file_path").all() as { file_path: string }[];
    expect(files.map((f) => path.relative(root, f.file_path))).toEqual(TRACKS.map((t) => `New Artist/New Album/${t.file}`));
  });

  it("copies an Ogg file as it is, and names it as one that kept its old names", async () => {
    makeTrack(path.join(here, "Old Album"), TRACKS[0]!, 0);
    makeTrack(path.join(here, "Old Album"), { file: "02 Two.ogg", artist: "Old Artist", extra: ["-c:a", "libopus"] }, 1);
    const ogg = readFileSync(path.join(here, "Old Album", "02 Two.ogg"));

    const { finished } = await addMusic("Old Album", ["01 One.flac", "02 Two.ogg"]);
    expect(finished).toMatchObject({
      copied: 2,
      untagged: [
        { target: "New Artist/New Album/02 Two.ogg", reason: "Legato can't write tags to Ogg files yet, only FLAC, MP3, M4A and WAV" },
      ],
    });
    expect(readFileSync(path.join(root, "New Artist/New Album/02 Two.ogg")).equals(ogg)).toBe(true);
    expect((await tagsOf("New Artist/New Album/01 One.flac")).album).toBe("New Album");
    // The Ogg reads as it was tagged, as the done step says it will.
    expect(titles("release")).toEqual(["New Album", "Old Album"]);
  });

  it("leaves a file that was already on the server as it is", async () => {
    TRACKS.slice(0, 2).forEach((track, i) => makeTrack(path.join(here, "Old Album"), track, i));
    // An earlier copy of track one is already in the renamed album's folder,
    // still under the old names.
    mkdirSync(path.join(root, "New Artist/New Album"), { recursive: true });
    const earlier = readFileSync(path.join(here, "Old Album", "01 One.flac"));
    writeFileSync(path.join(root, "New Artist/New Album/01 One.flac"), earlier);

    const { plan, session, finished } = await addMusic("Old Album", ["01 One.flac", "02 Two.mp3"]);
    expect(plan.albums[0].alreadyOnServer).toBe(1);
    expect(session.files.map((f) => f.target)).toEqual(["New Artist/New Album/02 Two.mp3"]);
    expect(finished).toMatchObject({ copied: 1, untagged: [] });
    expect(readFileSync(path.join(root, "New Artist/New Album/01 One.flac")).equals(earlier)).toBe(true);
    expect((await tagsOf("New Artist/New Album/02 Two.mp3")).album).toBe("New Album");
  });

  it("renames only what was renamed: a new album title keeps each track's artist", async () => {
    makeTrack(path.join(here, "Old Album"), TRACKS[1]!, 0);
    const payload = {
      libraryRootId: rootId,
      folders: chosen("Old Album", ["02 Two.mp3"]),
      overrides: [{ folder: 0, source: "Old Album", artist: "Old Artist", album: "Better Title" }],
    };
    const opened = (await app.inject({ method: "POST", url: "/api/v1/import/sessions", headers: auth(), payload })).json() as {
      sessionId: string;
      files: SessionFile[];
    };
    await app.inject({
      method: "PUT",
      url: `/api/v1/import/sessions/${opened.sessionId}/files/0`,
      headers: { ...auth(), "content-type": "application/octet-stream" },
      payload: readFileSync(path.join(here, "Old Album", "02 Two.mp3")),
    });
    expect(await tagsOf("Old Artist/Better Title/02 Two.mp3")).toEqual({
      artist: "Old Artist feat. Guest",
      albumArtist: "Old Artist",
      album: "Better Title",
    });
    await app.inject({ method: "DELETE", url: `/api/v1/import/sessions/${opened.sessionId}`, headers: auth() });
  });
});
