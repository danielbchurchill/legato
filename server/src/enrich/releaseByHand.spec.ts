import { copyFileSync, mkdirSync, mkdtempSync, rmSync, utimesSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, mock } from "bun:test";
import Fastify, { type FastifyInstance } from "fastify";
import { parseFile } from "music-metadata";
import type { Database } from "../sqlite.js";
import { openDb } from "../db.js";
import { mocked } from "../testing.js";
import type { TagFields } from "../tagwrite/fields.js";
import { applyTagWrite } from "../tagwrite/writer.js";
import { runFfmpeg } from "../test-ffmpeg.js";
import * as mbClient from "./mbClient.js";
import type { MbReleaseDetail } from "./mbClient.js";

// Issue #594, end to end: real files scanned into a database, an album's
// release pasted into its details and reviewed, applied, written and read
// back, then rescanned and looked up again. MusicBrainz is stubbed.

mock.module("../match/fingerprint.js", () => ({ computeFingerprint: async () => null }));
mock.module("./acoustid.js", () => ({ lookupFingerprint: async () => [] }));
mock.module("./coverArchive.js", () => ({ fetchCaaFrontImage: mock().mockResolvedValue(null) }));
mock.module("./deezer.js", () => ({ fetchArtistImage: mock().mockResolvedValue(null) }));
mock.module("./mbClient.js", () => ({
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

const { scanFile } = await import("../scan/scanner.js");
const { hygieneRoutes } = await import("../routes/hygiene.js");
const { runDueJobs, applyMatch } = await import("./worker.js");
const { forgetReviews } = await import("./manualMatch.js");
const { nodeMetadata } = await import("../nodeMetadata.js");

const RELEASE = "1d4ad9cb-5c11-4c3c-a3c8-8f4b3d4a8e81";
const OTHER_RELEASE = "2e5be0dc-6d22-4d4d-b4d9-9a5c4e5b9f92";
const GROUP = "9162580e-5df4-32de-80cc-f45a8d8a9b1d";
const BEATLES = "b10bbbfc-cf9e-42e0-be17-e2c3e1d2600d";
const BILLY = "a1b2c3d4-0000-4000-8000-000000000001";

let templates: Record<string, string>;
let templateDir: string | undefined;
let db: Database;
let app: FastifyInstance;
let dir: string;
let rootId: number;

beforeAll(() => {
  const made = mkdtempSync(path.join(tmpdir(), "legato-release-by-hand-templates-"));
  templateDir = made;
  const make = (name: string, seconds: number, extra: string[] = []) => {
    const out = path.join(made, name);
    runFfmpeg(["-f", "lavfi", "-i", `sine=frequency=440:duration=${seconds}`, ...extra, out]);
    return out;
  };
  templates = {
    flac1: make("1.flac", 1),
    flac2: make("2.flac", 2),
    flac3: make("3.flac", 3),
    mp3: make("2.mp3", 2),
    m4a: make("3.m4a", 3, ["-c:a", "aac"]),
    wav: make("4.wav", 2),
  };
});

afterAll(() => {
  if (templateDir) rmSync(templateDir, { recursive: true, force: true });
});

beforeEach(async () => {
  db = openDb(":memory:");
  dir = mkdtempSync(path.join(tmpdir(), "legato-release-by-hand-"));
  rootId = (db.prepare("INSERT INTO library_roots (path) VALUES (?) RETURNING id").get(dir) as { id: number }).id;
  app = Fastify();
  await app.register(hygieneRoutes(db), { prefix: "/api/v1" });
  mock.clearAllMocks();
  forgetReviews();
});

afterEach(async () => {
  await app.close();
  rmSync(dir, { recursive: true, force: true });
});

type Track = { fileId: number; recordingId: number; path: string };

async function addTrack(name: string, template: string, tags: TagFields): Promise<Track> {
  const file = path.join(dir, "Abbey Road", `${name}${path.extname(template)}`);
  mkdirSync(path.dirname(file), { recursive: true });
  copyFileSync(template, file);
  await applyTagWrite(file, { album: "Abbey Road", albumArtist: "The Beatles", artist: "The Beatles", ...tags });
  return scanned(file);
}

async function scanned(file: string): Promise<Track> {
  await scanFile(db, rootId, file);
  const row = db.prepare("SELECT id, recording_node_id FROM files WHERE file_path = ?").get(file) as { id: number; recording_node_id: number };
  return { fileId: row.id, recordingId: row.recording_node_id, path: file };
}

// An Opus file in an Ogg, which tag write-back leaves out. ffmpeg writes
// its title, album and artist, which is what music-metadata reads; it has no
// track number, so it's placed by its title.
async function addOgg(title: string, seconds: number): Promise<Track> {
  const file = path.join(dir, "Abbey Road", `${title}.ogg`);
  mkdirSync(path.dirname(file), { recursive: true });
  runFfmpeg([
    "-f",
    "lavfi",
    "-i",
    `sine=frequency=440:duration=${seconds}`,
    ...["-metadata", `title=${title}`, "-metadata", "album=Abbey Road", "-metadata", "artist=The Beatles"],
    ...["-c:a", "libopus"],
    file,
  ]);
  return scanned(file);
}

function albumId(): number {
  return (db.prepare("SELECT id FROM nodes WHERE type = 'release' AND title = 'Abbey Road'").get() as { id: number }).id;
}

function recordingOf(track: Track): { id: number; mbid: string | null } {
  return db
    .prepare("SELECT n.id, n.mbid FROM files f JOIN nodes n ON n.id = f.recording_node_id WHERE f.id = ?")
    .get(track.fileId) as { id: number; mbid: string | null };
}

// A release as fetchReleaseDetail gives it: discs of [title, seconds].
function release(mbid: string, discs: [string, number][][], title = "Abbey Road"): MbReleaseDetail {
  let absolute = 0;
  return {
    mbid,
    title,
    artistCredit: "The Beatles",
    artistIds: [BEATLES],
    date: "1969-09-26",
    mediumCount: discs.length,
    status: "Official",
    country: "GB",
    barcode: null,
    asin: null,
    disambiguation: null,
    language: null,
    script: null,
    format: "CD",
    releaseGroupMbid: GROUP,
    firstReleaseDate: "1969-09-26",
    labelName: "Apple",
    catalogNumber: null,
    tracks: discs.flatMap((disc, d) =>
      disc.map(([trackTitle, seconds], i) => ({
        position: i + 1,
        mediumPosition: d + 1,
        absolutePosition: ++absolute,
        recordingMbid: `${mbid.slice(0, 8)}-0000-4000-8000-${String(d + 1).padStart(4, "0")}${String(i + 1).padStart(8, "0")}`,
        durationMs: seconds * 1000,
        isrc: `GBAYE00${d}${i}`,
        credits: [{ type: "producer", artistName: "George Martin", attributes: [] }],
        artistCredit: [{ name: "The Beatles", artist: "The Beatles", joinphrase: "" }],
        title: trackTitle,
        artistIds: trackTitle === "Something" ? [BEATLES, BILLY] : [BEATLES],
      })),
    ),
  };
}

const THREE: [string, number][] = [
  ["Come Together", 1],
  ["Something", 2],
  ["Maxwell's Silver Hammer", 3],
];

async function addAlbum(): Promise<Track[]> {
  return [
    await addTrack("01", templates.flac1!, { title: "Come Together", trackNo: 1 }),
    await addTrack("02", templates.flac2!, { title: "Something", trackNo: 2 }),
    await addTrack("03", templates.flac3!, { title: "Maxwell's Silver Hammer", trackNo: 3 }),
  ];
}

async function review(reference: string, album = albumId()) {
  return app.inject({ method: "POST", url: `/api/v1/hygiene/release-match/${album}`, payload: { reference } });
}

async function apply(token: string, album = albumId()) {
  return app.inject({ method: "POST", url: `/api/v1/hygiene/release-match/${album}/apply`, payload: { token } });
}

async function reviewAndApply(detail: MbReleaseDetail) {
  mocked(mbClient.fetchReleaseDetail).mockResolvedValueOnce(detail);
  const reviewed = await review(`https://musicbrainz.org/release/${detail.mbid}`);
  expect(reviewed.statusCode).toBe(200);
  const applied = await apply(reviewed.json().token);
  expect(applied.statusCode).toBe(200);
  return { review: reviewed.json(), applied: applied.json() };
}

describe("reviewing a release set by hand", () => {
  it("pairs a clean album, asks MusicBrainz once and writes nothing", async () => {
    const tracks = await addAlbum();
    mocked(mbClient.fetchReleaseDetail).mockResolvedValueOnce(release(RELEASE, [THREE]));

    const res = await review(`https://musicbrainz.org/release/${RELEASE}`);

    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.release).toMatchObject({ mbid: RELEASE, title: "Abbey Road", artist: "The Beatles", discs: 1, tracks: 3 });
    expect(body.placed.map((p: { fileId: number; position: number }) => [p.fileId, p.position])).toEqual(tracks.map((t, i) => [t.fileId, i + 1]));
    expect(body.unplaced).toEqual([]);
    expect(body.missing).toEqual([]);
    expect(body.writes).toEqual({ fileCount: 3, formats: ["FLAC"], skipped: [] });
    expect(body.replaces).toBeNull();
    expect(mbClient.fetchReleaseDetail).toHaveBeenCalledTimes(1);
    expect(mbClient.fetchReleaseDetail).toHaveBeenCalledWith(RELEASE);
    expect(db.prepare("SELECT COUNT(*) AS n FROM tag_writes").get()).toEqual({ n: 0 });
    expect(db.prepare("SELECT COUNT(*) AS n FROM matches_by_hand").get()).toEqual({ n: 0 });
    expect(tracks.map((t) => recordingOf(t).mbid)).toEqual([null, null, null]);
  });

  it("takes a bare release ID", async () => {
    await addAlbum();
    mocked(mbClient.fetchReleaseDetail).mockResolvedValueOnce(release(RELEASE, [THREE]));
    expect((await review(` ${RELEASE.toUpperCase()} `)).statusCode).toBe(200);
    expect(mbClient.fetchReleaseDetail).toHaveBeenCalledWith(RELEASE);
  });

  it("lists the release's tracks no file took when the release has more tracks than files", async () => {
    await addAlbum();
    mocked(mbClient.fetchReleaseDetail).mockResolvedValueOnce(
      release(RELEASE, [[...THREE, ["Oh! Darling", 4], ["Octopus's Garden", 5]]]),
    );
    const body = (await review(RELEASE)).json();
    expect(body.placed).toHaveLength(3);
    expect(body.missing.map((m: { position: number; title: string }) => [m.position, m.title])).toEqual([
      [4, "Oh! Darling"],
      [5, "Octopus's Garden"],
    ]);
  });

  it("places files with no track numbers by their titles", async () => {
    await addTrack("a", templates.flac2!, { title: "Something" });
    await addTrack("b", templates.flac1!, { title: "Come Together" });
    await addTrack("c", templates.flac3!, { title: "Here Comes the Sun" });
    mocked(mbClient.fetchReleaseDetail).mockResolvedValueOnce(release(RELEASE, [THREE]));

    const body = (await review(RELEASE)).json();

    // In the release's order, not the files'.
    expect(body.placed.map((p: { title: string; position: number; by: string }) => [p.title, p.position, p.by])).toEqual([
      ["Come Together", 1, "title"],
      ["Something", 2, "title"],
    ]);
    expect(body.unplaced).toEqual([
      expect.objectContaining({ title: "Here Comes the Sun", reason: "No track on the release is called “Here Comes the Sun”" }),
    ]);
    expect(body.missing.map((m: { title: string }) => m.title)).toEqual(["Maxwell's Silver Hammer"]);
  });

  it("pairs a two-disc release by disc and track number", async () => {
    await addTrack("1-01", templates.flac1!, { title: "Back in the U.S.S.R.", discNo: 1, trackNo: 1 });
    await addTrack("2-01", templates.flac2!, { title: "Birthday", discNo: 2, trackNo: 1 });
    await addTrack("2-02", templates.flac3!, { title: "Yer Blues", discNo: 2, trackNo: 2 });
    mocked(mbClient.fetchReleaseDetail).mockResolvedValueOnce(
      release(RELEASE, [
        [
          ["Back in the U.S.S.R.", 1],
          ["Dear Prudence", 4],
        ],
        [
          ["Birthday", 2],
          ["Yer Blues", 3],
        ],
      ]),
    );

    const body = (await review(RELEASE)).json();

    expect(body.release.discs).toBe(2);
    expect(body.placed.map((p: { title: string; disc: number; position: number }) => [p.title, p.disc, p.position])).toEqual([
      ["Back in the U.S.S.R.", 1, 1],
      ["Birthday", 2, 1],
      ["Yer Blues", 2, 2],
    ]);
    expect(body.missing).toEqual([{ disc: 1, position: 2, title: "Dear Prudence", durationMs: 4000 }]);
  });

  it("refuses a link that isn't a release in words that say what to paste, without asking MusicBrainz", async () => {
    await addAlbum();
    const group = await review(`https://musicbrainz.org/release-group/${GROUP}`);
    expect(group.statusCode).toBe(422);
    expect(group.json().error).toContain("Open the edition you have and paste its release link");
    const recording = await review(`https://musicbrainz.org/recording/${GROUP}`);
    expect(recording.statusCode).toBe(422);
    expect(recording.json().error).toContain("paste its link");
    const nonsense = await review("Abbey Road");
    expect(nonsense.statusCode).toBe(400);
    expect(nonsense.json().error).toContain("musicbrainz.org/release/");
    expect(mbClient.fetchReleaseDetail).not.toHaveBeenCalled();
  });

  it("says so when MusicBrainz has no such release, or can't be reached", async () => {
    await addAlbum();
    mocked(mbClient.fetchReleaseDetail).mockResolvedValueOnce(null);
    const missing = await review(RELEASE);
    expect(missing.statusCode).toBe(404);
    expect(missing.json().error).toContain("MusicBrainz has no release with that ID");

    mocked(mbClient.fetchReleaseDetail).mockRejectedValueOnce(new Error("503"));
    expect((await review(RELEASE)).statusCode).toBe(502);
  });
});

describe("applying a release set by hand", () => {
  it("matches each track by hand, gives the album its release, and writes the IDs, read back", async () => {
    const tracks = await addAlbum();
    const detail = release(RELEASE, [THREE]);

    const { applied } = await reviewAndApply(detail);

    expect(applied).toEqual({ placed: 3, written: 3, failed: [], notReadBack: [] });
    // One request for the click; applying asked for nothing more.
    expect(mbClient.fetchReleaseDetail).toHaveBeenCalledTimes(1);
    expect(tracks.map((t) => recordingOf(t).mbid)).toEqual(detail.tracks.map((t) => t.recordingMbid));
    expect(
      (db.prepare("SELECT match_source, match_confidence FROM files ORDER BY id").all() as { match_source: string }[]).map((f) => f.match_source),
    ).toEqual(["mbid", "mbid", "mbid"]);
    expect(db.prepare("SELECT file_id, recording_mbid, release_mbid, release_group_mbid, release_title FROM matches_by_hand ORDER BY file_id").all()).toEqual(
      tracks.map((t, i) => ({
        file_id: t.fileId,
        recording_mbid: detail.tracks[i]!.recordingMbid,
        release_mbid: RELEASE,
        release_group_mbid: GROUP,
        release_title: "Abbey Road",
      })),
    );
    // Titles stay as tagged.
    expect(tracks.map((t) => (db.prepare("SELECT title FROM nodes WHERE id = ?").get(recordingOf(t).id) as { title: string }).title)).toEqual([
      "Come Together",
      "Something",
      "Maxwell's Silver Hammer",
    ]);

    // Each file says it, read back through music-metadata.
    const something = (await parseFile(tracks[1]!.path)).common;
    expect(something).toMatchObject({
      mbRecordingId: detail.tracks[1]!.recordingMbid,
      mbReleaseId: RELEASE,
      mbReleaseGroupId: GROUP,
      mbArtistId: [BEATLES, BILLY],
      mbAlbumArtistId: [BEATLES],
      title: "Something",
      artist: "The Beatles",
    });

    // Listed under Library health → Tag writes, written and revertable.
    const writes = db.prepare("SELECT file_id, status, diff_json FROM tag_writes ORDER BY file_id").all() as {
      file_id: number;
      status: string;
      diff_json: string;
    }[];
    expect(writes.map((w) => [w.file_id, w.status])).toEqual(tracks.map((t) => [t.fileId, "written"]));
    expect(JSON.parse(writes[0]!.diff_json).map((d: { field: string }) => d.field).sort()).toEqual(
      ["mbAlbumArtistIds", "mbArtistIds", "mbRecordingId", "mbReleaseGroupId", "mbReleaseId"].sort(),
    );

    // The album shows its release on the metadata tab as the owner's.
    expect(nodeMetadata(db, albumId())?.mbid).toEqual({ value: RELEASE, source: "hand" });
    expect(nodeMetadata(db, recordingOf(tracks[0]!).id)?.mbid).toEqual({ value: detail.tracks[0]!.recordingMbid, source: "hand" });
    expect(nodeMetadata(db, albumId())?.releaseDate).toEqual({ value: "1969-09-26", source: "musicbrainz" });

    // Credits from the same response, and the cover left to the queue.
    const producers = db
      .prepare(
        `SELECT DISTINCT n.title FROM edges e JOIN nodes n ON n.id = e.to_node WHERE e.type = 'produced_by' AND e.source = 'musicbrainz'`,
      )
      .all();
    expect(producers).toEqual([{ title: "George Martin" }]);
    expect(db.prepare("SELECT status FROM enrich_jobs WHERE node_id = ? AND job_type = 'cover_art_lookup'").get(albumId())).toEqual({
      status: "queued",
    });
  });

  it("writes and reads back the IDs on MP3, M4A and WAV as well as FLAC", async () => {
    const tracks = [
      await addTrack("01", templates.flac1!, { title: "Come Together", trackNo: 1 }),
      await addTrack("02", templates.mp3!, { title: "Something", trackNo: 2 }),
      await addTrack("03", templates.m4a!, { title: "Maxwell's Silver Hammer", trackNo: 3 }),
      await addTrack("04", templates.wav!, { title: "Oh! Darling", trackNo: 4 }),
    ];
    const detail = release(RELEASE, [[...THREE, ["Oh! Darling", 2]]]);
    mocked(mbClient.fetchReleaseDetail).mockResolvedValueOnce(detail);
    const reviewed = (await review(RELEASE)).json();
    expect(reviewed.writes.formats.sort()).toEqual(["FLAC", "M4A", "MP3", "WAV"]);
    expect(reviewed.writes.skipped).toEqual([]);

    const applied = (await apply(reviewed.token)).json();

    expect(applied).toEqual({ placed: 4, written: 4, failed: [], notReadBack: [] });
    for (const [i, track] of tracks.entries()) {
      const { common } = await parseFile(track.path);
      expect([common.mbRecordingId, common.mbReleaseId, common.mbReleaseGroupId, common.mbAlbumArtistId]).toEqual([
        detail.tracks[i]!.recordingMbid,
        RELEASE,
        GROUP,
        [BEATLES],
      ]);
    }
  });

  it("keeps the match of a file in a format it can't write in the database alone, and the review names it", async () => {
    await addTrack("01", templates.flac1!, { title: "Come Together", trackNo: 1 });
    const ogg = await addOgg("Something", 2);
    const detail = release(RELEASE, [THREE]);
    mocked(mbClient.fetchReleaseDetail).mockResolvedValueOnce(detail);

    const reviewed = (await review(RELEASE)).json();

    expect(reviewed.writes.fileCount).toBe(1);
    expect(reviewed.writes.skipped).toEqual([
      {
        fileId: ogg.fileId,
        path: ogg.path,
        reason: "Legato can't write tags to Ogg files yet, only FLAC, MP3, M4A and WAV, so its match is kept in Legato alone",
      },
    ]);
    const applied = (await apply(reviewed.token)).json();
    expect(applied).toMatchObject({ placed: 2, written: 1 });
    expect(recordingOf(ogg).mbid).toBe(detail.tracks[1]!.recordingMbid);
    expect(db.prepare("SELECT recording_mbid FROM matches_by_hand WHERE file_id = ?").get(ogg.fileId)).toEqual({
      recording_mbid: detail.tracks[1]!.recordingMbid,
    });
    expect(db.prepare("SELECT COUNT(*) AS n FROM tag_writes WHERE file_id = ?").get(ogg.fileId)).toEqual({ n: 0 });
  });

  it("survives a rescan, and no automatic match replaces it", async () => {
    const tracks = await addAlbum();
    const ogg = await addOgg("Oh! Darling", 2);
    const detail = release(RELEASE, [[...THREE, ["Oh! Darling", 2]]]);
    await reviewAndApply(detail);
    const chosen = [...tracks, ogg].map((t) => recordingOf(t).mbid);
    expect(chosen).toEqual(detail.tracks.map((t) => t.recordingMbid));

    // Another tagger writes a different recording ID into one file, and the
    // Ogg is touched: both are read again.
    await applyTagWrite(tracks[0]!.path, { mbRecordingId: "5b11f4ce-a62d-471e-81fc-a69a8278c7da" });
    const later = new Date(Date.now() + 60_000);
    utimesSync(ogg.path, later, later);
    expect(await scanFile(db, rootId, tracks[0]!.path)).toBe("updated");
    expect(await scanFile(db, rootId, ogg.path)).toBe("updated");
    expect([...tracks, ogg].map((t) => recordingOf(t).mbid)).toEqual(chosen);

    // An automatic match, from a lookup queued before the decision or a
    // candidate MusicBrainz offers now, changes nothing.
    applyMatch(db, recordingOf(tracks[1]!).id, "6c22a5d0-0000-4000-8000-000000000000", 0.95);
    db.prepare("INSERT INTO enrich_jobs (node_id, job_type, status) VALUES (?, 'recording_lookup', 'queued')").run(recordingOf(ogg).id);
    mocked(mbClient.searchRecording).mockResolvedValue([
      { mbid: "7d33b6e1-0000-4000-8000-000000000000", score: 100, title: "Oh! Darling", artist: "The Beatles", durationMs: 2000, releases: [] },
    ]);
    await runDueJobs(db);
    expect([...tracks, ogg].map((t) => recordingOf(t).mbid)).toEqual(chosen);
    expect(mbClient.searchRecording).not.toHaveBeenCalled();
  });

  it("replaces a release set before, after the same review", async () => {
    const tracks = await addAlbum();
    await reviewAndApply(release(RELEASE, [THREE]));

    const other = release(OTHER_RELEASE, [THREE], "Abbey Road (Super Deluxe)");
    mocked(mbClient.fetchReleaseDetail).mockResolvedValueOnce(other);
    const reviewed = (await review(OTHER_RELEASE)).json();
    expect(reviewed.replaces).toEqual({ mbid: RELEASE, title: "Abbey Road", byHand: true });
    expect(reviewed.writes.fileCount).toBe(3);
    // Nothing changes until it's applied.
    expect(nodeMetadata(db, albumId())?.mbid).toEqual({ value: RELEASE, source: "hand" });

    expect((await apply(reviewed.token)).json()).toEqual({ placed: 3, written: 3, failed: [], notReadBack: [] });

    expect(tracks.map((t) => recordingOf(t).mbid)).toEqual(other.tracks.map((t) => t.recordingMbid));
    expect(nodeMetadata(db, albumId())?.mbid).toEqual({ value: OTHER_RELEASE, source: "hand" });
    expect(
      db.prepare("SELECT value FROM field_provenance WHERE node_id = ? AND field = 'release_mbid' AND is_active = 1").all(albumId()),
    ).toEqual([{ value: OTHER_RELEASE }]);
    expect((await parseFile(tracks[0]!.path)).common.mbReleaseId).toBe(OTHER_RELEASE);
    // Album titles stay as tagged: the album is still "Abbey Road".
    expect(db.prepare("SELECT COUNT(*) AS n FROM nodes WHERE type = 'release' AND title = 'Abbey Road'").get()).toEqual({ n: 1 });
  });

  it("with lookups off, asks MusicBrainz for the release alone and queues no cover lookup", async () => {
    await addAlbum();
    db.prepare("INSERT INTO settings (key, value) VALUES ('enrichmentEnabled', 'false')").run();

    const { applied } = await reviewAndApply(release(RELEASE, [THREE]));

    expect(applied).toMatchObject({ placed: 3, written: 3 });
    expect(mbClient.fetchReleaseDetail).toHaveBeenCalledTimes(1);
    expect(db.prepare("SELECT COUNT(*) AS n FROM enrich_jobs WHERE job_type != 'recording_lookup' AND status = 'queued'").get()).toEqual({
      n: 0,
    });
  });

  it("refuses a review that has expired or belongs to another album", async () => {
    await addAlbum();
    expect((await apply("not-a-token")).statusCode).toBe(410);
    mocked(mbClient.fetchReleaseDetail).mockResolvedValueOnce(release(RELEASE, [THREE]));
    const reviewed = (await review(RELEASE)).json();
    const otherAlbum = (db.prepare("INSERT INTO nodes (type, title) VALUES ('release', 'Let It Be') RETURNING id").get() as { id: number }).id;
    expect((await apply(reviewed.token, otherAlbum)).statusCode).toBe(409);
  });
});

describe("a recording matched by hand from Library health (#272)", () => {
  it("is kept as the owner's, so a rescan doesn't put the tag's ID back", async () => {
    const [track] = await addAlbum();
    const mbid = "8e44c7f2-0000-4000-8000-000000000000";
    mocked(mbClient.lookupRecording).mockResolvedValueOnce({ mbid } as Awaited<ReturnType<typeof mbClient.lookupRecording>>);
    const res = await app.inject({
      method: "POST",
      url: `/api/v1/hygiene/manual-match/${track!.recordingId}`,
      payload: { reference: `https://musicbrainz.org/recording/${mbid}` },
    });
    expect(res.statusCode).toBe(200);

    await applyTagWrite(track!.path, { mbRecordingId: "5b11f4ce-a62d-471e-81fc-a69a8278c7da" });
    await scanFile(db, rootId, track!.path);

    expect(recordingOf(track!).mbid).toBe(mbid);
  });
});
