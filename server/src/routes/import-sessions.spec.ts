import { afterEach, beforeEach, describe, expect, it, spyOn } from "bun:test";
import * as fs from "node:fs";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import cookie from "@fastify/cookie";
import Fastify, { type FastifyInstance } from "fastify";
import type { Database } from "../sqlite.js";
import { openDb } from "../db.js";
import { installClientAddress } from "../auth/clientAddress.js";
import { installAuthGate } from "../auth/gate.js";
import { createOwnerForTest } from "../auth/test-app.js";
import { createSession } from "../auth/sessions.js";
import { authRoutes } from "./auth.js";
import { importRoutes, SESSION_IDLE_MS } from "./import.js";

// The import session routes (#532): copying planned files into a real
// temporary library folder, never overwriting, resuming, and refusing what
// would land anywhere it shouldn't.

let db: Database;
let app: FastifyInstance;
let token: string;
let base: string;
let root: string;
let outside: string;
let rootId: number;
let clock: number;

function write(file: string, content: string | Buffer) {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, content);
}

beforeEach(async () => {
  db = openDb(":memory:");
  clock = Date.now();
  app = Fastify();
  await app.register(cookie);
  installClientAddress(app);
  installAuthGate(app, db);
  await app.register(authRoutes(db), { prefix: "/api/v1" });
  await app.register(importRoutes(db, { now: () => clock }), { prefix: "/api/v1" });
  await app.ready();
  token = (await createOwnerForTest(app)).token;
  base = mkdtempSync(path.join(tmpdir(), "legato-import-sessions-"));
  root = path.join(base, "library");
  outside = path.join(base, "outside");
  mkdirSync(outside, { recursive: true });
  write(path.join(root, "Young the Giant/Mind Over Matter/01 - Evergreen.flac"), "already here");
  rootId = (db.prepare("INSERT INTO library_roots (path) VALUES (?) RETURNING id").get(root) as { id: number }).id;
});

afterEach(async () => {
  await app.close();
  chmodSync(root, 0o755);
  rmSync(base, { recursive: true, force: true });
});

const auth = () => ({ authorization: `Bearer ${token}` });

const CONTENT: Record<string, string> = {
  "Mind over Matter/01 - Evergreen.flac": "already here",
  "Mind over Matter/02 - Mind Over Matter.flac": "second track bytes",
  "Mind over Matter/Disc 2/01 - Bonus.flac": "bonus",
  "Mind over Matter/cover.jpg": "jpeg",
  "MATRIARCHY NOW/01.flac": "riot",
};

function folders() {
  return [
    {
      name: "Downloads",
      files: Object.entries(CONTENT).map(([p, content]) => ({
        path: p,
        size: Buffer.byteLength(content),
        tags: p.endsWith(".flac")
          ? p.startsWith("MATRIARCHY")
            ? { artist: "Pussy Riot", album: "MATRIARCHY NOW" }
            : { artist: "Young The Giant", album: "Mind over Matter" }
          : undefined,
      })),
    },
  ];
}

type SessionFile = { n: number; folder: number; path: string; target: string; size: number };

async function open(extra: object = {}, headers: Record<string, string> = auth()) {
  return app.inject({
    method: "POST",
    url: "/api/v1/import/sessions",
    headers,
    payload: { libraryRootId: rootId, folders: folders(), ...extra },
  });
}

function send(sessionId: string, file: { n: number }, body: string | Buffer, headers: Record<string, string> = {}) {
  const payload = typeof body === "string" ? Buffer.from(body) : body;
  return app.inject({
    method: "PUT",
    url: `/api/v1/import/sessions/${sessionId}/files/${file.n}`,
    headers: { ...auth(), "content-type": "application/octet-stream", ...headers },
    payload,
  });
}

function partFiles(folder: string): string[] {
  const out: string[] = [];
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.isDirectory()) walk(path.join(dir, entry.name));
      else if (entry.name.startsWith(".legato-part-")) out.push(entry.name);
    }
  };
  walk(folder);
  return out;
}

describe("POST /import/sessions", () => {
  it("lists only what isn't in the library yet, numbered", async () => {
    const res = await open();
    expect(res.statusCode).toBe(200);
    const body = res.json() as { sessionId: string; bytes: number; files: SessionFile[] };
    expect(body.sessionId).toMatch(/^[0-9a-f]{32}$/);
    expect(body.files.map((f) => [f.n, f.target])).toEqual([
      [0, "Pussy Riot/MATRIARCHY NOW/01.flac"],
      [1, "Young the Giant/Mind Over Matter/02 - Mind Over Matter.flac"],
      [2, "Young the Giant/Mind Over Matter/cover.jpg"],
      [3, "Young the Giant/Mind Over Matter/Disc 2/01 - Bonus.flac"],
    ]);
    expect(body.bytes).toBe(4 + 18 + 4 + 5);
  });

  it("leaves skipped albums out", async () => {
    const res = await open({ overrides: [{ folder: 0, source: "MATRIARCHY NOW", skip: true }] });
    expect((res.json().files as SessionFile[]).map((f) => f.target.split("/")[0])).not.toContain("Pussy Riot");
  });

  it("refuses a plan with collisions", async () => {
    const res = await open({ overrides: [{ folder: 0, source: "MATRIARCHY NOW", artist: "Young the Giant", album: "Mind Over Matter" }] });
    expect(res.statusCode).toBe(409);
    expect(res.json().reason).toBe("collisions");
  });

  it("refuses a library folder that can't be written to", async () => {
    if (process.getuid?.() === 0) return; // root writes anywhere
    chmodSync(root, 0o555);
    const res = await open();
    expect(res.statusCode).toBe(409);
    expect(res.json().reason).toBe("root_read_only");
  });

  it("refuses an import the disk hasn't room for, headroom included", async () => {
    const statfs = spyOn(fs, "statfsSync").mockReturnValue({ bavail: 1000, bsize: 1 } as fs.StatsFs);
    try {
      const res = await open();
      expect(res.statusCode).toBe(507);
      expect(res.json()).toMatchObject({ reason: "not_enough_space", bytes: 31, free: 1000 });
    } finally {
      statfs.mockRestore();
    }
  });

  it("is the owner's, and only on the home network", async () => {
    const legacy = db
      .prepare(`INSERT INTO users (provider, provider_user_id, role) VALUES ('github', '42', 'legacy') RETURNING id`)
      .get() as { id: number };
    expect((await open({}, { authorization: `Bearer ${createSession(db, legacy.id).token}` })).json().reason).toBe("owner_only");
    expect((await open({}, { ...auth(), "x-legato-tunnel": "203.0.113.9" })).json().reason).toBe("home_network_only");
  });
});

describe("PUT /import/sessions/:id/files/:n", () => {
  it("copies each file into place, readable by everyone, with its modified time, and leaves no temporary file", async () => {
    const { sessionId, files } = (await open()).json() as { sessionId: string; files: SessionFile[] };
    const mtime = Date.UTC(2014, 0, 21, 12, 0, 0);
    for (const file of files) {
      const res = await send(sessionId, file, CONTENT[file.path]!, { "x-legato-mtime": String(mtime) });
      expect([file.target, res.statusCode, res.json().status]).toEqual([file.target, 200, "copied"]);
      const written = path.join(root, file.target);
      expect(readFileSync(written, "utf8")).toBe(CONTENT[file.path]!);
      expect(statSync(written).mode & 0o777).toBe(0o644);
      expect(statSync(written).mtimeMs).toBe(mtime);
      expect(statSync(written).nlink).toBe(1);
    }
    expect(statSync(path.join(root, "Pussy Riot")).mode & 0o555).toBe(0o555);
    expect(partFiles(root)).toEqual([]);
    expect(readFileSync(path.join(root, "Young the Giant/Mind Over Matter/01 - Evergreen.flac"), "utf8")).toBe("already here");
  });

  it("answers again for a file it already copied, and a new session sends nothing twice", async () => {
    const { sessionId, files } = (await open()).json() as { sessionId: string; files: SessionFile[] };
    for (const file of files) await send(sessionId, file, CONTENT[file.path]!);
    expect((await send(sessionId, files[0]!, CONTENT[files[0]!.path]!)).json().status).toBe("copied");
    const again = (await open()).json() as { files: SessionFile[] };
    expect(again.files).toEqual([]);
  });

  it("counts a target that appeared at the planned size as already there", async () => {
    const { sessionId, files } = (await open()).json() as { sessionId: string; files: SessionFile[] };
    const riot = files.find((f) => f.target.startsWith("Pussy Riot"))!;
    write(path.join(root, riot.target), "riot");
    expect((await send(sessionId, riot, "riot")).json().status).toBe("already_there");
  });

  it("never overwrites a different file at the target", async () => {
    const { sessionId, files } = (await open()).json() as { sessionId: string; files: SessionFile[] };
    const riot = files.find((f) => f.target.startsWith("Pussy Riot"))!;
    write(path.join(root, riot.target), "someone else's file");
    const res = await send(sessionId, riot, "riot");
    expect(res.statusCode).toBe(409);
    expect(res.json().reason).toBe("different_file_there");
    expect(readFileSync(path.join(root, riot.target), "utf8")).toBe("someone else's file");
    expect(partFiles(root)).toEqual([]);
  });

  it("refuses a body that isn't the planned size", async () => {
    const { sessionId, files } = (await open()).json() as { sessionId: string; files: SessionFile[] };
    const res = await send(sessionId, files[0]!, "much longer than the four planned bytes");
    expect(res.statusCode).toBe(400);
    expect(res.json().reason).toBe("wrong_size");
    expect(existsSync(path.join(root, files[0]!.target))).toBe(false);
  });

  it("refuses to follow a symlinked folder out of the library", async () => {
    symlinkSync(outside, path.join(root, "Pussy Riot"));
    const { sessionId, files } = (await open()).json() as { sessionId: string; files: SessionFile[] };
    const riot = files.find((f) => f.target.startsWith("Pussy Riot"))!;
    const res = await send(sessionId, riot, "riot");
    expect(res.statusCode).toBe(400);
    expect(res.json().reason).toBe("outside_root");
    expect(readdirSync(outside)).toEqual([]);
  });

  it("answers 404 for a file number the session doesn't have, or a session that's gone", async () => {
    const { sessionId } = (await open()).json() as { sessionId: string };
    expect((await send(sessionId, { n: 99 }, "x")).json().reason).toBe("no_such_file");
    expect((await send("0".repeat(32), { n: 0 }, "x")).json().reason).toBe("no_such_session");
  });

  it("ends a session after an hour without a request", async () => {
    const { sessionId, files } = (await open()).json() as { sessionId: string; files: SessionFile[] };
    clock += SESSION_IDLE_MS + 1;
    const res = await send(sessionId, files[0]!, CONTENT[files[0]!.path]!);
    expect(res.statusCode).toBe(404);
    expect(res.json().reason).toBe("no_such_session");
  });

  it("refuses the tunnel here too", async () => {
    const { sessionId, files } = (await open()).json() as { sessionId: string; files: SessionFile[] };
    const res = await send(sessionId, files[0]!, CONTENT[files[0]!.path]!, { "x-legato-tunnel": "203.0.113.9" });
    expect(res.json().reason).toBe("home_network_only");
  });
});

describe("finishing and giving up", () => {
  it("says what was copied and starts an incremental scan, which gives new albums their places on the map", async () => {
    const { sessionId, files } = (await open()).json() as { sessionId: string; files: SessionFile[] };
    for (const file of files.slice(0, 3)) await send(sessionId, file, CONTENT[file.path]!);
    const res = await app.inject({ method: "POST", url: `/api/v1/import/sessions/${sessionId}/finish`, headers: auth() });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body).toMatchObject({ files: 4, copied: 3, alreadyThere: 0, notSent: 1 });
    const job = db.prepare("SELECT library_root_id, mode FROM scan_jobs WHERE id = ?").get(body.scanJobId) as {
      library_root_id: number;
      mode: string;
    };
    expect(job).toEqual({ library_root_id: rootId, mode: "incremental" });
    expect((await send(sessionId, files[3]!, CONTENT[files[3]!.path]!)).json().reason).toBe("no_such_session");
  });

  it("starts no scan when nothing was copied", async () => {
    const { sessionId } = (await open()).json() as { sessionId: string };
    const res = await app.inject({ method: "POST", url: `/api/v1/import/sessions/${sessionId}/finish`, headers: auth() });
    expect(res.json()).toMatchObject({ copied: 0, scanJobId: null });
  });

  it("gives up without removing what was copied", async () => {
    const { sessionId, files } = (await open()).json() as { sessionId: string; files: SessionFile[] };
    await send(sessionId, files[0]!, CONTENT[files[0]!.path]!);
    const res = await app.inject({ method: "DELETE", url: `/api/v1/import/sessions/${sessionId}`, headers: auth() });
    expect(res.json()).toMatchObject({ copied: 1, notSent: 3 });
    expect(existsSync(path.join(root, files[0]!.target))).toBe(true);
  });
});
