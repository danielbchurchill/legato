import { afterEach, beforeEach, describe, expect, it, spyOn } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { Database } from "../sqlite.js";
import { openDb } from "../db.js";
import { openDbAt } from "../testing.js";
import * as mbClient from "./mbClient.js";
import {
  genreKey,
  processGenreLookup,
  readMusicBrainzGenres,
  splitGenreTag,
  storeGenres,
  storeReleaseGenres,
  takeGenresLanded,
} from "./genres.js";
import { enqueueGenreLookups, GENRE_LOOKUP_PRIORITY } from "./queue.js";

let db: Database;

beforeEach(() => {
  db = openDb(":memory:");
});

const node = (type: string, title: string) =>
  (db.prepare("INSERT INTO nodes (type, title) VALUES (?, ?) RETURNING id").get(type, title) as { id: number }).id;

function provenance(nodeId: number, field: string, value: string): void {
  db.prepare(
    "INSERT INTO field_provenance (node_id, field, value, source, confidence) VALUES (?, ?, ?, 'musicbrainz', 1)",
  ).run(nodeId, field, value);
}

/** An artist with an album of their own, as the albums table records it. */
function artistWithAlbum(name: string): { artist: number; album: number } {
  const artist = node("artist", name);
  const album = node("release", `${name}'s album`);
  db.prepare("INSERT INTO albums (node_id, primary_artist_node_id) VALUES (?, ?)").run(album, artist);
  return { artist, album };
}

describe("genreKey (#678)", () => {
  it("folds case, accents, punctuation and spacing", () => {
    expect(genreKey("Post-Punk")).toBe(genreKey("post punk"));
    expect(genreKey("postpunk")).toBe(genreKey("post-punk"));
    expect(genreKey("Hip-Hop")).toBe(genreKey("hip hop"));
    expect(genreKey("Música Popular Brasileira")).toBe(genreKey("musica popular brasileira"));
    expect(genreKey("Singer/Songwriter")).toBe(genreKey("singer-songwriter"));
  });

  it("reads '&', '+' and a lone 'n' as 'and'", () => {
    expect(genreKey("Rock & Roll")).toBe(genreKey("rock and roll"));
    expect(genreKey("rock'n'roll")).toBe(genreKey("rock and roll"));
    expect(genreKey("Drum 'n' Bass")).toBe(genreKey("drum and bass"));
    expect(genreKey("R&B")).toBe(genreKey("r and b"));
    expect(genreKey("RnB")).toBe(genreKey("R&B"));
  });

  it("spells out alt and prog", () => {
    expect(genreKey("Alt-Rock")).toBe(genreKey("alternative rock"));
    expect(genreKey("alt-country")).toBe(genreKey("Alternative Country"));
    expect(genreKey("Prog Rock")).toBe(genreKey("progressive rock"));
  });

  it("keeps different genres apart", () => {
    expect(genreKey("rock")).not.toBe(genreKey("pop rock"));
    expect(genreKey("electronic")).not.toBe(genreKey("electronica"));
    expect(genreKey("")).toBe("");
  });
});

describe("splitGenreTag", () => {
  it("splits a field holding several genres, and leaves one with a slash in it whole", () => {
    expect(splitGenreTag("Rock; Pop")).toEqual(["Rock", "Pop"]);
    expect(splitGenreTag("Rock, Pop | Jazz")).toEqual(["Rock", "Pop", "Jazz"]);
    expect(splitGenreTag("Rock / Pop")).toEqual(["Rock", "Pop"]);
    expect(splitGenreTag("Singer/Songwriter")).toEqual(["Singer/Songwriter"]);
    expect(splitGenreTag("Folk, World, & Country")).toEqual(["Folk", "World", "Country"]);
  });
});

describe("keeping MusicBrainz's genres", () => {
  it("keeps a list by id, replaces it, and says when one changed", () => {
    storeGenres(db, "a", [{ name: "post-punk", count: 24 }]);
    expect(takeGenresLanded(db)).toBe(true);
    expect(takeGenresLanded(db)).toBe(false);
    storeGenres(db, "a", [{ name: "post-punk", count: 24 }]);
    expect(takeGenresLanded(db)).toBe(false);
    storeGenres(db, "a", [{ name: "post-punk", count: 25 }]);
    expect(takeGenresLanded(db)).toBe(true);
    storeGenres(db, "b", []);
    expect(db.prepare("SELECT mbid, genres FROM musicbrainz_genres ORDER BY mbid").all()).toEqual([
      { mbid: "a", genres: '[["post-punk",25]]' },
      { mbid: "b", genres: "[]" },
    ]);
  });

  it("knows one database's changes from another's", () => {
    const other = openDb(":memory:");
    storeGenres(other, "a", [{ name: "jazz", count: 1 }]);
    expect(takeGenresLanded(db)).toBe(false);
    expect(takeGenresLanded(other)).toBe(true);
  });

  it("keeps a release lookup's release group's genres and each credited artist's", () => {
    storeReleaseGenres(db, {
      mbid: "release",
      releaseGroupMbid: "group",
      genres: [{ name: "post-punk", count: 19 }],
      artistGenres: [{ mbid: "artist", genres: [{ name: "gothic rock", count: 5 }] }],
    } as never);
    expect(db.prepare("SELECT mbid FROM musicbrainz_genres ORDER BY mbid").values()).toEqual([["artist"], ["group"]]);
  });

  it("reads each artist's and album's by the newest id their provenance names", () => {
    const { artist, album } = artistWithAlbum("Joy Division");
    const renamed = node("artist", "Renamed");
    const empty = node("artist", "No genres");
    provenance(artist, "artist_mbid", "jd");
    provenance(album, "release_group_mbid", "up");
    provenance(renamed, "artist_mbid", "old");
    provenance(renamed, "artist_mbid", "new");
    provenance(empty, "artist_mbid", "none");
    storeGenres(db, "jd", [{ name: "post-punk", count: 24 }]);
    storeGenres(db, "up", [{ name: "gothic rock", count: 5 }]);
    storeGenres(db, "old", [{ name: "jazz", count: 1 }]);
    storeGenres(db, "none", []);
    const genres = readMusicBrainzGenres(db);
    expect([...genres.artists]).toEqual([[artist, [{ name: "post-punk", count: 24 }]]]);
    expect([...genres.albums]).toEqual([[album, [{ name: "gothic rock", count: 5 }]]]);
  });
});

describe("the genre lookup for a library looked up before genres were kept", () => {
  let fetchGenres: ReturnType<typeof spyOn<typeof mbClient, "fetchGenres">>;
  beforeEach(() => {
    fetchGenres = spyOn(mbClient, "fetchGenres");
  });
  afterEach(() => fetchGenres.mockRestore());

  function job(nodeId: number): { id: number; node_id: number } {
    const row = db
      .prepare("INSERT INTO enrich_jobs (node_id, job_type, status) VALUES (?, 'genre_lookup', 'queued') RETURNING id")
      .get(nodeId) as { id: number };
    return { id: row.id, node_id: nodeId };
  }
  const status = (id: number) =>
    (db.prepare("SELECT status FROM enrich_jobs WHERE id = ?").get(id) as { status: string }).status;

  it("asks for an artist's genres by its id, and an album's by its release group", async () => {
    const { artist, album } = artistWithAlbum("Joy Division");
    provenance(artist, "artist_mbid", "jd");
    provenance(album, "release_group_mbid", "up");
    fetchGenres.mockImplementation(async (entity) => [
      { name: entity === "artist" ? "post-punk" : "gothic rock", count: 3 },
    ]);
    const a = job(artist);
    const b = job(album);
    await processGenreLookup(db, a);
    await processGenreLookup(db, b);
    expect(fetchGenres.mock.calls).toEqual([
      ["artist", "jd"],
      ["release-group", "up"],
    ]);
    expect(readMusicBrainzGenres(db).artists.get(artist)).toEqual([{ name: "post-punk", count: 3 }]);
    expect(readMusicBrainzGenres(db).albums.get(album)).toEqual([{ name: "gothic rock", count: 3 }]);
    expect([status(a.id), status(b.id)]).toEqual(["done", "done"]);
  });

  it("asks nothing when another lookup kept them since, or there's no id to ask by", async () => {
    const { artist } = artistWithAlbum("Joy Division");
    provenance(artist, "artist_mbid", "jd");
    storeGenres(db, "jd", [{ name: "post-punk", count: 24 }]);
    const lonely = node("artist", "Never found");
    const kept = job(artist);
    const missing = job(lonely);
    await processGenreLookup(db, kept);
    await processGenreLookup(db, missing);
    expect(fetchGenres).not.toHaveBeenCalled();
    expect([status(kept.id), status(missing.id)]).toEqual(["done", "done"]);
  });

  it("keeps nothing for an id MusicBrainz no longer has", async () => {
    const { artist } = artistWithAlbum("Gone");
    provenance(artist, "artist_mbid", "gone");
    fetchGenres.mockResolvedValue(null);
    const j = job(artist);
    await processGenreLookup(db, j);
    expect(db.prepare("SELECT 1 FROM musicbrainz_genres").get()).toBeUndefined();
    expect(status(j.id)).toBe("done");
  });

  it("throws a failed request, for the worker's backoff to retry", async () => {
    const { artist } = artistWithAlbum("Flaky");
    provenance(artist, "artist_mbid", "flaky");
    fetchGenres.mockRejectedValue(new Error("503"));
    const j = job(artist);
    await expect(processGenreLookup(db, j)).rejects.toThrow("503");
    expect(status(j.id)).toBe("queued");
  });
});

describe("queueing genre lookups after a recompute", () => {
  const queued = () =>
    db
      .prepare("SELECT node_id AS node, priority FROM enrich_jobs WHERE job_type = 'genre_lookup' ORDER BY node_id")
      .all() as { node: number; priority: number }[];

  it("queues each artist with an album of their own and each album whose id is known and genres aren't, once, behind other lookups", () => {
    const { artist, album } = artistWithAlbum("Joy Division");
    const kept = artistWithAlbum("Bauhaus");
    const guest = node("artist", "A guest, with no album");
    // No id yet: its description lookup will ask for its genres itself.
    artistWithAlbum("Not looked up");
    provenance(artist, "artist_mbid", "jd");
    provenance(album, "release_group_mbid", "up");
    provenance(kept.artist, "artist_mbid", "bauhaus");
    provenance(guest, "artist_mbid", "guest");
    storeGenres(db, "bauhaus", []);
    expect(enqueueGenreLookups(db)).toBe(2);
    expect(queued()).toEqual([
      { node: artist, priority: GENRE_LOOKUP_PRIORITY },
      { node: album, priority: GENRE_LOOKUP_PRIORITY },
    ]);
    db.prepare("UPDATE enrich_jobs SET status = 'done'").run();
    expect(enqueueGenreLookups(db)).toBe(0);
  });

  it("queues none with lookups off", () => {
    const { artist } = artistWithAlbum("Joy Division");
    provenance(artist, "artist_mbid", "jd");
    db.prepare("INSERT INTO settings (key, value) VALUES ('enrichmentEnabled', 'false')").run();
    expect(enqueueGenreLookups(db)).toBe(0);
  });
});

describe("migration 0069 (#678)", () => {
  let dataDir: string | null = null;
  afterEach(() => {
    if (dataDir) rmSync(dataDir, { recursive: true, force: true });
    dataDir = null;
  });

  function upgrade(setup: (old: Database) => void): Database {
    dataDir = mkdtempSync(path.join(tmpdir(), "legato-0069-"));
    const dbPath = path.join(dataDir, "legato.db");
    const old = openDbAt(dbPath, 68);
    setup(old);
    old.close();
    return openDb(dbPath, { log: () => {} });
  }

  it("queues a genre lookup for each artist and album already looked up, and has Insights worked out again", () => {
    const ids: Record<string, number> = {};
    const upgraded = upgrade((old) => {
      const add = (type: string, title: string) =>
        (ids[title] = (
          old.prepare("INSERT INTO nodes (type, title) VALUES (?, ?) RETURNING id").get(type, title) as { id: number }
        ).id);
      add("artist", "Joy Division");
      add("release", "Unknown Pleasures");
      add("artist", "Producer");
      old
        .prepare("INSERT INTO albums (node_id, primary_artist_node_id) VALUES (?, ?)")
        .run(ids["Unknown Pleasures"], ids["Joy Division"]);
      const prov = old.prepare(
        "INSERT INTO field_provenance (node_id, field, value, source, confidence) VALUES (?, ?, ?, 'musicbrainz', 1)",
      );
      prov.run(ids["Joy Division"], "artist_mbid", "jd");
      prov.run(ids["Joy Division"], "artist_mbid", "jd-again");
      prov.run(ids["Unknown Pleasures"], "release_group_mbid", "up");
      prov.run(ids["Producer"], "artist_mbid", "producer");
      old
        .prepare("INSERT INTO enrich_jobs (node_id, job_type, status) VALUES (?, 'description_lookup', 'done')")
        .run(ids["Joy Division"]);
      old.prepare("INSERT INTO insight_state (id, edge_watermark) VALUES (1, 0)").run();
      old
        .prepare(
          "INSERT INTO insight_similar_artists (artist_node_id, other_node_id, score, shared) VALUES (1, 2, 0.9, '[\"rock\"]')",
        )
        .run();
    });
    const jobs = upgraded
      .prepare("SELECT node_id AS node, job_type AS type, status, priority FROM enrich_jobs ORDER BY id")
      .all();
    const insights = [
      upgraded.prepare("SELECT COUNT(*) AS n FROM insight_state").get(),
      upgraded.prepare("SELECT COUNT(*) AS n FROM insight_similar_artists").get(),
    ];
    upgraded.close();
    expect(jobs).toEqual([
      { node: ids["Joy Division"], type: "description_lookup", status: "done", priority: 0 },
      { node: ids["Joy Division"], type: "genre_lookup", status: "queued", priority: -1 },
      { node: ids["Unknown Pleasures"], type: "genre_lookup", status: "queued", priority: -1 },
    ]);
    expect(insights).toEqual([{ n: 0 }, { n: 0 }]);
  });

  it("queues none with lookups off", () => {
    const upgraded = upgrade((old) => {
      const artist = (
        old.prepare("INSERT INTO nodes (type, title) VALUES ('artist', 'A') RETURNING id").get() as { id: number }
      ).id;
      const album = (
        old.prepare("INSERT INTO nodes (type, title) VALUES ('release', 'B') RETURNING id").get() as { id: number }
      ).id;
      old.prepare("INSERT INTO albums (node_id, primary_artist_node_id) VALUES (?, ?)").run(album, artist);
      old
        .prepare(
          "INSERT INTO field_provenance (node_id, field, value, source, confidence) VALUES (?, 'artist_mbid', 'a', 'musicbrainz', 1)",
        )
        .run(artist);
      old.prepare("INSERT INTO settings (key, value) VALUES ('enrichmentEnabled', 'false')").run();
    });
    const jobs = upgraded.prepare("SELECT COUNT(*) AS n FROM enrich_jobs").get();
    upgraded.close();
    expect(jobs).toEqual({ n: 0 });
  });
});
