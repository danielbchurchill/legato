import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { FastifyInstance } from "fastify";
import type { Database } from "../sqlite.js";
import { openDb } from "../db.js";
import { buildTestApp, createOwnerForTest } from "../auth/test-app.js";
import { createSession } from "../auth/sessions.js";

// POST /import/plan (#529): who may ask, what it refuses, and the plan it
// answers with against a real library folder on disk.

let db: Database;
let app: FastifyInstance;
let token: string;
let root: string;
let rootId: number;

function touch(relative: string, bytes = 0) {
  const file = path.join(root, relative);
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, Buffer.alloc(bytes));
}

beforeEach(async () => {
  db = openDb(":memory:");
  ({ app } = await buildTestApp(db));
  token = (await createOwnerForTest(app)).token;
  root = mkdtempSync(path.join(tmpdir(), "legato-import-root-"));
  touch("Young the Giant/Mind Over Matter/01 - Evergreen.flac", 10);
  touch("Fiona Apple/Tidal/01. Sleep to Dream.flac");
  touch(".hidden/Not An Album/01.flac");
  rootId = (db.prepare("INSERT INTO library_roots (path) VALUES (?) RETURNING id").get(root) as { id: number }).id;
});

afterEach(async () => {
  await app.close();
  chmodSync(root, 0o755);
  rmSync(root, { recursive: true, force: true });
});

function plan(payload: unknown, headers: Record<string, string> = { authorization: `Bearer ${token}` }) {
  return app.inject({ method: "POST", url: "/api/v1/import/plan", headers, payload: payload as object });
}

const downloads = {
  name: "Downloads",
  files: [
    { path: "Mind over Matter/01 - Evergreen.flac", size: 10, tags: { artist: "Young The Giant", album: "Mind over Matter" } },
    { path: "Mind over Matter/02 - Mind Over Matter.flac", size: 20, tags: { artist: "Young The Giant", album: "Mind over Matter" } },
    { path: "Mind over Matter/cover.jpg", size: 5 },
    { path: "Mind over Matter/.DS_Store", size: 1 },
    { path: "MATRIARCHY NOW/01.flac", size: 30, tags: { artist: "Pussy Riot", album: "MATRIARCHY NOW" } },
  ],
};

describe("POST /import/plan: who may ask", () => {
  it("is behind the sign-in gate", async () => {
    expect((await plan({ libraryRootId: rootId, folders: [downloads] }, {})).statusCode).toBe(401);
  });

  it("refuses a signed-in user who isn't the owner", async () => {
    const legacy = db
      .prepare(`INSERT INTO users (provider, provider_user_id, role) VALUES ('github', '42', 'legacy') RETURNING id`)
      .get() as {
      id: number;
    };
    const res = await plan(
      { libraryRootId: rootId, folders: [downloads] },
      { authorization: `Bearer ${createSession(db, legacy.id).token}` },
    );
    expect(res.statusCode).toBe(403);
    expect(res.json().reason).toBe("owner_only");
  });

  it("refuses the owner through legato.fm's tunnel: the upload can't follow", async () => {
    const res = await plan(
      { libraryRootId: rootId, folders: [downloads] },
      { authorization: `Bearer ${token}`, "x-legato-tunnel": "203.0.113.9" },
    );
    expect(res.statusCode).toBe(403);
    expect(res.json().reason).toBe("home_network_only");
  });
});

describe("POST /import/plan: what it refuses", () => {
  it("answers 404 for a root that isn't this server's, or is turned off", async () => {
    expect((await plan({ libraryRootId: rootId + 99, folders: [downloads] })).json().reason).toBe("no_such_root");
    db.prepare("UPDATE library_roots SET enabled = 0 WHERE id = ?").run(rootId);
    const res = await plan({ libraryRootId: rootId, folders: [downloads] });
    expect(res.statusCode).toBe(404);
  });

  it("answers 409 when the root's folder isn't there, like an unplugged drive", async () => {
    const gone = (
      db.prepare("INSERT INTO library_roots (path) VALUES (?) RETURNING id").get(path.join(root, "unplugged")) as { id: number }
    ).id;
    const res = await plan({ libraryRootId: gone, folders: [downloads] });
    expect(res.statusCode).toBe(409);
    expect(res.json().reason).toBe("root_unreachable");
  });

  it("refuses paths that could land anywhere but inside the chosen folder", async () => {
    for (const bad of ["../escape.flac", "/etc/passwd", "a\\b.flac", "a//b.flac", "a/./b.flac", "a/../../b.flac", "nul\u0000.flac", ""]) {
      const res = await plan({ libraryRootId: rootId, folders: [{ name: "X", files: [{ path: bad, size: 1 }] }] });
      expect([bad, res.statusCode]).toEqual([bad, 400]);
    }
  });

  it("refuses a request without a root, folders, sizes or names", async () => {
    const cases = [
      { folders: [downloads] },
      { libraryRootId: rootId, folders: [] },
      { libraryRootId: rootId, folders: [{ name: "", files: [] }] },
      { libraryRootId: rootId, folders: [{ name: "X", files: [{ path: "a.flac" }] }] },
      {
        libraryRootId: rootId,
        folders: [
          {
            name: "X",
            files: [
              { path: "a.flac", size: 1 },
              { path: "a.flac", size: 1 },
            ],
          },
        ],
      },
      { libraryRootId: rootId, folders: [downloads], overrides: [{ folder: 5, source: "" }] },
    ];
    for (const body of cases) expect((await plan(body)).statusCode).toBe(400);
  });
});

describe("POST /import/plan: the plan", () => {
  it("places each album, reusing the library's folders, and leaves what's already there alone", async () => {
    const res = await plan({ libraryRootId: rootId, folders: [downloads] });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.root).toEqual({ id: rootId, path: root, writable: true });
    expect(body.collisions).toEqual([]);
    // Albums come in folder-name order, code point by code point, as the
    // copy script sorted them: "MATRIARCHY NOW" before "Mind over Matter".
    expect(body.albums.map((a: { source: string }) => a.source)).toEqual(["MATRIARCHY NOW", "Mind over Matter"]);
    const [riot, young] = body.albums;
    expect(young).toMatchObject({
      folder: 0,
      source: "Mind over Matter",
      artist: "Young The Giant",
      destination: "Young the Giant/Mind Over Matter",
      artistExists: true,
      albumExists: true,
      tracks: 2,
      otherFiles: 1,
      alreadyOnServer: 1,
      filesInExistingFolder: 1,
      bytesToCopy: 25,
      notes: [],
      skip: false,
    });
    expect(young.files).toEqual([
      {
        path: "Mind over Matter/01 - Evergreen.flac",
        target: "Young the Giant/Mind Over Matter/01 - Evergreen.flac",
        size: 10,
        onServer: true,
      },
      {
        path: "Mind over Matter/02 - Mind Over Matter.flac",
        target: "Young the Giant/Mind Over Matter/02 - Mind Over Matter.flac",
        size: 20,
        onServer: false,
      },
      { path: "Mind over Matter/cover.jpg", target: "Young the Giant/Mind Over Matter/cover.jpg", size: 5, onServer: false },
    ]);
    expect(riot).toMatchObject({ destination: "Pussy Riot/MATRIARCHY NOW", artistExists: false, albumExists: false, bytesToCopy: 30 });
  });

  it("doesn't take a hidden folder in the root for an artist", async () => {
    const res = await plan({
      libraryRootId: rootId,
      folders: [{ name: "X", files: [{ path: "01.flac", size: 1, tags: { artist: "hidden", album: "Not An Album" } }] }],
    });
    expect(res.json().albums[0]).toMatchObject({ artistDir: "hidden", artistExists: false });
  });

  it("takes a rename and a skip, and drops the guess's notes", async () => {
    const res = await plan({
      libraryRootId: rootId,
      folders: [downloads, { name: "Untitled", files: [{ path: "01.flac", size: 1 }] }],
      overrides: [
        { folder: 0, source: "MATRIARCHY NOW", album: "MATRIARCHY NOW (Deluxe)" },
        { folder: 1, source: "", artist: "Someone", album: "Something" },
        { folder: 0, source: "Mind over Matter", skip: true },
      ],
    });
    const albums = res.json().albums as { source: string; destination: string; skip: boolean; notes: string[] }[];
    expect(albums.map((a) => [a.destination, a.skip, a.notes])).toEqual([
      ["Pussy Riot/MATRIARCHY NOW (Deluxe)", false, []],
      ["Young the Giant/Mind Over Matter", true, []],
      ["Someone/Something", false, []],
    ]);
  });

  it("reports two albums that would land in the same folder", async () => {
    const again = { name: "Elsewhere", files: [{ path: "01.flac", size: 1, tags: { artist: "pussy riot", album: "Matriarchy Now" } }] };
    const res = await plan({ libraryRootId: rootId, folders: [downloads, again] });
    expect(res.json().collisions).toEqual([{ albums: [0, 2], destination: "Pussy Riot/MATRIARCHY NOW" }]);
  });

  it("says when the library folder can't be written to, like a read-only Docker mount", async () => {
    if (process.getuid?.() === 0) return; // root writes anywhere
    chmodSync(root, 0o555);
    const res = await plan({ libraryRootId: rootId, folders: [downloads] });
    expect(res.statusCode).toBe(200);
    expect(res.json().root.writable).toBe(false);
  });
});
