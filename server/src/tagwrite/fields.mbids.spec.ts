import { copyFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { parseFile } from "music-metadata";
import { File as TagLibFile, Id3v2FrameClassType, TagTypes, type Id3v2Tag } from "node-taglib-sharp";
import { computeDiff } from "./diff.js";
import { applyTagWrite, revertTagWrite } from "./writer.js";
import { runFfmpeg } from "../test-ffmpeg.js";

// Issue #594: the MusicBrainz IDs a match made by hand writes, written
// through TagLib# and read back through music-metadata, the scanner's own
// reader, so the next scan finds the IDs that were written. One real
// ffmpeg-made file per container, copied for each test.
let dir: string;
const templates: Record<string, string> = {};

const IDS = {
  mbRecordingId: "b1a9c0e9-d987-4042-ae91-78d6a3267d69",
  mbReleaseId: "1d4ad9cb-5c11-4c3c-a3c8-8f4b3d4a8e81",
  mbReleaseGroupId: "9162580e-5df4-32de-80cc-f45a8d8a9b1d",
  mbArtistIds: ["b10bbbfc-cf9e-42e0-be17-e2c3e1d2600d", "ba550d0e-adac-4864-b88b-407cab5e76af"],
  mbAlbumArtistIds: ["b10bbbfc-cf9e-42e0-be17-e2c3e1d2600d"],
};

function ffmpeg(out: string, extra: string[]): void {
  runFfmpeg(["-f", "lavfi", "-i", "sine=frequency=440:duration=0.2", "-metadata", "title=Come Together", ...extra, out]);
}

beforeAll(() => {
  dir = mkdtempSync(path.join(tmpdir(), "legato-tagwrite-mbids-"));
  templates.flac = path.join(dir, "template.flac");
  templates.mp3 = path.join(dir, "template.mp3");
  templates.mp3v23 = path.join(dir, "template-v23.mp3");
  templates.m4a = path.join(dir, "template.m4a");
  ffmpeg(templates.flac, []);
  ffmpeg(templates.mp3, []);
  ffmpeg(templates.mp3v23, ["-id3v2_version", "3"]);
  ffmpeg(templates.m4a, ["-c:a", "aac"]);
});

afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
});

let copies = 0;
function copyOf(kind: string): string {
  const template = templates[kind]!;
  const target = path.join(dir, `copy-${copies++}${path.extname(template)}`);
  copyFileSync(template, target);
  return target;
}

async function readBack(file: string) {
  const { common } = await parseFile(file, { skipCovers: true, duration: false });
  return {
    mbRecordingId: common.mbRecordingId,
    mbReleaseId: common.mbReleaseId,
    mbReleaseGroupId: common.mbReleaseGroupId,
    mbArtistIds: common.mbArtistId,
    mbAlbumArtistIds: common.mbAlbumArtistId,
  };
}

for (const kind of ["flac", "mp3", "mp3v23", "m4a"]) {
  describe(`MusicBrainz IDs (${kind})`, () => {
    it("writes all five where music-metadata reads them", async () => {
      const file = copyOf(kind);
      await applyTagWrite(file, IDS);
      expect(await readBack(file)).toEqual(IDS);
      // Read through TagLib# again, they're what was written: a second
      // review of the same match finds nothing to write.
      expect(computeDiff(file, IDS)).toEqual([]);
    });

    it("replaces IDs the file already has rather than adding beside them", async () => {
      const file = copyOf(kind);
      await applyTagWrite(file, IDS);
      const replaced = { ...IDS, mbRecordingId: "5b11f4ce-a62d-471e-81fc-a69a8278c7da", mbArtistIds: [IDS.mbArtistIds[0]!] };
      await applyTagWrite(file, replaced);
      expect(await readBack(file)).toEqual(replaced);
      if (kind.startsWith("mp3")) {
        const tagFile = TagLibFile.createFromPath(file);
        try {
          const id3 = tagFile.getTag(TagTypes.Id3v2, false) as Id3v2Tag;
          expect(id3.getFramesByClassType(Id3v2FrameClassType.UniqueFileIdentifierFrame)).toHaveLength(1);
        } finally {
          tagFile.dispose();
        }
      }
    });

    it("takes them out again when a write to a file that had none is reverted", async () => {
      const file = copyOf(kind);
      const diff = computeDiff(file, IDS);
      expect(diff.map((d) => String(d.field)).sort()).toEqual(Object.keys(IDS).sort());
      await applyTagWrite(file, IDS);
      await revertTagWrite(file, Object.fromEntries(diff.map((d) => [d.field, d.oldValue])));
      const back = await readBack(file);
      expect(back.mbRecordingId).toBeUndefined();
      expect(back.mbReleaseId).toBeUndefined();
      expect(back.mbReleaseGroupId).toBeUndefined();
      expect(back.mbArtistIds ?? []).toEqual([]);
      expect(back.mbAlbumArtistIds ?? []).toEqual([]);
      expect((await parseFile(file)).common.title).toBe("Come Together");
    });
  });
}
