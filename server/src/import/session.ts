import { randomBytes } from "node:crypto";
import { constants, realpathSync, statfsSync } from "node:fs";
import { chmod, copyFile, link, lstat, mkdir, open, stat, unlink, utimes } from "node:fs/promises";
import path from "node:path";
import type { Readable } from "node:stream";
import { isAudioFile } from "../scan/walk.js";
import { retagCopy, type Retag } from "./retag.js";

// Writing the files an import plan placed (#532), the second step of
// adding music from the desktop app (#530). routes/import.ts holds the
// sessions; this file writes one file at a time and never overwrites one.

/** One file a session will write: its target relative to the root, with
 * forward slashes, the size the plan said it has, and the rename from the
 * review step its tags take (#587), if any. */
export type SessionFile = { target: string; size: number; retag?: Retag };

export type ImportSession = {
  id: string;
  rootId: number;
  rootPath: string;
  /** The root's real path, so a target can be held inside it after symlinks. */
  rootReal: string;
  files: SessionFile[];
  /** Index → how the file ended up: written now, or already there. */
  done: Map<number, "copied" | "already_there">;
  /** Index → why a copied file still carries the names it was tagged with,
   * when its album was renamed and the new names couldn't be written. */
  untagged: Map<number, string>;
  inFlight: Set<number>;
  lastActivity: number;
  closed: boolean;
};

export class ImportFileError extends Error {
  constructor(
    readonly status: number,
    readonly reason: string,
    message: string,
  ) {
    super(message);
  }
}

// What's kept free on the root's disk after an import: a nearly full disk
// is how a library drive ends up with a scan or a waveform cache failing.
export const FREE_SPACE_HEADROOM_BYTES = 256 * 1024 * 1024;

/** Bytes free to this process on the disk holding `folder`, or null when the
 * system won't say. */
export function freeBytes(folder: string): number | null {
  try {
    const info = statfsSync(folder);
    return Number(info.bavail) * Number(info.bsize);
  } catch {
    return null;
  }
}

export function newSession(rootId: number, rootPath: string, files: SessionFile[], now = Date.now()): ImportSession {
  return {
    id: randomBytes(16).toString("hex"),
    rootId,
    rootPath,
    rootReal: realpathSync(rootPath),
    files,
    done: new Map(),
    untagged: new Map(),
    inFlight: new Set(),
    lastActivity: now,
    closed: false,
  };
}

function inside(real: string, rootReal: string): boolean {
  return real === rootReal || real.startsWith(rootReal.endsWith(path.sep) ? rootReal : rootReal + path.sep);
}

/** Creates the target's folders, each made readable to everyone (NFS clients
 * reach a library drive as nobody), and returns the folder's real path once
 * it's known to be inside the root. Only read and search bits are added;
 * none are taken away. */
async function prepareFolder(session: ImportSession, target: string): Promise<string> {
  const segments = target.split("/").slice(0, -1);
  let current = session.rootPath;
  for (const segment of segments) {
    current = path.join(current, segment);
    await mkdir(current).catch((err: NodeJS.ErrnoException) => {
      if (err.code !== "EEXIST") throw err;
    });
    // A symlinked artist or album folder that points outside the root is
    // where a write would escape it, so each step is checked, not just
    // the last.
    const real = realpathSync(current);
    if (!inside(real, session.rootReal)) {
      throw new ImportFileError(
        400,
        "outside_root",
        `${segments.join("/")} leads outside the library folder, so nothing was written there.`,
      );
    }
    const info = await stat(real);
    if (!info.isDirectory())
      throw new ImportFileError(409, "not_a_folder", `${path.relative(session.rootPath, current)} is a file, not a folder.`);
    if ((info.mode & 0o555) !== 0o555) await chmod(real, (info.mode & 0o7777) | 0o555);
  }
  return realpathSync(current);
}

/** What's at the target already: nothing, the planned file (same size), or
 * something else. A symlink counts as something else, whatever it points to. */
async function existing(finalPath: string, size: number): Promise<"none" | "same" | "different"> {
  try {
    const info = await lstat(finalPath);
    return info.isFile() && info.size === size ? "same" : "different";
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return "none";
    throw err;
  }
}

// link() isn't supported on exFAT, FAT and some network shares.
const NO_HARD_LINKS = new Set(["EPERM", "ENOTSUP", "EOPNOTSUPP", "EXDEV", "ENOSYS", "EMLINK"]);

/**
 * Writes file `index` of the session from `body`. The bytes go to a hidden
 * temporary name in the target folder (not an audio name, so neither the
 * scan nor the watcher reads it), are flushed to disk, made readable to
 * everyone and given the source's modified time, and are then linked into
 * place. A renamed album's tracks take the new names in their tags before
 * that (retag.ts), so they never appear under the old ones. link() fails
 * rather than replace a file, so the filesystem, not a check before
 * writing, is what keeps an import from overwriting anything. The
 * temporary file never outlives the call.
 */
export async function writeSessionFile(
  session: ImportSession,
  index: number,
  body: Readable,
  options: { contentLength: number | null; mtimeMs: number | null },
): Promise<"copied" | "already_there"> {
  const file = session.files[index];
  if (!file) throw new ImportFileError(404, "no_such_file", `This session has no file ${index}.`);
  const previous = session.done.get(index);
  if (previous) return previous;
  if (session.inFlight.has(index)) throw new ImportFileError(409, "in_progress", `File ${index} is already being sent.`);
  if (options.contentLength !== file.size) {
    throw new ImportFileError(400, "wrong_size", `${file.target} is ${file.size} bytes in the plan; send it with that Content-Length.`);
  }
  session.inFlight.add(index);
  try {
    const folder = await prepareFolder(session, file.target);
    const finalPath = path.join(folder, path.posix.basename(file.target));
    const before = await existing(finalPath, file.size);
    if (before === "same") return markDone(session, index, "already_there");
    if (before === "different")
      throw new ImportFileError(409, "different_file_there", `A different file is already at ${file.target}; it was left alone.`);

    const temp = path.join(folder, `.legato-part-${randomBytes(8).toString("hex")}`);
    try {
      const handle = await open(temp, "wx", 0o644);
      let written = 0;
      try {
        for await (const chunk of body) {
          written += (chunk as Buffer).length;
          if (written > file.size)
            throw new ImportFileError(400, "wrong_size", `${file.target} came in longer than its ${file.size} bytes.`);
          await handle.write(chunk as Buffer);
        }
        if (written !== file.size)
          throw new ImportFileError(400, "incomplete", `${file.target} stopped after ${written} of ${file.size} bytes.`);
        await handle.sync();
      } finally {
        await handle.close();
      }
      const untagged = file.retag && isAudioFile(file.target) ? await retagCopy(temp, file.target, file.retag) : null;
      await chmod(temp, 0o644);
      if (options.mtimeMs !== null) await utimes(temp, new Date(options.mtimeMs), new Date(options.mtimeMs));
      if (session.closed) throw new ImportFileError(410, "session_closed", "The session ended while this file was arriving.");
      try {
        await link(temp, finalPath);
      } catch (err) {
        const code = (err as NodeJS.ErrnoException).code ?? "";
        if (code === "EEXIST") {
          // Something else wrote the target while this file was arriving.
          if ((await existing(finalPath, file.size)) === "same") return markDone(session, index, "already_there");
          throw new ImportFileError(409, "different_file_there", `A different file appeared at ${file.target}; it was left alone.`);
        }
        if (!NO_HARD_LINKS.has(code)) throw err;
        // No hard links here: an exclusive copy still never overwrites.
        // It writes the final name in place, which the watcher's wait for
        // a file to stop growing covers.
        try {
          await copyFile(temp, finalPath, constants.COPYFILE_EXCL);
        } catch (copyErr) {
          if ((copyErr as NodeJS.ErrnoException).code === "EEXIST") {
            if ((await existing(finalPath, file.size)) === "same") return markDone(session, index, "already_there");
            throw new ImportFileError(409, "different_file_there", `A different file appeared at ${file.target}; it was left alone.`);
          }
          // COPYFILE_EXCL means nothing was there before this copy, so what
          // a failed copy left behind (a full disk, say) is its own.
          await unlink(finalPath).catch(() => undefined);
          throw copyErr;
        }
        if (options.mtimeMs !== null) await utimes(finalPath, new Date(options.mtimeMs), new Date(options.mtimeMs)).catch(() => undefined);
      }
      if (untagged) session.untagged.set(index, untagged);
      return markDone(session, index, "copied");
    } finally {
      await unlink(temp).catch(() => undefined);
    }
  } finally {
    session.inFlight.delete(index);
    session.lastActivity = Date.now();
  }
}

function markDone(session: ImportSession, index: number, how: "copied" | "already_there"): "copied" | "already_there" {
  session.done.set(index, how);
  return how;
}
