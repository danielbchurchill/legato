import { describe, expect, it } from "bun:test";
import Fastify from "fastify";
import { CREDIT_ROLE_EDGES } from "../creditRoles.js";
import { openDb } from "../db.js";
import { recomputeAllLayouts } from "../layout/seed.js";
import { nodesRoutes } from "./nodes.js";

// #592: the map options choose which people the map draws by role. The
// client reads each person's roles from the lines GET /edges sends, so every
// role's line comes down it, and everyone credited with a role has a place
// in GET /nodes.
describe("the map's graph, people by role (#592)", () => {
  it("sends every role's line, and a place for everyone credited with one", async () => {
    const db = openDb(":memory:");
    db.prepare("INSERT INTO library_roots (path) VALUES ('/fake')").run();
    const node = (type: string, title: string) =>
      (db.prepare("INSERT INTO nodes (type, title) VALUES (?, ?) RETURNING id").get(type, title) as { id: number }).id;
    const artist = node("artist", "Harbour Lights");
    db.prepare("INSERT INTO artists (node_id, track_count, album_count) VALUES (?, 1, 0)").run(artist);
    const track = node("recording", "Static");
    db.prepare("INSERT INTO recordings (node_id) VALUES (?)").run(track);
    db.prepare(
      "INSERT INTO files (recording_node_id, library_root_id, file_path, file_mtime, file_size) VALUES (?, (SELECT id FROM library_roots LIMIT 1), '/fake/a.flac', datetime('now'), 0)",
    ).run(track);
    db.prepare("INSERT INTO edges (from_node, to_node, type, source) VALUES (?, ?, 'performed_by', 'local')").run(track, artist);
    const people = CREDIT_ROLE_EDGES.map((type) => {
      const person = node("credit", `Only ${type}`);
      db.prepare("INSERT INTO edges (from_node, to_node, type, source) VALUES (?, ?, ?, 'musicbrainz')").run(track, person, type);
      return person;
    });
    recomputeAllLayouts(db);

    const app = Fastify();
    await app.register(nodesRoutes(db));
    const edges = (await app.inject({ method: "GET", url: "/edges" })).json() as { to_node: number; type: string }[];
    const nodes = (await app.inject({ method: "GET", url: "/nodes" })).json() as { id: number; type: string }[];

    expect(new Set(edges.filter((e) => people.includes(e.to_node)).map((e) => e.type))).toEqual(new Set(CREDIT_ROLE_EDGES));
    expect(nodes.filter((n) => n.type === "credit").map((n) => n.id)).toEqual(people);
    await app.close();
  });
});

// #637: a person's works, through the route the details panel asks.
describe("GET /nodes/:id/works", () => {
  it("names every role a person can hold, and answers 404 for a node that doesn't exist", async () => {
    const db = openDb(":memory:");
    db.prepare("INSERT INTO library_roots (path) VALUES ('/fake')").run();
    const node = (type: string, title: string) =>
      (db.prepare("INSERT INTO nodes (type, title) VALUES (?, ?) RETURNING id").get(type, title) as { id: number }).id;
    const person = node("credit", "Everything at once");
    for (const type of CREDIT_ROLE_EDGES) {
      const track = node("recording", type);
      db.prepare(
        "INSERT INTO files (recording_node_id, library_root_id, file_path, file_mtime, file_size) VALUES (?, (SELECT id FROM library_roots LIMIT 1), ?, datetime('now'), 0)",
      ).run(track, `/fake/${type}.flac`);
      db.prepare("INSERT INTO edges (from_node, to_node, type, source) VALUES (?, ?, ?, 'musicbrainz')").run(track, person, type);
    }

    const app = Fastify();
    await app.register(nodesRoutes(db));
    const works = (await app.inject({ method: "GET", url: `/nodes/${person}/works` })).json() as { roles: { role: string }[] };
    expect(works.roles.map((r) => r.role)).toEqual([
      "producer",
      "engineer",
      "mixer",
      "mastering engineer",
      "player",
      "arranger",
      "conductor",
      "remixer",
      "DJ mixer",
    ]);
    expect((await app.inject({ method: "GET", url: "/nodes/99999/works" })).statusCode).toBe(404);
    await app.close();
  });
});
