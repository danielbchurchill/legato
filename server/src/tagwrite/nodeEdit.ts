import { File as TagLibFile } from "node-taglib-sharp";
import type { Database } from "../sqlite.js";
import { stripDiscSuffix } from "../match/albumIdentity.js";
import { creditEvidence, performerEvidence } from "../match/evidence.js";
import { renameCredits, type CreditFields } from "./credits.js";
import { computeDiff, type FieldDiff } from "./diff.js";
import { detectFormat, readFields, unwritableReason, type TagFields } from "./fields.js";

/* Issue #464: an edit to a track, an album or an artist, as the tag writes
 * it takes. A track's fields go to its own files, an album's to every file
 * on it, and an artist's name to every file that credits them, rewritten
 * line by line (credits.ts). Files the writer can't write, or can't read,
 * are left out with the reason, and the rest of the edit goes ahead.
 *
 * Issue #679: and a record label's name, into the label tag of every file
 * of its tracks: the files whose tag names it, and the files of a release
 * whose label came from MusicBrainz because none of them names one
 * (match/edges.ts). Those then name it, and their label is theirs. */

export type NodeEditChanges = TagFields & { name?: string };

type EditableKey = keyof NodeEditChanges;

// What each kind of node's Metadata tab edits (src/panels/useTagEdit.ts).
// "year or release date" is releaseDate: it takes a bare year too, and it's
// the date the scanner reads first (scan/tags.ts).
export const EDITABLE: Record<string, readonly EditableKey[]> = {
  recording: [
    "title",
    "artist",
    "album",
    "albumArtist",
    "releaseDate",
    "trackNo",
    "discNo",
    "genre",
    "bpm",
    "label",
    "releaseType",
  ],
  release: ["album", "albumArtist", "releaseDate", "genre", "label", "releaseType"],
  artist: ["name"],
  label: ["name"],
};

const TEXT_KEYS = new Set<EditableKey>(["title", "artist", "album", "albumArtist", "label", "releaseType", "name"]);
const NUMBER_KEYS = new Set<EditableKey>(["trackNo", "discNo", "bpm"]);
const DATE = /^\d{4}(-\d{2}(-\d{2})?)?$/;

/** The request's changes, checked against what this kind of node edits, or
 *  why they can't be used. */
export function validateChanges(type: string, raw: unknown): { changes: NodeEditChanges } | { error: string } {
  const editable = EDITABLE[type];
  if (!editable) return { error: `a ${type} node has no tags to edit` };
  if (raw == null || typeof raw !== "object" || Array.isArray(raw)) return { error: "changes must be an object" };

  const changes: NodeEditChanges = {};
  for (const [key, value] of Object.entries(raw)) {
    const field = key as EditableKey;
    if (!editable.includes(field)) return { error: `can't edit ${key} on a ${type}` };
    if (TEXT_KEYS.has(field) || field === "releaseDate") {
      if (typeof value !== "string" || value.trim() === "") return { error: `${key} must be text` };
      if (field === "releaseDate" && !DATE.test(value.trim())) return { error: "releaseDate must be YYYY, YYYY-MM or YYYY-MM-DD" };
      (changes as Record<string, unknown>)[field] = value.trim();
    } else if (NUMBER_KEYS.has(field)) {
      if (typeof value !== "number" || !Number.isInteger(value) || value < 1 || value > 9999) {
        return { error: `${key} must be a whole number from 1 to 9999` };
      }
      (changes as Record<string, unknown>)[field] = value;
    } else if (field === "genre") {
      if (!Array.isArray(value) || value.some((g) => typeof g !== "string") || value.length === 0) {
        return { error: "genre must be a list of names" };
      }
      const genres = (value as string[]).map((g) => g.trim()).filter((g) => g !== "");
      if (genres.length === 0) return { error: "genre must be a list of names" };
      changes.genre = genres;
    }
  }
  if (Object.keys(changes).length === 0) return { error: "nothing to change" };
  return { changes };
}

type NodeRow = { id: number; type: string; title: string };
type FileRow = {
  id: number;
  file_path: string;
  recording_node_id: number;
  missing_since: string | null;
  tags_raw: string | null;
  /** For an artist: whether the file's track has an edge to them. */
  linked?: number;
};

type ScannedLabel = { label?: string | null };

// A label tag as the scanner's label lookup compares it (match/edges.ts's
// NODE_LOOKUP_SQL): case and outer spaces aside.
const labelKey = (text: string) => text.trim().toLowerCase();

/** Issue #679: whether a file of one of a label's tracks is the label's to
 *  rename: its tag names the label, or it names none, so its track has the
 *  label from MusicBrainz. A track on two labels (a copy on each, #618)
 *  keeps the copy tagged with the other one. */
function namesLabel(file: FileRow, title: string): boolean {
  let label: string | null | undefined;
  try {
    label = file.tags_raw ? (JSON.parse(file.tags_raw) as ScannedLabel).label : null;
  } catch {
    label = null;
  }
  return label == null || label.trim() === "" || labelKey(label) === labelKey(title);
}

export type PlannedWrite = { fileId: number; filePath: string; tagsRaw: string | null; diff: FieldDiff[] };
export type SkippedFile = { fileId: number; path: string; reason: string };
/** What an edit does to the node's own name: an artist's or an album's new
 *  name, or null when only the album artist changes, which changes the
 *  album's identity but not its title (#465). */
export type RenamePlan = { oldTitle: string; newTitle: string | null };
export type NodeEditPlan = { writes: PlannedWrite[]; skipped: SkippedFile[]; rename: RenamePlan | null };

const FILE_COLUMNS = "f.id, f.file_path, f.recording_node_id, f.missing_since, f.tags_raw";
const PERSON_EDGES = "('performed_by', 'featured_artist', 'produced_by', 'engineered_by')";

function likePattern(text: string): string {
  return `%${text.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
}

/** Every file an edit to `node` writes to, in album order for an album. An
 *  artist's are the files whose tracks credit them, and any other whose
 *  tags carry the name, an ALBUMARTIST credit on someone else's track. */
export function filesForNode(db: Database, node: NodeRow): FileRow[] {
  if (node.type === "recording") {
    return db.prepare(`SELECT ${FILE_COLUMNS} FROM files f WHERE f.recording_node_id = ? ORDER BY f.id`).all(node.id) as FileRow[];
  }
  if (node.type === "release") {
    return db
      .prepare(
        `SELECT DISTINCT ${FILE_COLUMNS} FROM edges e JOIN files f ON f.recording_node_id = e.from_node
          WHERE e.to_node = ? AND e.type = 'appears_on'
          ORDER BY f.disc_no, f.track_no, f.id`,
      )
      .all(node.id) as FileRow[];
  }
  if (node.type === "artist") {
    return db
      .prepare(
        `SELECT ${FILE_COLUMNS}, f.recording_node_id IN (SELECT from_node FROM edges WHERE to_node = ? AND type IN ${PERSON_EDGES}) AS linked
           FROM files f
          WHERE linked OR f.tags_raw LIKE ? ESCAPE '\\'
          ORDER BY f.id`,
      )
      .all(node.id, likePattern(node.title)) as FileRow[];
  }
  if (node.type === "label") {
    const files = db
      .prepare(
        `SELECT DISTINCT ${FILE_COLUMNS} FROM edges e JOIN files f ON f.recording_node_id = e.from_node
          WHERE e.to_node = ? AND e.type = 'released_on'
          ORDER BY f.id`,
      )
      .all(node.id) as FileRow[];
    return files.filter((file) => namesLabel(file, node.title));
  }
  return [];
}

type RawTags = {
  album?: string | null;
  artist?: string | null;
  albumartist?: string | null;
  artists?: string[] | null;
  featuredArtists?: string[] | null;
  producer?: string[] | null;
  engineer?: string[] | null;
  /** The fields the file's path gave rather than its tags (#682). */
  fromPath?: string[] | null;
};

function rawTags(file: FileRow): RawTags {
  try {
    return file.tags_raw ? (JSON.parse(file.tags_raw) as RawTags) : {};
  } catch {
    return {};
  }
}

// What a file credits, from its tags on disk, or from what the last scan
// read when the writer can't open it. Issue #682: a file with no artist tag
// whose folder named its artist credits that, so renaming the artist writes
// the new name as the artist tag the file hadn't got, rather than nothing,
// which the next scan of its folder would undo.
function creditsOnDisk(row: FileRow): CreditFields {
  const format = detectFormat(row.file_path);
  const file = TagLibFile.createFromPath(row.file_path);
  try {
    const { performers, artists, albumArtist, producer, engineer } = readFields(file.tag, format);
    const scanned = rawTags(row);
    const fromPath = performers.length === 0 && scanned.artist && scanned.fromPath?.includes("artist") ? [scanned.artist] : null;
    return { performers: fromPath ?? performers, artists, albumArtist, producer, engineer };
  } finally {
    file.dispose();
  }
}

function creditsScanned(tags: RawTags): CreditFields {
  return {
    performers: tags.artist ? [tags.artist] : [],
    artists: tags.artists ?? [],
    albumArtist: tags.albumartist ?? "",
    producer: tags.producer ?? [],
    engineer: tags.engineer ?? [],
  };
}

function renameFor(db: Database, file: FileRow, credits: CreditFields, from: string, to: string): TagFields {
  const tags = rawTags(file);
  const performers = performerEvidence(db, file.recording_node_id, tags);
  return renameCredits(credits, from, to, performers, creditEvidence(db, file.recording_node_id, performers));
}

function message(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/** The writes an edit takes, file by file, with only what differs from each
 *  file's tags on disk, and the files left out. */
export function planNodeEdit(db: Database, node: NodeRow, changes: NodeEditChanges): NodeEditPlan {
  const { name, ...fields } = changes;
  const writes: PlannedWrite[] = [];
  const skipped: SkippedFile[] = [];

  for (const file of filesForNode(db, node)) {
    const unwritable = unwritableReason(file.file_path);
    if (node.type === "artist" && name != null) {
      // The name search also finds it inside other names and titles ("Low"
      // in "Below"). Going by what the last scan read, a file that doesn't
      // credit them is passed over without opening it, unless its track is
      // linked to them; one the writer can't open only counts if it does.
      const credits = Object.keys(renameFor(db, file, creditsScanned(rawTags(file)), node.title, name)).length > 0;
      if (!credits && (!file.linked || unwritable || file.missing_since)) continue;
    }
    if (file.missing_since) {
      skipped.push({ fileId: file.id, path: file.file_path, reason: "The file is missing" });
      continue;
    }
    if (unwritable) {
      skipped.push({ fileId: file.id, path: file.file_path, reason: unwritable });
      continue;
    }
    try {
      const wanted =
        node.type === "artist" && name != null
          ? renameFor(db, file, creditsOnDisk(file), node.title, name)
          : node.type === "label" && name != null
            ? { label: name }
            : node.type === "release" && fields.album != null
              ? { ...fields, album: withDiscSuffix(fields.album, rawTags(file).album) }
              : fields;
      if (Object.keys(wanted).length === 0) continue;
      const diff = computeDiff(file.file_path, wanted);
      if (diff.length > 0) writes.push({ fileId: file.id, filePath: file.file_path, tagsRaw: file.tags_raw, diff });
    } catch (err) {
      skipped.push({ fileId: file.id, path: file.file_path, reason: `Its tags couldn't be read: ${message(err)}` });
    }
  }

  return { writes, skipped, rename: renamePlan(node, changes) };
}

/** An album's title is its files' ALBUM tag without a disc suffix (#465's
 *  stripDiscSuffix), and a file with no disc tag takes its disc number from
 *  the suffix. So a new title keeps each file's own suffix: "Farewells &
 *  Fantasies (disc 2)" retitled is "<new title> (disc 2)", and stays disc 2
 *  of the same album. Add music's rename writes it too (import/retag.ts). */
export function withDiscSuffix(title: string, current: string | null | undefined): string {
  const tag = (current ?? "").trim();
  const bare = stripDiscSuffix(tag).title;
  return bare !== tag && tag.startsWith(bare) ? title + tag.slice(bare.length) : title;
}

// An artist's or a label's new name and an album's new title rename the
// node itself; an album artist is part of an album's identity (#465), so
// changing it moves the album's keys (rename.ts) even with the title
// unchanged.
function renamePlan(node: NodeRow, changes: NodeEditChanges): RenamePlan | null {
  if ((node.type === "artist" || node.type === "label") && changes.name != null && changes.name !== node.title) {
    return { oldTitle: node.title, newTitle: changes.name };
  }
  if (node.type !== "release") return null;
  const newTitle = changes.album != null && changes.album !== node.title ? changes.album : null;
  if (newTitle == null && changes.albumArtist == null) return null;
  return { oldTitle: node.title, newTitle };
}
