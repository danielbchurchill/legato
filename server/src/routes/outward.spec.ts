import { beforeEach, describe, expect, it } from "bun:test";
import Fastify, { type FastifyInstance } from "fastify";
import { openDb } from "../db.js";
import type { Database } from "../sqlite.js";
import { outwardRoutes } from "./outward.js";

let db: Database;
let app: FastifyInstance;
let artist: number;
let label: number;
const tracks: number[] = [];

beforeEach(async () => {
  db = openDb(":memory:");
  app = Fastify();
  await app.register(outwardRoutes(db), { prefix: "/api/v1" });
  const node = (type: string, title: string) =>
    (db.prepare("INSERT INTO nodes (type, title) VALUES (?, ?) RETURNING id").get(type, title) as { id: number }).id;
  const root = (db.prepare("INSERT INTO library_roots (path) VALUES ('/music') RETURNING id").get() as { id: number })
    .id;
  artist = node("artist", "Mara Quill");
  label = node("label", "Coast Records");
  const album = node("release", "Quill");
  tracks.length = 0;
  for (let i = 1; i <= 5; i++) {
    const t = node("recording", `Track ${i}`);
    tracks.push(t);
    db.prepare("INSERT INTO recordings (node_id, artist_node_id) VALUES (?, ?)").run(t, artist);
    db.prepare("INSERT INTO edges (from_node, to_node, type, source) VALUES (?, ?, 'appears_on', 'local')").run(
      t,
      album,
    );
    db.prepare("INSERT INTO edges (from_node, to_node, type, source) VALUES (?, ?, 'performed_by', 'local')").run(
      t,
      artist,
    );
    db.prepare(
      "INSERT INTO files (recording_node_id, library_root_id, file_path, file_mtime, file_size, genre) VALUES (?, ?, ?, 0, 0, '[\"Rock\"]')",
    ).run(t, root, `/music/${i}.flac`);
  }
});

const post = (body: unknown) => app.inject({ method: "POST", url: "/api/v1/outward", payload: body as object });

describe("POST /outward", () => {
  it("answers with the next tracks and the circles, a page at a time", async () => {
    const res = await post({ nodeId: artist, reach: "links", seed: 4, limit: 3 });
    expect(res.statusCode).toBe(200);
    const body = res.json() as {
      name: string;
      tracks: { id: number; title: string; circle: number }[];
      more: boolean;
      circles: unknown[];
    };
    expect(body.name).toBe("Mara Quill");
    expect(body.tracks).toHaveLength(3);
    expect(body.tracks.every((t) => tracks.includes(t.id) && t.circle === 1 && t.title.startsWith("Track"))).toBe(true);
    expect(body.more).toBe(true);
    expect(body.circles).toHaveLength(3);

    const rest = (
      await post({ nodeId: artist, reach: "links", seed: 4, exclude: body.tracks.map((t) => t.id) })
    ).json() as {
      tracks: { id: number }[];
      more: boolean;
    };
    expect(rest.tracks).toHaveLength(2);
    expect(rest.more).toBe(false);
  });

  it("refuses what it can't read, and a node it can't start from", async () => {
    expect((await post({ nodeId: "x" })).statusCode).toBe(400);
    expect((await post({ nodeId: artist, reach: "far" })).statusCode).toBe(400);
    expect((await post({ nodeId: artist, limit: 0 })).statusCode).toBe(400);
    expect((await post({ nodeId: artist, limit: 5000 })).statusCode).toBe(400);
    // Not 404: the app reads that as a server from before this route.
    const label422 = await post({ nodeId: label });
    expect(label422.statusCode).toBe(422);
    expect(label422.json()).toMatchObject({ reason: "cannot_start" });
    expect((await post({ nodeId: 99_999 })).statusCode).toBe(422);
  });

  it("takes their links when no reach is named", async () => {
    const body = (await post({ nodeId: tracks[0] })).json() as {
      reach: string;
      lead: number;
      tracks: { id: number }[];
    };
    expect(body.reach).toBe("links");
    expect(body.lead).toBe(tracks[0]!);
    expect(body.tracks[0]!.id).toBe(tracks[0]!);
  });
});
