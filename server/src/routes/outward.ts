import type { FastifyInstance } from "fastify";
import type { Database } from "../sqlite.js";
import { MAX_PAGE, OUTWARD_REACHES, playOutward, type OutwardReach } from "../outward/outward.js";

/* #677: play outward's scored tracks (outward/outward.ts). A POST, as
 * /queue/resolve is, because a station's later pages name every track it
 * already has, and a long station's list doesn't belong in a URL. It reads
 * and never writes. */

type Body = {
  nodeId?: unknown;
  reach?: unknown;
  seed?: unknown;
  limit?: unknown;
  exclude?: unknown;
};

/** The most tracks a page may say the station already has. */
const MAX_EXCLUDE = 20_000;

export function outwardRoutes(db: Database) {
  return async function routes(app: FastifyInstance) {
    app.post<{ Body: Body }>("/outward", async (request, reply) => {
      const body = request.body ?? {};
      const nodeId = Number(body.nodeId);
      if (!Number.isInteger(nodeId)) {
        reply.code(400);
        return { error: "invalid node id" };
      }
      const reach = (body.reach ?? "links") as OutwardReach;
      if (!OUTWARD_REACHES.includes(reach)) {
        reply.code(400);
        return { error: `reach must be one of ${OUTWARD_REACHES.join(", ")}` };
      }
      const exclude = Array.isArray(body.exclude)
        ? body.exclude.filter((id): id is number => Number.isInteger(id))
        : [];
      if (exclude.length > MAX_EXCLUDE) {
        reply.code(400);
        return { error: `exclude names at most ${MAX_EXCLUDE} tracks` };
      }
      const limit = body.limit == null ? undefined : Number(body.limit);
      if (limit != null && !(Number.isInteger(limit) && limit > 0 && limit <= MAX_PAGE)) {
        reply.code(400);
        return { error: `limit must be 1 to ${MAX_PAGE}` };
      }
      const seed = Number.isInteger(body.seed) ? (body.seed as number) : 0;
      const answer = playOutward(db, nodeId, { reach, seed, limit, exclude });
      // 422, not 404: a 404 from here means the route isn't there at all,
      // a server from before #677, and the app says so in its own words.
      if (!answer) {
        reply.code(422);
        return { error: "play outward can't start there", reason: "cannot_start" };
      }
      return answer;
    });
  };
}
