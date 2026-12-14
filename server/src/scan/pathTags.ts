import { albumFolderOf } from "../match/albumIdentity.js";
import type { NormalizedTags } from "./tags.js";

/* Issue #682: a file with no title, artist or album tag reads them from its
 * folders. A DAW's bounce carries no tags at all, so it arrived named after
 * its file ("09 Play God - MASTER"), on no album, by no one, and enrichment
 * had no artist to search MusicBrainz with. Libraries are laid out
 * `<artist>/<album>/<NN> <title>.<ext>` under their folder often enough that
 * the path says what the tags don't.
 *
 * Field by field, and only where the tag is missing: a tag always wins over
 * the path. The fields the path gave are named in tags_raw's `fromPath`, so
 * nothing mistakes them for tags, and a change to these rules can take them
 * back out and work them out again (pathTagsPass.ts). */

export const PATH_FIELDS = ["title", "artist", "album", "trackNo"] as const;
export type PathField = (typeof PATH_FIELDS)[number];

/** What the path says, field by field, null where it says nothing. */
export type PathTags = { title: string | null; artist: string | null; album: string | null; trackNo: number | null };

/** The tags a file's row keeps in tags_raw: what the file says, with the
 *  fields the path filled in and their names in `fromPath`. */
export type StoredTags = NormalizedTags & { fromPath?: PathField[] };

/** Which rules worked out the path's fields. Bump it whenever what
 *  tagsFromPath() answers changes, and the next recompute works every
 *  stored row out again by the new rules (pathTagsPass.ts). */
export const PATH_RULES_VERSION = "1";

// "09 Play God", "09 - Play God", "09. Play God", "9-Play God", "09_Play God".
// A number set off by spaces alone has two digits or more, so "7 Rings" is a
// title and "07 Rings" is track 7.
const TRACK_PUNCTUATED = /^(\d{1,3})\s*[-–—._)]\s*(?=\S)/;
const TRACK_SPACED = /^(\d{2,3})\s+(?=\S)/;
// "1-09 Play God", a disc and a two-digit track: the track is the second.
const DISC_TRACK = /^\d{1,2}[-.](\d{2})(?:\s*[-–—._)]\s*|\s+)(?=\S)/;

// A bounce's "master" at the end, with what sets it off: "Play God -
// MASTER", "Play God_master", "Play God (Master)", "Play God [MASTER]", and
// "Play God MASTER" in capitals. "The Master" and "Play God (Remaster)" stay
// as they are.
const MASTER_MARKED = /\s*(?:[-–—_.]+\s*master|[([]\s*master\s*[)\]])\s*$/i;
const MASTER_CAPS = /\s+MASTER\s*$/;

function stripped(title: string, pattern: RegExp): string {
  const rest = title.replace(pattern, "").trim();
  return rest === "" ? title : rest;
}

/** The track number and title a file's name gives. */
export function nameTags(fileName: string): { title: string | null; trackNo: number | null } {
  let title = fileName.replace(/\.[^.]*$/, "").trim();
  if (title === "") title = fileName.trim();
  let trackNo: number | null = null;
  const numbered = DISC_TRACK.exec(title) ?? TRACK_PUNCTUATED.exec(title) ?? TRACK_SPACED.exec(title);
  if (numbered) {
    const number = Number.parseInt(numbered[1]!, 10);
    if (number > 0) trackNo = number;
    title = title.slice(numbered[0].length);
  }
  title = stripped(stripped(title, MASTER_MARKED), MASTER_CAPS);
  // "Play_God" from a name without a space in it.
  if (!title.includes(" ") && title.includes("_")) title = title.replace(/_+/g, " ").trim();
  return { title: title === "" ? null : title, trackNo };
}

// The folders between the library's folder and the file, and its name.
// Paths are stored with "/" (the walk normalises them), but a "\" is taken
// as one too. A file outside its library's folder has only its name.
function partsUnder(filePath: string, rootPath: string | null): { folders: string[]; name: string } {
  const file = filePath.replaceAll("\\", "/");
  const root = (rootPath ?? "").replaceAll("\\", "/").replace(/\/+$/, "");
  const prefix = `${root}/`;
  const inside = rootPath != null && file.startsWith(prefix) ? file.slice(prefix.length) : file.slice(file.lastIndexOf("/") + 1);
  const parts = inside.split("/").filter((part) => part.trim() !== "");
  const name = parts.pop() ?? "";
  return { folders: parts, name };
}

/** What a file's path under its library's folder says of it:
 *  `<artist>/<album>/<NN> <title>.<ext>`, the two folders nearest the file
 *  however deep they are. A file directly in a folder takes that folder as
 *  its artist and has no album; one at the library's top has only its name.
 *  A disc's folder counts as its album's, as the album rule has it ("Album/
 *  CD1", "Album CD2"). */
export function tagsFromPath(filePath: string, rootPath: string | null): PathTags {
  const { folders, name } = partsUnder(filePath, rootPath);
  const { title, trackNo } = nameTags(name);
  // The leading "/" makes the top folder a folder, so "Album CD2" at the
  // top is read as "Album" too.
  const segments = albumFolderOf(`/${[...folders, name].join("/")}`)
    .folder.split("/")
    .filter((part) => part.trim() !== "");
  const artist = (segments.length >= 2 ? segments[segments.length - 2]! : (segments[0] ?? "")).trim() || null;
  const album = segments.length >= 2 ? segments[segments.length - 1]!.trim() : null;
  // "01 - Artist - Title", the artist's name again before the title.
  const repeated =
    title && artist && title.toLowerCase().startsWith(`${artist.toLowerCase()} - `) ? title.slice(artist.length + 3).trim() : "";
  return { title: repeated || title, artist, album: album || null, trackNo };
}

function missing(value: unknown): boolean {
  return value == null || (typeof value === "string" && value.trim() === "");
}

/** A file's tags with each of the path's fields it hasn't got filled in from
 *  its path, and `fromPath` naming them. */
export function withPathTags(tags: NormalizedTags, filePath: string, rootPath: string | null): StoredTags {
  const path = tagsFromPath(filePath, rootPath);
  const stored: StoredTags = { ...tags };
  delete stored.fromPath;
  const fromPath: PathField[] = [];
  for (const field of PATH_FIELDS) {
    if (!missing(tags[field]) || path[field] == null) continue;
    (stored as Record<PathField, unknown>)[field] = path[field];
    fromPath.push(field);
  }
  if (fromPath.length > 0) stored.fromPath = fromPath;
  return stored;
}

/** Stored tags as the file had them, before its path filled anything in. */
export function withoutPathTags(stored: StoredTags): NormalizedTags {
  const tags: StoredTags = { ...stored };
  for (const field of stored.fromPath ?? []) {
    if ((PATH_FIELDS as readonly string[]).includes(field)) (tags as Record<PathField, unknown>)[field] = null;
  }
  delete tags.fromPath;
  return tags;
}
