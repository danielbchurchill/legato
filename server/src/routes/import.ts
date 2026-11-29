import { accessSync, constants, statSync } from "node:fs";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { Database } from "../sqlite.js";
import { clientAddress, isTunnelAddress } from "../auth/clientAddress.js";
import { isAudioFile } from "../scan/walk.js";
import { collisions, findReleases, place, relativeToRelease, type ChosenFolder, type FileTags, type Release } from "../import/plan.js";
import { albumContents, surveyRoot } from "../import/survey.js";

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
 * said what it is. */
function applyOverrides(releases: Release[], overrides: Override[]): { releases: Release[]; skipped: Set<Release> } {
  const skipped = new Set<Release>();
  const renamed = releases.map((release) => {
    const override = overrides.find((o) => o.folder === release.folder && o.source === release.source);
    if (!override) return release;
    const next =
      override.artist || override.album
        ? { ...release, artist: override.artist ?? release.artist, album: override.album ?? release.album, notes: [] }
        : release;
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

export function importRoutes(db: Database) {
  return async function routes(app: FastifyInstance) {
    app.post<{ Body: PlanBody }>(
      "/import/plan",
      { bodyLimit: IMPORT_PLAN_BODY_LIMIT },
      async (request: FastifyRequest<{ Body: PlanBody }>, reply) => {
        if (request.authUser?.role !== "owner") return refuse(reply, 403, "owner_only", "Only the server's owner can add music.");
        // legato.fm's relay can't carry the upload that follows (#530), so a
        // plan made through it couldn't be acted on.
        if (isTunnelAddress(clientAddress(request))) {
          return refuse(
            reply,
            403,
            "home_network_only",
            "Adding music needs this server's home network; it can't go through legato.fm yet.",
          );
        }
        const body = (request.body ?? {}) as PlanBody;
        const rootId = body.libraryRootId;
        if (typeof rootId !== "number" || !Number.isInteger(rootId))
          return refuse(reply, 400, "bad_request", "Name the library folder to add to (libraryRootId).");
        const root = db.prepare("SELECT id, path, enabled FROM library_roots WHERE id = ?").get(rootId) as
          { id: number; path: string; enabled: number } | undefined;
        if (!root || !root.enabled) return refuse(reply, 404, "no_such_root", "That library folder isn't one of this server's.");
        let rootIsFolder = false;
        try {
          rootIsFolder = statSync(root.path).isDirectory();
        } catch {}
        if (!rootIsFolder) {
          return refuse(
            reply,
            409,
            "root_unreachable",
            `${root.path} isn't there right now. If it's on a drive, check the drive is connected.`,
          );
        }
        let folders: ChosenFolder[];
        let overrides: Override[];
        try {
          folders = readFolders(body);
          overrides = readOverrides(body, folders.length);
        } catch (err) {
          if (err instanceof BadRequest) return refuse(reply, 400, "bad_request", err.message);
          throw err;
        }
        return { root: { id: root.id, path: root.path, writable: isWritable(root.path) }, ...planFor(root.path, folders, overrides) };
      },
    );
  };
}
