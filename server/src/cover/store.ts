import { spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { access, mkdir, readdir, readFile, rename, stat, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { DATA_DIR } from "../config.js";
import { FFMPEG_PATH } from "../mediaBinaries.js";
import { pipedImageInput } from "../media/pipedImage.js";
import { runMediaTask } from "../media/queue.js";

export type CoverSize = "thumb" | "full";

// Two derived sizes; the original bytes are deliberately not retained.
//
// Embedded art in the wild is routinely 3000px and several megabytes, which
// would make the cover cache larger than the entire rest of the app's data for
// a UI whose biggest cover is 255 CSS px. 512 serves that at 2x DPI with room
// to spare.
//
// 'thumb' was 128, sized against CSS pixels — 75px similarity thumbnails,
// 44px graph nodes — which is the whole reason art looked soft: a 2x display
// asks for 150 and 88 *device* pixels, and the graph's texture atlas asks for
// more still, since a node's cover keeps growing as the camera zooms in. 256
// is the smallest size that covers all three honestly, and it exactly matches
// the atlas cell Canvas.tsx forces, so a cover reaching the graph is resampled
// once (here) rather than twice. Deep zoom (past roughly a 3x camera) does
// magnify it — the alternative is 4x the atlas memory for a view nobody sits
// at, and sigma holds every visible cover in that atlas at once.
//
// If a genuine need for originals appears (exporting art, a full-screen cover
// view), that is a third size here, not a change to this policy.
const SIZES: Record<CoverSize, number> = { thumb: 256, full: 512 };

export const CACHE_DIR = path.join(DATA_DIR, "covers");

export function hashBytes(bytes: Buffer): string {
  return createHash("sha1").update(bytes).digest("hex");
}

// Sharded by hash prefix so the cache directory stays navigable — a library
// with thousands of albums otherwise puts thousands of entries in one folder,
// which some filesystems handle poorly and every file manager handles badly.
//
// The top level is the pixel bound, not the size *name*: raising 'thumb' from
// 128 to 256 under a name-keyed path would have left every already-cached
// cover serving its old 128px file forever, since isCached() tests existence
// and a cover that never changes is never re-encoded. Naming the directory
// after what is actually in it makes a ladder change self-invalidating —
// the new size is simply a cache miss — and evict.ts's sweepCoverCache()
// finds what the old ladder left behind (any numeric-named directory here
// counts, not just the two sizes above) since it walks the whole tree
// rather than trusting SIZES to enumerate what's on disk.
export function cachePath(hash: string, size: CoverSize): string {
  return path.join(CACHE_DIR, String(SIZES[size]), hash.slice(0, 2), `${hash}.jpg`);
}

export async function isCached(hash: string, size: CoverSize): Promise<boolean> {
  try {
    await access(cachePath(hash, size));
    return true;
  } catch {
    return false;
  }
}

// Resizes through ffmpeg rather than an image library.
//
// ffmpeg is already a hard dependency of this server (it backs
// GET /files/:id/stream) and M10 already has to bundle it per platform. Adding
// sharp would mean a *second* native module to package, and better-sqlite3's
// is already the known-hard part of cross-platform packaging. One less native
// dependency is worth a process spawn per cover on a path that only runs when
// a file is new or changed.
//
// force_original_aspect_ratio=decrease bounds the longest edge without
// distorting or cropping, so non-square art (singles, some vinyl scans)
// survives intact.
//
// `inputArgs` come from pipedImageInput (media/pipedImage.ts), which has
// already checked the bytes are a picture ffmpeg may read.
function resize(input: Buffer, inputArgs: string[], maxEdge: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const ffmpeg = spawn(FFMPEG_PATH, [
      "-hide_banner",
      "-loglevel",
      "error",
      ...inputArgs,
      "-vf",
      `scale=${maxEdge}:${maxEdge}:force_original_aspect_ratio=decrease`,
      "-frames:v",
      "1",
      "-f",
      "mjpeg",
      "-q:v",
      "4",
      "pipe:1",
    ]);

    const chunks: Buffer[] = [];
    let stderr = "";

    ffmpeg.stdout.on("data", (chunk: Buffer) => chunks.push(chunk));
    ffmpeg.stderr.on("data", (chunk: Buffer) => {
      stderr += chunk.toString();
    });
    ffmpeg.on("error", reject);
    ffmpeg.on("close", (code) => {
      if (code !== 0 || chunks.length === 0) {
        reject(new Error(`ffmpeg failed to decode cover art (exit ${code}): ${stderr.trim()}`));
        return;
      }
      resolve(Buffer.concat(chunks));
    });

    // A truncated or non-image blob makes ffmpeg exit before draining stdin,
    // which surfaces as EPIPE here rather than as the decode error above.
    // Swallow it; the close handler reports the real reason.
    ffmpeg.stdin.on("error", () => {});
    ffmpeg.stdin.end(input);
  });
}

// Issue #551: the server sweeps away cached covers no cover_art row names
// (evict.ts), and every writer here stores the file first and records its
// row after (recordCover, extract.ts). In between, a file nothing names yet
// is exactly what the sweep looks for, and a manual cover lives only in this
// cache, so a sweep that removed it then would lose it for good. storeCover
// holds its hash from before its first await until an hour after it
// returns, and the sweep leaves a held hash alone. Both sides check and
// register in one synchronous step, so either the sweep sees the hold, or
// storeCover sees the sweep's removal under way, waits for it, and finds the
// file gone (isCached), so it writes it again from the bytes it was given.
//
// Monotonic time, not the wall clock: a Raspberry Pi has no clock of its
// own and can boot hours or days behind until NTP puts it right, and a jump
// like that mustn't let a hold lapse early.
const writing = new Map<string, number>();
const lastWritten = new Map<string, number>();
const removals = new Map<string, Promise<unknown>>();

/** How long after storeCover returns its hash stays held: far longer than
 *  any caller takes to record the row (none awaits anything in between). */
export const HOLD_AFTER_WRITE_MS = 60 * 60_000;

function hold(hash: string): () => void {
  writing.set(hash, (writing.get(hash) ?? 0) + 1);
  return () => {
    const left = (writing.get(hash) ?? 1) - 1;
    if (left > 0) writing.set(hash, left);
    else writing.delete(hash);
    // Deleted and set again so the map stays in write order, oldest first,
    // and forgetting what has lapsed stops at the first that hasn't.
    const now = performance.now();
    lastWritten.delete(hash);
    lastWritten.set(hash, now);
    for (const [written, at] of lastWritten) {
      if (now - at < HOLD_AFTER_WRITE_MS) break;
      lastWritten.delete(written);
    }
  };
}

function held(hash: string, now: number): boolean {
  if (writing.has(hash)) return true;
  const at = lastWritten.get(hash);
  return at !== undefined && now - at < HOLD_AFTER_WRITE_MS;
}

/** Whether storeCover is writing this cover or wrote it in the last hour. */
export function coverHeld(hash: string): boolean {
  return held(hash, performance.now());
}

export type CopyRemoval = "removed" | "held" | "named" | "gone";

/** For the sweep (evict.ts): removes one cached copy of a cover, unless
 *  storeCover is writing that cover or wrote it in the last hour ("held"),
 *  or `stillNamed` says a cover_art row names it now ("named"). "gone" is a
 *  file someone else removed first. Any other error from unlink throws. */
export async function removeCoverCopy(hash: string, filePath: string, stillNamed: () => boolean): Promise<CopyRemoval> {
  if (held(hash, performance.now())) return "held";
  if (stillNamed()) return "named";
  const removal = unlink(filePath);
  removals.set(hash, removal);
  try {
    await removal;
    return "removed";
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return "gone";
    throw err;
  } finally {
    if (removals.get(hash) === removal) removals.delete(hash);
  }
}

// Writes both derived sizes for a blob and returns its hash. Idempotent: art
// already in the cache is not re-encoded, which is what makes a re-scan of an
// unchanged library cheap.
//
// Each size lands via a temp file and a rename rather than a direct write to
// its final path. Writing in place published a partially-written file at the
// name readers look for: readCover would serve a truncated JPEG (a 200 the
// browser cannot decode, which the UI can only report as missing art), and
// isCached — which tests existence, not completeness — would see that partial
// file and skip re-encoding it, so the truncation stuck until the cache was
// cleared by hand. rename within the same directory is atomic, so a concurrent
// reader sees either no file (404, already a handled state) or the whole thing.
//
// Bytes that aren't a picture ffmpeg may read throw NotAPictureError before
// anything runs (#477). `fromLibrary` is for art a scan found in a music file
// or its folder, which may be another image format; see media/pipedImage.ts.
export async function storeCover(bytes: Buffer, options: { fromLibrary?: boolean } = {}): Promise<string> {
  const inputArgs = pipedImageInput(bytes, options.fromLibrary ? "library" : "outside");
  const hash = hashBytes(bytes);
  // Before any await: see hold() above.
  const release = hold(hash);
  try {
    // A sweep already removing a copy of this cover finishes first, so the
    // isCached checks below see what's really left.
    await removals.get(hash)?.catch(() => {});

    for (const size of Object.keys(SIZES) as CoverSize[]) {
      if (await isCached(hash, size)) continue;
      const target = cachePath(hash, size);
      await mkdir(path.dirname(target), { recursive: true });

      // Same directory as the target: rename is only atomic within a
      // filesystem, and the uuid keeps two concurrent writers of the same
      // hash from colliding on the temp name itself.
      const temp = `${target}.${randomUUID()}.tmp`;
      try {
        // Issue #111: never playback — this runs during a scan, an
        // enrichment job, or a manual upload, so it always takes the media
        // queue's "background" lane.
        await writeFile(temp, await runMediaTask("background", () => resize(bytes, inputArgs, SIZES[size])));
        await rename(temp, target);
      } catch (err) {
        // The sweep never removes a .tmp (it can't tell one still being
        // written from one left behind), so this one is removed here.
        await unlink(temp).catch(() => {});
        throw err;
      }
    }

    return hash;
  } finally {
    release();
  }
}

// Every copy of one cover already on disk, whatever size directory it landed
// in — including directories a superseded ladder wrote (`covers/full/`,
// `covers/thumb/`). Sorted largest file first, which for the same image at
// different bounds is the same order as largest *dimensions* first.
async function existingCopies(hash: string): Promise<string[]> {
  let sizeDirs: string[];
  try {
    sizeDirs = (await readdir(CACHE_DIR, { withFileTypes: true }))
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name);
  } catch {
    return []; // no cache directory yet
  }

  const copies: { path: string; bytes: number }[] = [];
  for (const dir of sizeDirs) {
    const candidate = path.join(CACHE_DIR, dir, hash.slice(0, 2), `${hash}.jpg`);
    try {
      copies.push({ path: candidate, bytes: (await stat(candidate)).size });
    } catch {
      // This size was never written for this hash. Normal.
    }
  }

  return copies.sort((a, b) => b.bytes - a.bytes).map((copy) => copy.path);
}

// Re-derives one missing size from the largest copy of that cover already
// cached. What makes a change to the size ladder above a plain cache miss
// rather than a migration: the original bytes are gone, but a 512px copy is a
// perfectly good source for a 256px one, so nothing has to re-read the audio
// files (the backfill this project has had to write four times already — see
// recompute.ts's B-1 note).
//
// Two things it does not try to be clever about. If the only surviving copy is
// *smaller* than the size being asked for, this upscales it — the result is no
// blurrier than what the same cache was already serving, and a rescan of the
// file writes the real thing. And when a legacy copy happens to already be at
// the requested bound (the old ladder's 512 answering a request for 512), it is
// re-encoded rather than copied, which costs one generation of JPEG loss on a
// one-time path. Detecting that would mean trusting a directory name to
// describe its contents, which is exactly the assumption the pixel-named paths
// above exist to stop making.
async function deriveSize(hash: string, size: CoverSize): Promise<Buffer | null> {
  const [largest] = await existingCopies(hash);
  if (!largest) return null;

  const target = cachePath(hash, size);
  if (path.resolve(largest) === path.resolve(target)) return null; // the miss *is* this file

  let derived: Buffer;
  try {
    const largestBytes = await readFile(largest);
    // Always a JPEG this server wrote, so held to the same rule as an upload.
    const inputArgs = pipedImageInput(largestBytes);
    // Same "background" lane as storeCover above — this fires from
    // readCover() serving a size that hasn't been derived yet, never from
    // a playback path.
    derived = await runMediaTask("background", () => resize(largestBytes, inputArgs, SIZES[size]));
  } catch {
    return null;
  }

  await mkdir(path.dirname(target), { recursive: true });
  const temp = `${target}.${randomUUID()}.tmp`;
  try {
    await writeFile(temp, derived);
    await rename(temp, target);
  } catch {
    await unlink(temp).catch(() => {});
    // Failing to *cache* the derived bytes doesn't make them any less
    // correct — serve them and let the next request try the write again.
  }
  return derived;
}

// Replacing or deleting a manual override leaves its blob on disk with no
// cover_art row pointing at it, and so does a node that goes, taking its
// rows with it; a superseded size ladder leaves its whole directory behind
// (still useful, as deriveSize's source, until it is). evict.ts's
// sweepCoverCache() removes them: the server runs it shortly after it starts
// and after each scan (#551), and `npm --prefix server run sweep:caches`
// shows what it would remove.
export async function readCover(hash: string, size: CoverSize): Promise<Buffer | null> {
  try {
    return await readFile(cachePath(hash, size));
  } catch {
    // Not cached at this size. Either art stored under an older ladder, or a
    // blob someone cleared by hand — both recoverable from another size.
    return await deriveSize(hash, size);
  }
}
