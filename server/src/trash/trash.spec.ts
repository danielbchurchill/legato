import { chmodSync, cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "bun:test";
import { openDb } from "../db.js";
import { recompute } from "../recompute.js";
import { runFullScan } from "../scan/scanner.js";
import { CHOKIDAR_IGNORED, isJunkName } from "../scan/junk.js";
import { walkLibraryRoot } from "../scan/walk.js";
import { albumContents, surveyRoot } from "../import/survey.js";
import type { Database } from "../sqlite.js";
import { runFfmpeg } from "../test-ffmpeg.js";
import { checkRestoreMoves, renameAll } from "./move.js";
import { TRASH_DIR } from "./paths.js";
import { deleteToTrash, emptyTrash, expireTrash, forgetTrashItem, listTrash, previewDelete, restoreFromTrash, type Refusal } from "./trash.js";

// Issue #593, on a real temporary library folder: every delete, restore and
// empty here moves and removes files under a folder this spec made, and
// nowhere else.

let template: string;
let dir: string;
let root: string;
let db: Database;
let rootId: number;

type Track = { artist: string; album: string; title: string; n: number };

const TRACKS: Track[] = [
  { artist: "Alpha", album: "First", title: "First One", n: 1 },
  { artist: "Alpha", album: "First", title: "First Two", n: 2 },
  { artist: "Alpha", album: "First", title: "First Three", n: 3 },
  { artist: "Beta", album: "Second", title: "Second One", n: 1 },
  { artist: "Beta", album: "Second", title: "Second Two", n: 2 },
];

const fileFor = (t: Track) => `${t.artist}/${t.album}/0${t.n} ${t.title}.flac`;

beforeAll(() => {
  template = mkdtempSync(path.join(tmpdir(), "legato-trash-template-"));
  for (const t of TRACKS) {
    const target = path.join(template, fileFor(t));
    mkdirSync(path.dirname(target), { recursive: true });
    runFfmpeg([
      "-f", "lavfi", "-i", "anullsrc=r=8000:cl=mono", "-t", "1",
      "-metadata", `artist=${t.artist}`, "-metadata", `album_artist=${t.artist}`, "-metadata", `album=${t.album}`,
      "-metadata", `title=${t.title}`, "-metadata", `track=${t.n}`,
      target,
    ]);
  }
  writeFileSync(path.join(template, "Alpha/First/cover.jpg"), "a cover");
  writeFileSync(path.join(template, "Alpha/First/booklet.pdf"), "a booklet");
});

afterAll(() => rmSync(template, { recursive: true, force: true }));

beforeEach(async () => {
  dir = mkdtempSync(path.join(tmpdir(), "legato-trash-test-"));
  root = path.join(dir, "library");
  cpSync(template, root, { recursive: true });
  db = openDb(":memory:");
  rootId = (db.prepare("INSERT INTO library_roots (path) VALUES (?) RETURNING id").get(root) as { id: number }).id;
  await runFullScan(db, rootId, root);
});

afterEach(() => {
  db.close();
  // A spec that made a folder read-only gives it back first.
  for (const folder of [root, path.join(root, "Alpha"), path.join(root, "Alpha/First")]) {
    try {
      chmodSync(folder, 0o755);
    } catch {}
  }
  rmSync(dir, { recursive: true, force: true });
});

function nodeId(type: "release" | "recording", title: string): number {
  const row = db.prepare("SELECT id FROM nodes WHERE type = ? AND title = ?").get(type, title) as { id: number } | undefined;
  if (!row) throw new Error(`no ${type} ${title}`);
  return row.id;
}

const albumTitles = () => (db.prepare("SELECT n.title FROM albums a JOIN nodes n ON n.id = a.node_id ORDER BY n.title").all() as { title: string }[]).map((r) => r.title);
const recordingTitles = () => (db.prepare("SELECT title FROM nodes WHERE type = 'recording' ORDER BY title").all() as { title: string }[]).map((r) => r.title);
const positioned = () => (db.prepare("SELECT n.title FROM positions p JOIN nodes n ON n.id = p.node_id ORDER BY n.title").all() as { title: string }[]).map((r) => r.title);
const filePaths = () => (db.prepare("SELECT file_path FROM files ORDER BY file_path").all() as { file_path: string }[]).map((r) => r.file_path);
const searchHits = (text: string) => (db.prepare("SELECT n.title FROM nodes_fts f JOIN nodes n ON n.id = f.rowid WHERE nodes_fts MATCH ?").all(text) as { title: string }[]).map((r) => r.title);

/** Everything under `folder`, links not followed, each with its kind, size
 *  and modified time: what "nothing on the disk changed" is checked against. */
function diskState(folder: string): string[] {
  const out: string[] = [];
  const walk = (current: string) => {
    for (const name of readdirSync(current).sort()) {
      const full = path.join(current, name);
      const stat = lstatSync(full);
      const kind = stat.isSymbolicLink() ? "link" : stat.isDirectory() ? "dir" : "file";
      out.push(`${path.relative(folder, full)} ${kind} ${kind === "file" ? stat.size : ""} ${stat.mtimeMs}`);
      if (kind === "dir") walk(full);
    }
  };
  walk(folder);
  return out;
}

function deleted(nodeIdToDelete: number) {
  const result = deleteToTrash(db, nodeIdToDelete);
  if ("reason" in result) throw new Error(`refused: ${result.error}`);
  return result;
}

describe("deleting an album", () => {
  it("moves its whole folder, cover and booklet included, into the trash under the same path", () => {
    const preview = previewDelete(db, nodeId("release", "First"));
    expect(preview).toMatchObject({ kind: "album", title: "First", artist: "Alpha", folders: ["Alpha/First"], otherFiles: 2, fileCount: 5, refusal: null });

    const result = deleted(nodeId("release", "First"));

    const trashed = path.join(root, TRASH_DIR, "Alpha/First");
    expect(readdirSync(trashed).sort()).toEqual(["01 First One.flac", "02 First Two.flac", "03 First Three.flac", "booklet.pdf", "cover.jpg"]);
    // The album folder went, and the artist folder it left empty after it.
    expect(existsSync(path.join(root, "Alpha"))).toBe(false);
    expect(result.item).toMatchObject({ kind: "album", title: "First", artist: "Alpha", fileCount: 5, from: ["Alpha/First"] });
    expect(result.recordings).toHaveLength(3);
  });

  it("takes it out of the library at once: files, tracks, the album, its place on the map and search", () => {
    deleted(nodeId("release", "First"));
    expect(filePaths().some((p) => p.includes("/Alpha/"))).toBe(false);
    expect(recordingTitles()).toEqual(["Second One", "Second Two"]);
    expect(albumTitles()).toEqual(["Second"]);
    expect(positioned()).not.toContain("First");
    expect(positioned()).not.toContain("First One");
    expect(searchHits("First")).toEqual([]);
    // The artist with nothing left leaves the map at the next recompute.
    recompute(db);
    expect(positioned()).not.toContain("Alpha");
    expect(albumTitles()).toEqual(["Second"]);
  });

  it("isn't brought back by a rescan", async () => {
    deleted(nodeId("release", "First"));
    await runFullScan(db, rootId, root);
    expect(albumTitles()).toEqual(["Second"]);
    expect(filePaths().some((p) => p.includes(TRASH_DIR))).toBe(false);
  });
});

describe("deleting a track", () => {
  it("moves only its file, keeping the folder and the rest of the album", () => {
    const result = deleted(nodeId("recording", "Second Two"));
    expect(existsSync(path.join(root, TRASH_DIR, "Beta/Second/02 Second Two.flac"))).toBe(true);
    expect(readdirSync(path.join(root, "Beta/Second"))).toEqual(["01 Second One.flac"]);
    expect(result.item).toMatchObject({ kind: "track", title: "Second Two", fileCount: 1 });
    expect(recordingTitles()).not.toContain("Second Two");
    expect(albumTitles()).toContain("Second");
  });

  it("takes every file of a track the library shows as one, and lists each", () => {
    const one = nodeId("recording", "Second One");
    const copy = path.join(root, "Beta/Second/01 Second One (copy).flac");
    cpSync(path.join(root, "Beta/Second/01 Second One.flac"), copy);
    db.prepare(
      `INSERT INTO files (recording_node_id, library_root_id, file_path, file_mtime, file_size) VALUES (?, ?, ?, datetime('now'), 10)`,
    ).run(one, rootId, copy);

    const preview = previewDelete(db, one);
    expect("files" in preview && preview.files.map((f) => f.path)).toEqual(["Beta/Second/01 Second One (copy).flac", "Beta/Second/01 Second One.flac"]);
    deleted(one);
    expect(readdirSync(path.join(root, TRASH_DIR, "Beta/Second")).sort()).toEqual(["01 Second One (copy).flac", "01 Second One.flac"]);
  });

  it("takes the album with its last track", () => {
    deleted(nodeId("recording", "Second One"));
    const last = deleted(nodeId("recording", "Second Two"));
    expect(last.releases).toHaveLength(1);
    expect(searchHits("Second")).toEqual([]);
    expect(existsSync(path.join(root, "Beta"))).toBe(false);
  });
});

describe("restoring", () => {
  it("puts an album back where it was, scans it in, and gives back its plays, favourites, playlist entries and date added", async () => {
    const first = nodeId("recording", "First One");
    const album = nodeId("release", "First");
    db.prepare("UPDATE nodes SET created_at = '2025-01-02 03:04:05' WHERE id IN (?, ?)").run(first, album);
    const fileId = (db.prepare("SELECT id FROM files WHERE recording_node_id = ?").get(first) as { id: number }).id;
    db.prepare("INSERT INTO plays (recording_node_id, file_id, started_at, ms_played) VALUES (?, ?, '2026-11-01T10:00:00Z', 60000)").run(first, fileId);
    db.prepare("INSERT INTO imported_track_facts (file_id, source, rating, date_added) VALUES (?, 'applemusic', 80, '2024-05-06')").run(fileId);
    db.prepare("INSERT INTO favourites (node_id) VALUES (?), (?)").run(first, album);
    const playlist = (db.prepare("INSERT INTO playlists (name) VALUES ('Road') RETURNING id").get() as { id: number }).id;
    const other = nodeId("recording", "Second One");
    db.prepare("INSERT INTO playlist_tracks (playlist_id, node_id, position) VALUES (?, ?, 0), (?, ?, 1), (?, ?, 2)").run(playlist, other, playlist, first, playlist, other);

    const { item } = deleted(album);
    expect(db.prepare("SELECT COUNT(*) AS n FROM plays").get()).toEqual({ n: 0 });
    expect(db.prepare("SELECT COUNT(*) AS n FROM favourites").get()).toEqual({ n: 0 });
    expect(db.prepare("SELECT COUNT(*) AS n FROM playlist_tracks").get()).toEqual({ n: 2 });

    const restored = await restoreFromTrash(db, item.id);
    expect("reason" in restored).toBe(false);
    expect(readdirSync(path.join(root, "Alpha/First")).sort()).toEqual(["01 First One.flac", "02 First Two.flac", "03 First Three.flac", "booklet.pdf", "cover.jpg"]);
    expect(existsSync(path.join(root, TRASH_DIR))).toBe(false);
    recompute(db);
    expect(albumTitles()).toEqual(["First", "Second"]);

    const back = nodeId("recording", "First One");
    expect(db.prepare("SELECT recording_node_id AS r, ms_played AS ms FROM plays").all()).toEqual([{ r: back, ms: 60000 }]);
    const favourites = (db.prepare("SELECT n.type FROM favourites f JOIN nodes n ON n.id = f.node_id ORDER BY n.type").all() as { type: string }[]).map((r) => r.type);
    expect(favourites).toEqual(["recording", "release"]);
    expect(db.prepare("SELECT node_id AS n FROM playlist_tracks ORDER BY position, id").all()).toEqual([{ n: other }, { n: back }, { n: other }]);
    // Added when it was first added, not today, so it doesn't lead "Recently added".
    const added = (title: string, type: string) =>
      (db.prepare("SELECT created_at AS at FROM nodes WHERE type = ? AND title = ?").get(type, title) as { at: string }).at;
    expect(added("First One", "recording")).toBe("2025-01-02 03:04:05");
    expect(added("First", "release")).toBe("2025-01-02 03:04:05");
    const backFile = (db.prepare("SELECT id FROM files WHERE recording_node_id = ?").get(back) as { id: number }).id;
    expect(db.prepare("SELECT file_id AS f, rating, date_added AS d FROM imported_track_facts").all()).toEqual([
      { f: backFile, rating: 80, d: "2024-05-06" },
    ]);
    expect(listTrash(db).items).toEqual([]);
  });

  it("refuses when something has taken its place", () => {
    const { item } = deleted(nodeId("recording", "Second Two"));
    writeFileSync(path.join(root, "Beta/Second/02 Second Two.flac"), "something else");
    return restoreFromTrash(db, item.id).then((result) => {
      expect((result as Refusal).reason).toBe("in_the_way");
      expect(existsSync(path.join(root, TRASH_DIR, "Beta/Second/02 Second Two.flac"))).toBe(true);
    });
  });

  it("keeps a second delete of the same path apart from the first", async () => {
    const { item } = deleted(nodeId("recording", "Second Two"));
    await restoreFromTrash(db, item.id);
    // Something else at the same path in the trash already.
    mkdirSync(path.join(root, TRASH_DIR, "Beta/Second"), { recursive: true });
    writeFileSync(path.join(root, TRASH_DIR, "Beta/Second/02 Second Two.flac"), "older");
    deleted(nodeId("recording", "Second Two"));
    expect(readdirSync(path.join(root, TRASH_DIR, "Beta/Second")).sort()).toEqual(["02 Second Two (2).flac", "02 Second Two.flac"]);
  });
});

describe("emptying", () => {
  it("removes what's in the trash for good, and the trash folder with it", async () => {
    deleted(nodeId("release", "First"));
    deleted(nodeId("recording", "Second Two"));
    expect(listTrash(db)).toMatchObject({ fileCount: 6 });

    const emptied = await emptyTrash(db);
    expect(emptied).toMatchObject({ items: 2, fileCount: 6, waiting: 0 });
    expect(existsSync(path.join(root, TRASH_DIR))).toBe(false);
    expect(listTrash(db).items).toEqual([]);
    expect(readdirSync(path.join(root, "Beta/Second"))).toEqual(["01 Second One.flac"]);
  });

  it("removes on its own only what was deleted 30 days ago or more", async () => {
    const old = deleted(nodeId("release", "First")).item;
    const recent = deleted(nodeId("recording", "Second Two")).item;
    db.prepare("UPDATE trash_items SET deleted_at = datetime('now', '-30 days', '-1 minute') WHERE id = ?").run(old.id);
    db.prepare("UPDATE trash_items SET deleted_at = datetime('now', '-29 days') WHERE id = ?").run(recent.id);

    expect(await expireTrash(db)).toMatchObject({ items: 1, fileCount: 5 });
    expect(existsSync(path.join(root, TRASH_DIR, "Alpha"))).toBe(false);
    expect(existsSync(path.join(root, TRASH_DIR, "Beta/Second/02 Second Two.flac"))).toBe(true);
    expect(listTrash(db).items.map((i) => i.title)).toEqual(["Second Two"]);
  });

  it("leaves an item whose library folder isn't there for when it is", async () => {
    const { item } = deleted(nodeId("recording", "Second Two"));
    const moved = path.join(dir, "unplugged");
    cpSync(root, moved, { recursive: true });
    rmSync(root, { recursive: true, force: true });
    expect(await emptyTrash(db)).toMatchObject({ items: 0, waiting: 1, refused: 0 });
    expect(listTrash(db).items.map((i) => i.id)).toEqual([item.id]);
    expect(listTrash(db).items[0]!.refused).toBeNull();
  });
});

describe("a library folder that can't be written", () => {
  it("refuses with the reason before anything moves", () => {
    if (process.getuid?.() === 0) return; // root writes anywhere
    chmodSync(path.join(root, "Alpha"), 0o555);
    const album = nodeId("release", "First");
    const preview = previewDelete(db, album);
    expect("refusal" in preview && preview.refusal?.reason).toBe("read_only");

    const result = deleteToTrash(db, album) as Refusal;
    expect(result.reason).toBe("read_only");
    expect(result.error).toContain(path.join(root, "Alpha"));
    expect(readdirSync(path.join(root, "Alpha/First")).length).toBe(5);
    expect(existsSync(path.join(root, TRASH_DIR))).toBe(false);
    expect(albumTitles()).toEqual(["First", "Second"]);
    expect(listTrash(db).items).toEqual([]);
  });
});

describe("a failure part-way", () => {
  it("puts back every rename made before it, so nothing is left half moved", () => {
    const a = path.join(root, "Beta/Second/01 Second One.flac");
    const b = path.join(root, "Beta/Second/02 Second Two.flac");
    const trash = path.join(root, TRASH_DIR);
    // The second rename's folder can't be made: a file is in its way.
    mkdirSync(trash, { recursive: true });
    writeFileSync(path.join(trash, "blocked"), "");
    expect(() =>
      renameAll([
        { rootPath: root, from: a, to: path.join(trash, "Beta/Second/01 Second One.flac"), isDir: false },
        { rootPath: root, from: b, to: path.join(trash, "blocked/02 Second Two.flac"), isDir: false },
      ]),
    ).toThrow();
    expect(existsSync(a)).toBe(true);
    expect(existsSync(b)).toBe(true);
    expect(existsSync(path.join(trash, "Beta"))).toBe(false);
  });

  it("leaves the library as it was when a delete's rename fails", () => {
    const album = nodeId("release", "Second");
    // The trash already has a file where the album's folder has to go
    // through, so making the folder fails.
    writeFileSync(path.join(root, TRASH_DIR), "not a folder");
    const result = deleteToTrash(db, album) as Refusal;
    expect(result.reason).toBe("move_failed");
    expect(readdirSync(path.join(root, "Beta/Second")).length).toBe(2);
    expect(albumTitles()).toEqual(["First", "Second"]);
    expect(listTrash(db).items).toEqual([]);
  });
});

// The review of #611: a recursive forced remove, and every rename, checks
// where it is on the disk, not only where the plan was made.
describe("a trash row that names something outside the trash", () => {
  // A real item in the trash, its one move then pointed somewhere else, as a
  // row from an old backup or one edited by hand could be.
  function doctored(trashPath: string) {
    const { item } = deleted(nodeId("recording", "Second Two"));
    db.prepare("UPDATE trash_moves SET trash_path = ? WHERE item_id = ?").run(trashPath, item.id);
    return item.id;
  }

  const trash = () => path.join(root, TRASH_DIR);
  const libraryFile = () => path.join(root, "Alpha/First/01 First One.flac");

  it.each([
    ["a file beside the trash", () => path.join(root, "beside.txt")],
    ["the trash folder itself", () => path.join(root, TRASH_DIR)],
    ["the library folder", () => root],
    ["a path that climbs out of the trash with ..", () => path.join(root, TRASH_DIR, "..", "Alpha", "First")],
  ])("is left alone, with its row, by empty trash now and the 30 days: %s", async (_, target) => {
    writeFileSync(path.join(root, "beside.txt"), "not Legato's");
    const id = doctored(target());
    for (const empty of [() => emptyTrash(db), () => expireTrash(db)]) {
      db.prepare("UPDATE trash_items SET deleted_at = datetime('now', '-31 days') WHERE id = ?").run(id);
      // #615: refused, not waiting for a drive that isn't connected.
      expect(await empty()).toMatchObject({ items: 0, waiting: 0, refused: 1 });
    }
    expect(existsSync(path.join(root, "beside.txt"))).toBe(true);
    expect(existsSync(libraryFile())).toBe(true);
    expect(readdirSync(path.join(root, "Alpha/First")).length).toBe(5);
    expect(existsSync(path.join(trash(), "Beta/Second/02 Second Two.flac"))).toBe(true);
    expect(listTrash(db).items.map((i) => i.id)).toEqual([id]);
  });

  it("is left alone when a link inside the trash leads outside it", async () => {
    const outside = path.join(dir, "outside");
    mkdirSync(outside);
    writeFileSync(path.join(outside, "keep.txt"), "not Legato's");
    mkdirSync(trash(), { recursive: true });
    symlinkSync(outside, path.join(trash(), "link"));
    const id = doctored(path.join(trash(), "link", "keep.txt"));
    expect(await emptyTrash(db)).toMatchObject({ items: 0, waiting: 0, refused: 1 });
    expect(existsSync(path.join(outside, "keep.txt"))).toBe(true);
    expect(listTrash(db).items.map((i) => i.id)).toEqual([id]);
    expect(listTrash(db).items[0]!.refused).toEqual({
      reason: "leads_outside",
      error: "A link in the trash leads out of it, so Legato won't remove anything through it.",
      path: path.join(trash(), "link", "keep.txt"),
    });
  });

  it("still lets the rest of the trash empty", async () => {
    const id = doctored(libraryFile());
    deleted(nodeId("release", "First"));
    expect(await emptyTrash(db)).toMatchObject({ items: 1, waiting: 0, refused: 1 });
    expect(existsSync(path.join(trash(), "Alpha"))).toBe(false);
    expect(listTrash(db).items.map((i) => i.id)).toEqual([id]);
  });

  // #615: the toast had said a drive wasn't connected.
  it("is counted apart from an item waiting for a drive that isn't connected", async () => {
    const id = doctored(libraryFile());
    // Another item, on a library folder whose drive isn't there: its paths
    // are right, and nothing is at them.
    const { item } = deleted(nodeId("release", "First"));
    const unplugged = path.join(dir, "unplugged");
    db.prepare("UPDATE trash_moves SET root_path = ?, original_path = ?, trash_path = ? WHERE item_id = ?").run(
      unplugged,
      path.join(unplugged, "Alpha/First"),
      path.join(unplugged, TRASH_DIR, "Alpha/First"),
      item.id,
    );
    expect(await emptyTrash(db)).toMatchObject({ items: 0, waiting: 1, refused: 1 });
    const listed = listTrash(db).items;
    expect(listed.map((i) => [i.id, i.refused?.reason ?? null])).toEqual([
      [item.id, null],
      [id, "outside_trash"],
    ]);
  });

  it("is marked in the list, with the reason", () => {
    const id = doctored(libraryFile());
    const normal = deleted(nodeId("release", "First")).item;
    expect(normal.refused).toBeNull();
    const marked = listTrash(db).items.find((i) => i.id === id)!;
    expect(marked.refused).toEqual({
      reason: "outside_trash",
      error: "Legato's record puts it outside the trash, so Legato won't remove anything there or put it back.",
      path: libraryFile(),
    });
    expect(listTrash(db).items.find((i) => i.id === normal.id)!.refused).toBeNull();
  });

  it.each([
    ["a file in the library", () => libraryFile()],
    ["the library folder", () => root],
    ["a file beside the trash", () => path.join(root, "beside.txt")],
  ])("can be taken out of the list, and nothing on the disk is removed or moved: %s", async (_, target) => {
    writeFileSync(path.join(root, "beside.txt"), "not Legato's");
    const id = doctored(target());
    const before = diskState(dir);
    expect(forgetTrashItem(db, id)).toEqual({ forgotten: id });
    expect(diskState(dir)).toEqual(before);
    expect(existsSync(path.join(trash(), "Beta/Second/02 Second Two.flac"))).toBe(true);
    expect(listTrash(db).items).toEqual([]);
    expect(db.prepare("SELECT COUNT(*) AS n FROM trash_moves").get()).toEqual({ n: 0 });
    // And emptying afterwards has nothing to say about it.
    expect(await emptyTrash(db)).toMatchObject({ items: 0, waiting: 0, refused: 0 });
    expect(diskState(dir)).toEqual(before);
  });

  it("can be taken out of the list when a link inside the trash leads outside it, and the link stays", () => {
    const outside = path.join(dir, "outside");
    mkdirSync(outside);
    writeFileSync(path.join(outside, "keep.txt"), "not Legato's");
    mkdirSync(trash(), { recursive: true });
    symlinkSync(outside, path.join(trash(), "link"));
    const id = doctored(path.join(trash(), "link", "keep.txt"));
    const before = diskState(dir);
    expect(forgetTrashItem(db, id)).toEqual({ forgotten: id });
    expect(diskState(dir)).toEqual(before);
    expect(existsSync(path.join(outside, "keep.txt"))).toBe(true);
  });

  it("won't take out of the list an item that can be emptied or put back, or one that isn't there", () => {
    const { item } = deleted(nodeId("recording", "Second Two"));
    const before = diskState(dir);
    expect(forgetTrashItem(db, item.id)).toMatchObject({ status: 409, reason: "not_refused" });
    expect(forgetTrashItem(db, item.id + 100)).toMatchObject({ status: 404, reason: "not_found" });
    expect(diskState(dir)).toEqual(before);
    expect(listTrash(db).items.map((i) => i.id)).toEqual([item.id]);
  });

  it("is refused on restore, and nothing moves", async () => {
    const id = doctored(libraryFile());
    const result = (await restoreFromTrash(db, id)) as Refusal;
    expect(result.reason).toBe("outside_trash");
    expect(existsSync(libraryFile())).toBe(true);
    expect(existsSync(path.join(root, "Beta/Second/02 Second Two.flac"))).toBe(false);
    expect(listTrash(db).items.map((i) => i.id)).toEqual([id]);
  });

  it("is refused on restore when it would put something back into the trash, or outside the library folder", async () => {
    const { item } = deleted(nodeId("recording", "Second Two"));
    db.prepare("UPDATE trash_moves SET original_path = ? WHERE item_id = ?").run(path.join(trash(), "elsewhere.flac"), item.id);
    expect(((await restoreFromTrash(db, item.id)) as Refusal).reason).toBe("outside_library");
    expect(existsSync(path.join(trash(), "Beta/Second/02 Second Two.flac"))).toBe(true);

    const inTrash = path.join(trash(), "Beta/Second/02 Second Two.flac");
    expect(checkRestoreMoves([{ rootPath: root, from: path.join(dir, "elsewhere.flac"), to: inTrash, isDir: false }])?.reason).toBe(
      "outside_library",
    );
    expect(checkRestoreMoves([{ rootPath: root, from: root, to: inTrash, isDir: true }])?.reason).toBe("outside_library");
  });
});

describe("a file the library has outside its own library folder", () => {
  it("refuses the delete with the reason, and nothing moves", () => {
    const outside = path.join(dir, "outside", "stray.flac");
    mkdirSync(path.dirname(outside), { recursive: true });
    cpSync(path.join(root, "Beta/Second/01 Second One.flac"), outside);
    const track = nodeId("recording", "Second One");
    db.prepare(
      `INSERT INTO files (recording_node_id, library_root_id, file_path, file_mtime, file_size) VALUES (?, ?, ?, datetime('now'), 10)`,
    ).run(track, rootId, outside);

    const preview = previewDelete(db, track);
    expect("refusal" in preview && preview.refusal?.reason).toBe("outside_library");
    const result = deleteToTrash(db, track) as Refusal;
    expect(result.reason).toBe("outside_library");
    expect(result.error).toContain(outside);
    expect(existsSync(outside)).toBe(true);
    expect(existsSync(path.join(root, "Beta/Second/01 Second One.flac"))).toBe(true);
    expect(existsSync(path.join(root, TRASH_DIR))).toBe(false);
    expect(recordingTitles()).toContain("Second One");
  });

  it("refuses the whole album when one of its files is outside, so none of it moves", () => {
    const outside = path.join(dir, "outside", "stray.flac");
    mkdirSync(path.dirname(outside), { recursive: true });
    cpSync(path.join(root, "Alpha/First/01 First One.flac"), outside);
    db.prepare(
      `INSERT INTO files (recording_node_id, library_root_id, file_path, file_mtime, file_size) VALUES (?, ?, ?, datetime('now'), 10)`,
    ).run(nodeId("recording", "First One"), rootId, outside);

    expect((deleteToTrash(db, nodeId("release", "First")) as Refusal).reason).toBe("outside_library");
    expect(readdirSync(path.join(root, "Alpha/First")).length).toBe(5);
    expect(existsSync(outside)).toBe(true);
    expect(albumTitles()).toEqual(["First", "Second"]);
  });
});

describe("what never reads the trash", () => {
  it("is left out of the scan's walk, the watcher, the folder suggestions and add music's survey", async () => {
    deleted(nodeId("release", "First"));
    expect((await walkLibraryRoot(root)).some((p) => p.includes(TRASH_DIR))).toBe(false);
    expect(isJunkName(TRASH_DIR)).toBe(true);
    expect(CHOKIDAR_IGNORED.some((re) => re.test(path.join(root, TRASH_DIR, "Alpha/First/01 First One.flac")))).toBe(true);
    expect([...surveyRoot(root).keys()]).toEqual(["Beta"]);
    expect(albumContents(root, `${TRASH_DIR}/Alpha`)).toEqual([]);
  });
});
