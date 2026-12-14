import type { Database } from "../sqlite.js";
import { writeInChunks } from "../writeInChunks.js";
import { DERIVED_ROWS, nodeReferences } from "../enrich/members.js";

// Issue #617: the people nothing credits any more. An artist or credit node
// is a name some track, some MusicBrainz relation or some band membership
// gives it. When the last of those goes, the node stays: a line kept whole
// by hand ("Smith & Jones" as one artist) leaves Jones, an undone split
// leaves its names, a tag edit leaves the artist the track used to name, a
// track deleted to the trash leaves its artist, and a MusicBrainz credit of
// a kind Legato keeps no edge for leaves the person it named. Search still
// finds each of them as an artist with no tracks, no albums and no credits,
// and nothing ever cleared them but the start's membership prune
// (enrich/members.ts), which only ever looks at artist nodes, and only on a
// start after something marked the bound as smaller.
//
// So each recompute removes them, after recomputeEntities has decided every
// album's artist and every track's (recompute.ts), so nothing derived still
// names someone nothing credits, and before the collaboration edges, the
// map and Insights, which then have one less name to work through.
//
// A node goes only when nothing points at it but rows the server derived
// and makes again if the name comes back: edges of the kinds
// recomputeCollaborationEdges rebuilds from scratch, a seeded map position,
// what enrichment found (a photo, a description, its MBID, its lookups) and
// the aggregate rows. The same rule as the membership prune, by the same
// DERIVED_ROWS. Anything of the owner's keeps it where it is: a favourite,
// a connection drawn by hand (either way round), a position dragged on the
// map, a photo or a field set by hand, or a row in any table that rule
// doesn't know to be derived (a tag edit's history, a playlist entry, a
// table a later migration adds).
//
// Issue #679: record labels too, by the same rule. A label is a name a
// track's tags give it, or MusicBrainz for a release whose files name none
// (match/edges.ts), and it was left behind the same way when the last of
// those went: a label tag corrected, a label renamed into another, an album
// deleted. Now that labels can be on the map and in search, one nothing
// names would be a dot with no lines and a result with nothing under it.

// The edges recomputeCollaborationEdges (entities/collaboration.ts) rebuilds
// from the credits every run, which is why match/edges.ts's stillUsed
// doesn't count them as use either.
const REBUILT_EDGE_TYPES = ["collaborated_with", "same_artist", "same_label"];
const CREDITED_BY = (end: "to_node" | "from_node") =>
  `EXISTS (SELECT 1 FROM edges e WHERE e.${end} = n.id
             AND (e.source = 'manual' OR e.type NOT IN (${REBUILT_EDGE_TYPES.map((t) => `'${t}'`).join(", ")})))`;

const UNCREDITED_SQL = `SELECT n.id FROM nodes n
  WHERE n.type IN ('artist', 'credit', 'label') AND NOT ${CREDITED_BY("to_node")} AND NOT ${CREDITED_BY("from_node")}`;

function quote(name: string): string {
  return `"${name.replaceAll('"', '""')}"`;
}

/** Removes the artist, credit and label nodes that nothing credits and that
 *  carry nothing of the owner's, with the rows the server derived for them.
 *  Returns how many went. Writes nothing when there are none. */
export function removeUnusedPeople(db: Database): number {
  const candidates = (db.prepare(UNCREDITED_SQL).all() as { id: number }[]).map((r) => r.id);
  if (candidates.length === 0) return 0;

  const references = nodeReferences(db);
  // Each asked of one node, by the column's own index where it has one.
  const ownersRow = references.map(({ table, column }) =>
    db.prepare(`SELECT 1 FROM ${quote(table)} WHERE ${quote(column)} = ? AND NOT (${DERIVED_ROWS[table] ?? "0"}) LIMIT 1`),
  );
  const removeDerived = references.flatMap(({ table, column }) => {
    const derived = DERIVED_ROWS[table];
    return derived === undefined ? [] : [db.prepare(`DELETE FROM ${quote(table)} WHERE ${quote(column)} = ? AND (${derived})`)];
  });
  const stillUncredited = db.prepare(`${UNCREDITED_SQL} AND n.id = ?`);
  const removeNode = db.prepare("DELETE FROM nodes WHERE id = ?");

  let removed = 0;
  // In pieces, like everything recompute writes (writeInChunks.ts). Each
  // node is asked again inside its piece's transaction: the request loop
  // may have credited it since the list was read.
  writeInChunks(db, candidates, (id) => {
    if (stillUncredited.get(id) == null) return;
    if (ownersRow.some((statement) => statement.get(id) != null)) return;
    for (const statement of removeDerived) statement.run(id);
    removeNode.run(id);
    removed += 1;
  });
  return removed;
}
