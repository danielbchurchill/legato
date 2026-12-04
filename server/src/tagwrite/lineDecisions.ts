import type { Database } from "../sqlite.js";
import { namesAtJoiners, splitArtistCredit, withLibrary } from "../scan/artist-credit.js";
import { artistNameKey } from "../match/artistLookup.js";
import { lineKey } from "../match/artistLineDecisions.js";
import { recordingsCarrying } from "../match/artistLines.js";
import { deriveRecordingEdges } from "../match/edges.js";
import { renameInLine, sameName } from "./credits.js";

/* Issue #614: an artist's rename (#464) and the owner's decisions about
 * joined lines (#595, match/artistLineDecisions.ts). A decision is keyed by
 * the line's text, and a rename rewrites that text in the files, so left
 * alone it would point at a line no file carries any more, and the new line
 * would be decided afresh by the rules. So a rename carries each decision
 * that names the artist along with it:
 *
 * - a split that named them keeps its names, with the one renamed, under
 *   the line the files now carry ("Willie Nelson & Somebody Unheard Of"
 *   renamed from "Somebody Unheard Of" is "Willie Nelson & Somebody Else",
 *   split into Willie Nelson and Somebody Else);
 * - a line kept whole, renamed as the artist it is, is kept whole under its
 *   new text, or forgotten when the new name has no "," or "&" to decide.
 *
 * Decisions move when the first of the edit's writes is approved, beside
 * the node's own rename (rename.ts's applyNodeEdit), and come back exactly
 * as they were, id and date included, when the last is reverted. The old
 * decision stays while a file still carries the old line, one the writer
 * couldn't write or that's waiting in Library health, and goes once none
 * does (settleLineDecisions). What moved is kept on the edit's row
 * (migration 0065). Each line whose decision changed has its tracks derived
 * again. */

type DecisionRow = {
  id: number;
  line_key: string;
  line: string;
  kind: "split" | "whole";
  names: string | null;
  decided_at: string;
};

/** One decision a rename carried over. `after` is null when the rename left
 *  nothing to decide; `displaced` is a decision the owner had already made
 *  about the new line, which this replaced; `dropped` says whether `before`
 *  has been taken away, once no file carried its line. */
type Move = { before: DecisionRow; after: Omit<DecisionRow, "id"> | null; displaced: DecisionRow | null; dropped: boolean };

const COLUMNS = "id, line_key, line, kind, names, decided_at";

function rowAt(db: Database, key: string): DecisionRow | null {
  return (db.prepare(`SELECT ${COLUMNS} FROM artist_line_decisions WHERE line_key = ?`).get(key) as DecisionRow | undefined) ?? null;
}

function insert(db: Database, row: DecisionRow | Omit<DecisionRow, "id">): void {
  if ("id" in row) {
    db.prepare(`INSERT INTO artist_line_decisions (${COLUMNS}) VALUES (?, ?, ?, ?, ?, ?)`).run(
      row.id,
      row.line_key,
      row.line,
      row.kind,
      row.names,
      row.decided_at,
    );
  } else {
    db.prepare("INSERT INTO artist_line_decisions (line_key, line, kind, names, decided_at) VALUES (?, ?, ?, ?, ?)").run(
      row.line_key,
      row.line,
      row.kind,
      row.names,
      row.decided_at,
    );
  }
}

function remove(db: Database, id: number): void {
  db.prepare("DELETE FROM artist_line_decisions WHERE id = ?").run(id);
}

function same(row: DecisionRow | null, as: Omit<DecisionRow, "id">): boolean {
  return row != null && row.line === as.line && row.kind === as.kind && row.names === as.names;
}

function parsedNames(row: DecisionRow): string[] {
  try {
    return row.names ? (JSON.parse(row.names) as string[]) : [];
  } catch {
    return [];
  }
}

function collapse(text: string): string {
  return text.trim().replace(/\s+/g, " ");
}

/** What renaming the artist `from` to `to` does to each of the owner's
 *  decisions that names them. */
function decisionsRenamed(db: Database, from: string, to: string): { before: DecisionRow; after: Omit<DecisionRow, "id"> | null }[] {
  const changed: { before: DecisionRow; after: Omit<DecisionRow, "id"> | null }[] = [];
  for (const row of db.prepare(`SELECT ${COLUMNS} FROM artist_line_decisions ORDER BY id`).all() as DecisionRow[]) {
    let after: Omit<DecisionRow, "id"> | null;
    if (row.kind === "split") {
      const names = parsedNames(row);
      if (!names.some((name) => sameName(name, from))) continue;
      // Two names that come to be one artist are no longer a split.
      const renamed = [
        ...new Map(names.map((name) => (sameName(name, from) ? to : name)).map((name) => [artistNameKey(name), name])).values(),
      ];
      // The line as the rename rewrites it in the files, read with this
      // decision. A name the owner typed that the line doesn't spell leaves
      // the line as it is, and only the name changes.
      const decision = withLibrary([], undefined, undefined, (line) => (lineKey(line) === row.line_key ? names : undefined));
      const line = renameInLine(row.line, from, to, splitArtistCredit, decision);
      after =
        renamed.length < 2
          ? null
          : { line_key: lineKey(line), line, kind: "split", names: JSON.stringify(renamed), decided_at: row.decided_at };
    } else {
      if (lineKey(row.line) !== lineKey(from)) continue;
      const line = collapse(to);
      after =
        namesAtJoiners(line).length < 2 ? null : { line_key: lineKey(line), line, kind: "whole", names: null, decided_at: row.decided_at };
    }
    if (after && same(row, after)) continue;
    changed.push({ before: row, after });
  }
  return changed;
}

function carried(db: Database, line: string): boolean {
  return recordingsCarrying(db, line).length > 0;
}

function derive(db: Database, lines: Iterable<string>): void {
  const recordings = new Set<number>();
  for (const line of lines) for (const recording of recordingsCarrying(db, line)) recordings.add(recording);
  for (const recording of recordings) deriveRecordingEdges(db, recording);
}

function movesOf(db: Database, editId: number): Move[] {
  const row = db.prepare("SELECT line_decisions FROM tag_edits WHERE id = ?").get(editId) as { line_decisions: string | null } | undefined;
  if (!row?.line_decisions) return [];
  try {
    return JSON.parse(row.line_decisions) as Move[];
  } catch {
    return [];
  }
}

function keep(db: Database, editId: number, moves: Move[]): void {
  db.prepare("UPDATE tag_edits SET line_decisions = ? WHERE id = ?").run(moves.length > 0 ? JSON.stringify(moves) : null, editId);
}

/** Carries the decisions naming the artist `from` over to `to`, for the
 *  edit `editId`, once its first write is approved. Runs after the written
 *  files' new tags are stored, so a file still carrying the old line is
 *  one the rename didn't reach. */
export function moveLineDecisions(db: Database, editId: number, from: string, to: string): void {
  const moves: Move[] = [];
  const touched = new Set<string>();
  for (const { before, after } of decisionsRenamed(db, from, to)) {
    const sameKey = after != null && after.line_key === before.line_key;
    let displaced: DecisionRow | null = null;
    if (after && sameKey) {
      db.prepare("UPDATE artist_line_decisions SET line = ?, kind = ?, names = ? WHERE id = ?").run(
        after.line,
        after.kind,
        after.names,
        before.id,
      );
    } else if (after) {
      displaced = rowAt(db, after.line_key);
      if (displaced) remove(db, displaced.id);
      insert(db, after);
    }
    const dropped = !sameKey && !carried(db, before.line);
    if (dropped) remove(db, before.id);
    if (after) touched.add(after.line);
    moves.push({ before, after, displaced, dropped });
  }
  keep(db, editId, moves);
  derive(db, touched);
}

/** After one of a moving edit's writes is approved or reverted, while
 *  another of them stays written: each old decision is there while a file
 *  carries its line, and gone once none does. */
export function settleLineDecisions(db: Database, editId: number): void {
  const moves = movesOf(db, editId);
  if (moves.length === 0) return;
  const touched = new Set<string>();
  for (const move of moves) {
    const { before, after } = move;
    if (after && after.line_key === before.line_key) continue;
    const current = rowAt(db, before.line_key);
    const stillCarried = carried(db, before.line);
    if (!move.dropped && current?.id === before.id && !stillCarried) {
      remove(db, before.id);
      move.dropped = true;
    } else if (move.dropped && stillCarried && !current) {
      insert(db, before);
      move.dropped = false;
      touched.add(before.line);
    }
  }
  keep(db, editId, moves);
  derive(db, touched);
}

/** Puts every decision the edit moved back as it was, once its last write
 *  is reverted. A decision the owner has changed since is theirs, and
 *  stays: only what the rename set is taken back. */
export function restoreLineDecisions(db: Database, editId: number): void {
  const moves = movesOf(db, editId);
  if (moves.length === 0) return;
  const touched = new Set<string>();
  for (const { before, after, displaced } of [...moves].reverse()) {
    if (after && after.line_key === before.line_key) {
      const current = rowAt(db, before.line_key);
      if (current?.id === before.id && same(current, after)) {
        db.prepare("UPDATE artist_line_decisions SET line = ?, kind = ?, names = ?, decided_at = ? WHERE id = ?").run(
          before.line,
          before.kind,
          before.names,
          before.decided_at,
          before.id,
        );
      }
    } else {
      if (after) {
        const current = rowAt(db, after.line_key);
        if (current && same(current, after)) remove(db, current.id);
        if (displaced && !rowAt(db, displaced.line_key)) insert(db, displaced);
        touched.add(after.line);
      }
      if (!rowAt(db, before.line_key)) insert(db, before);
    }
    touched.add(before.line);
  }
  keep(db, editId, []);
  derive(db, touched);
}
