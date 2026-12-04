import type { Database } from "../sqlite.js";
import { joinedParts, namesAtJoiners, titleFeatureClauses } from "../scan/artist-credit.js";
import { artistNameKey, findArtistByName } from "./artistLookup.js";
import {
  decisionById,
  decisionFor,
  forgetLineDecision,
  lineKey,
  recordLineDecision,
  type LineDecision,
} from "./artistLineDecisions.js";
import { deriveRecordingEdges } from "./edges.js";

/* Issue #595: deciding by hand whether a line joined by "," or "&" is one
 * artist or several. A joined artist's details offer "split into…", the
 * names proposed at each joiner and editable; an artist an automatic split
 * made offers "this is one artist: <the line>". A review says what each
 * would do, applying keeps the decision (artistLineDecisions.ts) and
 * derives again every track that carries the line, and Library health
 * lists every decision with a way to undo it, which derives them again.
 *
 * Nothing is written to the files: the decision lives in the database. A
 * rename of one of the artists afterwards is #464's, which rewrites each
 * line that names them, so "Willie Nelson & Somebody" renamed from
 * "Somebody" writes "Willie Nelson & Somebody Else" into the files. The
 * decision follows it there (#614, tagwrite/lineDecisions.ts), and comes
 * back when the rename is reverted. */

type TagLines = { artist?: string | null; title?: string | null };

function tagsOf(raw: string | null): TagLines | null {
  try {
    return JSON.parse(raw ?? "null") as TagLines | null;
  } catch {
    return null;
  }
}

/** The joined parts of a file's artist line and of its title's feature
 *  clauses (#591), which split by the same function. */
function joinedLinesOf(tags: TagLines): string[] {
  return [...joinedParts(tags.artist), ...titleFeatureClauses(tags.title).flatMap(joinedParts)];
}

// The present files whose artist or title holds "," or "&", in SQL, so a
// click doesn't parse every file's tags to find the few that have one.
const JOINED_FILES_SQL = `SELECT DISTINCT f.recording_node_id AS recording, f.tags_raw AS tagsRaw
    FROM files f
   WHERE f.missing_since IS NULL AND CASE WHEN json_valid(f.tags_raw) THEN
     instr(coalesce(json_extract(f.tags_raw, '$.artist'), ''), ',') + instr(coalesce(json_extract(f.tags_raw, '$.artist'), ''), '&')
     + instr(coalesce(json_extract(f.tags_raw, '$.title'), ''), ',') + instr(coalesce(json_extract(f.tags_raw, '$.title'), ''), '&')
     > 0 ELSE 0 END`;

/** Every recording one of whose present files carries the line, in its
 *  artist line or a title's feature clause, by the line's folded text. */
export function recordingsCarrying(db: Database, line: string): number[] {
  const key = lineKey(line);
  const recordings = new Set<number>();
  for (const row of db.prepare(JOINED_FILES_SQL).all() as { recording: number; tagsRaw: string | null }[]) {
    if (recordings.has(row.recording)) continue;
    const tags = tagsOf(row.tagsRaw);
    if (tags && joinedLinesOf(tags).some((part) => lineKey(part) === key)) recordings.add(row.recording);
  }
  return [...recordings];
}

/** What an artist's details offer. `joined` is a node named after a whole
 *  joined line: the names it would split into, proposed at its joiners,
 *  and the decision already made about it. `splitFrom` is the lines an
 *  automatic split made this artist from, each of which can be kept whole,
 *  and `splitByHand` the ones the owner split. */
export type ArtistLines = {
  joined: { line: string; names: string[]; decision: LineDecision | null } | null;
  splitFrom: { line: string }[];
  splitByHand: { line: string; decision: LineDecision }[];
};

// The most lines a node's details list, for the rare artist split out of
// many different lines.
const MOST_LINES = 5;

export function artistLines(db: Database, nodeId: number): ArtistLines | null {
  const node = db.prepare("SELECT title FROM nodes WHERE id = ? AND type = 'artist'").get(nodeId) as { title: string } | undefined;
  if (!node) return null;

  const names = namesAtJoiners(node.title);
  const joined = names.length >= 2 ? { line: node.title, names, decision: decisionFor(db, node.title) } : null;

  // The lines its tracks carry that it's a name on, and that its tracks
  // don't credit whole: those were split, and it came out of them.
  const key = artistNameKey(node.title);
  const credited = db
    .prepare(
      `SELECT DISTINCT e.from_node AS recording FROM edges e
        WHERE e.to_node = ? AND e.source = 'local' AND e.type IN ('performed_by', 'featured_artist')`,
    )
    .all(nodeId) as { recording: number }[];
  const creditedWhole = db.prepare(
    `SELECT 1 FROM edges e JOIN nodes n ON n.id = e.to_node
      WHERE e.from_node = ? AND e.source = 'local' AND e.type IN ('performed_by', 'featured_artist') AND lower(trim(n.title)) IN (?, ?)
      LIMIT 1`,
  );
  const files = db.prepare("SELECT tags_raw FROM files WHERE recording_node_id = ? AND missing_since IS NULL");
  const splitFrom = new Map<string, { line: string }>();
  const splitByHand = new Map<string, { line: string; decision: LineDecision }>();
  for (const { recording } of credited) {
    for (const file of files.all(recording) as { tags_raw: string | null }[]) {
      const tags = tagsOf(file.tags_raw);
      if (!tags) continue;
      for (const line of joinedLinesOf(tags)) {
        const lk = lineKey(line);
        if (splitFrom.has(lk) || splitByHand.has(lk) || artistNameKey(line) === key) continue;
        const decision = decisionFor(db, line);
        const nameKeys = (decision?.kind === "split" && decision.names ? decision.names : namesAtJoiners(line)).map(artistNameKey);
        if (!nameKeys.includes(key)) continue;
        const lowered = line.trim().toLowerCase();
        if (creditedWhole.get(recording, lowered, lowered.startsWith("the ") ? lowered.slice(4) : `the ${lowered}`)) continue;
        if (decision?.kind === "split") splitByHand.set(lk, { line, decision });
        else if (decision?.kind !== "whole") splitFrom.set(lk, { line });
      }
    }
    if (splitFrom.size + splitByHand.size >= MOST_LINES) break;
  }
  return { joined, splitFrom: [...splitFrom.values()], splitByHand: [...splitByHand.values()] };
}

export type LineChoice = { line: string; kind: "split" | "whole"; names: string[] | null };
export type LineChoiceResult = { ok: true; choice: LineChoice } | { ok: false; error: string };

const MOST_NAME_LENGTH = 300;

/** The request's decision, checked: a line with a joiner, and for a split
 *  at least two different names. */
export function checkLineChoice(raw: unknown): LineChoiceResult {
  const body = (raw ?? {}) as { line?: unknown; kind?: unknown; names?: unknown };
  const line = typeof body.line === "string" ? body.line.trim().replace(/\s+/g, " ") : "";
  if (namesAtJoiners(line).length < 2) return { ok: false, error: "That name has no “,” or “&” to split at." };
  if (body.kind === "whole") return { ok: true, choice: { line, kind: "whole", names: null } };
  if (body.kind !== "split") return { ok: false, error: "Say whether it's one artist or several." };
  if (!Array.isArray(body.names) || body.names.some((n) => typeof n !== "string")) {
    return { ok: false, error: "The split needs a list of names." };
  }
  const names = (body.names as string[]).map((n) => n.trim().replace(/\s+/g, " ")).filter((n) => n !== "");
  if (names.some((n) => n.length > MOST_NAME_LENGTH)) return { ok: false, error: "One of those names is too long." };
  const distinct = [...new Map(names.map((n) => [artistNameKey(n), n])).values()];
  if (distinct.length < 2) return { ok: false, error: "A split needs at least two different names." };
  return { ok: true, choice: { line, kind: "split", names: distinct } };
}

/** What a decision would change, for the review: the artists the line will
 *  credit, each with how many tracks and albums it will be on through
 *  this line, and whether the library has them already. */
export type LineReview = {
  line: string;
  kind: "split" | "whole";
  tracks: number;
  albums: number;
  artists: { name: string; existing: boolean; tracks: number; albums: number }[];
  replaces: LineDecision | null;
};

export function reviewLineChoice(db: Database, choice: LineChoice): LineReview {
  const recordings = recordingsCarrying(db, choice.line);
  const albums = recordings.length
    ? (
        db
          .prepare(
            `SELECT COUNT(DISTINCT to_node) AS n FROM edges
              WHERE type = 'appears_on' AND from_node IN (${recordings.map(() => "?").join(",")})`,
          )
          .get(...recordings) as { n: number }
      ).n
    : 0;
  const names = choice.kind === "split" ? choice.names! : [choice.line];
  return {
    line: choice.line,
    kind: choice.kind,
    tracks: recordings.length,
    albums,
    // Every track that carries the line credits each of its names.
    artists: names.map((name) => ({ name, existing: findArtistByName(db, name) !== undefined, tracks: recordings.length, albums })),
    replaces: decisionFor(db, choice.line),
  };
}

/** Keeps the decision and derives every track carrying the line again.
 *  Answers the decision and the artist node the line's first name is now,
 *  for the details panel to open. */
export function applyLineChoice(db: Database, choice: LineChoice): { decision: LineDecision; recordings: number; nodeId: number | null } {
  const decision = recordLineDecision(db, choice.line, choice.kind, choice.names);
  const recordings = recordingsCarrying(db, choice.line);
  for (const recording of recordings) deriveRecordingEdges(db, recording);
  const first = choice.kind === "split" ? choice.names![0]! : choice.line;
  return { decision, recordings: recordings.length, nodeId: findArtistByName(db, first) ?? null };
}

/** Forgets a decision and derives the tracks carrying its line again, so
 *  the rules decide it as if the owner never had. */
export function undoLineDecision(db: Database, id: number): { decision: LineDecision; recordings: number } | null {
  const decision = decisionById(db, id);
  if (!decision) return null;
  forgetLineDecision(db, id);
  const recordings = recordingsCarrying(db, decision.line);
  for (const recording of recordings) deriveRecordingEdges(db, recording);
  return { decision, recordings: recordings.length };
}
