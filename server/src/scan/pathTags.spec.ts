import { describe, expect, it } from "bun:test";
import { nameTags, tagsFromPath, withPathTags, withoutPathTags } from "./pathTags.js";
import type { NormalizedTags } from "./tags.js";

// Issue #682: what a file's path says when its tags say nothing.

const ROOT = "/music";

function untagged(fields: Partial<NormalizedTags> = {}): NormalizedTags {
  return {
    title: null,
    artist: null,
    album: null,
    albumartist: null,
    trackNo: null,
    totalTracks: null,
    discNo: null,
    year: null,
    mbRecordingId: null,
    mbReleaseId: null,
    mbArtistId: null,
    replaygainTrackGain: null,
    replaygainAlbumGain: null,
    durationMs: 1000,
    format: "WAVE",
    bitrate: null,
    sampleRate: 48000,
    channels: 2,
    releaseDate: null,
    pressingDate: null,
    originalDate: null,
    originalYear: null,
    bpm: null,
    label: null,
    releaseType: null,
    genre: null,
    producer: null,
    engineer: null,
    featuredArtists: null,
    artists: null,
    ...fields,
  };
}

describe("nameTags", () => {
  it("takes the leading track number and drops a bounce's trailing master", () => {
    expect(nameTags("09 Play God - MASTER.wav")).toEqual({ title: "Play God", trackNo: 9 });
  });

  it("drops master however it's set off, and leaves a title that only ends in the word", () => {
    for (const name of [
      "Play God - Master.wav",
      "Play God_master.wav",
      "Play God (Master).wav",
      "Play God [MASTER].wav",
      "Play God MASTER.wav",
      "Play God – master.wav",
    ]) {
      expect(nameTags(name).title).toBe("Play God");
    }
    expect(nameTags("The Master.wav").title).toBe("The Master");
    expect(nameTags("Play God (Remaster).wav").title).toBe("Play God (Remaster)");
    expect(nameTags("Ringmaster.wav").title).toBe("Ringmaster");
    expect(nameTags("03 MASTER.wav")).toEqual({ title: "MASTER", trackNo: 3 });
  });

  it("reads the track numbers people name files with", () => {
    expect(nameTags("01 - Intro.flac")).toEqual({ title: "Intro", trackNo: 1 });
    expect(nameTags("1. Intro.flac")).toEqual({ title: "Intro", trackNo: 1 });
    expect(nameTags("7-Intro.mp3")).toEqual({ title: "Intro", trackNo: 7 });
    expect(nameTags("12_Intro.mp3")).toEqual({ title: "Intro", trackNo: 12 });
    expect(nameTags("1-09 Intro.flac")).toEqual({ title: "Intro", trackNo: 9 });
  });

  it("leaves a number that's part of the title", () => {
    expect(nameTags("7 Rings.mp3")).toEqual({ title: "7 Rings", trackNo: null });
    expect(nameTags("2Pac.mp3")).toEqual({ title: "2Pac", trackNo: null });
    expect(nameTags("01.wav")).toEqual({ title: "01", trackNo: null });
  });

  it("spaces a name written with underscores", () => {
    expect(nameTags("04_play_god_MASTER.wav")).toEqual({ title: "play god", trackNo: 4 });
  });
});

describe("tagsFromPath", () => {
  it("reads <artist>/<album>/<NN> <title> under the library's folder", () => {
    expect(tagsFromPath("/music/Some Artist/Bounces/09 Play God - MASTER.wav", ROOT)).toEqual({
      title: "Play God",
      artist: "Some Artist",
      album: "Bounces",
      trackNo: 9,
    });
  });

  it("takes the two folders nearest the file, however deep they are", () => {
    expect(tagsFromPath("/music/Electronic/2024/Some Artist/Bounces/01 One.wav", ROOT)).toMatchObject({
      artist: "Some Artist",
      album: "Bounces",
    });
  });

  it("reads a disc's folder as its album's", () => {
    expect(tagsFromPath("/music/Some Artist/Bounces/CD2/01 One.wav", ROOT)).toMatchObject({ artist: "Some Artist", album: "Bounces" });
    expect(tagsFromPath("/music/Some Artist/Bounces Disc 1/01 One.wav", ROOT)).toMatchObject({ artist: "Some Artist", album: "Bounces" });
  });

  it("gives a file directly in a folder that folder as its artist, and no album", () => {
    expect(tagsFromPath("/music/Some Artist/03 Three.wav", ROOT)).toEqual({
      title: "Three",
      artist: "Some Artist",
      album: null,
      trackNo: 3,
    });
  });

  it("gives a file at the library's top its name alone", () => {
    expect(tagsFromPath("/music/03 Three.wav", ROOT)).toEqual({ title: "Three", artist: null, album: null, trackNo: 3 });
    expect(tagsFromPath("/music/03 Three.wav", "/music/")).toEqual({ title: "Three", artist: null, album: null, trackNo: 3 });
  });

  it("never reads the folders above the library's", () => {
    expect(tagsFromPath("/elsewhere/Artist/Album/01 One.wav", ROOT)).toEqual({ title: "One", artist: null, album: null, trackNo: 1 });
    expect(tagsFromPath("/musical/Artist/Album/01 One.wav", ROOT)).toMatchObject({ artist: null, album: null });
    expect(tagsFromPath("/music/Artist/Album/01 One.wav", null)).toMatchObject({ artist: null, album: null });
  });

  it("reads a Windows path as well", () => {
    expect(tagsFromPath("D:\\Music\\Some Artist\\Bounces\\02 Two.wav", "D:\\Music")).toEqual({
      title: "Two",
      artist: "Some Artist",
      album: "Bounces",
      trackNo: 2,
    });
  });

  it("drops the artist's name when the file's name repeats it", () => {
    expect(tagsFromPath("/music/Some Artist/Bounces/01 - Some Artist - Play God.mp3", ROOT).title).toBe("Play God");
  });
});

describe("withPathTags", () => {
  const file = "/music/Some Artist/Bounces/09 Play God - MASTER.wav";

  it("fills every field a file with no tags is missing, and says which", () => {
    const stored = withPathTags(untagged(), file, ROOT);
    expect(stored).toMatchObject({ title: "Play God", artist: "Some Artist", album: "Bounces", trackNo: 9 });
    expect(stored.fromPath).toEqual(["title", "artist", "album", "trackNo"]);
  });

  it("never replaces a tag, field by field", () => {
    const stored = withPathTags(untagged({ title: "Play God (Final)", artist: "Tagged Artist", trackNo: 4 }), file, ROOT);
    expect(stored).toMatchObject({ title: "Play God (Final)", artist: "Tagged Artist", album: "Bounces", trackNo: 4 });
    expect(stored.fromPath).toEqual(["album"]);
  });

  it("takes an empty tag as missing", () => {
    expect(withPathTags(untagged({ title: "  " }), file, ROOT).title).toBe("Play God");
  });

  it("adds nothing to a file whose tags have it all", () => {
    const tags = untagged({ title: "T", artist: "A", album: "B", trackNo: 1 });
    expect(withPathTags(tags, file, ROOT)).toEqual(tags);
  });

  // #672's original date and year are the file's alone: kept as the scan
  // read them, and never made up from a folder.
  it("keeps the original date and year the scan read, and never sets them", () => {
    const dated = withPathTags(untagged({ originalDate: "1969-09-26", originalYear: 1969 }), file, ROOT);
    expect(dated).toMatchObject({ title: "Play God", originalDate: "1969-09-26", originalYear: 1969 });
    expect(withoutPathTags(dated)).toMatchObject({ originalDate: "1969-09-26", originalYear: 1969 });

    const undated = withPathTags(untagged(), "/music/Some Artist/1969/01 One.wav", ROOT);
    expect(undated).toMatchObject({ album: "1969", originalDate: null, originalYear: null, releaseDate: null });
  });

  it("can be taken back out", () => {
    const tags = untagged({ artist: "Tagged Artist" });
    expect(withoutPathTags(withPathTags(tags, file, ROOT))).toEqual(tags);
  });
});
