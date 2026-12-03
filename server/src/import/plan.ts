import { isJunkName } from "../scan/junk.js";
import { isAudioFile } from "../scan/walk.js";
import type { Retag } from "./retag.js";

// Adding music from the desktop app (#530), its first step (#529): where
// each album in a set of chosen folders would go, worked out before
// anything is copied. Pure functions; routes/import.ts feeds them the
// request and what's already in the library root.
//
// The rules are the ones the maintainer's private copy script filed a real
// library with: one folder per artist, one per album inside it, and each
// album folder holding the release as it arrived (disc folders, cover art,
// cue sheets and rip logs included). Only the top two folder names change.

/** What the desktop app read from one file's tags. Any may be missing. */
export type FileTags = { artist?: string; albumArtist?: string; album?: string };

/** One file under a chosen folder: its path relative to that folder, with
 * forward slashes. */
export type ChosenFile = { path: string; size: number; tags?: FileTags };

/** One folder the person chose: its own name (for naming untagged albums)
 * and every file under it. */
export type ChosenFolder = { name: string; files: ChosenFile[] };

/** One album found in a chosen folder, before it's placed in the library. */
export type Release = {
  /** Index of the chosen folder it came from. */
  folder: number;
  /** The album's folder, relative to the chosen folder; "" when it's the
   * chosen folder itself. */
  source: string;
  files: ChosenFile[];
  artist: string;
  album: string;
  /** Why a name was guessed rather than read from the tags. */
  notes: string[];
  /** A rename from the review step, which the copies' tags take (#587). */
  retag?: Retag;
};

/** The library root as it is: artist folders and the album folders in each. */
export type RootSurvey = Map<string, string[]>;

/** A release placed in the library root. */
export type PlacedRelease = Release & {
  artistDir: string;
  albumDir: string;
  artistExists: boolean;
  albumExists: boolean;
  /** Paths (relative to the album folder) already in the library, when the
   * album folder exists. */
  onServer: Set<string>;
  skip: boolean;
};

// --- Files -------------------------------------------------------------------

export function nfc(text: string): string {
  return text.normalize("NFC");
}

/** Never copied: dotfiles (.DS_Store, ._ shadow files), Windows thumbnail and
 * folder files, the Torrent_downloaded_from_*.txt adverts some downloads put
 * in every folder, and whatever the scanner itself skips. */
export function isJunk(name: string): boolean {
  return (
    name.startsWith(".") ||
    ["thumbs.db", "desktop.ini"].includes(name.toLowerCase()) ||
    name.startsWith("Torrent_downloaded_from_") ||
    isJunkName(name)
  );
}

function parentOf(path: string): string {
  const slash = path.lastIndexOf("/");
  return slash === -1 ? "" : path.slice(0, slash);
}

function baseName(path: string): string {
  return path.slice(path.lastIndexOf("/") + 1);
}

/** Whether `inner` is `outer` or inside it, as folder paths relative to the
 * chosen folder ("" is the chosen folder). */
function within(inner: string, outer: string): boolean {
  return outer === "" || inner === outer || inner.startsWith(`${outer}/`);
}

/** Every ancestor folder of `folder`, nearest first, ending with "". */
function ancestors(folder: string): string[] {
  const out: string[] = [];
  let current = folder;
  while (current !== "") {
    current = parentOf(current);
    out.push(current);
  }
  return out;
}

// --- Names -------------------------------------------------------------------

// Characters that break a folder name on some filesystem the library might
// end up on. ':' becomes '_', as it already has for names in real libraries.
// Control characters are among them, so the range is meant.
// oxlint-disable-next-line no-control-regex
const UNSAFE_CHARACTERS = /[/\\:*?"<>|\u0000-\u001f]/g;
const TYPOGRAPHIC: Record<string, string> = { "‘": "'", "’": "'", "“": '"', "”": '"', "‐": "-", "–": "-" };
// ext4 allows 255 bytes per name; this leaves room for a temporary suffix.
const MAX_NAME_BYTES = 200;

/** A tag value made safe to use as one folder name. */
export function folderName(name: string, fallback: string): string {
  let cleaned = nfc(name).replace(UNSAFE_CHARACTERS, "_").split(/\s+/).filter(Boolean).join(" ");
  // A leading dot hides the folder, and the scan skips hidden folders, so
  // "...And Justice for All" would never show up.
  cleaned = cleaned.replace(/^[. ]+/, "").replace(/[. ]+$/, "");
  while (new TextEncoder().encode(cleaned).length > MAX_NAME_BYTES) cleaned = [...cleaned].slice(0, -1).join("").trimEnd();
  return cleaned || fallback;
}

/** Two names that should share a folder: "Young The Giant" and "Young the
 * Giant", or "Tell Me I’m Pretty" with a curly apostrophe and a straight one. */
export function matchKey(name: string): string {
  return folderName(
    name.replace(/[‘’“”‐–]/g, (c) => TYPOGRAPHIC[c] ?? c),
    "",
  ).toLowerCase();
}

const SCENE_GROUP = /(?<=[\])])-[A-Za-z0-9]+$/; // "...[FLAC-24Bit]-Sc4r3cr0w"
const BRACKETED = /\s*[[{][^\]}]*[\]}]/g; // "[2026]", "[Hi-Res]", "{WEB}"
const RELEASE_DETAILS =
  /\s*\((?:(?:19|20)\d\d|[^)]*\b(?:flac|mp3|aac|alac|wav|web|cd|vinyl|v0|320|hi-?res|\d+\s*-?\s*bits?|\d+(?:\.\d+)?\s*khz)\b[^)]*)\)/gi;
const LEADING_YEAR = /^(?:19|20)\d\d\s*[-.]\s*/;

function trimChars(text: string, chars: string): string {
  let start = 0;
  let end = text.length;
  while (start < end && chars.includes(text[start]!)) start++;
  while (end > start && chars.includes(text[end - 1]!)) end--;
  return text.slice(start, end);
}

/** [artist, album] from a download's folder name, for files with no tags.
 * The artist is "" when the name doesn't carry one. */
export function parseFolderName(name: string): [string, string] {
  if (!name.includes(" ") && (name.includes("-") || name.includes("_"))) {
    // Scene style: Cage_The_Elephant-Thank_You_Happy_Birthday-2011-FLAC
    const parts = name.split("-").map((part) => part.replaceAll("_", " ").trim());
    return parts.length > 1 ? [parts[0]!, parts[1]!] : ["", parts[0]!];
  }
  let cleaned = name.replace(SCENE_GROUP, "").replace(BRACKETED, "").replace(RELEASE_DETAILS, "");
  cleaned = trimChars(cleaned.split(/\s+/).filter(Boolean).join(" ").replace(LEADING_YEAR, ""), " -.");
  const separator = cleaned.indexOf(" - ");
  if (separator === -1) return ["", cleaned];
  const artist = cleaned.slice(0, separator).trim();
  const album = trimChars(
    cleaned
      .slice(separator + 3)
      .trim()
      .replace(LEADING_YEAR, ""),
    " -.",
  );
  return [artist, album];
}

const FEATURING = /\s+(?:feat\.?|ft\.?|featuring)\s.*$|\s+\((?:feat\.?|ft\.?|featuring)\s.*$|\s*;.*$/i;

/** "JPEGMAFIA feat. Danny Brown" and "JPEGMAFIA;Danny Brown" are JPEGMAFIA's tracks. */
export function mainArtist(artist: string): string {
  return artist.replace(FEATURING, "").trim();
}

/** The value at least half the tracks agree on, or "". Ties go to the value
 * seen first. */
export function mostCommon(values: string[], trackCount: number): string {
  const counts = new Map<string, number>();
  for (const value of values) if (value) counts.set(value, (counts.get(value) ?? 0) + 1);
  let best = "";
  let bestCount = 0;
  for (const [value, count] of counts) {
    if (count > bestCount) [best, bestCount] = [value, count];
  }
  return bestCount * 2 >= trackCount ? best : "";
}

function nameRelease(files: ChosenFile[], folderLabel: string): { artist: string; album: string; notes: string[] } {
  const rows = files.filter((f) => isAudioFile(f.path)).map((f) => f.tags ?? {});
  const count = rows.length;
  const [folderArtist, folderAlbum] = parseFolderName(folderLabel);
  const notes: string[] = [];

  let artist = mostCommon(
    rows.map((r) => mainArtist(r.albumArtist ?? "")),
    count,
  );
  artist ||= mostCommon(
    rows.map((r) => mainArtist(r.artist ?? "")),
    count,
  );
  if (!artist) {
    if (rows.some((r) => r.artist)) {
      artist = "Various Artists";
      notes.push("the tracks name different artists and no album artist");
    } else if (folderArtist) {
      artist = folderArtist;
      notes.push("no artist tags, so the artist comes from the folder name");
    } else {
      artist = "Unknown Artist";
      notes.push("no artist in the tags or the folder name");
    }
  }

  let album = mostCommon(
    rows.map((r) => r.album ?? ""),
    count,
  );
  if (!album) {
    const titles = new Map<string, number>();
    for (const r of rows) if (r.album) titles.set(r.album, (titles.get(r.album) ?? 0) + 1);
    if (titles.size > 0) {
      album = [...titles].sort((a, b) => b[1] - a[1])[0]![0];
      notes.push(`the tracks carry ${titles.size} different album titles`);
    } else {
      album = folderAlbum || folderLabel;
      notes.push("no album tags, so the album comes from the folder name");
    }
  }
  return { artist, album, notes };
}

// --- Finding albums ----------------------------------------------------------

const DISC_FOLDER = /^(?:cd|disc|disk)\s*[-_.]?\s*\d+\b/i;

/** The files under a chosen folder that are worth copying: nothing whose
 * own name or any of whose folders is junk. */
export function keptFiles(files: ChosenFile[]): ChosenFile[] {
  return files.filter((f) => !f.path.split("/").some(isJunk));
}

/** The order a folder walk meets files in: a folder's own files before its
 * subfolders', each level by name. When tracks disagree on a tag, the first
 * one wins a tie, so an album's top-level tracks speak before a bonus disc's. */
export function walkOrder(a: string, b: string): number {
  const left = a.split("/");
  const right = b.split("/");
  for (let i = 0; i < Math.min(left.length, right.length); i++) {
    if (left[i] === right[i]) continue;
    const leftIsFile = i === left.length - 1;
    const rightIsFile = i === right.length - 1;
    if (leftIsFile !== rightIsFile) return leftIsFile ? -1 : 1;
    return left[i]! < right[i]! ? -1 : 1;
  }
  return left.length - right.length;
}

/** An album folder inside another one is part of it: copy the outer one whole. */
function outermost(roots: Set<string>): Set<string> {
  return new Set([...roots].filter((root) => ![...roots].some((other) => other !== root && within(root, other))));
}

/** Every album in one chosen folder: a single album, an artist's folder of
 * albums, or a downloads folder holding several releases. */
export function findReleases(chosen: ChosenFolder, folderIndex: number): Release[] {
  const files = keptFiles(chosen.files);
  const withAudio = new Set(files.filter((f) => isAudioFile(f.path)).map((f) => parentOf(f.path)));

  // A folder of tracks belongs to the album above it when that folder has
  // tracks too (a bonus EP inside the album) or when it's a disc.
  const albumFolder = (folder: string): string => {
    let current = folder;
    while (current !== "" && (withAudio.has(parentOf(current)) || DISC_FOLDER.test(baseName(current)))) current = parentOf(current);
    return current;
  };

  const group = (roots: Set<string>): Release[] => {
    const byRoot = new Map<string, ChosenFile[]>();
    for (const file of files) {
      const folder = parentOf(file.path);
      const root = [folder, ...ancestors(folder)].find((candidate) => roots.has(candidate));
      if (root === undefined) continue;
      const list = byRoot.get(root) ?? [];
      list.push(file);
      byRoot.set(root, list);
    }
    return [...byRoot.keys()].sort().map((source) => {
      const releaseFiles = byRoot.get(source)!.sort((a, b) => walkOrder(a.path, b.path));
      const label = source === "" ? chosen.name : baseName(source);
      return { folder: folderIndex, source, files: releaseFiles, ...nameRelease(releaseFiles, label) };
    });
  };

  const roots = outermost(new Set([...withAudio].map(albumFolder)));
  const releases = group(roots);
  const merged = mergeSplitAlbums(roots, releases);
  return sameSet(merged, roots) ? releases : group(merged);
}

function sameSet(a: Set<string>, b: Set<string>): boolean {
  return a.size === b.size && [...a].every((x) => b.has(x));
}

/** An album split across sibling folders that aren't named like discs
 * ("Part One", "Part Two") tags as the same album twice. Their shared parent
 * becomes the album instead, as long as nothing else lives there. */
function mergeSplitAlbums(roots: Set<string>, releases: Release[]): Set<string> {
  const byName = new Map<string, Release[]>();
  for (const release of releases) {
    const key = `${matchKey(release.artist)}\u0000${matchKey(release.album)}`;
    byName.set(key, [...(byName.get(key) ?? []), release]);
  }
  let merged = new Set(roots);
  for (const group of byName.values()) {
    const parents = new Set(group.map((release) => parentOf(release.source)));
    if (group.length < 2 || parents.size !== 1 || group.some((release) => release.source === "")) continue;
    const parent = [...parents][0]!;
    const members = new Set(group.map((release) => release.source));
    const othersUnderParent = [...roots].some((root) => !members.has(root) && root !== parent && within(root, parent));
    if (!othersUnderParent) merged = new Set([...[...merged].filter((root) => !members.has(root)), parent]);
  }
  return outermost(merged);
}

// --- Placing -----------------------------------------------------------------

/** Where each release goes in the library root, reusing an artist or album
 * folder that's already there under a slightly different spelling. Asks
 * `contents` only for album folders that already exist. */
export function place(
  releases: Release[],
  survey: RootSurvey,
  contents: (destination: string) => string[],
  skipped: (release: Release) => boolean = () => false,
): PlacedRelease[] {
  const artistByKey = new Map([...survey.keys()].map((artist) => [matchKey(artist), artist]));
  return releases.map((release) => {
    const existingArtist = artistByKey.get(matchKey(release.artist));
    const artistDir = existingArtist ?? folderName(release.artist, "Unknown Artist");
    const albums = existingArtist ? (survey.get(existingArtist) ?? []) : [];
    const existingAlbum = new Map(albums.map((album) => [matchKey(album), album])).get(matchKey(release.album));
    const albumDir = existingAlbum ?? folderName(release.album, "Unknown Album");
    const onServer = existingAlbum ? new Set(contents(`${artistDir}/${albumDir}`).map(nfc)) : new Set<string>();
    return {
      ...release,
      artistDir,
      albumDir,
      artistExists: existingArtist !== undefined,
      albumExists: existingAlbum !== undefined,
      onServer,
      skip: skipped(release),
    };
  });
}

/** A file's path relative to its release's album folder. */
export function relativeToRelease(release: Release, file: ChosenFile): string {
  return nfc(release.source === "" ? file.path : file.path.slice(release.source.length + 1));
}

/** Groups of releases (by index) that would land in the same album folder.
 * Skipped releases don't count. */
export function collisions(releases: PlacedRelease[]): number[][] {
  const byDestination = new Map<string, number[]>();
  releases.forEach((release, index) => {
    if (release.skip) return;
    const key = `${matchKey(release.artistDir)}\u0000${matchKey(release.albumDir)}`;
    byDestination.set(key, [...(byDestination.get(key) ?? []), index]);
  });
  return [...byDestination.values()].filter((indexes) => indexes.length > 1);
}
