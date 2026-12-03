import type { Database } from "../sqlite.js";
import { foldsWhole, normalizeArtistName } from "../enrich/artistName.js";

// Issue #595: the owner's word on a line joined by "," or "&", kept in
// migration 0060's table by the line's folded text: several artists, named
// as they chose, or one. scan/artist-credit.ts's splitPart reads it before
// anything else, through `byHand` on the evidence (match/evidence.ts), so
// every scan, lookup and re-derive honours it.

export type LineDecision = { id: number; line: string; kind: "split" | "whole"; names: string[] | null; decidedAt: string };

/** The table's key for a line: the fold 0062's MusicBrainz answers are kept
 *  under (enrich/artistName.ts's normalizeArtistName), so "Smith & Jones"
 *  and "smith  &  JONES" are one line. A line in a script that fold can't
 *  keep whole is kept by its own lower-cased text instead; such a key keeps
 *  letters the fold would drop, so it never meets a folded one. */
export function lineKey(line: string): string {
  const text = line.trim().replace(/\s+/g, " ");
  return foldsWhole(text) ? normalizeArtistName(text) : text.normalize("NFKC").toLowerCase();
}

type Row = { id: number; line: string; kind: "split" | "whole"; names: string | null; decided_at: string };

function decision(row: Row): LineDecision {
  let names: string[] | null = null;
  if (row.names) {
    try {
      names = JSON.parse(row.names) as string[];
    } catch {
      names = null;
    }
  }
  return { id: row.id, line: row.line, kind: row.kind, names, decidedAt: row.decided_at };
}

/** What the owner decided about a line, for one derive: the names it
 *  splits into, the line alone when they kept it whole, or undefined when
 *  they haven't said. Each line is read once. */
export function lineDecisions(db: Database): (line: string) => readonly string[] | undefined {
  const read = db.prepare("SELECT id, line, kind, names, decided_at FROM artist_line_decisions WHERE line_key = ?");
  const answers = new Map<string, readonly string[] | undefined>();
  return (line) => {
    const key = lineKey(line);
    if (answers.has(key)) return answers.get(key);
    const row = read.get(key) as Row | undefined;
    const found = row ? decision(row) : undefined;
    const answer = !found ? undefined : found.kind === "whole" ? [line] : (found.names ?? undefined);
    answers.set(key, answer);
    return answer;
  };
}

export function decisionFor(db: Database, line: string): LineDecision | null {
  const row = db
    .prepare("SELECT id, line, kind, names, decided_at FROM artist_line_decisions WHERE line_key = ?")
    .get(lineKey(line)) as Row | undefined;
  return row ? decision(row) : null;
}

export function decisionById(db: Database, id: number): LineDecision | null {
  const row = db.prepare("SELECT id, line, kind, names, decided_at FROM artist_line_decisions WHERE id = ?").get(id) as
    | Row
    | undefined;
  return row ? decision(row) : null;
}

/** Every decision, the newest first, for Library health. */
export function listLineDecisions(db: Database): LineDecision[] {
  return (
    db.prepare("SELECT id, line, kind, names, decided_at FROM artist_line_decisions ORDER BY decided_at DESC, id DESC").all() as Row[]
  ).map(decision);
}

/** Keeps the owner's decision about a line, replacing one they made
 *  before. */
export function recordLineDecision(db: Database, line: string, kind: "split" | "whole", names: readonly string[] | null): LineDecision {
  const text = line.trim().replace(/\s+/g, " ");
  db.prepare(
    `INSERT INTO artist_line_decisions (line_key, line, kind, names) VALUES (?, ?, ?, ?)
     ON CONFLICT (line_key) DO UPDATE SET line = excluded.line, kind = excluded.kind, names = excluded.names,
       decided_at = datetime('now')`,
  ).run(lineKey(text), text, kind, kind === "split" ? JSON.stringify(names) : null);
  return decisionFor(db, text)!;
}

export function forgetLineDecision(db: Database, id: number): void {
  db.prepare("DELETE FROM artist_line_decisions WHERE id = ?").run(id);
}
