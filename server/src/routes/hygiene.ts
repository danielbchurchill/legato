import type { Database } from "../sqlite.js";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { bearerToken, SESSION_COOKIE } from "../auth/gate.js";
import { getDuplicatePair, getWorklist } from "../hygiene.js";
import { applyRecordingByHand, applyReleaseByHand, matchRecordingByHand, reviewReleaseByHand } from "../enrich/manualMatch.js";
import { listLineDecisions } from "../match/artistLineDecisions.js";
import { applyLineChoice, artistLines, checkLineChoice, reviewLineChoice, undoLineDecision } from "../match/artistLines.js";
import { recomputeOffThread } from "../recompute.js";
import { forgetEveryMissingCopy, forgetMissingCopy, isForgetRefusal } from "../scan/forgetMissing.js";
import { broadcast } from "../ws.js";

// Issue #595: an artist line decided or undone moves tracks between
// artists, which the map, the library and the artists table only show
// after a recompute. It ends the way a split by MusicBrainz's credit does
// (enrich/artistCredit.ts), with the event the map refetches on.
function showArtistLines(db: Database): void {
  recomputeOffThread(db)
    .then(() => broadcast("enrich:applied", { kind: "artist_line" }))
    .catch((err: unknown) => console.warn(`[artist-lines] recompute failed: ${err instanceof Error ? err.message : String(err)}`));
}

// Issue #666: forgetting a missing copy takes rows out of the library for
// good, as a delete does, so it's the owner's alone and only on a real
// session, as the trash's routes are (routes/trash.ts).
function refuseUnlessOwner(request: FastifyRequest, reply: FastifyReply) {
  const viaSession = bearerToken(request) !== null || request.cookies[SESSION_COOKIE] !== undefined;
  if (request.authUser?.role === "owner" && viaSession) return null;
  reply.code(403);
  return { error: "Only the server's owner can forget missing files.", reason: "owner_only" };
}

export function hygieneRoutes(db: Database) {
  return async function routes(app: FastifyInstance) {
    app.get<{ Querystring: { type?: string } }>("/hygiene/worklist", async (request) =>
      getWorklist(db, request.query.type),
    );

    // #469: what a possible duplicate's two sides are (format, bitrate,
    // sample rate, bit depth, size, path) and which file the track would
    // play after a merge. Asked per card rather than folded into the
    // worklist, because bit depth means reading each file's header.
    app.get<{ Params: { fileId: string } }>("/hygiene/duplicates/:fileId", async (request, reply) => {
      const pair = await getDuplicatePair(db, Number(request.params.fileId));
      if (!pair) {
        reply.code(404);
        return { error: "not a possible duplicate" };
      }
      return pair;
    });

    // M-5: the candidates behind an "ambiguous" enrichment_flag worklist
    // item — real rows now (server/src/migrations/0018), not a wall of
    // UUIDs in a note. Ordered by score, same ranking pickBestMatch
    // computed them in, so the top of the list is the most likely answer.
    // duration_delta_ms is computed here rather than left to the frontend
    // — the local recording's own duration isn't otherwise part of this
    // response, and every consumer of this endpoint wants the same delta.
    app.get<{ Params: { nodeId: string } }>("/hygiene/match-candidates/:nodeId", async (request) =>
      db
        .prepare(
          `SELECT mc.id, mc.mbid, mc.release_title, mc.release_date, mc.duration_ms, mc.score,
                  CASE WHEN mc.duration_ms IS NOT NULL AND r.canonical_duration_ms IS NOT NULL
                       THEN ABS(mc.duration_ms - r.canonical_duration_ms)
                       ELSE NULL END AS duration_delta_ms
           FROM match_candidates mc
           JOIN recordings r ON r.node_id = mc.node_id
           WHERE mc.node_id = ?
           ORDER BY mc.score DESC`,
        )
        .all(request.params.nodeId),
    );

    // Resolving one writes the chosen mbid through the exact same
    // applyMatch path a confident automatic match already uses — a
    // manually-resolved match is a real match, not a second-class one.
    app.post<{ Params: { nodeId: string }; Body: { mbid: string } }>(
      "/hygiene/match-candidates/:nodeId/resolve",
      async (request, reply) => {
        const nodeId = Number(request.params.nodeId);
        const candidate = db
          .prepare("SELECT mbid, score FROM match_candidates WHERE node_id = ? AND mbid = ?")
          .get(nodeId, request.body.mbid) as { mbid: string; score: number } | undefined;
        if (!candidate) {
          reply.code(404);
          return { error: "not found" };
        }

        // Issue #594: picked by hand, so kept as the owner's (match/byHand.ts).
        applyRecordingByHand(db, nodeId, candidate.mbid, candidate.score);
        broadcast("hygiene:changed", { nodeId });
        reply.code(204);
      },
    );

    // #272: a no-match item has no candidates to resolve, so the person
    // pastes the recording's MusicBrainz link instead. This is the only
    // place that lookup happens, so MusicBrainz is asked only on that click.
    //
    // #667: a track's details and the gaps list paste one too, matched or
    // not. The answer says which recording the track is on now: a recording
    // that already had the ID takes its files (applyMatch), and whoever
    // showed the old one follows it there. A client from before this took
    // any 2xx as done, so a body changes nothing for it.
    app.post<{ Params: { nodeId: string }; Body: { reference?: string } | undefined }>(
      "/hygiene/manual-match/:nodeId",
      async (request, reply) => {
        const nodeId = Number(request.params.nodeId);
        const node = db.prepare("SELECT id FROM nodes WHERE id = ? AND type = 'recording'").get(nodeId);
        if (!node) {
          reply.code(404);
          return { error: "not found" };
        }

        let result;
        try {
          result = await matchRecordingByHand(db, nodeId, String(request.body?.reference ?? ""));
        } catch (err) {
          request.log.error(err);
          reply.code(502);
          return { error: "Couldn't reach MusicBrainz. Try again in a moment." };
        }
        if (!result.ok) {
          reply.code(result.status);
          return { error: result.error };
        }

        broadcast("hygiene:changed", { nodeId: result.nodeId });
        return { nodeId: result.nodeId, mbid: result.mbid, merged: result.nodeId !== nodeId };
      },
    );

    // Issue #594: an album's MusicBrainz release, pasted into its details.
    // The review asks MusicBrainz for the release once and writes nothing;
    // applying it asks for nothing more (enrich/manualMatch.ts).
    app.post<{ Params: { albumId: string }; Body: { reference?: string } | undefined }>(
      "/hygiene/release-match/:albumId",
      async (request, reply) => {
        const albumId = Number(request.params.albumId);
        if (!db.prepare("SELECT id FROM nodes WHERE id = ? AND type = 'release'").get(albumId)) {
          reply.code(404);
          return { error: "not found" };
        }
        let result;
        try {
          result = await reviewReleaseByHand(db, albumId, String(request.body?.reference ?? ""));
        } catch (err) {
          request.log.error(err);
          reply.code(502);
          return { error: "Couldn't reach MusicBrainz. Try again in a moment." };
        }
        if (!result.ok) {
          reply.code(result.status);
          return { error: result.error };
        }
        return result.review;
      },
    );

    app.post<{ Params: { albumId: string }; Body: { token?: string } | undefined }>(
      "/hygiene/release-match/:albumId/apply",
      async (request, reply) => {
        const result = await applyReleaseByHand(db, Number(request.params.albumId), String(request.body?.token ?? ""));
        if (!result.ok) {
          reply.code(result.status);
          return { error: result.error };
        }
        return result.applied;
      },
    );

    // Issue #595: whether a line joined by "," or "&" is one artist or
    // several, decided by hand (match/artistLines.ts). What an artist's
    // details offer, a review, the decision, and its undoing from Library
    // health, which lists them all.
    app.get("/hygiene/artist-lines", async () => listLineDecisions(db));

    app.get<{ Params: { nodeId: string } }>("/hygiene/artist-lines/artist/:nodeId", async (request, reply) => {
      const lines = artistLines(db, Number(request.params.nodeId));
      if (!lines) {
        reply.code(404);
        return { error: "not found" };
      }
      return lines;
    });

    app.post("/hygiene/artist-lines/review", async (request, reply) => {
      const checked = checkLineChoice(request.body);
      if (!checked.ok) {
        reply.code(422);
        return { error: checked.error };
      }
      return reviewLineChoice(db, checked.choice);
    });

    app.post("/hygiene/artist-lines", async (request, reply) => {
      const checked = checkLineChoice(request.body);
      if (!checked.ok) {
        reply.code(422);
        return { error: checked.error };
      }
      const applied = applyLineChoice(db, checked.choice);
      showArtistLines(db);
      broadcast("hygiene:changed", {});
      return applied;
    });

    app.delete<{ Params: { id: string } }>("/hygiene/artist-lines/:id", async (request, reply) => {
      const undone = undoLineDecision(db, Number(request.params.id));
      if (!undone) {
        reply.code(404);
        return { error: "not found" };
      }
      showArtistLines(db);
      broadcast("hygiene:changed", {});
      return undone;
    });

    // Issue #666: a missing file whose track still has a copy on the disk,
    // forgotten from Missing files (scan/forgetMissing.ts). One at a time,
    // or every one at once after a duplicate clean-up, worked out when it
    // runs. Nothing on the disk changes, and the track stays, so the library
    // and the map have nothing to fetch again: only the lists do.
    app.post("/hygiene/missing-files/forget", async (request, reply) => {
      const denied = refuseUnlessOwner(request, reply);
      if (denied) return denied;
      const outcome = forgetEveryMissingCopy(db);
      if (outcome.forgotten.length > 0) broadcast("hygiene:changed", {});
      return { forgotten: outcome.forgotten.length, skipped: outcome.skipped };
    });

    app.post<{ Params: { fileId: string } }>("/hygiene/missing-files/:fileId/forget", async (request, reply) => {
      const denied = refuseUnlessOwner(request, reply);
      if (denied) return denied;
      const fileId = Number(request.params.fileId);
      if (!Number.isInteger(fileId) || fileId <= 0) {
        reply.code(400);
        return { error: "Name a missing file.", reason: "bad_request" };
      }
      const result = forgetMissingCopy(db, fileId);
      if (isForgetRefusal(result)) {
        reply.code(result.status);
        return { error: result.error, reason: result.reason };
      }
      broadcast("hygiene:changed", {});
      return result;
    });
  };
}
