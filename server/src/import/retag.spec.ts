import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { parseFile } from "music-metadata";
import type { TagFields } from "../tagwrite/fields.js";
import { runFfmpeg } from "../test-ffmpeg.js";
import { retagChanges, retagCopy } from "./retag.js";

// Issue #587: a rename in add music's review step, written into the copies'
// tags before they're linked into the library.

function tags(fields: Partial<Required<TagFields>>): Required<TagFields> {
  return {
    title: "",
    artist: "",
    performers: [],
    artists: [],
    albumArtist: "",
    producer: [],
    engineer: [],
    album: "",
    year: 0,
    trackNo: 0,
    discNo: 0,
    genre: [],
    bpm: 0,
    label: "",
    releaseType: "",
    releaseDate: "",
    mbRecordingId: "",
    mbReleaseId: "",
    mbReleaseGroupId: "",
    mbArtistIds: [],
    mbAlbumArtistIds: [],
    ...fields,
    ...(fields.performers ? { artist: fields.performers[0] ?? "" } : {}),
  };
}

describe("retagChanges", () => {
  const rename = { artist: { from: "Old Artist", to: "New Artist" } };

  it("renames the artist on a track by the old name, and the album artist", () => {
    expect(retagChanges(tags({ performers: ["Old Artist"], albumArtist: "Old Artist" }), rename)).toEqual({
      artist: "New Artist",
      albumArtist: "New Artist",
    });
  });

  it("leaves a guest's part of the line alone", () => {
    expect(retagChanges(tags({ performers: ["Old Artist feat. Guest"] }), rename)).toEqual({
      artist: "New Artist feat. Guest",
      albumArtist: "New Artist",
    });
  });

  it("leaves a track by someone else with its own artist, and still names the album artist", () => {
    expect(retagChanges(tags({ performers: ["Someone Else"], albumArtist: "Old Artist" }), rename)).toEqual({
      albumArtist: "New Artist",
    });
  });

  it("gives a track with no artist at all the new one", () => {
    expect(retagChanges(tags({}), { artist: { from: "Unknown Artist", to: "Found Them" } })).toEqual({
      artist: "Found Them",
      albumArtist: "Found Them",
    });
  });

  it("renames the album on every file, keeping a disc's suffix", () => {
    expect(retagChanges(tags({ album: "Old Album" }), { album: "New Album" })).toEqual({ album: "New Album" });
    expect(retagChanges(tags({ album: "Old Album (disc 2)" }), { album: "New Album" })).toEqual({ album: "New Album (disc 2)" });
    expect(retagChanges(tags({}), { album: "New Album" })).toEqual({ album: "New Album" });
  });

  it("writes nothing a file already says", () => {
    expect(
      retagChanges(tags({ performers: ["New Artist"], albumArtist: "New Artist", album: "New Album" }), {
        artist: { from: "Old Artist", to: "New Artist" },
        album: "New Album",
      }),
    ).toEqual({});
  });
});

describe("retagCopy", () => {
  let dir: string;

  beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), "legato-import-retag-"));
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  // A real file made by ffmpeg, then copied to the extensionless temporary
  // name an upload lands under (session.ts).
  function fixture(name: string, artist: string, extra: string[] = []): string {
    const made = path.join(dir, name);
    runFfmpeg([
      "-f",
      "lavfi",
      "-i",
      "sine=frequency=440:duration=0.3",
      ...extra,
      "-metadata",
      `artist=${artist}`,
      "-metadata",
      "album_artist=Old Artist",
      "-metadata",
      "album=Old Album",
      "-metadata",
      "title=A Song",
      made,
    ]);
    const temp = path.join(dir, `.legato-part-${name.replace(/\W/g, "")}`);
    copyFileSync(made, temp);
    return temp;
  }

  const rename = { artist: { from: "Old Artist", to: "New Artist" }, album: "New Album" };

  for (const [name, extra] of [
    ["01.flac", []],
    ["02.mp3", []],
    ["03.m4a", ["-c:a", "aac"]],
    ["04.wav", []],
  ] as const) {
    it(`writes the new names into ${name.split(".")[1]!.toUpperCase()} and reads them back`, async () => {
      const temp = fixture(name, "Old Artist feat. Guest", [...extra]);
      expect(await retagCopy(temp, `New Artist/New Album/${name}`, rename)).toBeNull();
      const { common } = await parseFile(temp);
      expect([common.artist, common.albumArtist, common.album, common.title]).toEqual([
        "New Artist feat. Guest",
        "New Artist",
        "New Album",
        "A Song",
      ]);
    });
  }

  it("leaves an Ogg file as it is, and says why", async () => {
    const temp = fixture("05.ogg", "Old Artist", ["-c:a", "libopus"]);
    const before = readFileSync(temp);
    expect(await retagCopy(temp, "New Artist/New Album/05.ogg", rename)).toBe(
      "Legato can't write tags to Ogg files yet, only FLAC, MP3, M4A and WAV",
    );
    expect(readFileSync(temp).equals(before)).toBe(true);
  });

  it("names Ogg and Opus files by the name people know them by", async () => {
    const temp = path.join(dir, ".legato-part-ogg");
    writeFileSync(temp, "not opened");
    expect(await retagCopy(temp, "A/B/01.ogg", rename)).toBe("Legato can't write tags to Ogg files yet, only FLAC, MP3, M4A and WAV");
    expect(await retagCopy(temp, "A/B/01.opus", rename)).toBe("Legato can't write tags to Opus files yet, only FLAC, MP3, M4A and WAV");
  });

  it("says so, rather than throwing, when a file's tags can't be read", async () => {
    const temp = path.join(dir, ".legato-part-broken");
    writeFileSync(temp, "these bytes aren't a FLAC file");
    expect(await retagCopy(temp, "A/B/01.flac", rename)).toStartWith("Their tags couldn't be written: ");
  });
});
