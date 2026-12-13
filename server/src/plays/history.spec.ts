import { beforeEach, describe, expect, it } from "bun:test";
import Fastify from "fastify";
import type { Database } from "../sqlite.js";
import { openDb } from "../db.js";
import { TestLibrary } from "../insights/testLibrary.js";
import { nodesRoutes } from "../routes/nodes.js";
import { playsRoutes } from "../routes/plays.js";
import { subscribe } from "../ws.js";
import { localDayStart, nodePlayStats, playHistory, SESSION_GAP_MS, topPlays } from "./history.js";

const MINUTE = 60_000;
const TRACK_MS = 4 * MINUTE;

let db: Database;
let lib: TestLibrary;
let album: { id: number; tracks: number[] };
let other: { id: number; tracks: number[] };

/** One play of Legato's own, `ms` long. */
function play(rec: number, at: Date, ms = TRACK_MS): number {
  const file = db.prepare("SELECT id FROM files WHERE recording_node_id = ?").get(rec) as { id: number };
  return (
    db
      .prepare("INSERT INTO plays (recording_node_id, file_id, started_at, ms_played) VALUES (?, ?, ?, ?) RETURNING id")
      .get(rec, file.id, at.toISOString(), ms) as { id: number }
  ).id;
}

/** Music's total for a track (#133): one row, many plays, `at` its last or
 *  none. */
function importTotal(rec: number, count: number, at: Date | null) {
  const file = db.prepare("SELECT id FROM files WHERE recording_node_id = ?").get(rec) as { id: number };
  db.prepare(
    `INSERT INTO plays (recording_node_id, file_id, started_at, ms_played, source, play_count)
     VALUES (?, ?, ?, 0, 'apple-music', ?)`,
  ).run(rec, file.id, at ? at.toISOString() : "", count);
}

const after = (at: Date, ms: number) => new Date(at.getTime() + ms);
// 9 pm on a Tuesday, in the server's own zone, as the brief's days are.
const NIGHT = new Date(2026, 11, 8, 21, 0, 0);

beforeEach(() => {
  db = openDb(":memory:");
  lib = new TestLibrary(db);
  album = lib.album("Bob Dylan", "Highway 61 Revisited", { tracks: 3 });
  other = lib.album("Fiona Apple", "Fetch the Bolt Cutters", { tracks: 2 });
  lib.aggregate();
});

describe("sessions", () => {
  it("a play starting 29 minutes after the last one ended is the same session; 31 is a new one", () => {
    const first = play(album.tracks[0]!, NIGHT);
    const second = play(album.tracks[1]!, after(NIGHT, TRACK_MS + 29 * MINUTE));
    const third = play(album.tracks[2]!, after(NIGHT, 2 * TRACK_MS + 29 * MINUTE + 31 * MINUTE));
    const { sessions } = playHistory(db, { scope: "all", now: after(NIGHT, 3 * 3_600_000) });
    expect(sessions.map((s) => s.plays.map((p) => p.id))).toEqual([[third], [second, first]]);
  });

  it("the gap runs from when the earlier play ended, its start plus what was played of it", () => {
    // A 40-minute track, then the next 45 minutes after it started: 5 after
    // it ended, so the same session.
    play(album.tracks[0]!, NIGHT, 40 * MINUTE);
    play(album.tracks[1]!, after(NIGHT, 45 * MINUTE));
    expect(playHistory(db, { scope: "all" }).sessions).toHaveLength(1);
    expect(SESSION_GAP_MS).toBe(30 * MINUTE);
  });

  it("a session says when it started and ended, its time listened and its plays newest first", () => {
    play(album.tracks[0]!, NIGHT, 3 * MINUTE);
    play(album.tracks[1]!, after(NIGHT, 5 * MINUTE), 2 * MINUTE);
    const [session] = playHistory(db, { scope: "session" }).sessions;
    expect(session).toMatchObject({
      id: NIGHT.toISOString(),
      startedAt: NIGHT.toISOString(),
      endedAt: after(NIGHT, 7 * MINUTE).toISOString(),
      durationMs: 5 * MINUTE,
    });
    expect(session!.plays.map((p) => p.recordingNodeId)).toEqual([album.tracks[1], album.tracks[0]]);
  });

  it("each play carries what the contract names, its play count a SUM over every row", () => {
    importTotal(album.tracks[0]!, 5, new Date(2025, 0, 1));
    play(album.tracks[0]!, after(NIGHT, -10 * MINUTE));
    const id = play(album.tracks[0]!, NIGHT);
    const [session] = playHistory(db, { scope: "session" }).sessions;
    expect(session!.plays[0]).toEqual({
      id,
      recordingNodeId: album.tracks[0]!,
      fileId: (db.prepare("SELECT id FROM files WHERE recording_node_id = ?").get(album.tracks[0]!) as { id: number })
        .id,
      title: "Highway 61 Revisited 1",
      artistTitle: "Bob Dylan",
      releaseNodeId: album.id,
      coverHash: null,
      startedAt: NIGHT.toISOString(),
      playCount: 7,
    });
  });

  it("scope=session is the newest session only", () => {
    play(album.tracks[0]!, after(NIGHT, -3 * 3_600_000));
    const newest = play(album.tracks[1]!, NIGHT);
    expect(playHistory(db, { scope: "session" }).sessions.map((s) => s.plays.map((p) => p.id))).toEqual([[newest]]);
  });

  it("nothing played is no sessions, in every scope", () => {
    for (const scope of ["session", "today", "week", "all"] as const) {
      expect(playHistory(db, { scope }).sessions).toEqual([]);
    }
  });
});

describe("today and the week, by the server's local day", () => {
  it("today starts at local midnight, so a session that ran over it is cut there", () => {
    const midnight = localDayStart(NIGHT);
    const lateLast = play(album.tracks[0]!, after(midnight, -10 * MINUTE));
    const pastMidnight = play(album.tracks[1]!, after(midnight, 2 * MINUTE));
    const now = after(midnight, 30 * MINUTE);
    expect(playHistory(db, { scope: "today", now }).sessions.map((s) => s.plays.map((p) => p.id))).toEqual([
      [pastMidnight],
    ]);
    // All of history keeps it whole.
    expect(playHistory(db, { scope: "all", now }).sessions.map((s) => s.plays.map((p) => p.id))).toEqual([
      [pastMidnight, lateLast],
    ]);
  });

  it("the week is today and the six days before it", () => {
    const today = localDayStart(NIGHT);
    const sixDaysAgo = play(album.tracks[0]!, after(localDayStart(NIGHT, 6), 5 * MINUTE));
    play(album.tracks[1]!, after(localDayStart(NIGHT, 7), 23 * 60 * MINUTE));
    const tonight = play(album.tracks[2]!, after(today, 21 * 60 * MINUTE));
    expect(playHistory(db, { scope: "week", now: NIGHT }).sessions.flatMap((s) => s.plays.map((p) => p.id))).toEqual([
      tonight,
      sixDaysAgo,
    ]);
  });
});

describe("imported totals", () => {
  it("are left out of history, dated or not, and still counted in every play's count", () => {
    importTotal(album.tracks[0]!, 5, after(NIGHT, -5 * MINUTE));
    importTotal(album.tracks[1]!, 4, null);
    const own = play(album.tracks[0]!, NIGHT);
    const { sessions } = playHistory(db, { scope: "all" });
    expect(sessions.map((s) => s.plays.map((p) => [p.id, p.playCount]))).toEqual([[[own, 6]]]);
  });

  it("count towards most played over all time, and not over 30 days or a year", () => {
    const now = NIGHT;
    importTotal(album.tracks[0]!, 5, after(now, -86_400_000));
    importTotal(album.tracks[1]!, 9, null);
    play(other.tracks[0]!, after(now, -2 * 86_400_000));
    play(other.tracks[0]!, after(now, -86_400_000));
    play(album.tracks[0]!, after(now, -3_600_000));

    expect(topPlays(db, "all", 10, now).tracks.map((t) => [t.recordingNodeId, t.playCount, t.lastPlayedAt])).toEqual([
      [album.tracks[1]!, 9, null],
      [album.tracks[0]!, 6, after(now, -3_600_000).toISOString()],
      [other.tracks[0]!, 2, after(now, -86_400_000).toISOString()],
    ]);
    expect(topPlays(db, "30d", 10, now).tracks.map((t) => [t.recordingNodeId, t.playCount])).toEqual([
      [other.tracks[0]!, 2],
      [album.tracks[0]!, 1],
    ]);
  });
});

describe("most played", () => {
  it("counts only the range's plays, with the title, artist and album to show them by", () => {
    const now = NIGHT;
    for (let i = 0; i < 3; i++) play(album.tracks[2]!, after(now, -40 * 86_400_000 - i * MINUTE * 10));
    play(album.tracks[1]!, after(now, -10 * 86_400_000));
    expect(topPlays(db, "30d", 10, now).tracks).toEqual([
      {
        recordingNodeId: album.tracks[1]!,
        title: "Highway 61 Revisited 2",
        artistTitle: "Bob Dylan",
        releaseNodeId: album.id,
        coverHash: null,
        playCount: 1,
        lastPlayedAt: after(now, -10 * 86_400_000).toISOString(),
      },
    ]);
    expect(topPlays(db, "year", 10, now).tracks.map((t) => [t.recordingNodeId, t.playCount])).toEqual([
      [album.tracks[2]!, 3],
      [album.tracks[1]!, 1],
    ]);
    expect(topPlays(db, "year", 1, now).tracks).toHaveLength(1);
  });

  // #672: Insights' "Most played" and "On repeat" cards, moved here.
  it("ranks artists and albums by the range's plays, each album with its artist", () => {
    const now = NIGHT;
    const duet = lib.album("Fiona Apple", "Duets", { tracks: 1, with: ["Bob Dylan"] });
    lib.aggregate();
    for (let i = 0; i < 3; i++) play(other.tracks[0]!, after(now, -(i + 1) * 86_400_000));
    play(album.tracks[0]!, after(now, -3_600_000));
    play(duet.tracks[0]!, after(now, -2 * 3_600_000));
    play(album.tracks[1]!, after(now, -100 * 86_400_000));
    importTotal(album.tracks[2]!, 20, null);

    const month = topPlays(db, "30d", 10, now);
    // A track two artists share counts for both.
    expect(month.artists.map((a) => [a.title, a.playCount])).toEqual([
      ["Fiona Apple", 4],
      ["Bob Dylan", 2],
    ]);
    expect(month.albums.map((a) => [a.title, a.artistTitle, a.playCount, a.lastPlayedAt])).toEqual([
      ["Fetch the Bolt Cutters", "Fiona Apple", 3, after(now, -86_400_000).toISOString()],
      ["Highway 61 Revisited", "Bob Dylan", 1, after(now, -3_600_000).toISOString()],
      ["Duets", "Fiona Apple", 1, after(now, -2 * 3_600_000).toISOString()],
    ]);
    // All time counts the older play and the imported total.
    expect(topPlays(db, "all", 10, now).albums.map((a) => [a.title, a.playCount])).toEqual([
      ["Highway 61 Revisited", 22],
      ["Fetch the Bolt Cutters", 3],
      ["Duets", 1],
    ]);
  });

  it("lists the tracks on repeat, three plays or more in the last 30 days, whatever the range", () => {
    const now = NIGHT;
    for (let i = 0; i < 4; i++) play(other.tracks[0]!, after(now, -(i + 1) * 86_400_000));
    for (let i = 0; i < 3; i++) play(album.tracks[0]!, after(now, -(i + 1) * 3_600_000));
    for (let i = 0; i < 2; i++) play(album.tracks[1]!, after(now, -(i + 1) * 3_600_000));
    for (let i = 0; i < 5; i++) play(album.tracks[2]!, after(now, -(40 + i) * 86_400_000));
    importTotal(other.tracks[1]!, 50, after(now, -86_400_000));

    for (const range of ["30d", "year", "all"] as const) {
      expect(topPlays(db, range, 10, now).onRepeat.map((t) => [t.title, t.playCount])).toEqual([
        ["Fetch the Bolt Cutters 1", 4],
        ["Highway 61 Revisited 1", 3],
      ]);
    }
  });

  it("is empty with nothing played", () => {
    expect(topPlays(db, "all", 10, NIGHT)).toEqual({ tracks: [], artists: [], albums: [], onRepeat: [] });
  });
});

describe("paging all of history", () => {
  // Three sessions of three plays, three hours apart, newest first, each
  // one's plays newest first.
  function threeSessions(): number[][] {
    const ids: number[][] = [];
    for (let s = 0; s < 3; s++) {
      const start = after(NIGHT, -s * 3 * 3_600_000);
      ids.push([0, 1, 2].map((i) => play(album.tracks[i]!, after(start, i * 5 * MINUTE))).reverse());
    }
    return ids;
  }

  it("pages back by `before`, a session's start, and never cuts a session in two", () => {
    const sessions = threeSessions();
    const pages: number[][][] = [];
    let before: string | null = null;
    for (let i = 0; i < 5; i++) {
      const page: ReturnType<typeof playHistory> = playHistory(db, { scope: "all", before, limit: 2 });
      if (page.sessions.length === 0) break;
      pages.push(page.sessions.map((s) => s.plays.map((p) => p.id)));
      before = page.sessions[page.sessions.length - 1]!.startedAt;
    }
    // Two plays asked for; each page finishes the session it's in.
    expect(pages).toEqual(sessions.map((s) => [s]));
  });

  it("a page holds whole sessions up to the limit, then finishes the one it's in", () => {
    const sessions = threeSessions();
    const page = playHistory(db, { scope: "all", limit: 4 });
    expect(page.sessions.map((s) => s.plays.map((p) => p.id))).toEqual([sessions[0], sessions[1]]);
    const rest = playHistory(db, { scope: "all", limit: 4, before: page.sessions[1]!.startedAt });
    expect(rest.sessions.map((s) => s.plays.map((p) => p.id))).toEqual([sessions[2]]);
  });

  it("reads through the started_at index rather than sorting every play", () => {
    const plan = db
      .prepare(
        `EXPLAIN QUERY PLAN SELECT p.id FROM plays p JOIN nodes n ON n.id = p.recording_node_id
         WHERE p.source NOT IN ('apple-music') AND (p.started_at, p.id) < (?, ?) AND p.started_at >= ?
         ORDER BY p.started_at DESC, p.id DESC LIMIT 10`,
      )
      .all("z", 1, "") as { detail: string }[];
    const details = plan.map((r) => r.detail).join("\n");
    expect(details).toContain("plays_started_at_idx");
    expect(details).not.toContain("TEMP B-TREE");
  });
});

describe("a node's play stats", () => {
  beforeEach(() => {
    importTotal(album.tracks[0]!, 5, new Date(2025, 5, 1));
    for (let i = 0; i < 4; i++) play(album.tracks[0]!, after(NIGHT, -i * 86_400_000));
    play(album.tracks[1]!, after(NIGHT, 30 * MINUTE));
  });

  it("a track: every play, the last, and its three newest of Legato's own", () => {
    expect(nodePlayStats(db, album.tracks[0]!, "recording")).toEqual({
      count: 9,
      lastPlayedAt: NIGHT.toISOString(),
      recent: [0, 1, 2].map((d) => after(NIGHT, -d * 86_400_000).toISOString()),
    });
    expect(nodePlayStats(db, album.tracks[2]!, "recording")).toEqual({ count: 0, lastPlayedAt: null, recent: [] });
  });

  it("an album and an artist: the sum over their tracks and the latest last play", () => {
    const albumStats = { count: 10, lastPlayedAt: after(NIGHT, 30 * MINUTE).toISOString() };
    expect(nodePlayStats(db, album.id, "release")).toEqual(albumStats);
    expect(nodePlayStats(db, lib.artist("Bob Dylan"), "artist")).toEqual(albumStats);
    expect(nodePlayStats(db, other.id, "release")).toEqual({ count: 0, lastPlayedAt: null });
  });

  it("GET /nodes/:id/summary carries them, and a track's and an album's date added", async () => {
    db.prepare("UPDATE nodes SET created_at = '2026-09-16 10:04:31' WHERE id IN (?, ?)").run(
      album.id,
      album.tracks[0]!,
    );
    const app = Fastify();
    await app.register(nodesRoutes(db));
    const track = (await app.inject(`/nodes/${album.tracks[0]}/summary`)).json();
    expect(track).toMatchObject({ kind: "recording", plays: { count: 9 }, addedAt: "2026-09-16T10:04:31Z" });
    expect(track.plays.recent).toHaveLength(3);
    const release = (await app.inject(`/nodes/${album.id}/summary`)).json();
    expect(release).toMatchObject({ kind: "release", plays: { count: 10 }, addedAt: "2026-09-16T10:04:31Z" });
    expect(release.plays.recent).toBeUndefined();
    const artist = (await app.inject(`/nodes/${lib.artist("Bob Dylan")}/summary`)).json();
    expect(artist).toMatchObject({ kind: "artist", plays: { count: 10 } });
    expect(artist.addedAt).toBeUndefined();
    const label = (await app.inject(`/nodes/${lib.node("label", "Columbia")}/summary`)).json();
    expect(label).toEqual({ kind: "other" });
  });

  it("GET /nodes/:id/tracklist gives each track its plays, 0 for none", async () => {
    const app = Fastify();
    await app.register(nodesRoutes(db));
    const list = (await app.inject(`/nodes/${album.id}/tracklist`)).json() as { id: number; plays: number }[];
    expect(list.map((t) => [t.id, t.plays])).toEqual([
      [album.tracks[0]!, 9],
      [album.tracks[1]!, 1],
      [album.tracks[2]!, 0],
    ]);
  });
});

describe("the routes", () => {
  it("GET /plays/history answers the contract's shape, and refuses what it doesn't know", async () => {
    play(album.tracks[0]!, new Date(Date.now() - 10 * MINUTE));
    const app = Fastify();
    await app.register(playsRoutes(db));
    const body = (await app.inject("/plays/history?scope=session")).json();
    expect(Object.keys(body)).toEqual(["sessions"]);
    expect(Object.keys(body.sessions[0]).sort()).toEqual(["durationMs", "endedAt", "id", "plays", "startedAt"]);
    expect(Object.keys(body.sessions[0].plays[0]).sort()).toEqual(
      [
        "artistTitle",
        "coverHash",
        "fileId",
        "id",
        "playCount",
        "recordingNodeId",
        "releaseNodeId",
        "startedAt",
        "title",
      ].sort(),
    );
    expect((await app.inject("/plays/history")).json().sessions).toHaveLength(1);
    expect((await app.inject("/plays/history?scope=today")).statusCode).toBe(200);
    expect((await app.inject("/plays/history?scope=month")).statusCode).toBe(400);
    expect((await app.inject("/plays/history?limit=0")).statusCode).toBe(400);
    expect((await app.inject("/plays/history?limit=many")).statusCode).toBe(400);
  });

  it("POST /plays says when a play is recorded, and only then", async () => {
    const app = Fastify();
    await app.register(playsRoutes(db));
    const heard: string[] = [];
    const stop = subscribe((message) => heard.push(message));
    try {
      const fileId = (
        db.prepare("SELECT id FROM files WHERE recording_node_id = ?").get(album.tracks[0]!) as { id: number }
      ).id;
      const post = (msPlayed: number) =>
        app.inject({
          method: "POST",
          url: "/plays",
          payload: { fileId, startedAt: new Date().toISOString(), msPlayed },
        });
      expect((await post(1000)).json()).toEqual({ recorded: false });
      expect(heard).toEqual([]);
      expect((await post(150_000)).json()).toEqual({ recorded: true });
      expect(heard.map((m) => JSON.parse(m))).toEqual([
        { event: "plays:recorded", payload: { recordingNodeId: album.tracks[0], fileId } },
      ]);
    } finally {
      stop();
    }
  });

  it("GET /plays/top ranks over 30 days unless asked, and refuses a range it doesn't know", async () => {
    play(album.tracks[0]!, new Date(Date.now() - 10 * MINUTE));
    const app = Fastify();
    await app.register(playsRoutes(db));
    expect(
      (await app.inject("/plays/top")).json().tracks.map((t: { recordingNodeId: number }) => t.recordingNodeId),
    ).toEqual([album.tracks[0]]);
    expect((await app.inject("/plays/top?range=all&limit=5")).statusCode).toBe(200);
    expect((await app.inject("/plays/top?range=decade")).statusCode).toBe(400);
  });
});
