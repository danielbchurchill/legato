import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import { ImportFileError, newSession, writeSessionFile, type ImportSession } from "./session.js";

// writeSessionFile on its own (#532): the bodies an HTTP client can't easily
// send through app.inject, and what's left on disk afterwards.

let root: string;
let session: ImportSession;

beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), "legato-session-"));
  session = newSession(1, root, [{ target: "Artist/Album/01.flac", size: 10 }]);
});

afterEach(() => rmSync(root, { recursive: true, force: true }));

function chunks(...parts: string[]): Readable {
  return Readable.from(parts.map((part) => Buffer.from(part)));
}

async function failure(promise: Promise<unknown>): Promise<ImportFileError> {
  try {
    await promise;
  } catch (err) {
    if (err instanceof ImportFileError) return err;
    throw err;
  }
  throw new Error("expected an ImportFileError");
}

function leftovers(): string[] {
  const folder = path.join(root, "Artist/Album");
  return existsSync(folder) ? readdirSync(folder) : [];
}

describe("writeSessionFile", () => {
  it("writes a body that arrives in pieces", async () => {
    expect(await writeSessionFile(session, 0, chunks("01234", "56789"), { contentLength: 10, mtimeMs: null })).toBe("copied");
    expect(leftovers()).toEqual(["01.flac"]);
  });

  it("leaves nothing behind when the body stops short", async () => {
    const err = await failure(writeSessionFile(session, 0, chunks("0123"), { contentLength: 10, mtimeMs: null }));
    expect([err.status, err.reason]).toEqual([400, "incomplete"]);
    expect(leftovers()).toEqual([]);
  });

  it("stops reading, and leaves nothing behind, when the body runs long", async () => {
    const err = await failure(writeSessionFile(session, 0, chunks("0123456789", "extra"), { contentLength: 10, mtimeMs: null }));
    expect([err.status, err.reason]).toEqual([400, "wrong_size"]);
    expect(leftovers()).toEqual([]);
  });

  it("refuses before creating anything when Content-Length isn't the planned size", async () => {
    const err = await failure(writeSessionFile(session, 0, chunks("0123456789"), { contentLength: 9, mtimeMs: null }));
    expect(err.reason).toBe("wrong_size");
    expect(existsSync(path.join(root, "Artist"))).toBe(false);
  });

  it("leaves nothing behind when the session ends while the file arrives", async () => {
    const body = new Readable({ read() {} });
    const writing = writeSessionFile(session, 0, body, { contentLength: 10, mtimeMs: null });
    body.push(Buffer.from("01234"));
    session.closed = true;
    body.push(Buffer.from("56789"));
    body.push(null);
    const err = await failure(writing);
    expect([err.status, err.reason]).toEqual([410, "session_closed"]);
    expect(leftovers()).toEqual([]);
  });

  it("refuses a second send of a file that's still arriving", async () => {
    const body = new Readable({ read() {} });
    const first = writeSessionFile(session, 0, body, { contentLength: 10, mtimeMs: null });
    await Bun.sleep(10);
    const err = await failure(writeSessionFile(session, 0, chunks("0123456789"), { contentLength: 10, mtimeMs: null }));
    expect([err.status, err.reason]).toEqual([409, "in_progress"]);
    body.push(Buffer.from("0123456789"));
    body.push(null);
    expect(await first).toBe("copied");
  });

  // #587: a renamed album's tags are written into the copy, never into a
  // file that was already there.
  it("leaves a file that's already at the target as it is, rename or not", async () => {
    session = newSession(1, root, [{ target: "Artist/Album/01.flac", size: 10, retag: { album: "New Album" } }]);
    mkdirSync(path.join(root, "Artist/Album"), { recursive: true });
    writeFileSync(path.join(root, "Artist/Album/01.flac"), "0123456789");
    const status = await writeSessionFile(session, 0, chunks("0123456789"), { contentLength: 10, mtimeMs: null });
    expect(status).toBe("already_there");
    expect(readFileSync(path.join(root, "Artist/Album/01.flac"), "utf8")).toBe("0123456789");
    expect(session.untagged.size).toBe(0);
  });

  it("still copies a renamed album's file whose tags can't be written, and says why", async () => {
    session = newSession(1, root, [{ target: "Artist/Album/01.flac", size: 10, retag: { album: "New Album" } }]);
    const status = await writeSessionFile(session, 0, chunks("not a flac"), { contentLength: 10, mtimeMs: null });
    expect(status).toBe("copied");
    expect(readFileSync(path.join(root, "Artist/Album/01.flac"), "utf8")).toBe("not a flac");
    expect(session.untagged.get(0)).toStartWith("Their tags couldn't be written: ");
    expect(leftovers()).toEqual(["01.flac"]);
  });
});

