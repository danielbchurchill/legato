import { describe, expect, it } from "bun:test";
import type { MbReleaseTrack } from "./mbClient.js";
import { pairAlbumWithRelease, titlesAgree, type AlbumFile } from "./releasePairing.js";

// Issue #594: pairing an album's files with the tracks of a release the
// owner set by hand.

function release(discs: [string, number][][]): MbReleaseTrack[] {
  const tracks: MbReleaseTrack[] = [];
  let absolute = 0;
  discs.forEach((disc, d) =>
    disc.forEach(([title, seconds], i) => {
      absolute += 1;
      tracks.push({
        position: i + 1,
        mediumPosition: d + 1,
        absolutePosition: absolute,
        recordingMbid: `rec-${d + 1}-${i + 1}`,
        durationMs: seconds * 1000,
        isrc: null,
        credits: [],
        title,
      });
    }),
  );
  return tracks;
}

let nextFile = 1;
function file(title: string, trackNo: number | null, seconds: number | null, discNo: number | null = null): AlbumFile {
  return { fileId: nextFile++, title, trackNo, discNo, durationMs: seconds == null ? null : seconds * 1000 + 400 };
}

const ABBEY_ROAD = release([
  [
    ["Come Together", 259],
    ["Something", 182],
    ["Maxwell's Silver Hammer", 207],
    ["Oh! Darling", 207],
    ["Octopus's Garden", 171],
  ],
]);

const placedAs = (pairing: ReturnType<typeof pairAlbumWithRelease>) =>
  Object.fromEntries(pairing.placed.map((p) => [p.fileId, p.track.recordingMbid]));

describe("pairAlbumWithRelease", () => {
  it("places every file of a clean album by its numbers", () => {
    const files = [file("Come Together", 1, 259), file("Something", 2, 182), file("Maxwell's Silver Hammer", 3, 207)];
    const tracks = release([[["Come Together", 259], ["Something", 182], ["Maxwell's Silver Hammer", 207]]]);
    const pairing = pairAlbumWithRelease(files, tracks, 1);

    expect(placedAs(pairing)).toEqual({ [files[0]!.fileId]: "rec-1-1", [files[1]!.fileId]: "rec-1-2", [files[2]!.fileId]: "rec-1-3" });
    expect(pairing.placed.every((p) => p.by === "number" && p.titleAgrees)).toBe(true);
    expect(pairing.unplaced).toEqual([]);
    expect(pairing.missing).toEqual([]);
  });

  it("lists the release's tracks no file took when it has more tracks than files", () => {
    const files = [file("Come Together", 1, 259), file("Oh! Darling", 4, 207)];
    const pairing = pairAlbumWithRelease(files, ABBEY_ROAD, 1);

    expect(Object.values(placedAs(pairing))).toEqual(["rec-1-1", "rec-1-4"]);
    expect(pairing.missing.map((t) => t.title)).toEqual(["Something", "Maxwell's Silver Hammer", "Octopus's Garden"]);
  });

  it("places files with no track numbers by title, checked against the length", () => {
    const files = [
      file("come together", null, 259),
      file("Octopus’s Garden (Remastered 2009)", null, 171),
      file("Something", null, 340),
      file("Here Comes the Sun", null, 185),
    ];
    const pairing = pairAlbumWithRelease(files, ABBEY_ROAD, 1);

    expect(placedAs(pairing)).toEqual({ [files[0]!.fileId]: "rec-1-1", [files[1]!.fileId]: "rec-1-5" });
    expect(pairing.placed.every((p) => p.by === "title")).toBe(true);
    expect(pairing.unplaced).toEqual([
      { fileId: files[2]!.fileId, reason: "“Something” on the release is 3:02, and this file is 5:40" },
      { fileId: files[3]!.fileId, reason: "No track on the release is called “Here Comes the Sun”" },
    ]);
  });

  it("pairs a two-disc release by disc and track number, or by a running number", () => {
    const tracks = release([
      [
        ["Back in the U.S.S.R.", 163],
        ["Dear Prudence", 236],
      ],
      [
        ["Birthday", 162],
        ["Yer Blues", 241],
      ],
    ]);
    const byDisc = [file("Dear Prudence", 2, 236, 1), file("Birthday", 1, 162, 2), file("Yer Blues", 2, 241, 2)];
    expect(Object.values(placedAs(pairAlbumWithRelease(byDisc, tracks, 2)))).toEqual(["rec-1-2", "rec-2-1", "rec-2-2"]);

    // Numbered straight through with no disc tags: 3 is the second disc's first.
    const running = [file("Back in the U.S.S.R.", 1, 163), file("Birthday", 3, 162), file("Yer Blues", 4, 241)];
    expect(Object.values(placedAs(pairAlbumWithRelease(running, tracks, 2)))).toEqual(["rec-1-1", "rec-2-1", "rec-2-2"]);

    // Numbers that start again on each disc, with no disc tags, can't say
    // which disc a file is on, so the titles decide.
    const restarting = [file("Back in the U.S.S.R.", 1, 163), file("Birthday", 1, 162)];
    const pairing = pairAlbumWithRelease(restarting, tracks, 2);
    expect(Object.values(placedAs(pairing))).toEqual(["rec-1-1", "rec-2-1"]);
    expect(pairing.placed.map((p) => p.by)).toEqual(["title", "title"]);
  });

  it("doesn't take a file's number on trust when neither the title nor the length agrees", () => {
    const files = [file("Because", 2, 165)];
    const pairing = pairAlbumWithRelease(files, ABBEY_ROAD, 1);

    expect(pairing.placed).toEqual([]);
    expect(pairing.unplaced[0]!.reason).toBe("Track 2 on the release is “Something” (3:02), and this file is “Because” (2:45)");
  });

  it("takes a number whose length agrees though the title is tagged another way", () => {
    const files = [file("Algo", 2, 182)];
    const [placed] = pairAlbumWithRelease(files, ABBEY_ROAD, 1).placed;

    expect(placed).toMatchObject({ by: "number", titleAgrees: false, track: { recordingMbid: "rec-1-2" } });
  });

  it("gives a track two files are numbered as to the one whose title agrees", () => {
    const files = [file("Bonus Demo", 1, 259), file("Come Together", 1, 259)];
    const pairing = pairAlbumWithRelease(files, ABBEY_ROAD, 1);

    expect(placedAs(pairing)).toEqual({ [files[1]!.fileId]: "rec-1-1" });
    expect(pairing.unplaced).toEqual([{ fileId: files[0]!.fileId, reason: "Another file is track 1" }]);
  });
});

describe("titlesAgree", () => {
  it("sets aside case, accents, punctuation, & and qualifiers", () => {
    expect(titlesAgree("Beyonce & Jay-Z", "Beyoncé and Jay Z")).toBe(true);
    expect(titlesAgree("Something - 2019 Mix", "Something")).toBe(true);
    expect(titlesAgree("Something", "Something Else")).toBe(false);
    expect(titlesAgree("Something", null)).toBe(false);
  });
});
