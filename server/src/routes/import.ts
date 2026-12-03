import { accessSync, constants, statSync } from "node:fs";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { Database } from "../sqlite.js";
import { clientAddress, isTunnelAddress } from "../auth/clientAddress.js";
import { isAudioFile } from "../scan/walk.js";
import { collisions, findReleases, place, relativeToRelease, type ChosenFolder, type FileTags, type Release } from "../import/plan.js";
import { albumContents, surveyRoot } from "../import/survey.js";
import type { Retag } from "../import/retag.js";
import {
  FREE_SPACE_HEADROOM_BYTES,
  ImportFileError,
  freeBytes,
  newSession,
  writeSessionFile,
  type ImportSession,
} from "../import/session.js";
import { createScanJob } from "../scan/scanner.js";
import { triggerBackgroundScan } from "./scan.js";
import type { Readable } from "node:stream";

// POST /import/plan (#529): where each album in the folders someone chose
// would go in a library root, before anything is copied. The first step of
// adding music from the desktop app (#530); import/plan.ts has the rules.
//
// The app sends file lists and tags, never file contents, so a request is
// a few hundred bytes per file. 50,000 files fit in the body limit.
export const IMPORT_PLAN_BODY_LIMIT = 16 * 1024 * 1024;
export const MAX_IMPORT_FILES = 50_000;
const MAX_TEXT = 1_000;

type TagsBody = { artist?: unknown; albumArtist?: unknown; album?: unknown };
type PlanBody = {
  libraryRootId?: unknown;
  folders?: { name?: unknown; files?: { path?: unknown; size?: unknown; tags?: TagsBody }[] }[];
  overrides?: { folder?: unknown; source?: unknown; artist?: unknown; album?: unknown; skip?: unknown }[];
};

type Override = { folder: number; source: string; artist?: string; album?: string; skip: boolean };

class BadRequest extends Error {}

function text(value: unknown, what: string): string | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "string" || value.length > MAX_TEXT)
    throw new BadRequest(`${what} has to be text of at most ${MAX_TEXT} characters.`);
  return value;
}

/** A path relative to a chosen folder, with forward slashes, that stays
 * inside it. The upload step writes to paths derived from these, so a path
 * that's absolute, climbs out, or could mean something else on another
 * system is refused rather than cleaned up. */
function relativePath(value: unknown): string {
  if (typeof value !== "string" || value === "" || value.length > 4096) throw new BadRequest("Every file needs a path.");
  if (value.includes("\\") || value.includes("\u0000")) throw new BadRequest(`"${value}" holds a backslash or NUL.`);
  if (value.startsWith("/")) throw new BadRequest(`"${value}" is absolute; send paths relative to the chosen folder.`);
  if (value.split("/").some((segment) => segment === "" || segment === "." || segment === "..")) {
    throw new BadRequest(`"${value}" has an empty, "." or ".." segment.`);
  }
  return value;
}

function readTags(tags: TagsBody | undefined): FileTags | undefined {
  if (tags === undefined || tags === null) return undefined;
  if (typeof tags !== "object") throw new BadRequest("A file's tags have to be an object.");
  return { artist: text(tags.artist, "artist"), albumArtist: text(tags.albumArtist, "albumArtist"), album: text(tags.album, "album") };
}

function readFolders(body: PlanBody): ChosenFolder[] {
  if (!Array.isArray(body.folders) || body.folders.length === 0) throw new BadRequest("Send at least one chosen folder.");
  let total = 0;
  return body.folders.map((folder) => {
    const name = text(folder?.name, "a folder's name");
    if (!name) throw new BadRequest("Every chosen folder needs its name.");
    if (!Array.isArray(folder.files)) throw new BadRequest(`"${name}" needs a list of files.`);
    total += folder.files.length;
    if (total > MAX_IMPORT_FILES) throw new BadRequest(`That's more than ${MAX_IMPORT_FILES} files; add them in smaller batches.`);
    const seen = new Set<string>();
    const files = folder.files.map((file) => {
      const filePath = relativePath(file?.path);
      if (seen.has(filePath)) throw new BadRequest(`"${filePath}" is listed twice.`);
      seen.add(filePath);
      if (typeof file.size !== "number" || !Number.isFinite(file.size) || file.size < 0) {
        throw new BadRequest(`"${filePath}" needs its size in bytes.`);
      }
      return { path: filePath, size: file.size, tags: readTags(file.tags) };
    });
    return { name, files };
  });
}

function readOverrides(body: PlanBody, folderCount: number): Override[] {
  if (body.overrides === undefined) return [];
  if (!Array.isArray(body.overrides)) throw new BadRequest("overrides has to be a list.");
  return body.overrides.map((override) => {
    const folder = override?.folder;
    if (typeof folder !== "number" || !Number.isInteger(folder) || folder < 0 || folder >= folderCount) {
      throw new BadRequest("An override names a chosen folder that isn't in the request.");
    }
    const source = override.source === "" ? "" : relativePath(override.source);
    if (override.skip !== undefined && typeof override.skip !== "boolean") throw new BadRequest("skip has to be true or false.");
    return {
      folder,
      source,
      artist: text(override.artist, "artist")?.trim() || undefined,
      album: text(override.album, "album")?.trim() || undefined,
      skip: override.skip === true,
    };
  });
}

/** A rename replaces the guessed name and its notes, as the person has now
 * said what it is. It names the album's folders, and since #587 the copies'
 * tags too: the scan after the copy reads the tags, so a rename that only
 * moved the folders came undone. The retag says what changed from the names
 * the plan read, which is what the tags are rewritten from. */
function applyOverrides(releases: Release[], overrides: Override[]): { releases: Release[]; skipped: Set<Release> } {
  const skipped = new Set<Release>();
  const renamed = releases.map((release) => {
    const override = overrides.find((o) => o.folder === release.folder && o.source === release.source);
    if (!override) return release;
    let next = release;
    if (override.artist || override.album) {
      const retag: Retag = {};
      if (override.artist && override.artist !== release.artist) retag.artist = { from: release.artist, to: override.artist };
      if (override.album && override.album !== release.album) retag.album = override.album;
      next = {
        ...release,
        artist: override.artist ?? release.artist,
        album: override.album ?? release.album,
        notes: [],
        ...(retag.artist || retag.album !== undefined ? { retag } : {}),
      };
    }
    if (override.skip) skipped.add(next);
    return next;
  });
  return { releases: renamed, skipped };
}

function refuse(reply: FastifyReply, code: number, reason: string, error: string) {
  reply.code(code);
  return { error, reason };
}

export function planFor(rootPath: string, folders: ChosenFolder[], overrides: Override[]) {
  const found = folders.flatMap((folder, index) => findReleases(folder, index));
  const { releases, skipped } = applyOverrides(found, overrides);
  const placed = place(
    releases,
    surveyRoot(rootPath),
    (destination) => albumContents(rootPath, destination),
    (r) => skipped.has(r),
  );
  const albums = placed.map((release) => {
    const files = release.files.map((file) => {
      const relative = relativeToRelease(release, file);
      return {
        path: file.path,
        target: `${release.artistDir}/${release.albumDir}/${relative}`,
        size: file.size,
        onServer: release.onServer.has(relative),
      };
    });
    const tracks = release.files.filter((file) => isAudioFile(file.path)).length;
    return {
      folder: release.folder,
      source: release.source,
      artist: release.artist,
      album: release.album,
      artistDir: release.artistDir,
      albumDir: release.albumDir,
      destination: `${release.artistDir}/${release.albumDir}`,
      artistExists: release.artistExists,
      albumExists: release.albumExists,
      skip: release.skip,
      tracks,
      otherFiles: release.files.length - tracks,
      alreadyOnServer: files.filter((file) => file.onServer).length,
      filesInExistingFolder: release.onServer.size,
      bytesToCopy: files.filter((file) => !file.onServer).reduce((sum, file) => sum + file.size, 0),
      notes: release.notes,
      retag: release.retag ?? null,
      files,
    };
  });
  return {
    albums,
    collisions: collisions(placed).map((indexes) => ({ albums: indexes, destination: albums[indexes[0]!]!.destination })),
  };
}

function isWritable(folder: string): boolean {
  try {
    accessSync(folder, constants.W_OK);
    return true;
  } catch {
    return false;
  }
}

type Root = { id: number; path: string };

/** Who may import, and into which root: everything the plan and the session
 * routes check before they look at the request's files. Answers the refusal
 * to send, or the root. */
function checkRequest(db: Database, request: FastifyRequest, reply: FastifyReply, rootId?: unknown): { refusal: object } | { root: Root } {
  if (request.authUser?.role !== "owner") return { refusal: refuse(reply, 403, "owner_only", "Only the server's owner can add music.") };
  // legato.fm's relay can't carry the upload (#530): it holds each request
  // whole and caps it at 4 MiB, down a single tunnel per server.
  if (isTunnelAddress(clientAddress(request))) {
    return {
      refusal: refuse(reply, 403, "home_network_only", "Adding music needs this server's home network; it can't go through legato.fm yet."),
    };
  }
  if (rootId === undefined) return { root: { id: -1, path: "" } };
  if (typeof rootId !== "number" || !Number.isInteger(rootId)) {
    return { refusal: refuse(reply, 400, "bad_request", "Name the library folder to add to (libraryRootId).") };
  }
  const root = db.prepare("SELECT id, path, enabled FROM library_roots WHERE id = ?").get(rootId) as
    { id: number; path: string; enabled: number } | undefined;
  if (!root || !root.enabled) return { refusal: refuse(reply, 404, "no_such_root", "That library folder isn't one of this server's.") };
  let rootIsFolder = false;
  try {
    rootIsFolder = statSync(root.path).isDirectory();
  } catch {}
  if (!rootIsFolder) {
    return {
      refusal: refuse(
        reply,
        409,
        "root_unreachable",
        `${root.path} isn't there right now. If it's on a drive, check the drive is connected.`,
      ),
    };
  }
  return { root: { id: root.id, path: root.path } };
}

function readPlanRequest(reply: FastifyReply, body: PlanBody): { refusal: object } | { folders: ChosenFolder[]; overrides: Override[] } {
  try {
    const folders = readFolders(body);
    return { folders, overrides: readOverrides(body, folders.length) };
  } catch (err) {
    if (err instanceof BadRequest) return { refusal: refuse(reply, 400, "bad_request", err.message) };
    throw err;
  }
}

// Sessions live in memory (#532): a restart ends them, and the app plans
// again. An hour without a request ends one, and only a few stay open.
export const SESSION_IDLE_MS = 60 * 60 * 1000;
export const MAX_SESSIONS = 4;
// A modified time from before 1980 or more than a day ahead is a broken
// clock or a mistake, not a file's real time.
const EARLIEST_MTIME = Date.UTC(1980, 0, 1);

export function importRoutes(db: Database, options: { now?: () => number } = {}) {
  const now = options.now ?? Date.now;
  const sessions = new Map<string, ImportSession>();

  const sweep = () => {
    for (const [id, session] of sessions) {
      if (now() - session.lastActivity > SESSION_IDLE_MS && session.inFlight.size === 0) {
        session.closed = true;
        sessions.delete(id);
      }
    }
  };

  const sessionFor = (id: string, reply: FastifyReply): ImportSession | { refusal: object } => {
    sweep();
    const session = sessions.get(id);
    if (!session) return { refusal: refuse(reply, 404, "no_such_session", "That import session has ended. Plan the import again.") };
    session.lastActivity = now();
    return session;
  };

  const summary = (session: ImportSession) => {
    const values = [...session.done.values()];
    return {
      files: session.files.length,
      copied: values.filter((how) => how === "copied").length,
      alreadyThere: values.filter((how) => how === "already_there").length,
      notSent: session.files.length - session.done.size,
      // Copies of a renamed album that kept their old names (#587), for the
      // done step to name.
      untagged: [...session.untagged].map(([n, reason]) => ({ target: session.files[n]!.target, reason })),
    };
  };

  return async function routes(app: FastifyInstance) {
    // File bytes arrive as they are, streamed straight to disk, never
    // buffered: writeSessionFile counts them against the plan's size.
    app.addContentTypeParser("application/octet-stream", (_request, payload, done) => done(null, payload));

    app.post<{ Body: PlanBody }>("/import/plan", { bodyLimit: IMPORT_PLAN_BODY_LIMIT }, async (request, reply) => {
      const body = (request.body ?? {}) as PlanBody;
      const checked = checkRequest(db, request, reply, body.libraryRootId ?? null);
      if ("refusal" in checked) return checked.refusal;
      const parsed = readPlanRequest(reply, body);
      if ("refusal" in parsed) return parsed.refusal;
      const { root } = checked;
      return {
        root: { id: root.id, path: root.path, writable: isWritable(root.path) },
        ...planFor(root.path, parsed.folders, parsed.overrides),
      };
    });

    app.post<{ Body: PlanBody }>("/import/sessions", { bodyLimit: IMPORT_PLAN_BODY_LIMIT }, async (request, reply) => {
      const body = (request.body ?? {}) as PlanBody;
      const checked = checkRequest(db, request, reply, body.libraryRootId ?? null);
      if ("refusal" in checked) return checked.refusal;
      const parsed = readPlanRequest(reply, body);
      if ("refusal" in parsed) return parsed.refusal;
      const { root } = checked;
      if (!isWritable(root.path))
        return refuse(reply, 409, "root_read_only", `${root.path} can't be written to, so music can't be added there.`);
      // Planned afresh: a plan the app held on to may be out of date.
      const plan = planFor(root.path, parsed.folders, parsed.overrides);
      if (plan.collisions.length > 0) {
        reply.code(409);
        return {
          error: "Some albums would land in the same folder. Rename or skip all but one.",
          reason: "collisions",
          collisions: plan.collisions,
        };
      }
      const files = plan.albums
        .filter((album) => !album.skip)
        .flatMap((album) =>
          album.files
            .filter((file) => !file.onServer)
            .map((file) => ({ folder: album.folder, path: file.path, target: file.target, size: file.size, retag: album.retag })),
        );
      const bytes = files.reduce((sum, file) => sum + file.size, 0);
      const free = freeBytes(root.path);
      if (free !== null && bytes + FREE_SPACE_HEADROOM_BYTES > free) {
        reply.code(507);
        return { error: `This needs ${bytes} bytes, and the library's disk has ${free} free.`, reason: "not_enough_space", bytes, free };
      }
      sweep();
      while (sessions.size >= MAX_SESSIONS) {
        // The one idle longest makes room; one still receiving a file stays.
        const oldest = [...sessions.values()].filter((s) => s.inFlight.size === 0).sort((a, b) => a.lastActivity - b.lastActivity)[0];
        if (!oldest) return refuse(reply, 429, "too_many_sessions", "Too many imports are running at once. Try again when one finishes.");
        oldest.closed = true;
        sessions.delete(oldest.id);
      }
      const session = newSession(
        root.id,
        root.path,
        files.map(({ target, size, retag }) => ({ target, size, ...(retag ? { retag } : {}) })),
        now(),
      );
      sessions.set(session.id, session);
      return { sessionId: session.id, bytes, files: files.map(({ retag: _retag, ...file }, n) => ({ n, ...file })) };
    });

    app.put<{ Params: { id: string; n: string } }>("/import/sessions/:id/files/:n", async (request, reply) => {
      const checked = checkRequest(db, request, reply);
      if ("refusal" in checked) return checked.refusal;
      const session = sessionFor(request.params.id, reply);
      if ("refusal" in session) return session.refusal;
      const n = Number(request.params.n);
      if (!Number.isInteger(n) || n < 0) return refuse(reply, 404, "no_such_file", `This session has no file ${request.params.n}.`);
      const length = Number(request.headers["content-length"]);
      const mtimeHeader = Number(request.headers["x-legato-mtime"]);
      const mtimeMs =
        Number.isFinite(mtimeHeader) && mtimeHeader >= EARLIEST_MTIME && mtimeHeader <= now() + 86_400_000 ? mtimeHeader : null;
      const body = request.body as Readable | undefined;
      if (!body || typeof (body as Readable).pipe !== "function") {
        return refuse(reply, 415, "bad_request", "Send the file's bytes as application/octet-stream.");
      }
      try {
        const status = await writeSessionFile(session, n, body, { contentLength: Number.isFinite(length) ? length : null, mtimeMs });
        return { status };
      } catch (err) {
        if (err instanceof ImportFileError) {
          body.resume();
          return refuse(reply, err.status, err.reason, err.message);
        }
        throw err;
      }
    });

    app.post<{ Params: { id: string } }>("/import/sessions/:id/finish", async (request, reply) => {
      const checked = checkRequest(db, request, reply);
      if ("refusal" in checked) return checked.refusal;
      const session = sessionFor(request.params.id, reply);
      if ("refusal" in session) return session.refusal;
      if (session.inFlight.size > 0) return refuse(reply, 409, "in_progress", "Some files are still arriving; finish once they're in.");
      session.closed = true;
      sessions.delete(session.id);
      const result = summary(session);
      if (result.copied === 0) return { ...result, scanJobId: null };
      // Always a scan, even when a watcher saw every file land: the watcher
      // reads each file but never recomputes, and only a recompute gives
      // new albums the positions /nodes needs to list them. An incremental
      // scan reads whatever the watcher hasn't yet, always recomputes, and
      // ends with the scan:done the map and the library view refetch on.
      const jobId = createScanJob(db, session.rootId, "incremental");
      triggerBackgroundScan(db, { id: session.rootId, path: session.rootPath, enabled: 1 }, jobId, "incremental");
      return { ...result, scanJobId: jobId };
    });

    app.delete<{ Params: { id: string } }>("/import/sessions/:id", async (request, reply) => {
      const checked = checkRequest(db, request, reply);
      if ("refusal" in checked) return checked.refusal;
      const session = sessionFor(request.params.id, reply);
      if ("refusal" in session) return session.refusal;
      session.closed = true;
      sessions.delete(session.id);
      return summary(session);
    });
  };
}
