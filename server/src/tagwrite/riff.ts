import { open, type FileHandle } from "node:fs/promises";
import { parseFile } from "music-metadata";
import type { TagFields } from "./fields.js";

/* Issue #682: what a tag write may change in a WAV, checked on the written
 * copy before it replaces the original (writer.ts). A WAV is a RIFF file: a
 * 12-byte header, then chunks, each a four-letter ID, a little-endian
 * length and that many bytes, padded to an even length. A DAW's bounce
 * carries chunks nothing else reads (bext, minf, regn, umid, Pro Tools'
 * DGDA) beside fmt and the audio's data chunk. TagLib# rewrites only the
 * chunks tags live in, and this makes sure of it: every other chunk is in
 * the copy in the same order with the same bytes, or the write fails and
 * the original is left as it was. */

export type RiffChunk = { id: string; listType: string | null; offset: number; size: number };

// The chunks TagLib# writes tags into, and the JUNK it pads them with.
const TAG_CHUNKS = new Set(["id3 ", "ID3 ", "ID32", "IDVX"]);
const TAG_LISTS = new Set(["INFO", "MID "]);

function isTagChunk(chunk: RiffChunk): boolean {
  return TAG_CHUNKS.has(chunk.id) || (chunk.id === "LIST" && chunk.listType !== null && TAG_LISTS.has(chunk.listType));
}

async function readAt(handle: FileHandle, offset: number, length: number): Promise<Buffer> {
  const buffer = Buffer.alloc(length);
  const { bytesRead } = await handle.read(buffer, 0, length, offset);
  return buffer.subarray(0, bytesRead);
}

/** The top-level chunks of a RIFF/WAVE file, read from their headers alone,
 *  and whether they run exactly to its end. */
export async function readRiffChunks(
  filePath: string,
): Promise<{ chunks: RiffChunk[]; riffSize: number; fileSize: number; exact: boolean }> {
  const handle = await open(filePath, "r");
  try {
    const fileSize = (await handle.stat()).size;
    const header = await readAt(handle, 0, 12);
    if (header.length < 12 || header.toString("latin1", 0, 4) !== "RIFF" || header.toString("latin1", 8, 12) !== "WAVE") {
      throw new Error("not a RIFF/WAVE file");
    }
    const chunks: RiffChunk[] = [];
    let offset = 12;
    while (offset + 8 <= fileSize) {
      const head = await readAt(handle, offset, 12);
      const id = head.toString("latin1", 0, 4);
      const size = head.readUInt32LE(4);
      const listType = id === "LIST" && size >= 4 && head.length >= 12 ? head.toString("latin1", 8, 12) : null;
      chunks.push({ id, listType, offset, size });
      offset += 8 + size + (size & 1);
    }
    return { chunks, riffSize: header.readUInt32LE(4), fileSize, exact: offset === fileSize };
  } finally {
    await handle.close();
  }
}

/** The chunks a tag write leaves alone: all but the tag chunks and the JUNK
 *  that follows them, which TagLib# resizes as its padding. */
export function keptChunks(chunks: RiffChunk[]): RiffChunk[] {
  const kept: RiffChunk[] = [];
  let afterTags = false;
  for (const chunk of chunks) {
    if (isTagChunk(chunk) || (afterTags && chunk.id === "JUNK")) {
      afterTags = true;
      continue;
    }
    afterTags = false;
    kept.push(chunk);
  }
  return kept;
}

const PIECE = 1 << 20;

async function sameBytes(a: FileHandle, aOffset: number, b: FileHandle, bOffset: number, length: number): Promise<boolean> {
  for (let done = 0; done < length; done += PIECE) {
    const n = Math.min(PIECE, length - done);
    const [x, y] = await Promise.all([readAt(a, aOffset + done, n), readAt(b, bOffset + done, n)]);
    if (x.length !== n || !x.equals(y)) return false;
  }
  return true;
}

function name(chunk: RiffChunk): string {
  return chunk.listType ? `LIST/${chunk.listType}` : chunk.id.trimEnd();
}

/** Throws, saying why, unless `copy` is `original` with only its tag chunks
 *  changed and reads back through music-metadata, the scanner's own reader,
 *  with the title and album the write set. */
export async function checkWavCopy(original: string, copy: string, changes: TagFields): Promise<void> {
  const before = await readRiffChunks(original);
  const after = await readRiffChunks(copy);
  if (!after.exact || after.riffSize !== after.fileSize - 8) throw new Error("The written WAV's chunks don't add up to its length");

  const was = keptChunks(before.chunks);
  const is = keptChunks(after.chunks);
  const order = (chunks: RiffChunk[]) => chunks.map(name).join(", ");
  if (order(was) !== order(is)) throw new Error(`The written WAV's chunks changed: ${order(was)} became ${order(is)}`);

  const a = await open(original, "r");
  const b = await open(copy, "r");
  try {
    for (const [i, chunk] of was.entries()) {
      const other = is[i]!;
      if (chunk.size !== other.size || !(await sameBytes(a, chunk.offset, b, other.offset, 8 + chunk.size))) {
        throw new Error(`The written WAV's ${name(chunk)} chunk isn't the original's`);
      }
    }
  } finally {
    await a.close();
    await b.close();
  }

  let common: Awaited<ReturnType<typeof parseFile>>["common"];
  try {
    ({ common } = await parseFile(copy, { skipCovers: true, duration: false }));
  } catch (err) {
    throw new Error(`The written WAV couldn't be read back: ${err instanceof Error ? err.message : String(err)}`);
  }
  if (changes.title !== undefined && (common.title ?? "") !== changes.title) throw new Error("The written WAV's title didn't read back");
  if (changes.album !== undefined && (common.album ?? "") !== changes.album) throw new Error("The written WAV's album didn't read back");
}
