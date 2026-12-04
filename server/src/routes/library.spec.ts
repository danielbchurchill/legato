import { beforeEach, describe, expect, it, spyOn } from "bun:test";
import type { Database } from "../sqlite.js";
import { openDb } from "../db.js";
import Fastify, { type FastifyInstance } from "fastify";
import { libraryRoutes } from "./library.js";
import { statsRoutes } from "./stats.js";
import { recomputeEntities } from "../entities/aggregate.js";
import { libraryChanged } from "../libraryRevision.js";

let db: Database;
let app: FastifyInstance;

beforeEach(async () => {
  db = openDb(":memory:");
  app = Fastify();
  await app.register(libraryRoutes(db), { prefix: "/api/v1" });
  await app.register(statsRoutes(db), { prefix: "/api/v1" });
});

function makeNode(type: string, title: string, createdAt = "2020-01-01 00:00:00"): number {
  const row = db
    .prepare("INSERT INTO nodes (type, title, created_at) VALUES (?, ?, ?) RETURNING id")
    .get(type, title, createdAt) as { id: number };
  return row.id;
}

function makeAlbum(
  title: string,
  opts: { artistId?: number | null; trackCount?: number; totalDurationMs?: number; year?: number | null; createdAt?: string } = {},
): number {
  const id = makeNode("release", title, opts.createdAt);
  db.prepare(
    `INSERT INTO albums (node_id, primary_artist_node_id, track_count, total_duration_ms, year_min, year_max)
     VALUES (?, ?, ?, ?, ?, ?)`,
  ).run(id, opts.artistId ?? null, opts.trackCount ?? 0, opts.totalDurationMs ?? 0, opts.year ?? null, opts.year ?? null);
  return id;
}

function makeRecording(
  title: string,
  opts: { durationMs?: number | null; createdAt?: string; format?: string | null } = {},
): number {
  const id = makeNode("recording", title, opts.createdAt);
  db.prepare("INSERT INTO recordings (node_id, canonical_duration_ms) VALUES (?, ?)").run(id, opts.durationMs ?? null);
  const root = db.prepare("INSERT INTO library_roots (path) VALUES (?) RETURNING id").get(`/fake/${id}`) as {
    id: number;
  };
  db.prepare(
    `INSERT INTO files (recording_node_id, library_root_id, file_path, file_mtime, file_size, format)
     VALUES (?, ?, ?, datetime('now'), 0, ?)`,
  ).run(id, root.id, `/fake/${id}.flac`, opts.format ?? null);
  return id;
}

function edge(fromNode: number, toNode: number, type: string): void {
  db.prepare("INSERT INTO edges (from_node, to_node, type, source) VALUES (?, ?, ?, 'local')").run(fromNode, toNode, type);
}

function play(recordingNodeId: number, startedAt: string): void {
  const file = db.prepare("SELECT id FROM files WHERE recording_node_id = ?").get(recordingNodeId) as { id: number };
  db.prepare(
    "INSERT INTO plays (recording_node_id, file_id, started_at, ms_played) VALUES (?, ?, ?, 200000)",
  ).run(recordingNodeId, file.id, startedAt);
}

async function getAlbums(query = "") {
  const res = await app.inject({ method: "GET", url: `/api/v1/library/albums${query}` });
  return res.json();
}

async function getTracks(query = "") {
  const res = await app.inject({ method: "GET", url: `/api/v1/library/tracks${query}` });
  return res.json();
}

async function getArtists(query = "") {
  const res = await app.inject({ method: "GET", url: `/api/v1/library/artists${query}` });
  return res.json();
}

describe("GET /library/albums", () => {
  it("lists albums with their primary artist, year, and cover-less default", async () => {
    const artist = makeNode("artist", "Genesis Owusu");
    const albumId = makeAlbum("Struggler", { artistId: artist, trackCount: 15, totalDurationMs: 3_000_000, year: 2021 });

    const { items, total } = await getAlbums();
    expect(total).toBe(1);
    expect(items).toEqual([
      {
        id: albumId,
        title: "Struggler",
        artistId: artist,
        artistName: "Genesis Owusu",
        year: 2021,
        trackCount: 15,
        totalDurationMs: 3_000_000,
        dateAdded: "2020-01-01 00:00:00",
        coverHash: null,
      },
    ]);
  });

  it("sorts by title ascending by default", async () => {
    makeAlbum("Zed");
    makeAlbum("Alpha");

    const { items } = await getAlbums();
    expect(items.map((a: { title: string }) => a.title)).toEqual(["Alpha", "Zed"]);
  });

  it("sorts by year, with undated albums last regardless of direction", async () => {
    makeAlbum("No year");
    makeAlbum("Early", { year: 1990 });
    makeAlbum("Late", { year: 2020 });

    expect((await getAlbums("?sort=year&dir=asc")).items.map((a: { title: string }) => a.title)).toEqual([
      "Early",
      "Late",
      "No year",
    ]);
    expect((await getAlbums("?sort=year&dir=desc")).items.map((a: { title: string }) => a.title)).toEqual([
      "Late",
      "Early",
      "No year",
    ]);
  });

  it("sorts by recently played, derived from plays on the album's recordings", async () => {
    const older = makeAlbum("Older Play");
    const newer = makeAlbum("Newer Play");
    const neverPlayed = makeAlbum("Never Played");

    const olderTrack = makeRecording("Track A");
    edge(olderTrack, older, "appears_on");
    play(olderTrack, "2020-01-01 00:00:00");

    const newerTrack = makeRecording("Track B");
    edge(newerTrack, newer, "appears_on");
    play(newerTrack, "2024-01-01 00:00:00");

    const { items } = await getAlbums("?sort=recentlyPlayed&dir=desc");
    expect(items.map((a: { id: number }) => a.id)).toEqual([newer, older, neverPlayed]);
  });

  it("filters by album title or artist name", async () => {
    const artist = makeNode("artist", "Danny Brown");
    makeAlbum("Atrocity Exhibition", { artistId: artist });
    makeAlbum("Unrelated Release");

    expect((await getAlbums("?q=atrocity")).items).toHaveLength(1);
    expect((await getAlbums("?q=danny")).items).toHaveLength(1);
    expect((await getAlbums("?q=nothing+matches")).items).toHaveLength(0);
  });

  it("treats a literal % or _ in the query as a plain character, not a wildcard", async () => {
    makeAlbum("50% Off");
    makeAlbum("Something Else");

    expect((await getAlbums("?q=50%25"))).toMatchObject({ total: 1 });
  });

  it("paginates with limit and offset", async () => {
    for (let i = 0; i < 5; i++) makeAlbum(`Album ${i}`);

    const page1 = await getAlbums("?limit=2&offset=0");
    const page2 = await getAlbums("?limit=2&offset=2");
    expect(page1.total).toBe(5);
    expect(page1.items).toHaveLength(2);
    expect(page2.items).toHaveLength(2);
    expect(page1.items.map((a: { id: number }) => a.id)).not.toEqual(page2.items.map((a: { id: number }) => a.id));
  });

  it("falls back to the default sort for an unknown sort key rather than erroring", async () => {
    makeAlbum("Alpha");
    const res = await app.inject({ method: "GET", url: "/api/v1/library/albums?sort=not-a-real-column" });
    expect(res.statusCode).toBe(200);
  });
});

describe("GET /library/tracks", () => {
  it("lists a track with its resolved artist, album, format and duration", async () => {
    const artist = makeNode("artist", "Bob Dylan");
    const album = makeAlbum("Blood on the Tracks", { artistId: artist });
    const track = makeRecording("Tangled Up in Blue", { durationMs: 325_000, format: "FLAC" });
    edge(track, artist, "performed_by");
    edge(track, album, "appears_on");
    recomputeEntities(db);

    const { items, total } = await getTracks();
    expect(total).toBe(1);
    expect(items).toEqual([
      {
        id: track,
        title: "Tangled Up in Blue",
        artistId: artist,
        artistName: "Bob Dylan",
        albumId: album,
        albumTitle: "Blood on the Tracks",
        durationMs: 325_000,
        format: "FLAC",
        dateAdded: "2020-01-01 00:00:00",
      },
    ]);
  });

  it("only returns recording nodes, not albums or artists", async () => {
    makeNode("artist", "Some Artist");
    makeAlbum("Some Album");
    makeRecording("Some Track");

    const { total } = await getTracks();
    expect(total).toBe(1);
  });

  it("sorts by duration", async () => {
    makeRecording("Long", { durationMs: 400_000 });
    makeRecording("Short", { durationMs: 100_000 });

    const { items } = await getTracks("?sort=duration&dir=asc");
    expect(items.map((t: { title: string }) => t.title)).toEqual(["Short", "Long"]);
  });

  it("filters by track title, artist, or album", async () => {
    const artist = makeNode("artist", "Radiohead");
    const album = makeAlbum("OK Computer", { artistId: artist });
    const track = makeRecording("Paranoid Android");
    edge(track, artist, "performed_by");
    edge(track, album, "appears_on");
    makeRecording("Unrelated Track");
    recomputeEntities(db);

    expect((await getTracks("?q=paranoid")).total).toBe(1);
    expect((await getTracks("?q=radiohead")).total).toBe(1);
    expect((await getTracks("?q=ok+computer")).total).toBe(1);
    expect((await getTracks("?q=nothing+matches")).total).toBe(0);
  });

  it("a recording with more than one performed_by edge reports the lowest-id credit, same as GET /nodes", async () => {
    const track = makeRecording("Collab Track");
    const first = makeNode("artist", "First Credit");
    const second = makeNode("artist", "Second Credit");
    edge(track, first, "performed_by");
    edge(track, second, "performed_by");
    recomputeEntities(db);

    const { items } = await getTracks();
    expect(items[0].artistName).toBe("First Credit");
  });

  // #359: the album's rule, which the map clusters by. A 'credit' node
  // credited ahead of the artist isn't the track's artist, and a track with
  // no artist credit at all has none, whatever else performs it.
  it("names a track's first credit that is an artist, past a credit node credited ahead of it", async () => {
    const artist = makeNode("artist", "The Artist");
    const credit = makeNode("credit", "A Producer");
    const track = makeRecording("Credited Track");
    edge(track, credit, "performed_by");
    edge(track, artist, "performed_by");
    const creditOnly = makeRecording("Solo Piece");
    edge(creditOnly, credit, "performed_by");
    recomputeEntities(db);

    const { items } = await getTracks();
    expect(items.map(({ id, artistId, artistName }: { id: number; artistId: number | null; artistName: string | null }) => ({ id, artistId, artistName }))).toEqual([
      { id: track, artistId: artist, artistName: "The Artist" },
      { id: creditOnly, artistId: null, artistName: null },
    ]);
    // A search matches the artist the row names, not the credit node.
    expect((await getTracks("?q=producer")).total).toBe(0);
    expect((await getTracks("?q=the+artist")).items.map((t: { id: number }) => t.id)).toEqual([track]);
  });
});

// The listing rule from #276, now on the server (#302). The records are built
// as a scan leaves them, edges first, and entities/aggregate.ts decides each
// album's artist, so the spec covers the rule rather than albums rows typed
// in to agree with it.
describe("GET /library/artists", () => {
  // A track on `album`, credited to `performers` in order, with `featured`
  // as featured_artist edges.
  function track(album: number, performers: number[], featured: number[] = []): number {
    const id = makeRecording("Track");
    for (const artist of performers) edge(id, artist, "performed_by");
    for (const artist of featured) edge(id, artist, "featured_artist");
    edge(id, album, "appears_on");
    return id;
  }

  async function names(query = "") {
    return (await getArtists(query)).items.map((a: { name: string }) => a.name);
  }

  it("lists an artist with records of its own, and leaves out one who is only featured", async () => {
    const lead = makeNode("artist", "Lead");
    const guest = makeNode("artist", "Guest");
    const record = makeNode("release", "Lead's Record");
    track(record, [lead]);
    track(record, [lead], [guest]);
    recomputeEntities(db);

    // The guest is a real artist entity, just not one the library lists.
    expect(db.prepare("SELECT node_id FROM artists ORDER BY node_id").all()).toEqual([{ node_id: lead }, { node_id: guest }]);
    expect(await getArtists()).toEqual({ items: [{ id: lead, name: "Lead", releases: 1 }], total: 1 });
  });

  it("leaves out an artist credited second on every track they're on", async () => {
    const lead = makeNode("artist", "JPEGMAFIA");
    const second = makeNode("artist", "Danny Brown");
    const record = makeNode("release", "Scaring the Hoes");
    track(record, [lead, second]);
    track(record, [lead, second]);
    recomputeEntities(db);

    expect(await names()).toEqual(["JPEGMAFIA"]);
  });

  it("files a record under whoever most of its tracks are by, so one track of their own isn't a record of their own", async () => {
    const most = makeNode("artist", "Most");
    const one = makeNode("artist", "One Track");
    const compilation = makeNode("release", "Compilation");
    track(compilation, [most]);
    track(compilation, [most]);
    track(compilation, [one]);
    recomputeEntities(db);

    expect(await names()).toEqual(["Most"]);
  });

  it("lists an artist with a record of their own however often they're featured elsewhere, counting only their own", async () => {
    const lead = makeNode("artist", "Lead");
    const both = makeNode("artist", "Both");
    const leadRecord = makeNode("release", "Lead's Record");
    const leadSecond = makeNode("release", "Lead's Second");
    const ownRecord = makeNode("release", "Both's Record");
    track(leadRecord, [lead], [both]);
    track(leadSecond, [lead, both]);
    track(ownRecord, [both]);
    recomputeEntities(db);

    expect((await getArtists()).items).toEqual([
      { id: both, name: "Both", releases: 1 },
      { id: lead, name: "Lead", releases: 2 },
    ]);
  });

  it("sorts by name without regard to case, either way, ties by id", async () => {
    const zappa = makeNode("artist", "Zappa");
    const altJ = makeNode("artist", "alt-J");
    const twin = makeNode("artist", "Alt-J");
    const beck = makeNode("artist", "Beck");
    for (const artist of [zappa, altJ, twin, beck]) makeAlbum(`Record by ${artist}`, { artistId: artist });

    expect(await names()).toEqual(["alt-J", "Alt-J", "Beck", "Zappa"]);
    expect(await names("?dir=desc")).toEqual(["Zappa", "Beck", "alt-J", "Alt-J"]);
  });

  it("sorts accented names with their letters, either way", async () => {
    for (const name of ["Zappa", "Ólafur Arnalds", "Émilie Simon", "Ásgeir", "Æ", "Beck", "Oasis"]) {
      makeAlbum(`Record by ${name}`, { artistId: makeNode("artist", name) });
    }

    const asc = ["Æ", "Ásgeir", "Beck", "Émilie Simon", "Oasis", "Ólafur Arnalds", "Zappa"];
    expect(await names()).toEqual(asc);
    expect(await names("?dir=desc")).toEqual([...asc].reverse());
  });

  it("pages with limit and offset, with the whole count as the total", async () => {
    for (let i = 0; i < 5; i++) makeAlbum(`Album ${i}`, { artistId: makeNode("artist", `Artist ${i}`) });

    const page1 = await getArtists("?limit=2&offset=0");
    const page3 = await getArtists("?limit=2&offset=4");
    expect(page1).toMatchObject({ total: 5 });
    expect(page1.items.map((a: { name: string }) => a.name)).toEqual(["Artist 0", "Artist 1"]);
    expect(page3.items.map((a: { name: string }) => a.name)).toEqual(["Artist 4"]);
  });

  // The map's rule, src/canvas/clusters.ts, from here to the next case: a
  // track goes to its first credit that is an artist, and only the tracks
  // the map draws, the ones with a file, have a say in a record.
  it("files a record under the first artist its tracks credit, past a credit node credited ahead of them", async () => {
    const producer = makeNode("credit", "A Producer");
    const artist = makeNode("artist", "The Artist");
    const record = makeNode("release", "Record");
    track(record, [producer, artist]);
    track(record, [producer, artist]);
    recomputeEntities(db);

    expect(await getArtists()).toEqual({ items: [{ id: artist, name: "The Artist", releases: 1 }], total: 1 });
    const stats = (await app.inject({ method: "GET", url: "/api/v1/stats" })).json();
    expect(stats.artists).toBe(1);
  });

  it("gives a record's vote only to tracks with a file, as the map draws only those", async () => {
    const kept = makeNode("artist", "Kept");
    const orphaned = makeNode("artist", "Orphaned");
    const record = makeNode("release", "Record");
    track(record, [kept]);
    // Two recordings a collapse left behind: their files moved to other
    // nodes, and their edges stayed.
    for (let i = 0; i < 2; i++) {
      const left = makeNode("recording", "Left Behind");
      db.prepare("INSERT INTO recordings (node_id) VALUES (?)").run(left);
      edge(left, orphaned, "performed_by");
      edge(left, record, "appears_on");
    }
    recomputeEntities(db);

    expect(await names()).toEqual(["Kept"]);
  });

  it("still counts a track whose file has gone missing, which the map still draws", async () => {
    const present = makeNode("artist", "Present");
    const missing = makeNode("artist", "Missing");
    const record = makeNode("release", "Record");
    track(record, [present]);
    for (let i = 0; i < 2; i++) {
      const id = track(record, [missing]);
      db.prepare("UPDATE files SET missing_since = datetime('now') WHERE recording_node_id = ?").run(id);
    }
    recomputeEntities(db);

    expect(await names()).toEqual(["Missing"]);
  });

  it("leaves out a record's artist that isn't an artist node, and a record with no artist", async () => {
    makeAlbum("Untagged");
    makeAlbum("Odd", { artistId: makeNode("credit", "A Producer") });

    expect(await getArtists()).toEqual({ items: [], total: 0 });
  });

  it("is the count GET /stats gives the Library header", async () => {
    const lead = makeNode("artist", "Lead");
    const guest = makeNode("artist", "Guest");
    const other = makeNode("artist", "Other");
    track(makeNode("release", "One"), [lead], [guest]);
    track(makeNode("release", "Two"), [other]);
    recomputeEntities(db);

    const stats = (await app.inject({ method: "GET", url: "/api/v1/stats" })).json();
    expect(stats.artists).toBe(2);
    expect(stats.artists).toBe((await getArtists()).total);
  });

  // A recompute is the only thing that changes the list, and it bumps the
  // revision when it's done (libraryRevision.ts).
  it("reads and sorts the list once per revision, for /stats and every page, until the library changes", async () => {
    libraryChanged();
    for (let i = 0; i < 5; i++) makeAlbum(`Album ${i}`, { artistId: makeNode("artist", `Artist ${i}`) });
    const prepare = spyOn(db, "prepare");
    const reads = () => prepare.mock.calls.filter(([sql]) => sql.includes("GROUP BY al.primary_artist_node_id")).length;

    await app.inject({ method: "GET", url: "/api/v1/stats" });
    for (let offset = 0; offset < 5; offset += 2) await getArtists(`?limit=2&offset=${offset}`);
    expect(reads()).toBe(1);
    await getArtists("?dir=desc");
    expect(reads()).toBe(2);

    makeAlbum("Album 5", { artistId: makeNode("artist", "Artist 5") });
    expect((await getArtists()).total).toBe(5);
    libraryChanged();
    expect((await getArtists()).total).toBe(6);
    expect((await app.inject({ method: "GET", url: "/api/v1/stats" })).json().artists).toBe(6);
    expect(reads()).toBe(3);
    prepare.mockRestore();
  });
});

describe("GET /library/credits", () => {
  async function getCredits(query = "") {
    const res = await app.inject({ method: "GET", url: `/api/v1/library/credits${query}` });
    return res.json();
  }

  async function names(query = "") {
    return (await getCredits(query)).items.map((c: { name: string }) => c.name);
  }

  it("lists each producer and engineer once, with what they did and on how many tracks", async () => {
    const producer = makeNode("credit", "Tom Wilson");
    const engineer = makeNode("credit", "Roy Halee");
    const both = makeNode("credit", "Jeff Lynne");
    for (let i = 0; i < 3; i++) edge(makeRecording("Track"), producer, "produced_by");
    const one = makeRecording("Track");
    edge(one, engineer, "engineered_by");
    edge(one, both, "produced_by");
    edge(one, both, "engineered_by");
    edge(makeRecording("Track"), both, "engineered_by");

    expect(await getCredits()).toEqual({
      items: [
        { id: both, name: "Jeff Lynne", roles: ["producer", "engineer"], tracks: 2 },
        { id: engineer, name: "Roy Halee", roles: ["engineer"], tracks: 1 },
        { id: producer, name: "Tom Wilson", roles: ["producer"], tracks: 3 },
      ],
      total: 3,
    });
  });

  it("leaves out artists, lines that credit no role, and tracks without a file", async () => {
    // A producer who also performs is the artist node (#273), listed under artists.
    edge(makeRecording("Track"), makeNode("artist", "Performer"), "produced_by");
    edge(makeRecording("Track"), makeNode("credit", "Not A Role"), "featured_artist");
    const left = makeNode("recording", "Left Behind");
    db.prepare("INSERT INTO recordings (node_id) VALUES (?)").run(left);
    edge(left, makeNode("credit", "Orphaned"), "produced_by");
    const missing = makeRecording("Track");
    db.prepare("UPDATE files SET missing_since = datetime('now') WHERE recording_node_id = ?").run(missing);
    edge(missing, makeNode("credit", "Still Drawn"), "produced_by");

    expect(await names()).toEqual(["Still Drawn"]);
  });

  // Issue #603: everyone the map has a place for (CREDIT_ROLE_EDGES), not
  // only producers and engineers.
  it("lists a person credited only as a mixer, with what they did", async () => {
    const mixer = makeNode("credit", "Ana Faderman");
    for (let i = 0; i < 2; i++) edge(makeRecording("Track"), mixer, "mixed_by");

    expect(await getCredits()).toEqual({ items: [{ id: mixer, name: "Ana Faderman", roles: ["mixer"], tracks: 2 }], total: 1 });
  });

  it("lists everyone credited with any role, each role once, in the map's order", async () => {
    const roles = [
      ["mastered_by", "Bob Ludwig", "mastering engineer"],
      ["performed_credit", "Session Player", "player"],
      ["arranged_by", "Arranger", "arranger"],
      ["conducted_by", "Conductor", "conductor"],
      ["remixed_by", "Remixer", "remixer"],
      ["dj_mixed_by", "DJ", "DJ mixer"],
    ] as const;
    for (const [type, name] of roles) edge(makeRecording("Track"), makeNode("credit", name), type);
    const many = makeNode("credit", "Does Everything");
    const track = makeRecording("Track");
    for (const type of ["performed_credit", "mixed_by", "produced_by", "engineered_by"]) edge(track, many, type);
    edge(track, many, "performed_credit");

    const listed = (await getCredits()).items as { name: string; roles: string[]; tracks: number }[];
    expect(listed.map(({ name, roles }) => [name, roles])).toEqual([
      ["Arranger", ["arranger"]],
      ["Bob Ludwig", ["mastering engineer"]],
      ["Conductor", ["conductor"]],
      ["DJ", ["DJ mixer"]],
      ["Does Everything", ["producer", "engineer", "mixer", "player"]],
      ["Remixer", ["remixer"]],
      ["Session Player", ["player"]],
    ]);
    expect(listed.find((person) => person.name === "Does Everything")!.tracks).toBe(1);
  });

  it("sorts by name without regard to case or accents, either way, and pages with the whole count", async () => {
    const track = makeRecording("Track");
    for (const name of ["zed", "Ólafur", "alpha", "Beta"]) edge(track, makeNode("credit", name), "produced_by");

    expect(await names()).toEqual(["alpha", "Beta", "Ólafur", "zed"]);
    expect(await names("?dir=desc")).toEqual(["zed", "Ólafur", "Beta", "alpha"]);
    const page = await getCredits("?limit=2&offset=1");
    expect(page.items.map((c: { name: string }) => c.name)).toEqual(["Beta", "Ólafur"]);
    expect(page.total).toBe(4);
  });

  // Enrichment adds MusicBrainz credits one job at a time, without a new
  // revision, so a newer edge reads the list again too.
  it("reads the list once per revision, for every page and order, until the library changes or a newer edge arrives", async () => {
    libraryChanged();
    const track = makeRecording("Track");
    for (let i = 0; i < 4; i++) edge(track, makeNode("credit", `Credit ${i}`), "produced_by");
    const prepare = spyOn(db, "prepare");
    const reads = () => prepare.mock.calls.filter(([sql]) => sql.includes("group_concat(DISTINCT e.type)")).length;

    for (let offset = 0; offset < 4; offset += 2) await getCredits(`?limit=2&offset=${offset}`);
    await getCredits("?dir=desc");
    expect(reads()).toBe(1);

    edge(track, makeNode("credit", "From MusicBrainz"), "produced_by");
    expect((await getCredits()).total).toBe(5);
    expect(reads()).toBe(2);

    makeNode("credit", "Not Yet Credited");
    libraryChanged();
    expect((await getCredits()).total).toBe(5);
    expect(reads()).toBe(3);
    prepare.mockRestore();
  });
});

// A sort key a plain object inherits isn't a sort: `sort in SORTS` let
// "constructor" through, and the route answered 500 with the SQL error.
describe("a sort key every object inherits", () => {
  for (const [route, fallback] of [
    ["albums", "title"],
    ["artists", "name"],
    ["credits", "name"],
    ["tracks", "title"],
  ] as const) {
    it(`falls back to the default sort on /library/${route}`, async () => {
      const artist = makeNode("artist", "Beck");
      makeAlbum("Odelay", { artistId: artist });
      makeRecording("Devils Haircut");

      const expected = (await app.inject({ method: "GET", url: `/api/v1/library/${route}?sort=${fallback}` })).json();
      for (const key of ["constructor", "toString", "__proto__", "hasOwnProperty"]) {
        const res = await app.inject({ method: "GET", url: `/api/v1/library/${route}?sort=${key}` });
        expect(res.statusCode).toBe(200);
        expect(res.json()).toEqual(expected);
      }
    });
  }
});

// #263 split the tracks query so the count and the ordering join only what
// they read. This is the query as it was before, every join on every row,
// kept as the reference the new one has to agree with exactly. Since #359 a
// track's artist is its first performed_by credit that is an artist node,
// and since #383 its album is its first appears_on edge to a release node,
// both of which the route reads from what the recompute stored.
function referenceTrackIds(sortColumn: string, dir: "asc" | "desc", q: string | null, limit: number, offset: number) {
  const like = (s: string) => `%${s.replace(/[\\%_]/g, "\\$&")}%`;
  const where = q
    ? "AND (n.title LIKE ? ESCAPE '\\' OR artist.title LIKE ? ESCAPE '\\' OR album.title LIKE ? ESCAPE '\\')"
    : "";
  const params = q ? [like(q), like(q), like(q)] : [];
  const fromAndWhere = `
       FROM nodes n
       JOIN recordings r ON r.node_id = n.id
       LEFT JOIN files f ON f.id = (SELECT MIN(id) FROM files WHERE recording_node_id = n.id)
       LEFT JOIN nodes artist ON artist.id = (
         SELECT e.to_node FROM edges e JOIN nodes a ON a.id = e.to_node AND a.type = 'artist'
          WHERE e.from_node = n.id AND e.type = 'performed_by' ORDER BY e.id LIMIT 1)
       LEFT JOIN nodes album ON album.id = (
         SELECT e.to_node FROM edges e JOIN nodes t ON t.id = e.to_node AND t.type = 'release'
          WHERE e.from_node = n.id AND e.type = 'appears_on' ORDER BY e.id LIMIT 1)
       WHERE n.type = 'recording'
       ${where}`;
  const direction = dir === "desc" ? "DESC" : "ASC";
  const total = (db.prepare(`SELECT COUNT(*) AS count ${fromAndWhere}`).get(...params) as { count: number }).count;
  const ids = (
    db
      .prepare(
        `SELECT n.id AS id ${fromAndWhere}
         ORDER BY (${sortColumn} IS NULL) ASC, ${sortColumn} ${direction}, n.id ASC
         LIMIT ? OFFSET ?`,
      )
      .all(...params, limit, offset) as { id: number }[]
  ).map((row) => row.id);
  return { ids, total };
}

describe("GET /library/tracks orders exactly as the single-query version did (#263)", () => {
  const SORT_COLUMNS = {
    title: "n.title",
    artist: "artist.title",
    album: "album.title",
    duration: "r.canonical_duration_ms",
    format: "f.format",
    dateAdded: "n.created_at",
  } as const;

  beforeEach(() => {
    // Ties on every key, a null for every nullable key, and the two cases
    // where "first" matters: a second performer, and a second file.
    const a = makeNode("artist", "Alpha");
    const b = makeNode("artist", "Beta");
    const twin = makeNode("artist", "Alpha"); // same name, different node
    const one = makeAlbum("One", { artistId: a });
    const two = makeAlbum("Two", { artistId: b });
    const alsoOne = makeAlbum("One"); // same title, different node
    const spec: [string, number | null, string | null, number | null, number | null, string][] = [
      ["Song", 200_000, "FLAC", a, one, "2020-01-01 00:00:00"],
      ["Song", 200_000, "FLAC", b, two, "2020-01-01 00:00:00"],
      ["Song", null, null, null, null, "2021-06-01 00:00:00"],
      ["Another", 100_000, "MPEG", twin, alsoOne, "2019-03-03 00:00:00"],
      ["another", 300_000, "flac", a, null, "2022-02-02 00:00:00"],
      ["Zed", null, "MPEG", null, two, "2020-01-01 00:00:00"],
      ["Ålborg", 200_000, null, b, one, "2018-08-08 00:00:00"],
      ["Mid", 250_000, "FLAC", twin, alsoOne, "2021-06-01 00:00:00"],
    ];
    for (const [title, durationMs, format, artist, album, createdAt] of spec) {
      const track = makeRecording(title, { durationMs, format, createdAt });
      if (artist != null) edge(track, artist, "performed_by");
      if (album != null) edge(track, album, "appears_on");
    }
    // A featured second performer, and a second file in another format:
    // only the lowest-id edge and file count.
    const featured = makeRecording("Featured", { durationMs: 150_000, format: "FLAC" });
    edge(featured, b, "performed_by");
    edge(featured, a, "performed_by");
    edge(featured, one, "appears_on");
    const root = db.prepare("INSERT INTO library_roots (path) VALUES ('/fake/second') RETURNING id").get() as { id: number };
    db.prepare(
      `INSERT INTO files (recording_node_id, library_root_id, file_path, file_mtime, file_size, format)
       VALUES (?, ?, '/fake/second.mp3', datetime('now'), 0, 'MPEG')`,
    ).run(featured, root.id);
    // A recording with no file at all.
    const loose = makeNode("recording", "Loose", "2023-01-01 00:00:00");
    db.prepare("INSERT INTO recordings (node_id, canonical_duration_ms) VALUES (?, NULL)").run(loose);
    edge(loose, a, "performed_by");
    // A producer's 'credit' node credited ahead of the artist, and one
    // credited alone (#359).
    const producer = makeNode("credit", "Oscar");
    const creditFirst = makeRecording("Produced", { durationMs: 210_000, format: "FLAC" });
    edge(creditFirst, producer, "performed_by");
    edge(creditFirst, b, "performed_by");
    const creditOnly = makeRecording("Solo", { durationMs: 220_000, format: "MPEG" });
    edge(creditOnly, producer, "performed_by");
    edge(creditOnly, two, "appears_on");
    // An appears_on edge to something that isn't a release, ahead of the
    // record: the record is the track's album (#383).
    const label = makeNode("label", "Aardvark Records");
    const labelled = makeRecording("Labelled", { durationMs: 230_000, format: "FLAC" });
    edge(labelled, label, "appears_on");
    edge(labelled, two, "appears_on");
    edge(labelled, a, "performed_by");
    recomputeEntities(db);
  });

  for (const sort of Object.keys(SORT_COLUMNS) as (keyof typeof SORT_COLUMNS)[]) {
    for (const dir of ["asc", "desc"] as const) {
      // "o" matches most tracks by title, "alp" only by artist, and a page
      // past the last hit still has the whole count.
      for (const q of [null, "o", "alp"]) {
        it(`${sort} ${dir}${q ? ` matching "${q}"` : ""}`, async () => {
          for (const [limit, offset] of [
            [500, 0],
            [3, 0],
            [3, 3],
            [3, 7],
            [4, 9],
            [3, 40],
          ]) {
            const expected = referenceTrackIds(SORT_COLUMNS[sort], dir, q, limit, offset);
            const query = new URLSearchParams({ sort, dir, limit: String(limit), offset: String(offset), ...(q ? { q } : {}) });
            const { items, total } = await getTracks(`?${query}`);
            expect(total).toBe(expected.total);
            expect(items.map((t: { id: number }) => t.id)).toEqual(expected.ids);
          }
        });
      }
    }
  }
});
