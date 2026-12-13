import type { Database } from "../sqlite.js";
import type { FastifyInstance } from "fastify";
import { shouldScrobble } from "../plays/scrobble.js";
import { broadcast } from "../ws.js";
import {
  HISTORY_SCOPES,
  playHistory,
  TOP_RANGES,
  topPlays,
  type HistoryScope,
  type TopRange,
} from "../plays/history.js";

type PlayBody = { fileId: number; startedAt: string; msPlayed: number };

// The scrobble threshold is enforced here, not trusted from the client —
// usePlayback.ts reports every listening span it observes and this route is
// the single place that decides whether it actually counts as a play, so a
// future second client (LAN/remote/mobile, per Legato's platform split)
// gets the same rule for free instead of re-implementing it.
export function playsRoutes(db: Database) {
  return async function routes(app: FastifyInstance) {
    app.post<{ Body: PlayBody }>("/plays", async (request, reply) => {
      const { fileId, startedAt, msPlayed } = request.body;

      const file = db.prepare("SELECT recording_node_id, duration_ms FROM files WHERE id = ?").get(fileId) as
        | { recording_node_id: number; duration_ms: number | null }
        | undefined;
      if (!file) {
        reply.code(404);
        return { error: "file not found" };
      }

      if (!shouldScrobble(msPlayed, file.duration_ms)) {
        return { recorded: false };
      }

      db.prepare(
        "INSERT INTO plays (recording_node_id, file_id, started_at, ms_played, source) VALUES (?, ?, ?, ?, 'desktop')",
      ).run(file.recording_node_id, fileId, startedAt, msPlayed);
      // #642: History, its "recently played" in Collections and the play
      // counts beside them fetch again.
      broadcast("plays:recorded", { recordingNodeId: file.recording_node_id, fileId });

      return { recorded: true };
    });

    // #642: History in the rail, the listening trail and the phone's History
    // page. The shape is the one ORCHESTRATOR.md's contract between W09, W06
    // and W11 names; plays/history.ts says what a session is.
    app.get<{ Querystring: { scope?: string; before?: string; limit?: string } }>(
      "/plays/history",
      async (request, reply) => {
        const { scope = "all", before, limit } = request.query;
        if (!(HISTORY_SCOPES as readonly string[]).includes(scope)) {
          reply.code(400);
          return { error: `scope is one of ${HISTORY_SCOPES.join(", ")}` };
        }
        const count = limit == null ? undefined : Number(limit);
        if (count != null && !(count > 0)) {
          reply.code(400);
          return { error: "limit is a number above 0" };
        }
        return playHistory(db, { scope: scope as HistoryScope, before: before || null, limit: count });
      },
    );

    // History's "most played": tracks, and since #672 artists and albums,
    // by plays over 30 days, a year or all time, each with its last play,
    // and the tracks on repeat over the last 30 days.
    app.get<{ Querystring: { range?: string; limit?: string } }>("/plays/top", async (request, reply) => {
      const { range = "30d", limit } = request.query;
      if (!(TOP_RANGES as readonly string[]).includes(range)) {
        reply.code(400);
        return { error: `range is one of ${TOP_RANGES.join(", ")}` };
      }
      const count = limit == null ? undefined : Number(limit);
      if (count != null && !(count > 0)) {
        reply.code(400);
        return { error: "limit is a number above 0" };
      }
      return topPlays(db, range as TopRange, count);
    });
  };
}
