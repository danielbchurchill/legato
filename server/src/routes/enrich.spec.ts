import { beforeEach, describe, expect, it } from "bun:test";
import type { Database } from "../sqlite.js";
import { openDb } from "../db.js";
import Fastify, { type FastifyInstance } from "fastify";
import { enrichRoutes } from "./enrich.js";

let db: Database;
let app: FastifyInstance;

beforeEach(async () => {
  db = openDb(":memory:");
  app = Fastify();
  await app.register(enrichRoutes(db), { prefix: "/api/v1" });
});

function jobs(status: string, count: number): void {
  const node = db.prepare("INSERT INTO nodes (type, title) VALUES ('recording', ?) RETURNING id").get(`${status} track`) as {
    id: number;
  };
  const insert = db.prepare("INSERT INTO enrich_jobs (node_id, job_type, status) VALUES (?, 'recording_lookup', ?)");
  for (let i = 0; i < count; i++) insert.run(node.id, status);
}

describe("GET /enrich/status", () => {
  it("answers nothing left on a library with no lookups", async () => {
    const res = await app.inject({ method: "GET", url: "/api/v1/enrich/status" });
    expect(res.json()).toEqual({ left: 0, done: 0 });
  });

  it("counts what will still run as left, and not what failed for good", async () => {
    jobs("queued", 5);
    jobs("running", 1);
    jobs("done", 12);
    jobs("error", 3);
    const res = await app.inject({ method: "GET", url: "/api/v1/enrich/status" });
    expect(res.json()).toEqual({ left: 6, done: 12 });
  });
});
