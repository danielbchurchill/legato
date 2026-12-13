import { parseFile } from "music-metadata";
import type { ICommonTagsResult, IFormat } from "music-metadata";
import { extraCreditedArtists } from "./artist-credit.js";
import { stripDiscSuffix } from "../match/albumIdentity.js";
import { pickFrontCover } from "../cover/extract.js";
import type { EmbeddedPicture } from "../cover/extract.js";

export type NormalizedTags = {
  title: string | null;
  artist: string | null;
  album: string | null;
  albumartist: string | null;
  trackNo: number | null;
  // "N of M" — M-2's release-scoped MusicBrainz query boost needs the
  // total, not just this track's own position.
  totalTracks: number | null;
  discNo: number | null;
  year: number | null;
  mbRecordingId: string | null;
  mbReleaseId: string | null;
  mbArtistId: string | null;
  replaygainTrackGain: number | null;
  replaygainAlbumGain: number | null;
  durationMs: number | null;
  format: string | null;
  bitrate: number | null;
  sampleRate: number | null;
  channels: number | null;
  releaseDate: string | null;
  // "date" specifically — a reissue/remaster pressing's own date, kept
  // distinct from releaseDate rather than collapsed into it (M-7). Picard
  // keeps these as two separate facts for the same reason: "when was this
  // pressed" and "when was this music made" routinely disagree, and
  // whichever one wins a merged field is lost for good.
  pressingDate: string | null;
  // #672: when the music first came out, as a tagger writes it apart from
  // the date. originalDate is ID3v2.4's TDOR and Vorbis's ORIGINALDATE, and
  // releaseDate already prefers it. originalYear is a bare year: ID3v2.3's
  // TORY and TXXX:originalyear, Vorbis and MP4's ORIGINALYEAR, which is how
  // Picard tags an ID3v2.3 file, since 2.3 has no TDOR. Nothing read it
  // before #672. Both keys are written even when null, which is how
  // scan/originalYears.ts tells a file read since from one it reads again.
  originalDate: string | null;
  originalYear: number | null;
  bpm: number | null;
  label: string | null;
  releaseType: string | null;
  genre: string[] | null;
  producer: string[] | null;
  engineer: string[] | null;
  // Every credited artist (music-metadata's `artists`, not the primary
  // `artist`), minus everyone the ARTIST credit already names — the
  // "featured artist" credits. No dedicated tag exists for "featured"
  // specifically; this is the standard proxy every tagger (including
  // MusicBrainz Picard) uses for it. See scan/artist-credit.ts for why the
  // subtraction is by mention rather than exact string equality.
  featuredArtists: string[] | null;
  // The same list whole, when it names more than one artist. Issue #273:
  // it's the evidence that splits an ARTIST of "Cage The Elephant, Alison
  // Mosshart" into two artists, and featuredArtists has already dropped
  // both of them for being mentioned in the credit. The key is written
  // even when null, which is how enrich/artistCredit.ts tells a file read
  // since this field existed from one that needs reading again.
  artists: string[] | null;
};

// Split out from parseTags() so the mapping logic is unit-testable without
// needing a real audio file on disk — parseTags() is the thin I/O shell.
export function normalizeTags(common: ICommonTagsResult, format: IFormat): NormalizedTags {
  return {
    title: common.title ?? null,
    artist: common.artist ?? null,
    album: common.album ?? null,
    albumartist: common.albumArtist ?? null,
    trackNo: common.trackNumber ?? null,
    totalTracks: common.trackTotal ?? null,
    // Issue #465: a file with no disc tag takes its disc from the album's
    // suffix ("… CD2", "(disc 3)"), so a set's tracks sort by disc once its
    // parts are one album (match/albumIdentity.ts).
    discNo: common.discNumber ?? (common.album ? stripDiscSuffix(common.album).disc : null),
    year: common.year ?? null,
    mbRecordingId: common.mbRecordingId ?? null,
    mbReleaseId: common.mbReleaseId ?? null,
    mbArtistId: common.mbArtistId?.[0] ?? null,
    replaygainTrackGain: common.replayGainTrackGain?.dB ?? null,
    replaygainAlbumGain: common.replayGainAlbumGain?.dB ?? null,
    durationMs: format.duration != null ? Math.round(format.duration * 1000) : null,
    format: format.container ?? null,
    bitrate: format.bitrate != null ? Math.round(format.bitrate) : null,
    sampleRate: format.sampleRate ?? null,
    channels: format.numberOfChannels ?? null,
    // originalDate first, not releaseDate: "when was this music made" is
    // the fact the canvas layout and the metadata panel both actually want
    // (M-7) — a Mobile Fidelity reissue's `date` disagreeing with the
    // original 1969 pressing is exactly the case that matters, and the
    // original should win. Falls through to the bare `year` field for
    // files with no date-string tag at all (still bucket-only, e.g. a
    // TDRC/YEAR-only ID3 tag).
    releaseDate: common.originalDate ?? common.releaseDate ?? common.date ?? (common.year != null ? String(common.year) : null),
    pressingDate: common.date ?? null,
    ...originalDates(common),
    bpm: common.bpm ?? null,
    label: common.labels?.[0] ?? null,
    releaseType: common.releaseType?.[0] ?? null,
    genre: common.genres && common.genres.length > 0 ? common.genres : null,
    producer: common.producers && common.producers.length > 0 ? common.producers : null,
    engineer: common.engineers && common.engineers.length > 0 ? common.engineers : null,
    // Since music-metadata 13, `artists` is left out when the file stores
    // only the one ARTIST credit, rather than echoing it back as a
    // one-name list. Both mean "no breakdown to subtract", so a missing
    // list and a one-name list come out the same here and below.
    featuredArtists: emptyToNull(extraCreditedArtists(common.artist, common.artists)),
    artists: common.artists && common.artists.length > 1 ? common.artists : null,
  };
}

function emptyToNull(list: string[]): string[] | null {
  return list.length > 0 ? list : null;
}

/** #672: what a file's tags say about when its music first came out. Also
 *  scan/originalYears.ts's, for files read before these were kept. */
export function originalDates(common: ICommonTagsResult): { originalDate: string | null; originalYear: number | null } {
  return { originalDate: common.originalDate ?? null, originalYear: validYear(common.originalYear) };
}

// music-metadata parses a year tag with parseInt, so "unknown" comes back as
// NaN and "0000" as 0. A year is four digits, as a date's leading year is.
function validYear(year: number | undefined): number | null {
  return year != null && Number.isInteger(year) && year >= 1000 && year <= 9999 ? year : null;
}

export type ParsedFile = {
  tags: NormalizedTags;
  /** Front cover carried inside the file, if any. Bytes, not a tag — kept out
   *  of NormalizedTags so tags_raw stays a small JSON blob. */
  picture: EmbeddedPicture | null;
};

/** #672: only the original date and year, for a file whose other tags are
 *  already stored: no duration, which can mean reading a whole MP3, and no
 *  pictures. */
export async function readOriginalDates(filePath: string): Promise<{ originalDate: string | null; originalYear: number | null }> {
  const { common } = await parseFile(filePath, { duration: false, skipCovers: true });
  return originalDates(common);
}

export async function parseTags(filePath: string): Promise<ParsedFile> {
  const { common, format } = await parseFile(filePath, { duration: true });
  return {
    tags: normalizeTags(common, format),
    picture: pickFrontCover(common.picture),
  };
}
