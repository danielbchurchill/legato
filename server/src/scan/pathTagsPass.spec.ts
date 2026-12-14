import { copyFileSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, mock } from "bun:test";
import type { Database } from "../sqlite.js";
import { openDb } from "../db.js";
import { mocked } from "../testing.js";
import { runFfmpeg } from "../test-ffmpeg.js";
import * as mbClient from "../enrich/mbClient.js";
import { parseFile } from "music-metadata";
import { withoutPathTags, type StoredTags } from "./pathTags.js";

// Issue #682, end to end: untagged WAVs scanned from their folders, looked
// up on MusicBrainz by what the folders say, and a database from before the
// path's fields given them by the recompute. MusicBrainz is stubbed.
mock.module("../match/fingerprint.js", () => ({ computeFingerprint: async () => null }));
mock.module("../enrich/acoustid.js", () => ({ lookupFingerprint: async () => [] }));
mock.module("../enrich/coverArchive.js", () => ({ fetchCaaFrontImage: mock().mockResolvedValue(null) }));
mock.module("../enrich/deezer.js", () => ({ fetchArtistImage: mock().mockResolvedValue(null) }));
mock.module("../enrich/mbClient.js", () => ({
  // #678: never the real one, which would ask MusicBrainz.
  fetchGenres: mock().mockResolvedValue(null),
  fetchReleaseDetail: mock(),
  lookupRecording: mock(),
  searchRecording: mock().mockResolvedValue([]),
  searchRelease: mock().mockResolvedValue([]),
  lookupReleaseGroupForRecording: mock().mockResolvedValue(null),
  searchArtist: mock().mockResolvedValue([]),
  fetchArtistMemberRelations: mock().mockResolvedValue([]),
  fetchUrlRelations: mock().mockResolvedValue([]),
  fetchRecordingArtistCredit: mock().mockResolvedValue(null),
  searchArtistByAnyName: mock().mockResolvedValue([]),
}));

const { scanFile } = await import("./scanner.js");
const { runDueJobs } = await import("../enrich/worker.js");
const { recompute } = await import("../recompute.js");
const { applyPathTagsIfOwed, PATH_RULES_SETTING } = await import("./pathTagsPass.js");
const { applyTagWrite } = await import("../tagwrite/writer.js");
const { tagWritesRoutes } = await import("../routes/tag-writes.js");
const Fastify = (await import("fastify")).default;

let templates: { wav: string; flac: string };
let templateDir: string | undefined;
let db: Database;
let dir: string;
let rootId: number;

beforeAll(() => {
  const made = mkdtempSync(path.join(tmpdir(), "legato-path-tags-templates-"));
  templateDir = made;
  const make = (name: string) => {
    const out = path.join(made, name);
    runFfmpeg(["-f", "lavfi", "-i", "sine=frequency=440:duration=0.5", "-map_metadata", "-1", "-fflags", "+bitexact", out]);
    return out;
  };
  templates = { wav: make("t.wav"), flac: make("t.flac") };
});

afterAll(() => {
  if (templateDir) rmSync(templateDir, { recursive: true, force: true });
});

beforeEach(() => {
  db = openDb(":memory:");
  dir = mkdtempSync(path.join(tmpdir(), "legato-path-tags-"));
  rootId = (db.prepare("INSERT INTO library_roots (path) VALUES (?) RETURNING id").get(dir) as { id: number }).id;
  mock.clearAllMocks();
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

type Row = {
  id: number;
  recording_node_id: number;
  track_no: number | null;
  tags_raw: string;
  normalized_title: string | null;
  normalized_artist: string | null;
  match_source: string;
};

async function add(relative: string, template = templates.wav): Promise<Row> {
  const file = path.join(dir, relative);
  mkdirSync(path.dirname(file), { recursive: true });
  copyFileSync(template, file);
  await scanFile(db, rootId, file);
  return rowAt(file);
}

function rowAt(file: string): Row {
  return db
    .prepare(
      "SELECT id, recording_node_id, track_no, tags_raw, normalized_title, normalized_artist, match_source FROM files WHERE file_path = ?",
    )
    .get(file) as Row;
}

function rowOf(id: number): Row {
  return db
    .prepare("SELECT id, recording_node_id, track_no, tags_raw, normalized_title, normalized_artist, match_source FROM files WHERE id = ?")
    .get(id) as Row;
}

function tagsOf(row: Row): StoredTags {
  return JSON.parse(row.tags_raw) as StoredTags;
}

function titleOf(nodeId: number): string {
  return (db.prepare("SELECT title FROM nodes WHERE id = ?").get(nodeId) as { title: string }).title;
}

function linked(recordingId: number, type: string): string[] {
  return (
    db
      .prepare("SELECT n.title FROM edges e JOIN nodes n ON n.id = e.to_node WHERE e.from_node = ? AND e.type = ? ORDER BY n.title")
      .all(recordingId, type) as { title: string }[]
  ).map((r) => r.title);
}

function totalChanges(): number {
  return (db.prepare("SELECT total_changes() AS n").get() as { n: number }).n;
}

describe("a scan of a file with no tags", () => {
  it("takes its title, track, artist and album from its folders", async () => {
    const row = await add("Some Artist/Bounces/09 Play God - MASTER.wav");
    expect(row.track_no).toBe(9);
    expect(tagsOf(row)).toMatchObject({
      title: "Play God",
      artist: "Some Artist",
      album: "Bounces",
      trackNo: 9,
      fromPath: ["title", "artist", "album", "trackNo"],
    });
    expect(titleOf(row.recording_node_id)).toBe("Play God");
    expect([row.normalized_title, row.normalized_artist]).toEqual(["play god", "some artist"]);

    recompute(db);
    expect(linked(row.recording_node_id, "appears_on")).toEqual(["Bounces"]);
    expect(linked(row.recording_node_id, "performed_by")).toEqual(["Some Artist"]);
  });

  it("keeps every tag a file has, and fills only what it lacks", async () => {
    const file = path.join(dir, "Folder Artist/Folder Album/05 File Title.flac");
    mkdirSync(path.dirname(file), { recursive: true });
    copyFileSync(templates.flac, file);
    await applyTagWrite(file, { title: "Tagged Title", artist: "Tagged Artist" });
    await scanFile(db, rootId, file);
    const row = rowAt(file);
    expect(tagsOf(row)).toMatchObject({
      title: "Tagged Title",
      artist: "Tagged Artist",
      album: "Folder Album",
      trackNo: 5,
      fromPath: ["album", "trackNo"],
    });
    expect(titleOf(row.recording_node_id)).toBe("Tagged Title");
  });

  it("lets a tag written later take over from the path", async () => {
    const row = await add("Some Artist/Bounces/09 Play God - MASTER.wav");
    const file = path.join(dir, "Some Artist/Bounces/09 Play God - MASTER.wav");
    await applyTagWrite(file, { title: "Play God (Album Version)" });
    await scanFile(db, rootId, file);
    const after = rowOf(row.id);
    expect(tagsOf(after)).toMatchObject({
      title: "Play God (Album Version)",
      artist: "Some Artist",
      fromPath: ["artist", "album", "trackNo"],
    });
    expect(titleOf(after.recording_node_id)).toBe("Play God (Album Version)");
  });

  it("is looked up on MusicBrainz by the path's artist and title", async () => {
    await add("Some Artist/Bounces/09 Play God - MASTER.wav");
    await runDueJobs(db);
    expect(mocked(mbClient.searchRecording)).toHaveBeenCalledWith(
      expect.objectContaining({ title: "Play God", artist: "Some Artist", album: "Bounces", trackNo: 9 }),
    );
  });
});

describe("the recompute's pass over rows stored before", () => {
  // What a build before #682 stored for the same file: its tags without the
  // path's fields, its name as its recording's title, the track it was
  // tagged with, and no fuzzy-match columns where collapse had no title and
  // artist to index.
  function storedBefore(row: Row): void {
    const file = (db.prepare("SELECT file_path FROM files WHERE id = ?").get(row.id) as { file_path: string }).file_path;
    const tags = withoutPathTags(tagsOf(row));
    const indexed = tags.title && tags.artist;
    db.prepare(
      `UPDATE files SET tags_raw = ?, track_no = ?,
         normalized_title = CASE WHEN ? THEN normalized_title END, normalized_artist = CASE WHEN ? THEN normalized_artist END
       WHERE id = ?`,
    ).run(JSON.stringify(tags), tags.trackNo, indexed ? 1 : 0, indexed ? 1 : 0, row.id);
    db.prepare("UPDATE nodes SET title = ? WHERE id = ?").run(tags.title ?? path.basename(file, path.extname(file)), row.recording_node_id);
  }

  function snapshot(row: Row) {
    return {
      row: rowOf(row.id),
      title: titleOf(row.recording_node_id),
      appearsOn: linked(row.recording_node_id, "appears_on"),
      performedBy: linked(row.recording_node_id, "performed_by"),
    };
  }

  async function library(): Promise<Row[]> {
    const tagged = path.join(dir, "Folder Artist/Folder Album/05 File Title.flac");
    mkdirSync(path.dirname(tagged), { recursive: true });
    copyFileSync(templates.flac, tagged);
    await applyTagWrite(tagged, { title: "Tagged Title", artist: "Tagged Artist" });
    await scanFile(db, rootId, tagged);
    return [
      await add("Some Artist/Bounces/09 Play God - MASTER.wav"),
      await add("Some Artist/Bounces/10 Another One - MASTER.wav"),
      await add("Some Artist/11 Loose - MASTER.wav"),
      await add("12 At The Top.wav"),
      rowAt(tagged),
    ];
  }

  it("gives each row what a scan stores now, edges included, without reading the files, and never replaces a tag", async () => {
    const rows = await library();
    recompute(db);
    const fresh = rows.map(snapshot);

    for (const row of rows) storedBefore(row);
    recompute(db); // the rules' version is stored, so the pass doesn't run
    expect(snapshot(rows[0]!)).toMatchObject({ title: "09 Play God - MASTER", appearsOn: [], performedBy: [] });
    expect(rowOf(rows[0]!.id)).toMatchObject({ track_no: null, normalized_title: null });

    db.prepare("DELETE FROM settings WHERE key = ?").run(PATH_RULES_SETTING);
    recompute(db);
    expect(rows.map(snapshot)).toEqual(fresh);
    expect(snapshot(rows[4]!)).toMatchObject({ title: "Tagged Title", appearsOn: ["Folder Album"], performedBy: ["Tagged Artist"] });
    expect(snapshot(rows[2]!)).toMatchObject({ title: "Loose", appearsOn: [], performedBy: ["Some Artist"] });
    expect(snapshot(rows[3]!)).toMatchObject({ title: "At The Top", appearsOn: [], performedBy: [] });
  });

  // #672: the original date and year are the file's, and the pass leaves
  // them as they are, or absent on a row read before they were kept, which
  // scan/originalYears.ts reads again.
  it("keeps the original date and year a row has, and adds none to a row that hasn't them yet", async () => {
    const [dated, undated] = await library();
    for (const row of [dated!, undated!]) storedBefore(row);
    const raw = (row: Row) => JSON.parse(rowOf(row.id).tags_raw) as Record<string, unknown>;
    db.prepare("UPDATE files SET tags_raw = json_set(tags_raw, '$.originalDate', '1969-09-26', '$.originalYear', 1969) WHERE id = ?").run(
      dated!.id,
    );
    db.prepare("UPDATE files SET tags_raw = json_remove(tags_raw, '$.originalDate', '$.originalYear') WHERE id = ?").run(undated!.id);
    db.prepare("DELETE FROM settings WHERE key = ?").run(PATH_RULES_SETTING);

    applyPathTagsIfOwed(db);
    expect(raw(dated!)).toMatchObject({ title: "Play God", originalDate: "1969-09-26", originalYear: 1969 });
    expect(raw(undated!)).toMatchObject({ title: "Another One" });
    expect("originalYear" in raw(undated!)).toBe(false);
  });

  it("writes nothing the second time, nor when asked again by the same rules", async () => {
    const rows = await library();
    for (const row of rows) storedBefore(row);
    db.prepare("DELETE FROM settings WHERE key = ?").run(PATH_RULES_SETTING);
    expect(applyPathTagsIfOwed(db)).toBe(5);

    const written = totalChanges();
    expect(applyPathTagsIfOwed(db)).toBe(0);
    expect(totalChanges()).toBe(written);

    // Without the settings row, every row is read again and none is written:
    // the one change is the row saying so.
    db.prepare("DELETE FROM settings WHERE key = ?").run(PATH_RULES_SETTING);
    const before = totalChanges();
    expect(applyPathTagsIfOwed(db)).toBe(0);
    expect(totalChanges()).toBe(before + 1);
  });

  it("looks a recording up again once the path gives it an artist and title", async () => {
    const [row] = await library();
    storedBefore(row!);
    db.prepare("UPDATE enrich_jobs SET status = 'done'").run();
    db.prepare("DELETE FROM settings WHERE key = ?").run(PATH_RULES_SETTING);
    applyPathTagsIfOwed(db);
    expect(db.prepare("SELECT COUNT(*) AS n FROM enrich_jobs WHERE node_id = ? AND status = 'queued'").get(row!.recording_node_id)).toEqual(
      { n: 1 },
    );

    await runDueJobs(db);
    expect(mocked(mbClient.searchRecording)).toHaveBeenCalledWith(expect.objectContaining({ title: "Play God", artist: "Some Artist" }));
  });
});

describe("editing what the path gave", () => {
  it("writes an artist the folder named, renamed, as the artist tag the file hadn't got", async () => {
    const row = await add("Some Artist/Bounces/09 Play God - MASTER.wav");
    recompute(db);
    const artist = db.prepare("SELECT id FROM nodes WHERE type = 'artist' AND title = 'Some Artist'").get() as { id: number };
    const app = Fastify();
    await app.register(tagWritesRoutes(db), { prefix: "/api/v1" });
    try {
      const reviewed = (
        await app.inject({
          method: "POST",
          url: "/api/v1/tag-writes",
          payload: { nodeId: artist.id, changes: { name: "Some Artist Proper" } },
        })
      ).json();
      expect(reviewed).toMatchObject({ fileCount: 1, skipped: [] });
      const approved = (await app.inject({ method: "POST", url: `/api/v1/tag-writes/edits/${reviewed.editId}/approve` })).json();
      expect(approved).toMatchObject({ written: 1, failed: [] });
    } finally {
      await app.close();
    }

    const file = path.join(dir, "Some Artist/Bounces/09 Play God - MASTER.wav");
    expect((await parseFile(file)).common.artist).toBe("Some Artist Proper");
    // The tag wins over the folder from now on, and the album is still the
    // folder's.
    expect(tagsOf(rowOf(row.id))).toMatchObject({
      artist: "Some Artist Proper",
      album: "Bounces",
      fromPath: ["title", "album", "trackNo"],
    });
    recompute(db);
    expect(linked(row.recording_node_id, "performed_by")).toEqual(["Some Artist Proper"]);
  });
});
