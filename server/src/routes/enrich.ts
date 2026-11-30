import type { Database } from "../sqlite.js";
import type { FastifyInstance } from "fastify";
import { runDueJobs } from "../enrich/worker.js";

export function enrichRoutes(db: Database) {
  return async function routes(app: FastifyInstance) {
    app.get("/enrich-jobs", async () =>
      db.prepare("SELECT * FROM enrich_jobs ORDER BY id DESC LIMIT 100").all(),
    );

    app.get<{ Params: { id: string } }>("/enrich-jobs/:id", async (request, reply) => {
      const row = db.prepare("SELECT * FROM enrich_jobs WHERE id = ?").get(request.params.id);
      if (!row) {
        reply.code(404);
        return { error: "not found" };
      }
      return row;
    });

    // How far along the lookups are, for the clients to say so: a first
    // scan of a few thousand tracks queues hours of them, and until this
    // the only count was under Library health's "under the hood". `left`
    // is what will still run, queued or running now. A job that failed for
    // good isn't coming back, so it isn't left. One indexed read, and no
    // write.
    app.get("/enrich/status", async () => {
      const rows = db.prepare("SELECT status, COUNT(*) AS count FROM enrich_jobs GROUP BY status").all() as {
        status: string;
        count: number;
      }[];
      const count = (status: string) => rows.find((row) => row.status === status)?.count ?? 0;
      return { left: count("queued") + count("running"), done: count("done") };
    });

    // Manual nudge — the background poller (index.ts) already drains due
    // jobs on its own interval; this is for tests/dev convenience when
    // waiting for the next tick would be slower than useful.
    app.post("/enrich/run", async () => {
      void runDueJobs(db);
      return { ok: true };
    });
  };
}
