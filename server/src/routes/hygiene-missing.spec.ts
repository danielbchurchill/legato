import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { FastifyInstance } from "fastify";
import type { Database } from "../sqlite.js";
import { openDb } from "../db.js";
import { buildTestApp, createOwnerForTest } from "../auth/test-app.js";
import { createSession } from "../auth/sessions.js";

// Issue #666's routes: the owner forgets a missing copy, one or every one;
// nobody else can. The library folder is a throwaway one under the OS temp
// dir, and the files it names are never written unless a spec puts one back.

let db: Database;
let app: FastifyInstance;
let owner: { token: string; mediaTicket: string };
let root: string;
let rootId: number;

beforeEach(async () => {
  db = openDb(":memory:");
  ({ app } = await buildTestApp(db));
  owner = await createOwnerForTest(app);
  root = mkdtempSync(path.join(tmpdir(), "legato-missing-routes-"));
  rootId = (db.prepare("INSERT INTO library_roots (path) VALUES (?) RETURNING id").get(root) as { id: number }).id;
});

afterEach(async () => {
  await app.close();
  rmSync(root, { recursive: true, force: true });
});

const as = (token: string) => ({ authorization: `Bearer ${token}` });

function track(title: string): number {
  const id = (db.prepare("INSERT INTO nodes (type, title) VALUES ('recording', ?) RETURNING id").get(title) as { id: number }).id;
  db.prepare("INSERT INTO recordings (node_id) VALUES (?)").run(id);
  return id;
}

function copy(recording: number, name: string, missing = false): number {
  return (
    db
      .prepare(
        `INSERT INTO files (recording_node_id, library_root_id, file_path, file_mtime, file_size, missing_since)
         VALUES (?, ?, ?, datetime('now'), 1000, ?) RETURNING id`,
      )
      .get(recording, rootId, path.join(root, name), missing ? "2026-12-01 10:00:00" : null) as { id: number }
  ).id;
}

const missingRows = async () =>
  (await app.inject({ method: "GET", url: "/api/v1/hygiene/worklist?type=missing_file", headers: as(owner.token) })).json() as {
    fileId: number;
    copiesOnDisk: number;
  }[];

describe("forgetting missing files", () => {
  it("lets the owner forget one copy, and refuses the track's last copy", async () => {
    const merged = track("Merged");
    copy(merged, "kept.flac");
    const gone = copy(merged, "gone.flac", true);
    const alone = copy(track("Alone"), "alone.flac", true);
    expect(await missingRows()).toMatchObject([
      { fileId: gone, copiesOnDisk: 1 },
      { fileId: alone, copiesOnDisk: 0 },
    ]);

    const forgotten = await app.inject({ method: "POST", url: `/api/v1/hygiene/missing-files/${gone}/forget`, headers: as(owner.token) });
    expect(forgotten.statusCode).toBe(200);
    expect(forgotten.json()).toMatchObject({ fileId: gone, recordingId: merged, plays: 0 });
    expect(await missingRows()).toMatchObject([{ fileId: alone }]);

    const last = await app.inject({ method: "POST", url: `/api/v1/hygiene/missing-files/${alone}/forget`, headers: as(owner.token) });
    expect(last.statusCode).toBe(409);
    expect(last.json()).toEqual({ reason: "last_copy", error: "It's the track's only copy. Delete the track instead." });

    const again = await app.inject({ method: "POST", url: `/api/v1/hygiene/missing-files/${gone}/forget`, headers: as(owner.token) });
    expect(again.statusCode).toBe(404);
    const bad = await app.inject({ method: "POST", url: "/api/v1/hygiene/missing-files/nope/forget", headers: as(owner.token) });
    expect(bad.statusCode).toBe(400);
  });

  it("forgets every missing copy it can when asked, and says how many it skipped", async () => {
    const merged = track("Merged");
    copy(merged, "kept.flac");
    copy(merged, "gone-1.flac", true);
    copy(merged, "gone-2.flac", true);
    const returning = track("Returning");
    copy(returning, "returning-kept.flac");
    const back = copy(returning, "back.flac", true);
    writeFileSync(path.join(root, "back.flac"), "back");
    const alone = copy(track("Alone"), "alone.flac", true);

    const res = await app.inject({ method: "POST", url: "/api/v1/hygiene/missing-files/forget", headers: as(owner.token) });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({
      forgotten: 2,
      skipped: [{ fileId: back, reason: "back_on_disk", error: "It's back where Legato last saw it. Rescan its folder and it leaves the list." }],
    });
    expect((await missingRows()).map((r) => r.fileId)).toEqual([back, alone]);
  });

  it("refuses anyone but the owner, and a media ticket in place of a session", async () => {
    const merged = track("Merged");
    copy(merged, "kept.flac");
    const gone = copy(merged, "gone.flac", true);
    const legacy = db
      .prepare(`INSERT INTO users (provider, provider_user_id, role) VALUES ('github', '42', 'legacy') RETURNING id`)
      .get() as { id: number };
    const other = createSession(db, legacy.id).token;

    for (const url of [`/api/v1/hygiene/missing-files/${gone}/forget`, "/api/v1/hygiene/missing-files/forget"]) {
      const res = await app.inject({ method: "POST", url, headers: as(other) });
      expect(res.statusCode).toBe(403);
      expect(res.json().reason).toBe("owner_only");
      const ticket = await app.inject({ method: "POST", url: `${url}?t=${owner.mediaTicket}` });
      expect(ticket.statusCode).not.toBe(200);
    }
    expect((await missingRows()).map((r) => r.fileId)).toEqual([gone]);
  });
});
