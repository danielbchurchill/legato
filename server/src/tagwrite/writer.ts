import { randomUUID } from "node:crypto";
import { copyFile, open, rename, stat, unlink } from "node:fs/promises";
import path from "node:path";
import { File as TagLibFile } from "node-taglib-sharp";
import { detectFormat, getWriteMarker, setWriteMarker, writeFields, type AudioFormat, type TagFields } from "./fields.js";
import { checkWavCopy } from "./riff.js";

export type WriteResult = { writeId: string; writtenMtime: string };

// Never touches the original file until the very last step. The whole
// point of temp -> fsync -> rename is that a crash at any point before the
// rename leaves the original completely untouched — a real requirement,
// not a nicety: write-back is the only operation in Legato that can
// destroy user data. node-taglib-sharp's own FLAC writer already
// patches in place with reserved padding rather than rewriting whole-file
// (confirmed by reading its source — see flacFile.js's save()); this
// wrapper adds the crash-safety property on top, since that's not
// something to assume any library provides without checking.
//
// Issue #682: a WAV's copy is checked before it replaces the original
// (riff.ts): every chunk but the tag chunks still there byte for byte, and
// the copy readable by music-metadata with what was written. A WAV is the
// one format where the first write moves the audio (TagLib# puts the tag
// chunks before `data`), so that's where a rewrite has the most to lose.
async function atomicWrite(
  filePath: string,
  mutate: (file: TagLibFile) => void,
  check?: (tempPath: string) => Promise<void>,
): Promise<string> {
  const dir = path.dirname(filePath);
  const tempPath = path.join(dir, `.legato-write-${randomUUID()}${path.extname(filePath)}`);

  await copyFile(filePath, tempPath);

  try {
    const file = TagLibFile.createFromPath(tempPath);
    try {
      mutate(file);
      file.save();
    } finally {
      file.dispose();
    }

    const handle = await open(tempPath, "r+");
    try {
      await handle.sync();
    } finally {
      await handle.close();
    }

    if (check) await check(tempPath);
    await rename(tempPath, filePath); // atomic on the same filesystem
  } catch (err) {
    await unlink(tempPath).catch(() => undefined);
    throw err;
  }

  const stats = await stat(filePath);
  return stats.mtime.toISOString();
}

function checkFor(filePath: string, format: AudioFormat, changes: TagFields): ((tempPath: string) => Promise<void>) | undefined {
  return format === "wav" ? (tempPath) => checkWavCopy(filePath, tempPath, changes) : undefined;
}

export async function applyTagWrite(filePath: string, changes: TagFields): Promise<WriteResult> {
  const format = detectFormat(filePath);
  const writeId = randomUUID();

  const writtenMtime = await atomicWrite(
    filePath,
    (file) => {
      writeFields(file.tag, changes, format);
      setWriteMarker(file.tag, format, writeId);
    },
    checkFor(filePath, format, changes),
  );

  return { writeId, writtenMtime };
}

export async function revertTagWrite(
  filePath: string,
  oldValues: TagFields,
): Promise<WriteResult> {
  const format = detectFormat(filePath);
  const writeId = randomUUID();

  const writtenMtime = await atomicWrite(
    filePath,
    (file) => {
      writeFields(file.tag, oldValues, format);
      setWriteMarker(file.tag, format, writeId);
    },
    checkFor(filePath, format, oldValues),
  );

  return { writeId, writtenMtime };
}

// Read back the marker actually on disk right now — used by the watcher
// guard to tell "this change event is our own write settling" apart from
// "someone/something else touched this file."
export function readWriteMarker(filePath: string): string | null {
  const format = detectFormat(filePath);
  const file = TagLibFile.createFromPath(filePath);
  try {
    return getWriteMarker(file.tag, format);
  } finally {
    file.dispose();
  }
}
