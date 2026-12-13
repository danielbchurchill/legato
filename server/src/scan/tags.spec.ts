import { describe, expect, it } from "bun:test";
import type { ICommonTagsResult, IFormat } from "music-metadata";
import { normalizeTags } from "./tags.js";

function common(overrides: Partial<ICommonTagsResult> = {}): ICommonTagsResult {
  return { ...overrides } as ICommonTagsResult;
}

function format(overrides: Partial<IFormat> = {}): IFormat {
  return { trackInfo: [], tagTypes: [], ...overrides } as IFormat;
}

describe("normalizeTags", () => {
  it("maps a fully-tagged file", () => {
    const result = normalizeTags(
      common({
        title: "Come Together",
        artist: "The Beatles",
        album: "Abbey Road",
        albumArtist: "The Beatles",
        trackNumber: 1,
        trackTotal: 17,
        discNumber: 1,
        discTotal: 1,
        year: 1969,
        mbRecordingId: "rec-123",
        mbReleaseId: "rel-456",
        mbArtistId: ["artist-789"],
        replayGainTrackGain: { dB: -6.5, ratio: 0.5 },
        replayGainAlbumGain: { dB: -5.2, ratio: 0.6 },
        releaseDate: "1969-09-26",
        bpm: 82,
        labels: ["Apple Records"],
        releaseType: ["album"],
        genres: ["Rock", "Psychedelic Rock"],
        producers: ["George Martin"],
        engineers: ["Geoff Emerick"],
        artists: ["The Beatles", "Billy Preston"],
      }),
      format({ duration: 259.5, container: "FLAC", bitrate: 1000000, sampleRate: 44100, numberOfChannels: 2 }),
    );

    expect(result).toEqual({
      title: "Come Together",
      artist: "The Beatles",
      album: "Abbey Road",
      albumartist: "The Beatles",
      trackNo: 1,
      totalTracks: 17,
      discNo: 1,
      year: 1969,
      mbRecordingId: "rec-123",
      mbReleaseId: "rel-456",
      mbArtistId: "artist-789",
      replaygainTrackGain: -6.5,
      replaygainAlbumGain: -5.2,
      durationMs: 259500,
      format: "FLAC",
      bitrate: 1000000,
      sampleRate: 44100,
      channels: 2,
      releaseDate: "1969-09-26",
      pressingDate: null,
      originalDate: null,
      originalYear: null,
      bpm: 82,
      label: "Apple Records",
      releaseType: "album",
      genre: ["Rock", "Psychedelic Rock"],
      producer: ["George Martin"],
      engineer: ["Geoff Emerick"],
      featuredArtists: ["Billy Preston"],
      artists: ["The Beatles", "Billy Preston"],
    });
  });

  it("falls back to null for every field on an untagged file", () => {
    const result = normalizeTags(common(), format());

    expect(result.title).toBeNull();
    expect(result.artist).toBeNull();
    expect(result.mbRecordingId).toBeNull();
    expect(result.replaygainTrackGain).toBeNull();
    expect(result.durationMs).toBeNull();
    expect(result.releaseDate).toBeNull();
    expect(result.pressingDate).toBeNull();
    expect(result.originalDate).toBeNull();
    expect(result.originalYear).toBeNull();
    expect(result.totalTracks).toBeNull();
    expect(result.bpm).toBeNull();
    expect(result.label).toBeNull();
    expect(result.releaseType).toBeNull();
    expect(result.genre).toBeNull();
    expect(result.producer).toBeNull();
    expect(result.engineer).toBeNull();
    expect(result.featuredArtists).toBeNull();
  });

  it("derives featuredArtists as every credited artist except the primary", () => {
    const withFeature = normalizeTags(
      common({ artist: "The Beatles", artists: ["The Beatles", "Billy Preston"] }),
      format(),
    );
    expect(withFeature.featuredArtists).toEqual(["Billy Preston"]);

    const soloOnly = normalizeTags(common({ artist: "The Beatles", artists: ["The Beatles"] }), format());
    expect(soloOnly.featuredArtists).toBeNull();

    const noArtistsField = normalizeTags(common({ artist: "The Beatles" }), format());
    expect(noArtistsField.featuredArtists).toBeNull();
  });

  // Issue #273: featuredArtists drops every name the credit mentions, so the
  // ARTISTS list that would split "Cage The Elephant, Alison Mosshart" has to
  // be kept whole alongside it.
  it("keeps the full ARTISTS list when it names more than one artist", () => {
    const joined = normalizeTags(
      common({ artist: "Cage The Elephant, Alison Mosshart", artists: ["Cage The Elephant", "Alison Mosshart"] }),
      format(),
    );
    expect(joined.artists).toEqual(["Cage The Elephant", "Alison Mosshart"]);
    expect(joined.featuredArtists).toBeNull();

    expect(normalizeTags(common({ artist: "The Beatles", artists: ["The Beatles"] }), format()).artists).toBeNull();
    expect(JSON.parse(JSON.stringify(normalizeTags(common(), format())))).toHaveProperty("artists", null);
  });

  it("falls back through originalDate -> releaseDate -> date -> year (M-7: original release wins)", () => {
    expect(normalizeTags(common({ releaseDate: "1969-09-26" }), format()).releaseDate).toBe("1969-09-26");
    expect(normalizeTags(common({ date: "1969" }), format()).releaseDate).toBe("1969");
    expect(normalizeTags(common({ year: 1969 }), format()).releaseDate).toBe("1969");
    // The case M-7 exists for: a reissue's `date` disagreeing with the
    // original pressing. originalDate wins regardless of what else is set.
    expect(
      normalizeTags(common({ releaseDate: "1983-01-01", originalDate: "1969-09-26", date: "1983" }), format())
        .releaseDate,
    ).toBe("1969-09-26");
  });

  it("keeps the pressing date as its own fact rather than collapsing it into releaseDate", () => {
    const result = normalizeTags(
      common({ originalDate: "1969-09-26", date: "1983", releaseDate: "1983-01-01" }),
      format(),
    );
    expect(result.releaseDate).toBe("1969-09-26");
    expect(result.pressingDate).toBe("1983");
    expect(result.originalDate).toBe("1969-09-26");
  });

  // #672: ID3v2.3's TORY and TXXX:originalyear, and Vorbis's ORIGINALYEAR,
  // reach common.originalYear, a bare year beside the reissue's own date.
  it("keeps an original year a tagger wrote apart from the date, and leaves the date as the release's own", () => {
    const result = normalizeTags(common({ originalYear: 1971, date: "2011-03-14", year: 2011 }), format());
    expect(result.originalYear).toBe(1971);
    expect(result.originalDate).toBeNull();
    expect(result.releaseDate).toBe("2011-03-14");
  });

  it("drops an original year that isn't four digits", () => {
    expect(normalizeTags(common({ originalYear: Number.NaN }), format()).originalYear).toBeNull();
    expect(normalizeTags(common({ originalYear: 0 }), format()).originalYear).toBeNull();
    expect(normalizeTags(common({ originalYear: 71 }), format()).originalYear).toBeNull();
  });

  it("rounds duration to milliseconds and bitrate to whole numbers", () => {
    const result = normalizeTags(common(), format({ duration: 1.2345, bitrate: 320123.7 }));
    expect(result.durationMs).toBe(1235);
    expect(result.bitrate).toBe(320124);
  });

  // Issue #465: a set's parts are one album now, so a file without a disc
  // tag needs a disc number to sort by, and the suffix is the only one it has.
  it("takes the disc number from the album's disc suffix when there's no disc tag", () => {
    expect(normalizeTags(common({ album: "The Best Of The Doors [CD2]" }), format()).discNo).toBe(2);
    expect(normalizeTags(common({ album: "Farewells & Fantasies (disc 3)" }), format()).discNo).toBe(3);
    // The album tag itself is kept as the file has it.
    expect(normalizeTags(common({ album: "Live CD1" }), format()).album).toBe("Live CD1");
  });

  it("prefers the disc tag to the suffix, and leaves a set marker without a disc", () => {
    expect(normalizeTags(common({ album: "Live CD1", discNumber: 2, discTotal: 2 }), format()).discNo).toBe(2);
    expect(normalizeTags(common({ album: "The Traveling Wilburys Collection [2CD]" }), format()).discNo).toBeNull();
    expect(normalizeTags(common({ album: undefined }), format()).discNo).toBeNull();
  });
});
