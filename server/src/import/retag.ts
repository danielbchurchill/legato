import { open } from "node:fs/promises";
import { parseFile } from "music-metadata";
import { File as TagLibFile } from "node-taglib-sharp";
import { stripDiscSuffix } from "../match/albumIdentity.js";
import { renameCredits } from "../tagwrite/credits.js";
import { detectFormat, readFields, unwritableReason, writeFields, type AudioFormat, type TagFields } from "../tagwrite/fields.js";

/* Issue #587: a rename in add music's review step, written into the copies'
 * tags. The plan names an album from its tags (plan.ts), and the scan after
 * the copy reads the tags, not the folders, so a rename that only moved the
 * album to a new folder came undone the first time the library showed it.
 *
 * Each copy is renamed while it's still at its temporary name, after its
 * bytes have all arrived and before it's linked into its album folder
 * (session.ts). So the copy only ever appears with the new names: the
 * watcher and the scan never read it under the old ones, and nothing on the
 * person's own computer is touched. The temporary name has no extension (an
 * audio name would have the watcher read it half-written), so the file is
 * opened as the format its target names.
 *
 * The fields are tagwrite's (fields.ts), each written where music-metadata,
 * the scanner's reader, looks for it, and read back through music-metadata
 * afterwards. It doesn't go through writer.ts's applyTagWrite, which is for
 * files already in the library: it needs a path with an audio extension,
 * copies the file to a hidden one beside it that the watcher can pick up,
 * and stamps the write marker the watcher's guard matches against a library
 * row these copies don't have yet. */

/** What a rename changes: the artist from the name the plan read to the one
 * the person typed, the album to its new title. */
export type Retag = { artist?: { from: string; to: string }; album?: string };

// TagLib# picks a format by extension, or by this when there isn't one.
const MIME_TYPE: Record<AudioFormat, string> = { flac: "taglib/flac", mp3: "taglib/mp3", mp4: "taglib/m4a" };

function message(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

// The rule tagwrite/nodeEdit.ts's withDiscSuffix keeps for an album retitled
// from its details: a file whose album tag ends "(disc 2)" keeps the suffix,
// so it stays disc 2 of the renamed album (#465's stripDiscSuffix).
function keepDiscSuffix(title: string, current: string): string {
  const tag = current.trim();
  const bare = stripDiscSuffix(tag).title;
  return bare !== tag && tag.startsWith(bare) ? title + tag.slice(bare.length) : title;
}

/** The fields a rename writes to one file, given its tags as they are, with
 * only what differs. An artist rename is the details panel's (#464,
 * tagwrite/credits.ts): each credit line that names the old artist has that
 * part renamed and the rest left as it was, so "X feat. Y" keeps Y and a
 * track by someone else keeps its artist. The album artist is the new name
 * on every file, and a track with no artist at all gets it as its artist
 * too. An album rename is the new title on every file. */
export function retagChanges(current: Required<TagFields>, retag: Retag): TagFields {
  const changes: TagFields = {};
  if (retag.artist) {
    const { from, to } = retag.artist;
    // No MusicBrainz evidence for a file the library hasn't seen yet, the
    // same as the scanner's first read of it.
    Object.assign(changes, renameCredits(current, from, to, [], []));
    if (current.performers.length === 0) changes.artist = to;
    changes.albumArtist = to;
  }
  if (retag.album !== undefined) changes.album = keepDiscSuffix(retag.album, current.album);
  for (const key of Object.keys(changes) as (keyof TagFields)[]) {
    if (String(changes[key]) === String(current[key])) delete changes[key];
  }
  return changes;
}

// The names the library shows, read back through music-metadata as the scan
// will read them. A field TagLib# wrote somewhere music-metadata doesn't
// look would otherwise come undone in the library without a word.
async function readBack(filePath: string, changes: TagFields): Promise<string | null> {
  let common: Awaited<ReturnType<typeof parseFile>>["common"];
  try {
    ({ common } = await parseFile(filePath, { skipCovers: true, duration: false }));
  } catch (err) {
    return `Their tags couldn't be read back: ${message(err)}`;
  }
  const wrong: string[] = [];
  if (changes.album !== undefined && (common.album ?? "") !== changes.album) wrong.push("album");
  if (changes.albumArtist !== undefined && (common.albumArtist ?? "") !== changes.albumArtist) wrong.push("album artist");
  if (changes.artist !== undefined && (common.artist ?? "") !== changes.artist) wrong.push("artist");
  return wrong.length === 0 ? null : `The ${wrong.join(" and ")} didn't read back as written`;
}

/** Writes a rename into a copy at `filePath`, a temporary name with no
 * extension, as the format `target` names. Answers null once the new names
 * are written and read back, or why the copy still carries the old ones.
 * Never throws: the copy goes ahead either way. */
export async function retagCopy(filePath: string, target: string, retag: Retag): Promise<string | null> {
  const unwritable = unwritableReason(target);
  if (unwritable) return unwritable;
  const format = detectFormat(target);
  let changes: TagFields;
  try {
    const file = TagLibFile.createFromPath(filePath, MIME_TYPE[format]);
    try {
      changes = retagChanges(readFields(file.tag, format), retag);
      if (Object.keys(changes).length === 0) return null;
      writeFields(file.tag, changes, format);
      file.save();
    } finally {
      file.dispose();
    }
    const handle = await open(filePath, "r+");
    try {
      await handle.sync();
    } finally {
      await handle.close();
    }
  } catch (err) {
    return `Their tags couldn't be written: ${message(err)}`;
  }
  return readBack(filePath, changes);
}
