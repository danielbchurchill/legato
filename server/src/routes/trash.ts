import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { Database } from "../sqlite.js";
import { bearerToken, SESSION_COOKIE } from "../auth/gate.js";
import { libraryChanged } from "../libraryRevision.js";
import { recomputeOffThread } from "../recompute.js";
import { broadcast } from "../ws.js";
import { deleteToTrash, emptyTrash, forgetTrashItem, listTrash, previewDelete, restoreFromTrash, type Refusal } from "../trash/trash.js";

// Issue #593: deleting tracks and albums, and the trash they wait in.
//
//   GET    /trash/plan/:nodeId    what a delete would move, and any refusal
//   POST   /trash                 { nodeId }: delete it into the trash
//   GET    /trash                 what's in the trash, and its total
//   POST   /trash/:id/restore     put it back
//   POST   /trash/:id/forget      take an item emptying refuses out of the
//                                 list, touching nothing on the disk (#615)
//   DELETE /trash                 empty the trash now, for good
//
// The owner's alone, and only on a real session: a media ticket rides in
// URLs and logs, and was handed out to read media. legato.fm's relay is
// fine: nothing here is bigger than a sentence.

function refuseUnlessOwner(request: FastifyRequest, reply: FastifyReply) {
  const viaSession = bearerToken(request) !== null || request.cookies[SESSION_COOKIE] !== undefined;
  if (request.authUser?.role === "owner" && viaSession) return null;
  reply.code(403);
  return { error: "Only the server's owner can delete music.", reason: "owner_only" };
}

function refused(reply: FastifyReply, refusal: Refusal) {
  reply.code(refusal.status);
  return { error: refusal.error, reason: refusal.reason };
}

function isRefusal(value: object): value is Refusal {
  return "reason" in value && "status" in value;
}

function nodeIdOf(value: unknown): number | null {
  const id = typeof value === "string" ? Number(value) : value;
  return typeof id === "number" && Number.isInteger(id) && id > 0 ? id : null;
}

/** What every open client needs after the library lost or regained music:
 *  the trash's own list, the Library's counts and pages, open playlists,
 *  and (once the recompute has redrawn what depends on them) the map. */
function announce(change: { deleted?: { recordings: number[]; releases: number[]; files: number[] } }, playlists: number[]) {
  broadcast("trash:changed", change);
  libraryChanged();
  for (const playlistId of playlists) broadcast("playlist:tracks-changed", { playlistId });
  broadcast("favourites:changed", {});
}

export function trashRoutes(db: Database) {
  return async function routes(app: FastifyInstance) {
    app.get<{ Params: { nodeId: string } }>("/trash/plan/:nodeId", async (request, reply) => {
      const denied = refuseUnlessOwner(request, reply);
      if (denied) return denied;
      const nodeId = nodeIdOf(request.params.nodeId);
      if (nodeId == null) return refused(reply, { status: 400, reason: "bad_request", error: "Name a track or an album." });
      const preview = previewDelete(db, nodeId);
      return isRefusal(preview) ? refused(reply, preview) : preview;
    });

    app.post<{ Body: { nodeId?: unknown } | undefined }>("/trash", async (request, reply) => {
      const denied = refuseUnlessOwner(request, reply);
      if (denied) return denied;
      const nodeId = nodeIdOf(request.body?.nodeId);
      if (nodeId == null) return refused(reply, { status: 400, reason: "bad_request", error: "Name a track or an album (nodeId)." });
      const result = deleteToTrash(db, nodeId);
      if (isRefusal(result)) return refused(reply, result);

      const deleted = { recordings: result.recordings, releases: result.releases, files: result.files };
      announce({ deleted }, result.playlists);
      // The nodes, their positions and their albums row went with the
      // delete. An artist left with nothing, the map's clusters and the
      // insights follow at the recompute, and the map fetches again after.
      void recomputeOffThread(db)
        .then(() => broadcast("scan:done", { jobId: null, libraryRootId: null }))
        .catch((err: unknown) => request.log.warn(`[trash] recompute after a delete failed: ${(err as Error).message}`));
      reply.code(201);
      return { item: result.item, deleted };
    });

    app.get("/trash", async (request, reply) => {
      const denied = refuseUnlessOwner(request, reply);
      if (denied) return denied;
      return listTrash(db);
    });

    app.post<{ Params: { id: string } }>("/trash/:id/restore", async (request, reply) => {
      const denied = refuseUnlessOwner(request, reply);
      if (denied) return denied;
      const id = nodeIdOf(request.params.id);
      if (id == null) return refused(reply, { status: 400, reason: "bad_request", error: "Name something in the trash." });
      const result = await restoreFromTrash(db, id);
      if (isRefusal(result)) return refused(reply, result);
      // Awaited: the map and the Library fetch once this answers, and the
      // restored tracks need their positions and their album's row by then.
      try {
        await recomputeOffThread(db);
      } catch (err) {
        request.log.warn(`[trash] recompute after a restore failed: ${(err as Error).message}`);
      }
      announce({}, result.playlists);
      broadcast("scan:done", { jobId: null, libraryRootId: null });
      return { restored: result };
    });

    app.post<{ Params: { id: string } }>("/trash/:id/forget", async (request, reply) => {
      const denied = refuseUnlessOwner(request, reply);
      if (denied) return denied;
      const id = nodeIdOf(request.params.id);
      if (id == null) return refused(reply, { status: 400, reason: "bad_request", error: "Name something in the trash." });
      const result = forgetTrashItem(db, id);
      if (isRefusal(result)) return refused(reply, result);
      // Only the list changed: nothing left the library or came back to it.
      broadcast("trash:changed", {});
      return result;
    });

    app.delete("/trash", async (request, reply) => {
      const denied = refuseUnlessOwner(request, reply);
      if (denied) return denied;
      const emptied = await emptyTrash(db);
      broadcast("trash:changed", {});
      return emptied;
    });
  };
}
