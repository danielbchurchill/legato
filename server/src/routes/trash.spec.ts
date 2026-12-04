import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { FastifyInstance } from "fastify";
import type { Database } from "../sqlite.js";
import { openDb } from "../db.js";
import { buildTestApp, createOwnerForTest } from "../auth/test-app.js";
import { createSession } from "../auth/sessions.js";
import { runFullScan } from "../scan/scanner.js";
import { runFfmpeg } from "../test-ffmpeg.js";
import { TRASH_DIR } from "../trash/paths.js";

// Issue #593's routes, against a real temporary library folder: the owner
// deletes, lists, restores and empties; nobody else can do any of it.

let db: Database;
let app: FastifyInstance;
let owner: { token: string; mediaTicket: string };
let root: string;
let rootId: number;

beforeEach(async () => {
  db = openDb(":memory:");
  ({ app } = await buildTestApp(db));
  owner = await createOwnerForTest(app);
  root = mkdtempSync(path.join(tmpdir(), "legato-trash-routes-"));
  for (const n of [1, 2]) {
    const file = path.join(root, `Gamma/Third/0${n} Third ${n}.flac`);
    mkdirSync(path.dirname(file), { recursive: true });
    runFfmpeg([
      "-f", "lavfi", "-i", "anullsrc=r=8000:cl=mono", "-t", "1",
      "-metadata", "artist=Gamma", "-metadata", "album_artist=Gamma", "-metadata", "album=Third",
      "-metadata", `title=Third ${n}`, "-metadata", `track=${n}`,
      file,
    ]);
  }
  rootId = (db.prepare("INSERT INTO library_roots (path) VALUES (?) RETURNING id").get(root) as { id: number }).id;
  await runFullScan(db, rootId, root);
});

afterEach(async () => {
  await app.close();
  rmSync(root, { recursive: true, force: true });
});

const album = () => (db.prepare("SELECT id FROM nodes WHERE type = 'release' AND title = 'Third'").get() as { id: number } | undefined)?.id;
const as = (token: string) => ({ authorization: `Bearer ${token}` });

describe("the trash routes", () => {
  it("let the owner see what goes, delete it, list it, restore it and empty the trash", async () => {
    const id = album()!;
    const plan = await app.inject({ method: "GET", url: `/api/v1/trash/plan/${id}`, headers: as(owner.token) });
    expect(plan.statusCode).toBe(200);
    expect(plan.json()).toMatchObject({ kind: "album", title: "Third", fileCount: 2, folders: ["Gamma/Third"], refusal: null });
    expect(plan.json().files.map((f: { path: string }) => f.path)).toEqual(["Gamma/Third/01 Third 1.flac", "Gamma/Third/02 Third 2.flac"]);

    const deleted = await app.inject({ method: "POST", url: "/api/v1/trash", headers: as(owner.token), payload: { nodeId: id } });
    expect(deleted.statusCode).toBe(201);
    expect(deleted.json().deleted.recordings).toHaveLength(2);
    expect(existsSync(path.join(root, TRASH_DIR, "Gamma/Third"))).toBe(true);
    expect(album()).toBeUndefined();

    const list = await app.inject({ method: "GET", url: "/api/v1/trash", headers: as(owner.token) });
    expect(list.json()).toMatchObject({ fileCount: 2, items: [{ kind: "album", title: "Third", from: ["Gamma/Third"] }] });
    const itemId = list.json().items[0].id;

    const restored = await app.inject({ method: "POST", url: `/api/v1/trash/${itemId}/restore`, headers: as(owner.token) });
    expect(restored.statusCode).toBe(200);
    expect(readdirSync(path.join(root, "Gamma/Third")).sort()).toEqual(["01 Third 1.flac", "02 Third 2.flac"]);
    expect(album()).toBeDefined();

    await app.inject({ method: "POST", url: "/api/v1/trash", headers: as(owner.token), payload: { nodeId: album() } });
    const emptied = await app.inject({ method: "DELETE", url: "/api/v1/trash", headers: as(owner.token) });
    expect(emptied.json()).toMatchObject({ items: 1, fileCount: 2 });
    expect(existsSync(path.join(root, TRASH_DIR))).toBe(false);
    expect(existsSync(path.join(root, "Gamma"))).toBe(false);
  });

  it("refuse a second account, and a media ticket in place of a session", async () => {
    const legacy = db
      .prepare(`INSERT INTO users (provider, provider_user_id, role) VALUES ('github', '42', 'legacy') RETURNING id`)
      .get() as { id: number };
    const other = createSession(db, legacy.id).token;
    const id = album()!;
    for (const request of [
      { method: "GET" as const, url: `/api/v1/trash/plan/${id}` },
      { method: "POST" as const, url: "/api/v1/trash", payload: { nodeId: id } },
      { method: "GET" as const, url: "/api/v1/trash" },
      { method: "POST" as const, url: "/api/v1/trash/1/restore" },
      { method: "POST" as const, url: "/api/v1/trash/1/forget" },
      { method: "DELETE" as const, url: "/api/v1/trash" },
    ]) {
      const res = await app.inject({ ...request, headers: as(other) });
      expect(res.statusCode).toBe(403);
      expect(res.json().reason).toBe("owner_only");
    }
    const ticket = await app.inject({ method: "GET", url: `/api/v1/trash?t=${owner.mediaTicket}` });
    expect(ticket.json().reason).toBe("owner_only");
    // Nothing moved.
    expect(readdirSync(path.join(root, "Gamma/Third"))).toHaveLength(2);
    expect(album()).toBe(id);
  });

  // #615: a row that names a place outside the trash, as one from an old
  // backup or edited by hand could.
  it("report an item emptying refuses apart, mark it, and take it out of the list without touching the disk", async () => {
    await app.inject({ method: "POST", url: "/api/v1/trash", headers: as(owner.token), payload: { nodeId: album() } });
    const elsewhere = path.join(root, "not-the-trash");
    mkdirSync(elsewhere);
    db.prepare("UPDATE trash_moves SET trash_path = ?").run(elsewhere);
    const itemId = (await app.inject({ method: "GET", url: "/api/v1/trash", headers: as(owner.token) })).json().items[0].id;

    const emptied = await app.inject({ method: "DELETE", url: "/api/v1/trash", headers: as(owner.token) });
    expect(emptied.json()).toEqual({ items: 0, fileCount: 0, bytes: 0, waiting: 0, refused: 1 });
    const listed = (await app.inject({ method: "GET", url: "/api/v1/trash", headers: as(owner.token) })).json().items[0];
    expect(listed.refused.reason).toBe("outside_trash");
    expect(listed.refused.path).toBe(elsewhere);

    const forgotten = await app.inject({ method: "POST", url: `/api/v1/trash/${itemId}/forget`, headers: as(owner.token) });
    expect(forgotten.statusCode).toBe(200);
    expect((await app.inject({ method: "GET", url: "/api/v1/trash", headers: as(owner.token) })).json().items).toEqual([]);
    expect(existsSync(elsewhere)).toBe(true);
    expect(readdirSync(path.join(root, TRASH_DIR, "Gamma/Third")).sort()).toEqual(["01 Third 1.flac", "02 Third 2.flac"]);

    const again = await app.inject({ method: "POST", url: `/api/v1/trash/${itemId}/forget`, headers: as(owner.token) });
    expect(again.statusCode).toBe(404);
  });

  it("refuse what isn't a track or an album", async () => {
    const artist = (db.prepare("SELECT id FROM nodes WHERE type = 'artist' AND title = 'Gamma'").get() as { id: number }).id;
    const res = await app.inject({ method: "POST", url: "/api/v1/trash", headers: as(owner.token), payload: { nodeId: artist } });
    expect(res.statusCode).toBe(400);
    expect(res.json().reason).toBe("not_music");
  });
});
