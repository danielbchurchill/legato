import type { Database } from "../sqlite.js";

/** Where a node came to rest. `placed` is set by a drop (true) or a
 * release (false); a plain settle leaves it out, and the flag as it was. */
export type SettledPosition = { id: number; x: number; y: number; placed?: boolean };

// #274: the map's physics runs in the client, so the client reports where
// nodes came to rest each time it settles, and GET /nodes hands those spots
// back on the next visit. Only nodes that moved arrive here, in one batch
// per settle.
//
// A node the user dragged has user_x/user_y, which the client reads first.
// Since #46 a drop is a starting point, not a pin, so a dragged node keeps
// drifting after the drop. Its user_x/user_y moves to where it came to rest
// too; otherwise it would reopen at the drop point rather than where it was
// left. A node that was never dragged keeps a null user_x/user_y.
//
// Legato v4 (#638): a drop now says so. An entry with `placed: true` is a
// node dropped by hand: its drop point becomes its user and resting spot,
// and the map holds it there from then on. A plain settle never moves a
// placed node, so another device whose map still has it loose can't carry
// it off by saving its own settle. `placed: false` lets the layout have it
// again from where it is.
export function saveSettledPositions(db: Database, positions: SettledPosition[]): number {
  const settle = db.prepare(
    `UPDATE positions SET settled_x = ?, settled_y = ?,
       user_x = CASE WHEN user_x IS NULL THEN NULL ELSE ? END,
       user_y = CASE WHEN user_y IS NULL THEN NULL ELSE ? END
     WHERE node_id = ? AND granularity = 'tracks' AND placed = 0`,
  );
  const place = db.prepare(
    `UPDATE positions SET settled_x = ?, settled_y = ?, user_x = ?, user_y = ?, placed = 1
     WHERE node_id = ? AND granularity = 'tracks'`,
  );
  const release = db.prepare(
    `UPDATE positions SET settled_x = ?, settled_y = ?,
       user_x = CASE WHEN user_x IS NULL THEN NULL ELSE ? END,
       user_y = CASE WHEN user_y IS NULL THEN NULL ELSE ? END,
       placed = 0
     WHERE node_id = ? AND granularity = 'tracks'`,
  );
  let saved = 0;
  const applyAll = db.transaction(() => {
    for (const p of positions) {
      const statement = p.placed === true ? place : p.placed === false ? release : settle;
      saved += statement.run(p.x, p.y, p.x, p.y, p.id).changes;
    }
  });
  applyAll();
  return saved;
}

/** Lets the layout have these nodes back, or every placed node when `ids`
 * is null ("Tidy map"). Their spots stay where they are; the client's
 * physics moves them from there. Returns how many were placed. */
export function releasePlacements(db: Database, ids: readonly number[] | null): number {
  if (ids === null) {
    return db.prepare("UPDATE positions SET placed = 0 WHERE placed = 1").run().changes;
  }
  const release = db.prepare("UPDATE positions SET placed = 0 WHERE node_id = ? AND placed = 1");
  let released = 0;
  db.transaction(() => {
    for (const id of ids) released += release.run(id).changes;
  })();
  return released;
}

export function isSettledPositionList(value: unknown): value is SettledPosition[] {
  return (
    Array.isArray(value) &&
    value.every(
      (p) =>
        p != null &&
        typeof p === "object" &&
        Number.isInteger(p.id) &&
        Number.isFinite(p.x) &&
        Number.isFinite(p.y) &&
        (p.placed === undefined || typeof p.placed === "boolean"),
    )
  );
}

export function isNodeIdList(value: unknown): value is number[] {
  return Array.isArray(value) && value.every((id) => Number.isInteger(id));
}
