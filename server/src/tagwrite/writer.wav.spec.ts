import { createHash } from "node:crypto";
import { copyFileSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { parseFile } from "music-metadata";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "bun:test";
import { computeDiff } from "./diff.js";
import { unwritableReason, type TagFields } from "./fields.js";
import { checkWavCopy } from "./riff.js";
import { applyTagWrite, readWriteMarker, revertTagWrite } from "./writer.js";
import { runFfmpeg, runFfprobe } from "../test-ffmpeg.js";

/* Issue #682: tag write-back for WAV. The fixture is what a DAW bounces: no
 * tags at all, a Broadcast Wave `bext` chunk before `fmt `, an extensible
 * 24-bit `fmt `, and chunks nothing but the DAW reads on either side of the
 * audio, two of them an odd length so their pad bytes are in play. The
 * audio is a tone, not silence, so a moved or damaged byte shows. */

type Chunk = { id: string; data: Buffer };

function chunksOf(buffer: Buffer): Chunk[] {
  const chunks: Chunk[] = [];
  let offset = 12;
  while (offset + 8 <= buffer.length) {
    const size = buffer.readUInt32LE(offset + 4);
    chunks.push({ id: buffer.toString("latin1", offset, offset + 4), data: buffer.subarray(offset + 8, offset + 8 + size) });
    offset += 8 + size + (size & 1);
  }
  return chunks;
}

function chunk(id: string, data: Buffer): Buffer {
  const head = Buffer.alloc(8);
  head.write(id, 0, "latin1");
  head.writeUInt32LE(data.length, 4);
  return Buffer.concat([head, data, Buffer.alloc(data.length & 1)]);
}

function riff(chunks: Buffer[]): Buffer {
  const body = Buffer.concat(chunks);
  const head = Buffer.alloc(12);
  head.write("RIFF", 0, "latin1");
  head.writeUInt32LE(body.length + 4, 4);
  head.write("WAVE", 8, "latin1");
  return Buffer.concat([head, body]);
}

const sha1 = (data: Buffer) => createHash("sha1").update(data).digest("hex");

// Every chunk a tag write must leave alone, by ID, with its bytes hashed.
const TAG_CHUNKS = new Set(["id3 ", "LIST", "JUNK"]);
function untouched(filePath: string): string[] {
  return chunksOf(readFileSync(filePath))
    .filter((c) => !TAG_CHUNKS.has(c.id))
    .map((c) => `${c.id}:${c.data.length}:${sha1(c.data)}`);
}

function chunkIds(filePath: string): string[] {
  return chunksOf(readFileSync(filePath)).map((c) => (c.id === "LIST" ? `LIST/${c.data.toString("latin1", 0, 4)}` : c.id));
}

// The RIFF INFO values in a file, by ID, as raw bytes without their NUL.
function infoValues(filePath: string): Record<string, Buffer> {
  const list = chunksOf(readFileSync(filePath)).find((c) => c.id === "LIST" && c.data.toString("latin1", 0, 4) === "INFO");
  const values: Record<string, Buffer> = {};
  if (!list) return values;
  let offset = 4;
  while (offset + 8 <= list.data.length) {
    const size = list.data.readUInt32LE(offset + 4);
    const value = list.data.subarray(offset + 8, offset + 8 + size);
    values[list.data.toString("latin1", offset, offset + 4)] = value.subarray(0, value.indexOf(0) === -1 ? value.length : value.indexOf(0));
    offset += 8 + size + (size & 1);
  }
  return values;
}

let fixtures: string;
let bounce: string;
let dir: string;
let filePath: string;

beforeAll(() => {
  fixtures = mkdtempSync(path.join(tmpdir(), "legato-tagwrite-wav-fixture-"));
  const plain = path.join(fixtures, "plain.wav");
  runFfmpeg([
    "-f",
    "lavfi",
    "-i",
    "sine=frequency=440:sample_rate=48000",
    "-t",
    "0.5",
    "-ac",
    "2",
    "-c:a",
    "pcm_s24le",
    "-map_metadata",
    "-1",
    "-fflags",
    "+bitexact",
    "-flags:a",
    "+bitexact",
    plain,
  ]);
  const made = chunksOf(readFileSync(plain));
  const bext = Buffer.alloc(602 + 21);
  bext.write("Play God bounce", 0, "latin1");
  bext.write("A DAW", 256, "latin1");
  bext.write("A=PCM,F=48000,W=24\r\n", 602, "latin1");
  bounce = path.join(fixtures, "bounce.wav");
  writeFileSync(
    bounce,
    riff([
      chunk("bext", bext),
      chunk("fmt ", made.find((c) => c.id === "fmt ")!.data),
      chunk("minf", Buffer.from("sixteen bytes...")),
      chunk("elm1", Buffer.from("odd7len")),
      chunk("data", made.find((c) => c.id === "data")!.data),
      chunk("regn", Buffer.from("regions")),
      chunk("umid", Buffer.alloc(24, 7)),
      chunk("DGDA", Buffer.alloc(4000, 3)),
    ]),
  );
});

afterAll(() => {
  rmSync(fixtures, { recursive: true, force: true });
});

beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), "legato-tagwrite-wav-test-"));
  filePath = path.join(dir, "09 Play God - MASTER.wav");
  copyFileSync(bounce, filePath);
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

// Everything an MP3 takes, MusicBrainz IDs included.
const EVERYTHING: TagFields = {
  title: "Play God",
  artist: "Björk",
  albumArtist: "Björk",
  artists: ["Björk", "Someone Else"],
  album: "Bounces",
  year: 2024,
  trackNo: 9,
  discNo: 1,
  genre: ["Electronic"],
  bpm: 120,
  label: "Own Label",
  releaseType: "album",
  releaseDate: "2024-05-01",
  producer: ["A Producer"],
  engineer: ["An Engineer"],
  mbRecordingId: "11111111-1111-1111-1111-111111111111",
  mbReleaseId: "22222222-2222-2222-2222-222222222222",
  mbReleaseGroupId: "33333333-3333-3333-3333-333333333333",
  mbArtistIds: ["44444444-4444-4444-4444-444444444444"],
  mbAlbumArtistIds: ["55555555-5555-5555-5555-555555555555"],
};

describe("unwritableReason (WAV)", () => {
  it("lets a WAV be written", () => {
    expect(unwritableReason(filePath)).toBeNull();
  });
});

describe("applyTagWrite (WAV)", () => {
  it("starts from a bounce with no tags at all", async () => {
    const { common, format } = await parseFile(filePath);
    expect(format.tagTypes).toEqual(["exif"]); // the bext chunk's, and nothing else
    expect(common.title).toBeUndefined();
    expect(chunkIds(filePath)).toEqual(["bext", "fmt ", "minf", "elm1", "data", "regn", "umid", "DGDA"]);
  });

  it("writes an ID3v2.4 id3 chunk with every field an MP3 takes, each read back by music-metadata", async () => {
    await applyTagWrite(filePath, EVERYTHING);

    const { common, format } = await parseFile(filePath);
    expect(format.tagTypes).toContain("ID3v2.4");
    expect(common.title).toBe("Play God");
    expect(common.artist).toBe("Björk");
    expect(common.albumArtist).toBe("Björk");
    expect(common.artists).toEqual(["Björk", "Someone Else"]);
    expect(common.album).toBe("Bounces");
    expect(common.year).toBe(2024);
    expect(common.trackNumber).toBe(9);
    expect(common.discNumber).toBe(1);
    expect(common.genres).toEqual(["Electronic"]);
    expect(common.bpm).toBe(120);
    expect(common.labels).toEqual(["Own Label"]);
    expect(common.releaseType).toEqual(["album"]);
    expect(common.originalDate).toBe("2024-05-01");
    expect(common.producers).toEqual(["A Producer"]);
    expect(common.engineers).toEqual(["An Engineer"]);
    expect(common.mbRecordingId).toBe(EVERYTHING.mbRecordingId);
    expect(common.mbReleaseId).toBe(EVERYTHING.mbReleaseId);
    expect(common.mbReleaseGroupId).toBe(EVERYTHING.mbReleaseGroupId);
    expect(common.mbArtistId).toEqual(EVERYTHING.mbArtistIds);
    expect(common.mbAlbumArtistId).toEqual(EVERYTHING.mbAlbumArtistIds);

    // And the diff that reviewed it is now a no-op: TagLib# reads back what
    // it wrote, through the same fields.ts.
    expect(computeDiff(filePath, EVERYTHING)).toEqual([]);
  });

  it("writes RIFF INFO's title, artist, album, track, date and genre beside it, in UTF-8 as ffmpeg reads it", async () => {
    await applyTagWrite(filePath, EVERYTHING);

    const info = infoValues(filePath);
    expect(Object.keys(info).sort()).toEqual(["IART", "ICRD", "IGNR", "INAM", "IPRD", "ITRK"]);
    expect(info.INAM!.toString("utf8")).toBe("Play God");
    expect(info.IART!.toString("utf8")).toBe("Björk");
    expect(info.IPRD!.toString("utf8")).toBe("Bounces");
    expect(info.ITRK!.toString("utf8")).toBe("9");
    expect(info.ICRD!.toString("utf8")).toBe("2024");
    expect(info.IGNR!.toString("utf8")).toBe("Electronic");

    // ffprobe reads INFO over the id3 chunk; both say the same.
    const tags = JSON.parse(runFfprobe(["-v", "error", "-show_entries", "format_tags", "-of", "json", filePath]).toString()).format.tags;
    expect(tags).toMatchObject({ title: "Play God", artist: "Björk", album: "Bounces", track: "9", genre: "Electronic" });
  });

  it("leaves every other chunk byte for byte, the audio included, in the same order", async () => {
    const before = untouched(filePath);
    expect(before.map((c) => c.split(":")[0])).toEqual(["bext", "fmt ", "minf", "elm1", "data", "regn", "umid", "DGDA"]);

    await applyTagWrite(filePath, EVERYTHING);
    expect(untouched(filePath)).toEqual(before);
    // The tag chunks go in as one block, and nothing else is added: no
    // DivX or MovieID chunk for the video tags TagLib# also knows.
    expect(chunkIds(filePath)).toEqual(["bext", "fmt ", "minf", "elm1", "id3 ", "LIST/INFO", "JUNK", "data", "regn", "umid", "DGDA"]);

    // A second write fits the padding the first left, and still moves
    // nothing else.
    await applyTagWrite(filePath, { title: "Play God (Extended)", genre: [] });
    expect(untouched(filePath)).toEqual(before);
    expect(chunkIds(filePath)).toEqual(["bext", "fmt ", "minf", "elm1", "id3 ", "LIST/INFO", "JUNK", "data", "regn", "umid", "DGDA"]);
    expect(infoValues(filePath).IGNR).toBeUndefined();
  });

  it("decodes the same audio before and after", async () => {
    const pcm = () => runFfmpeg(["-i", filePath, "-f", "s24le", "-"]);
    const before = sha1(pcm());
    await applyTagWrite(filePath, EVERYTHING);
    expect(sha1(pcm())).toBe(before);
  });

  it("stamps a write marker the watcher's guard reads, and leaves no temp file", async () => {
    const { writeId } = await applyTagWrite(filePath, { title: "A" });
    expect(readWriteMarker(filePath)).toBe(writeId);
    await applyTagWrite(filePath, { title: "B" });
    expect(readdirSync(dir)).toEqual(["09 Play God - MASTER.wav"]);
  });
});

describe("revertTagWrite (WAV)", () => {
  it("takes a bounce back to no tags, with its other chunks as they were", async () => {
    const before = untouched(filePath);
    const diff = computeDiff(filePath, EVERYTHING);
    expect(diff.find((d) => d.field === "title")).toEqual({ field: "title", oldValue: "", newValue: "Play God" });
    const first = await applyTagWrite(filePath, EVERYTHING);

    // What routes/tag-writes.ts reverts with: each field's old value.
    const reverted = await revertTagWrite(filePath, Object.fromEntries(diff.map((d) => [d.field, d.oldValue])) as TagFields);
    expect(reverted.writeId).not.toBe(first.writeId);
    expect(readWriteMarker(filePath)).toBe(reverted.writeId);

    const { common } = await parseFile(filePath);
    expect(common.title).toBeUndefined();
    expect(common.artist).toBeUndefined();
    expect(common.album).toBeUndefined();
    expect(common.trackNumber).toBeUndefined();
    expect(common.mbRecordingId).toBeUndefined();
    expect(infoValues(filePath)).toEqual({});
    expect(untouched(filePath)).toEqual(before);
  });

  it("gives back a title another tagger wrote into INFO alone", async () => {
    const tagged = path.join(dir, "tagged.wav");
    runFfmpeg(["-i", bounce, "-metadata", "title=Two", "-metadata", "artist=Low", "-c", "copy", tagged]);
    expect((await parseFile(tagged)).common.title).toBe("Two");

    const diff = computeDiff(tagged, { title: "Three" });
    expect(diff).toEqual([{ field: "title", oldValue: "Two", newValue: "Three" }]);
    await applyTagWrite(tagged, { title: "Three" });
    expect((await parseFile(tagged)).common).toMatchObject({ title: "Three", artist: "Low" });

    await revertTagWrite(tagged, { title: "Two" });
    expect((await parseFile(tagged)).common).toMatchObject({ title: "Two", artist: "Low" });
    expect(infoValues(tagged).INAM!.toString("latin1")).toBe("Two");
  });
});

describe("checkWavCopy", () => {
  it("passes a copy whose only changes are its tags", async () => {
    const copy = path.join(dir, "copy.wav");
    copyFileSync(filePath, copy);
    await applyTagWrite(copy, { title: "Play God" });
    await checkWavCopy(filePath, copy, { title: "Play God" });
  });

  it("fails a copy whose audio changed, so the original is never replaced by it", async () => {
    const copy = path.join(dir, "copy.wav");
    copyFileSync(filePath, copy);
    await applyTagWrite(copy, { title: "Play God" });
    const bytes = readFileSync(copy);
    const data = bytes.indexOf("data", 12, "latin1");
    bytes[data + 100] = bytes[data + 100]! ^ 0xff;
    writeFileSync(copy, bytes);
    await expect(checkWavCopy(filePath, copy, { title: "Play God" })).rejects.toThrow("data chunk isn't the original's");
  });

  it("fails a copy that lost a chunk", async () => {
    const copy = path.join(dir, "copy.wav");
    writeFileSync(
      copy,
      riff(
        chunksOf(readFileSync(filePath))
          .filter((c) => c.id !== "umid")
          .map((c) => chunk(c.id, c.data)),
      ),
    );
    await expect(checkWavCopy(filePath, copy, {})).rejects.toThrow("chunks changed");
  });

  it("fails a copy whose title doesn't read back", async () => {
    const copy = path.join(dir, "copy.wav");
    copyFileSync(filePath, copy);
    await applyTagWrite(copy, { title: "Something else" });
    await expect(checkWavCopy(filePath, copy, { title: "Play God" })).rejects.toThrow("title didn't read back");
  });
});
