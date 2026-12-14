import {
  ByteVector,
  Id3v2FrameClassType,
  Id3v2FrameIdentifiers,
  Id3v2Tag,
  Id3v2TagHeaderFlags,
  Id3v2TextInformationFrame,
  Id3v2UniqueFileIdentifierFrame,
  Id3v2UserTextInformationFrame,
  StringType,
  TagTypes,
  WaveFileSettings,
} from "node-taglib-sharp";
import type { CombinedTag, FlacTag, InfoTag, Mpeg4AppleTag, Tag } from "node-taglib-sharp";
import path from "node:path";

// The write-back API's field vocabulary, mapped onto TagLib#'s tag-agnostic
// model. "artist" is a single string here (matching music-metadata's
// parsing and Legato's own tags_raw shape) even though TagLib# models it as
// performers: string[]. It's the first value, the one music-metadata reads
// as the artist; writing it keeps any further ARTIST values the file has.
// "genre" is an array to match tags_raw's own convention (scan/tags.ts)
// rather than the single-string fields around it.
//
// Issue #464 added the rest of what an artist's name can be written in, so
// a rename reaches every credit: every ARTIST value (`performers`, for the
// rare file with several), the ARTISTS list Picard writes one artist per
// value, ALBUMARTIST, and the producer and engineer credits.
export type TagFields = {
  title?: string;
  artist?: string;
  performers?: string[];
  artists?: string[];
  albumArtist?: string;
  producer?: string[];
  engineer?: string[];
  album?: string;
  year?: number;
  trackNo?: number;
  discNo?: number;
  genre?: string[];
  bpm?: number;
  label?: string;
  releaseType?: string;
  // "when was this music made," matching scan/tags.ts's own priority
  // (originaldate ?? releasedate ?? date) — writes and reads the
  // originaldate-equivalent field per format so a write here is picked up
  // as release_date by the very next scan, not shadowed by a DATE/TDRC
  // tag the file already carries.
  releaseDate?: string;
  // Issue #594: the MusicBrainz IDs a match made by hand writes, each where
  // Picard writes it and music-metadata reads it (mbIds below): the
  // recording, the release, its release group, and the IDs of the track's
  // artists and the album's artists, one per artist. #135's question for
  // automatic matches stays open, so nothing else writes these.
  mbRecordingId?: string;
  mbReleaseId?: string;
  mbReleaseGroupId?: string;
  mbArtistIds?: string[];
  mbAlbumArtistIds?: string[];
};

export type AudioFormat = "flac" | "mp3" | "mp4" | "wav";

// Matches scan/walk.ts's AUDIO_EXTENSIONS for the extensions this actually
// recognizes as MP3/MP4 containers (.m4a is the real-world extension for
// the MP4/AAC files this library has; .mp4 is accepted too since
// node-taglib-sharp opens both identically as an Mpeg4File).
export function detectFormat(filePath: string): AudioFormat {
  const lower = filePath.toLowerCase();
  if (lower.endsWith(".flac")) return "flac";
  if (lower.endsWith(".mp3")) return "mp3";
  if (lower.endsWith(".m4a") || lower.endsWith(".mp4")) return "mp4";
  if (lower.endsWith(".wav")) return "wav";
  throw new Error(`tag write-back only supports FLAC, MP3, MP4/M4A and WAV files, got: ${filePath}`);
}

// The containers scan/walk.ts picks up that detectFormat refuses, by the
// name a person knows them by. Ogg covers Vorbis and Opus alike.
const UNWRITABLE_NAMES: Record<string, string> = { ".ogg": "Ogg", ".oga": "Ogg", ".opus": "Opus", ".ape": "APE" };

/** Why a file can't take a tag write, in words the review shows beside its
 *  name, or null when it can (issue #464). */
export function unwritableReason(filePath: string): string | null {
  try {
    detectFormat(filePath);
    return null;
  } catch {
    const ext = path.extname(filePath).toLowerCase();
    const name = UNWRITABLE_NAMES[ext] ?? (ext ? ext.slice(1).toUpperCase() : "these");
    return `Legato can't write tags to ${name} files yet, only FLAC, MP3, M4A and WAV`;
  }
}

const WRITE_MARKER_FIELD = "LEGATO_WRITE_ID";
const ITUNES_MEAN = "com.apple.iTunes";

function xiphComment(tag: Tag): FlacTag["xiphComment"] {
  return (tag as unknown as FlacTag).xiphComment;
}

// Id3v2 lives inside a SandwichTag (a CombinedTag also covering Id3v1/APEv2,
// whichever of those the file happens to carry) — an MP3 with no ID3v2
// block yet has no Id3v2Tag until one is created. getTag() only looks;
// createTag() is the (also public) TagLib# entry point that actually adds
// one. Read paths must never create a block just by looking at a file, so
// the two are kept separate rather than always-create. A WAV's ID3v2 tag is
// handed to the MP3 code below on its own (#682), so a bare tag is its own.
function existingId3v2Tag(tag: Tag): Id3v2Tag | undefined {
  if (tag instanceof Id3v2Tag) return tag;
  return (tag as unknown as CombinedTag).getTag<Id3v2Tag>(TagTypes.Id3v2);
}

function getOrCreateId3v2Tag(tag: Tag): Id3v2Tag {
  if (tag instanceof Id3v2Tag) return tag;
  const combined = tag as unknown as CombinedTag;
  return combined.getTag<Id3v2Tag>(TagTypes.Id3v2) ?? (combined.createTag(TagTypes.Id3v2, false) as Id3v2Tag);
}

function appleTag(tag: Tag): Mpeg4AppleTag {
  return tag as unknown as Mpeg4AppleTag;
}

function findUserTextFrame(id3: Id3v2Tag, description: string): Id3v2UserTextInformationFrame | undefined {
  const frames = id3.getFramesByClassType<Id3v2UserTextInformationFrame>(
    Id3v2FrameClassType.UserTextInformationFrame,
  );
  return Id3v2UserTextInformationFrame.findUserTextInformationFrame(frames, description, true);
}

function setUserText(id3: Id3v2Tag, description: string, values: string[]): void {
  const existing = findUserTextFrame(id3, description);
  if (values.length === 0) {
    if (existing) id3.removeFrame(existing);
    return;
  }
  const frame = existing ?? Id3v2UserTextInformationFrame.fromDescription(description);
  if (!existing) id3.addFrame(frame);
  frame.text = values;
}

// ID3v2's involved-people list: role, name, role, name. TagLib# writes it as
// TIPL in a v2.4 tag and as IPLS in a v2.3 one, and music-metadata reads
// both back as producer and engineer. Read back out of a v2.3 tag, TagLib#
// hands the whole list over as one "/"-joined string, so that's split here.
type CreditRole = "producer" | "engineer";

function involvedPeople(id3: Id3v2Tag | undefined): [string, string][] {
  if (!id3) return [];
  let values = id3
    .getFramesByIdentifier<Id3v2TextInformationFrame>(Id3v2FrameClassType.TextInformationFrame, Id3v2FrameIdentifiers.TIPL)
    .flatMap((frame) => frame.text);
  if (values.length === 1 && values[0]!.includes("/")) values = values[0]!.split("/");
  const pairs: [string, string][] = [];
  for (let i = 0; i + 1 < values.length; i += 2) pairs.push([values[i]!, values[i + 1]!]);
  return pairs;
}

function creditsIn(id3: Id3v2Tag | undefined, role: CreditRole): string[] {
  return involvedPeople(id3)
    .filter(([r]) => r.toLowerCase() === role)
    .map(([, name]) => name);
}

// Only this role's names change; every other role in the list stays put.
function setCredits(id3: Id3v2Tag, role: CreditRole, names: string[]): void {
  const pairs = [...involvedPeople(id3).filter(([r]) => r.toLowerCase() !== role), ...names.map((name) => [role, name])];
  id3.removeFrames(Id3v2FrameIdentifiers.TIPL);
  if (pairs.length > 0) id3.setTextFrame(Id3v2FrameIdentifiers.TIPL, ...pairs.flat());
}

const VORBIS_CREDIT: Record<CreditRole, string> = { producer: "PRODUCER", engineer: "ENGINEER" };
const ITUNES_CREDIT: Record<CreditRole, string> = { producer: "PRODUCER", engineer: "ENGINEER" };

// The artist lines as music-metadata reads them. An MP4 keeps its artist in
// one text atom, which TagLib# splits on ";" and joins again with "; ", so
// there the atom is one line, read and written whole ("JPEGMAFIA; Danny
// Brown", not "JPEGMAFIA"). Elsewhere each value is a line of its own,
// and so is each part of a v2.3 ID3 TPE1 split on "/", which music-metadata
// splits the same way.
function performerLines(tag: Tag, format: AudioFormat): string[] {
  const values = tag.performers ?? [];
  if (format === "mp4") return values.length > 0 ? [values.join("; ")] : [];
  return values;
}

// Writing "artist" replaces the first line and keeps the rest, so a file
// that lists two artists as two values doesn't lose the second.
function withFirstPerformer(tag: Tag, format: AudioFormat, artist: string): string[] {
  return [artist, ...performerLines(tag, format).slice(1)];
}

// The album artist as music-metadata reads it: the MP4 atom whole, as above,
// and a v2.3 ID3 TPE2 whole too, which TagLib# splits on "/" but
// music-metadata doesn't ("AC/DC", not "AC").
function albumArtistOf(tag: Tag, format: AudioFormat): string {
  const values = tag.albumArtists ?? [];
  if (format === "mp4") return values.join("; ");
  if (format === "mp3" && (existingId3v2Tag(tag)?.version ?? 4) < 4) return values.join("/");
  return values[0] ?? "";
}

// Issue #594: where each MusicBrainz ID lives, per format, as music-metadata
// 13 reads it (VorbisTagMapper, ID3v24TagMapper, MP4TagMapper): Vorbis
// MUSICBRAINZ_* comments; on ID3v2 a UFID frame owned by
// "http://musicbrainz.org" for the recording (music-metadata reads the
// recording ID from nowhere else) and TXXX frames for the rest; on MP4
// ----:com.apple.iTunes freeform atoms. Picard writes the same places. The
// artist IDs are one value per artist, as Picard writes them.
type MbIdKey = "mbRecordingId" | "mbReleaseId" | "mbReleaseGroupId" | "mbArtistIds" | "mbAlbumArtistIds";
const MB_ID_FIELDS: Record<MbIdKey, { vorbis: string; txxx: string; itunes: string }> = {
  mbRecordingId: { vorbis: "MUSICBRAINZ_TRACKID", txxx: "", itunes: "MusicBrainz Track Id" },
  mbReleaseId: { vorbis: "MUSICBRAINZ_ALBUMID", txxx: "MusicBrainz Album Id", itunes: "MusicBrainz Album Id" },
  mbReleaseGroupId: { vorbis: "MUSICBRAINZ_RELEASEGROUPID", txxx: "MusicBrainz Release Group Id", itunes: "MusicBrainz Release Group Id" },
  mbArtistIds: { vorbis: "MUSICBRAINZ_ARTISTID", txxx: "MusicBrainz Artist Id", itunes: "MusicBrainz Artist Id" },
  mbAlbumArtistIds: { vorbis: "MUSICBRAINZ_ALBUMARTISTID", txxx: "MusicBrainz Album Artist Id", itunes: "MusicBrainz Album Artist Id" },
};
const MB_ID_KEYS = Object.keys(MB_ID_FIELDS) as MbIdKey[];
const MB_UFID_OWNER = "http://musicbrainz.org";

function ufidFrames(id3: Id3v2Tag): Id3v2UniqueFileIdentifierFrame[] {
  return id3
    .getFramesByClassType<Id3v2UniqueFileIdentifierFrame>(Id3v2FrameClassType.UniqueFileIdentifierFrame)
    .filter((frame) => frame.owner === MB_UFID_OWNER);
}

// TagLib#'s own musicBrainzTrackId setter adds a second UFID frame beside
// the first rather than replacing it, and adds an empty one for an empty
// value, so the frame is replaced here.
function setRecordingUfid(id3: Id3v2Tag, value: string): void {
  for (const frame of ufidFrames(id3)) id3.removeFrame(frame);
  if (value) id3.addFrame(Id3v2UniqueFileIdentifierFrame.fromData(MB_UFID_OWNER, ByteVector.fromString(value, StringType.UTF8)));
}

function readMbIds(tag: Tag, format: AudioFormat): Required<Pick<TagFields, MbIdKey>> {
  const values = (key: MbIdKey): string[] => {
    const field = MB_ID_FIELDS[key];
    if (format === "flac") return xiphComment(tag).getField(field.vorbis);
    if (format === "mp4") return appleTag(tag).getItunesStrings(ITUNES_MEAN, field.itunes);
    const id3 = existingId3v2Tag(tag);
    if (!id3) return [];
    if (key === "mbRecordingId") {
      const frame = ufidFrames(id3)[0];
      return frame ? [frame.identifier.toString(StringType.UTF8)] : [];
    }
    return findUserTextFrame(id3, field.txxx)?.text ?? [];
  };
  const one = (key: MbIdKey) => values(key).find((v) => v !== "") ?? "";
  const list = (key: MbIdKey) => values(key).filter((v) => v !== "");
  return {
    mbRecordingId: one("mbRecordingId"),
    mbReleaseId: one("mbReleaseId"),
    mbReleaseGroupId: one("mbReleaseGroupId"),
    mbArtistIds: list("mbArtistIds"),
    mbAlbumArtistIds: list("mbAlbumArtistIds"),
  };
}

// An empty value or list takes the field out, which is what reverting a
// write to a file that had none does.
function writeMbIds(tag: Tag, changes: TagFields, format: AudioFormat): void {
  for (const key of MB_ID_KEYS) {
    const change = changes[key];
    if (change === undefined) continue;
    const values = (Array.isArray(change) ? change : [change]).filter((v) => v !== "");
    const field = MB_ID_FIELDS[key];
    if (format === "flac") xiphComment(tag).setFieldAsStrings(field.vorbis, ...values);
    else if (format === "mp4") appleTag(tag).setItunesStrings(ITUNES_MEAN, field.itunes, ...values);
    else if (key === "mbRecordingId") setRecordingUfid(getOrCreateId3v2Tag(tag), values[0] ?? "");
    else setUserText(getOrCreateId3v2Tag(tag), field.txxx, values);
  }
}

// Issue #682: WAV. TagLib#'s RiffFile holds an `id3 ` chunk, a LIST/INFO
// chunk and two video tags (DivX, MovieID) as one combined tag, and on
// saving rewrites only those chunks, leaving every other one (bext, fmt,
// data, a DAW's own) as it was. Picard, foobar2000, Mp3tag and
// music-metadata all read the `id3 ` chunk, and music-metadata prefers it to
// INFO field by field, so it carries everything, in the frames an MP3 gets.
// INFO is written beside it for the players that read nothing else.
//
// INFO isn't written through TagLib#'s named properties: its InfoTag puts
// the artist in ISTR, the album artist in IART, the album in DIRC and the
// track in IPRT, while music-metadata, Windows and most players read the
// artist from IART, the album from IPRD and the track from ITRK. So the six
// fields are set by their IDs, as music-metadata's RiffInfoTagMap reads them.
const INFO_IDS = { title: "INAM", artist: "IART", album: "IPRD", trackNo: "ITRK", year: "ICRD", genre: "IGNR" } as const;

// By default RiffFile gives a WAV a tag of every kind it lacks as it opens
// it, each a copy of the tags it has (INFO's NUL-ended text in the ID3v2
// tag, say), and saves them all, DivX and MovieID chunks included. So a WAV
// opens with only the tags it has, and the ID3v2 and INFO tags are made
// here when there's something to put in them. Only tagwrite opens WAVs
// through TagLib#, and every path that does imports this module.
WaveFileSettings.defaultTagTypes = TagTypes.None;

function infoTagOf(tag: Tag): InfoTag | undefined {
  return (tag as unknown as CombinedTag).getTag<InfoTag>(TagTypes.RiffInfo);
}

// INFO text says nothing of its encoding. It's written in UTF-8, as ffmpeg
// writes it: ffmpeg, and every player built on it, reads INFO as UTF-8 and
// takes it over the `id3 ` chunk's value, so Latin-1 would turn "Björk" into
// "Bj�rk" there. music-metadata, TagLib and Picard read the `id3 ` chunk
// first, so they have it right whatever INFO says; a reader of INFO alone
// that takes it as Latin-1 sees "BjÃ¶rk", and plain ASCII is the same
// either way. Each value ends in a NUL, as the RIFF spec's ZSTR does.
//
// Read, it's taken as Latin-1, which is what music-metadata does without a
// CSET chunk, so a field only INFO has reads here as the scan read it.
function infoBytes(value: string): ByteVector {
  return ByteVector.concatenate(ByteVector.fromString(value, StringType.UTF8), 0);
}

function infoText(info: InfoTag, id: string): string {
  const value = info.getValues(id)[0];
  if (!value) return "";
  return Buffer.from(value.toByteArray()).toString("latin1").replace(/\0+$/, "").trim();
}

function infoNumber(info: InfoTag, ...ids: string[]): number {
  for (const id of ids) {
    const value = Number.parseInt(infoText(info, id), 10);
    if (value > 0) return value;
  }
  return 0;
}

// What music-metadata reads from a WAV: each field from the `id3 ` chunk,
// or from INFO where the ID3v2 tag hasn't got it. A revert writes these
// back, so a WAV whose title was only in INFO gets that title back.
function readWavFields(tag: Tag): Required<TagFields> {
  const own = readFields(existingId3v2Tag(tag) ?? Id3v2Tag.fromEmpty(), "mp3");
  const info = infoTagOf(tag);
  if (!info) return own;
  const artist = infoText(info, INFO_IDS.artist);
  const genre = infoText(info, INFO_IDS.genre);
  return {
    ...own,
    title: own.title || infoText(info, INFO_IDS.title),
    artist: own.artist || artist,
    performers: own.performers.length > 0 ? own.performers : artist ? [artist] : [],
    album: own.album || infoText(info, INFO_IDS.album),
    trackNo: own.trackNo || infoNumber(info, INFO_IDS.trackNo, "IPRT"),
    year: own.year || Math.max(0, Number.parseInt(infoText(info, INFO_IDS.year).slice(0, 4), 10) || 0),
    genre: own.genre.length > 0 ? own.genre : genre ? [genre] : [],
  };
}

// A tag Legato adds is ID3v2.4. TagLib# gives a new one a footer, which
// belongs to a tag at the end of a file rather than one in a chunk, so it's
// left off. A WAV that already has a tag keeps its version, as an MP3 does.
function writeWavFields(tag: Tag, changes: TagFields): void {
  const id3 = getOrCreateId3v2Tag(tag);
  id3.flags &= ~Id3v2TagHeaderFlags.FooterPresent;
  writeFields(id3, changes, "mp3");

  // Only the INFO fields an edit touched, each as the ID3v2 tag now has it,
  // so INFO a DAW or another tagger wrote is otherwise left as it was. An
  // empty value takes the field out.
  const now = readFields(id3, "mp3");
  const values: [string, string][] = [];
  if (changes.title !== undefined) values.push([INFO_IDS.title, now.title]);
  if (changes.artist !== undefined || changes.performers !== undefined) values.push([INFO_IDS.artist, now.artist]);
  if (changes.album !== undefined) values.push([INFO_IDS.album, now.album]);
  if (changes.trackNo !== undefined) values.push([INFO_IDS.trackNo, now.trackNo > 0 ? String(now.trackNo) : ""]);
  if (changes.year !== undefined) values.push([INFO_IDS.year, now.year > 0 ? String(now.year) : ""]);
  if (changes.genre !== undefined) values.push([INFO_IDS.genre, now.genre.join("; ")]);

  const combined = tag as unknown as CombinedTag;
  let info = infoTagOf(tag);
  for (const [id, value] of values) {
    if (!info && value === "") continue;
    info ??= combined.createTag(TagTypes.RiffInfo, false) as InfoTag;
    // IPRT is the track to TagLib and music-metadata alike; one a file
    // already has follows ITRK rather than contradicting it.
    for (const field of id === INFO_IDS.trackNo && info.getValues("IPRT").length > 0 ? [id, "IPRT"] : [id]) {
      if (value === "") info.removeValue(field);
      else info.setValues(field, [infoBytes(value)]);
    }
  }

  // INFO with nothing left in it goes, rather than staying an empty chunk.
  if (info?.isEmpty) combined.removeTags(TagTypes.RiffInfo);
}

// bpm/label/releaseType are handled per format below rather than through a
// single shared code path — verified against what music-metadata (this
// app's own tag reader) actually reads back for each container, not
// assumed from TagLib#'s API surface. FLAC's case is the one that already
// bit this project once (see git history / writer.spec.ts): TagLib#'s named
// properties (beatsPerMinute/publisher/musicBrainzReleaseType) default to
// different Vorbis fields than the ones music-metadata reads (TEMPO vs BPM,
// ORGANIZATION vs LABEL, MUSICBRAINZ_ALBUMTYPE vs RELEASETYPE), so FLAC
// writes the raw Vorbis comment fields directly instead.
//
// ID3v2 (MP3) turned out fine: TagLib#'s beatsPerMinute -> TBPM,
// publisher -> TPUB, musicBrainzReleaseType -> TXXX:"MusicBrainz Album
// Type" are exactly the frames music-metadata's ID3v24TagMapper maps to
// bpm/label/releasetype. Confirmed by writing via these named properties
// and reading the result back through music-metadata (writer.mp3.spec.ts).
//
// MP4/M4A repeats the FLAC-style bug for exactly one field: TagLib#'s
// `publisher` writes a `----:com.apple.iTunes:publisher` freeform atom, but
// music-metadata's MP4TagMapper only recognizes
// `----:com.apple.iTunes:LABEL` as 'label' — a value written through the
// named property would silently vanish on the app's own next scan. Written
// directly via setItunesStrings(..., "LABEL", ...) instead.
// beatsPerMinute (tmpo atom) and musicBrainzReleaseType
// (`----:com.apple.iTunes:MusicBrainz Album Type`) both matched
// music-metadata's expectations and go through the named properties.
//
// releaseDate follows the same per-format verification: FLAC's raw Vorbis
// "ORIGINALDATE" field, ID3v2's TDOR ("original release time") text frame,
// and MP4's `----:com.apple.iTunes:ORIGINALDATE` freeform atom are exactly
// what music-metadata's VorbisTagMapper/ID3v24TagMapper/MP4TagMapper each
// map to 'originaldate' — the field scan/tags.ts checks first when it
// derives release_date.
//
// Issue #464's fields, checked the same way (fields.artists.spec.ts):
// ALBUMARTIST goes through TagLib#'s albumArtists, which is ALBUMARTIST,
// TPE2 and aART, each what music-metadata reads as albumartist. The ARTISTS
// list and the producer and engineer credits have no named property, so
// they're the raw fields music-metadata maps: Vorbis ARTISTS, PRODUCER and
// ENGINEER; ID3v2's TXXX:ARTISTS and its involved-people list (above); and
// MP4's ----:com.apple.iTunes:ARTISTS, PRODUCER and ENGINEER atoms.
//
// Issue #682: a WAV carries the MP3's ID3v2 tag in an `id3 ` chunk, so it
// reads and writes through the MP3 code above with that tag on its own, and
// RIFF INFO beside it (below).
export function readFields(tag: Tag, format: AudioFormat): Required<TagFields> {
  if (format === "wav") return readWavFields(tag);
  const base = {
    title: tag.title ?? "",
    artist: performerLines(tag, format)[0] ?? "",
    performers: performerLines(tag, format),
    albumArtist: albumArtistOf(tag, format),
    album: tag.album ?? "",
    year: tag.year ?? 0,
    trackNo: tag.track ?? 0,
    discNo: tag.disc ?? 0,
    genre: tag.genres ?? [],
  };

  if (format === "flac") {
    const xiph = xiphComment(tag);
    const bpmText = xiph.getFieldFirstValue("BPM");
    const bpm = bpmText ? Number.parseInt(bpmText, 10) : 0;
    return {
      ...base,
      artists: xiph.getField("ARTISTS"),
      producer: xiph.getField(VORBIS_CREDIT.producer),
      engineer: xiph.getField(VORBIS_CREDIT.engineer),
      bpm: Number.isNaN(bpm) ? 0 : bpm,
      label: xiph.getFieldFirstValue("LABEL") || "",
      releaseType: xiph.getFieldFirstValue("RELEASETYPE") || "",
      releaseDate: xiph.getFieldFirstValue("ORIGINALDATE") || "",
      ...readMbIds(tag, format),
    };
  }

  if (format === "mp3") {
    const id3 = existingId3v2Tag(tag);
    return {
      ...base,
      artists: (id3 && findUserTextFrame(id3, "ARTISTS")?.text) || [],
      producer: creditsIn(id3, "producer"),
      engineer: creditsIn(id3, "engineer"),
      bpm: id3?.beatsPerMinute || 0,
      label: id3?.publisher || "",
      releaseType: id3?.musicBrainzReleaseType || "",
      releaseDate: (id3 && id3.getTextAsString(Id3v2FrameIdentifiers.TDOR)) || "",
      ...readMbIds(tag, format),
    };
  }

  const apple = appleTag(tag);
  return {
    ...base,
    artists: apple.getItunesStrings(ITUNES_MEAN, "ARTISTS"),
    producer: apple.getItunesStrings(ITUNES_MEAN, ITUNES_CREDIT.producer),
    engineer: apple.getItunesStrings(ITUNES_MEAN, ITUNES_CREDIT.engineer),
    bpm: apple.beatsPerMinute || 0,
    label: apple.getFirstItunesString(ITUNES_MEAN, "LABEL") || "",
    releaseType: apple.musicBrainzReleaseType || "",
    releaseDate: apple.getFirstItunesString(ITUNES_MEAN, "ORIGINALDATE") || "",
    ...readMbIds(tag, format),
  };
}

export function writeFields(tag: Tag, changes: TagFields, format: AudioFormat): void {
  if (format === "wav") {
    writeWavFields(tag, changes);
    return;
  }
  if (changes.title !== undefined) tag.title = changes.title;
  if (changes.performers !== undefined) tag.performers = changes.performers;
  if (changes.artist !== undefined) tag.performers = withFirstPerformer(tag, format, changes.artist);
  if (changes.albumArtist !== undefined) tag.albumArtists = changes.albumArtist ? [changes.albumArtist] : [];
  if (changes.album !== undefined) tag.album = changes.album;
  if (changes.year !== undefined) tag.year = changes.year;
  if (changes.trackNo !== undefined) tag.track = changes.trackNo;
  if (changes.discNo !== undefined) tag.disc = changes.discNo;
  if (changes.genre !== undefined) tag.genres = changes.genre;
  writeMbIds(tag, changes, format);

  if (format === "flac") {
    const xiph = xiphComment(tag);
    if (changes.artists !== undefined) xiph.setFieldAsStrings("ARTISTS", ...changes.artists);
    if (changes.producer !== undefined) xiph.setFieldAsStrings(VORBIS_CREDIT.producer, ...changes.producer);
    if (changes.engineer !== undefined) xiph.setFieldAsStrings(VORBIS_CREDIT.engineer, ...changes.engineer);
    if (changes.bpm !== undefined) xiph.setFieldAsUint("BPM", changes.bpm);
    if (changes.label !== undefined) xiph.setFieldAsStrings("LABEL", changes.label);
    if (changes.releaseType !== undefined) xiph.setFieldAsStrings("RELEASETYPE", changes.releaseType);
    if (changes.releaseDate !== undefined) xiph.setFieldAsStrings("ORIGINALDATE", changes.releaseDate);
    return;
  }

  if (format === "mp3") {
    const id3 = getOrCreateId3v2Tag(tag);
    if (changes.artists !== undefined) setUserText(id3, "ARTISTS", changes.artists);
    if (changes.producer !== undefined) setCredits(id3, "producer", changes.producer);
    if (changes.engineer !== undefined) setCredits(id3, "engineer", changes.engineer);
    if (changes.bpm !== undefined) id3.beatsPerMinute = changes.bpm;
    if (changes.label !== undefined) id3.publisher = changes.label;
    if (changes.releaseType !== undefined) id3.musicBrainzReleaseType = changes.releaseType;
    if (changes.releaseDate !== undefined) id3.setTextFrame(Id3v2FrameIdentifiers.TDOR, changes.releaseDate);
    return;
  }

  const apple = appleTag(tag);
  if (changes.artists !== undefined) apple.setItunesStrings(ITUNES_MEAN, "ARTISTS", ...changes.artists);
  if (changes.producer !== undefined) apple.setItunesStrings(ITUNES_MEAN, ITUNES_CREDIT.producer, ...changes.producer);
  if (changes.engineer !== undefined) apple.setItunesStrings(ITUNES_MEAN, ITUNES_CREDIT.engineer, ...changes.engineer);
  if (changes.bpm !== undefined) apple.beatsPerMinute = changes.bpm;
  if (changes.label !== undefined) apple.setItunesStrings(ITUNES_MEAN, "LABEL", changes.label);
  if (changes.releaseType !== undefined) apple.musicBrainzReleaseType = changes.releaseType;
  if (changes.releaseDate !== undefined) apple.setItunesStrings(ITUNES_MEAN, "ORIGINALDATE", changes.releaseDate);
}

// The written_by_app guard marker (see guard.ts) needs a real mechanism per
// format: FLAC has a free-form Vorbis comment key, MP4/atom has free-form
// "----" atoms namespaced under a mean/name pair (same mechanism LABEL
// uses above), and ID3v2 has no free-form text frame of its own — TXXX is
// the standard mechanism for exactly this, a text frame keyed by a
// caller-chosen description rather than a fixed 4-character ID. A WAV's
// marker is in its ID3v2 tag, as an MP3's is.
export function getWriteMarker(tag: Tag, format: AudioFormat): string | null {
  if (format === "flac") {
    return xiphComment(tag).getFieldFirstValue(WRITE_MARKER_FIELD) || null;
  }

  if (format === "mp3" || format === "wav") {
    const id3 = existingId3v2Tag(tag);
    if (!id3) return null;
    const frame = findUserTextFrame(id3, WRITE_MARKER_FIELD);
    return frame?.text[0] || null;
  }

  return appleTag(tag).getFirstItunesString(ITUNES_MEAN, WRITE_MARKER_FIELD) || null;
}

export function setWriteMarker(tag: Tag, format: AudioFormat, writeId: string): void {
  if (format === "flac") {
    xiphComment(tag).setFieldAsStrings(WRITE_MARKER_FIELD, writeId);
    return;
  }

  if (format === "mp3" || format === "wav") {
    const id3 = getOrCreateId3v2Tag(tag);
    let frame = findUserTextFrame(id3, WRITE_MARKER_FIELD);
    if (!frame) {
      frame = Id3v2UserTextInformationFrame.fromDescription(WRITE_MARKER_FIELD);
      id3.addFrame(frame);
    }
    frame.text = [writeId];
    return;
  }

  appleTag(tag).setItunesStrings(ITUNES_MEAN, WRITE_MARKER_FIELD, writeId);
}
