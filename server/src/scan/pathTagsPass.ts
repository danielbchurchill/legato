import path from "node:path";
import type { Database } from "../sqlite.js";
import { enqueueEnrichmentIfNeeded } from "../enrich/queue.js";
import { tryFuzzyMatch } from "../match/collapse.js";
import { writeInChunks } from "../writeInChunks.js";
import { PATH_FIELDS, PATH_RULES_VERSION, withPathTags, withoutPathTags, type StoredTags } from "./pathTags.js";

/* Issue #682: the path's fields for rows stored before them, or by other
 * rules (pathTags.ts). A scan doesn't read a file again until it changes,
 * but its path is in the database, so this gives each row what the scan
 * would store for it now, without opening the file: tags_raw, the
 * track_no column, the recording's title where the file's name was all it
 * had, and the fuzzy match's normalized columns. It runs at the start of a
 * recompute (recompute.ts), so the local edges migration 0057's triggers
 * queue for the rows it changes are derived in the same run, once for each
 * version of the rules: a settings row says which rules every row was last
 * worked out by.
 *
 * It's on the recompute's Worker, and the request loop waits while that
 * holds a write transaction, so it reads the rows a page at a time and
 * writes through writeInChunks, and only to the rows whose path's fields
 * change. A field the file's own tag gave is never replaced: only those
 * named in `fromPath`, or missing, are worked out. */

export const PATH_RULES_SETTING = "pathTagsRules";
const PAGE = 500;

type Row = {
  id: number;
  file_path: string;
  tags_raw: string;
  recording_node_id: number;
  match_source: string;
  missing_since: string | null;
  root: string | null;
};

type Change = { row: Row; before: StoredTags; after: StoredTags };

/** Whether stored rows are owed the path's fields by this build's rules. */
export function pathTagsOwed(db: Database): boolean {
  const row = db.prepare("SELECT value FROM settings WHERE key = ?").get(PATH_RULES_SETTING) as { value: string } | undefined;
  return row?.value !== PATH_RULES_VERSION;
}

// Rows a field of the path's could fill or has filled. Anything else the
// rules can't change, so the pass never reads it into memory.
const CANDIDATES = `SELECT f.id, f.file_path, f.tags_raw, f.recording_node_id, f.match_source, f.missing_since, r.path AS root
  FROM files f LEFT JOIN library_roots r ON r.id = f.library_root_id
  WHERE f.id > ? AND json_valid(f.tags_raw) AND (
    coalesce(trim(json_extract(f.tags_raw, '$.title')), '') = ''
    OR coalesce(trim(json_extract(f.tags_raw, '$.artist')), '') = ''
    OR coalesce(trim(json_extract(f.tags_raw, '$.album')), '') = ''
    OR json_extract(f.tags_raw, '$.trackNo') IS NULL
    OR json_extract(f.tags_raw, '$.fromPath') IS NOT NULL)
  ORDER BY f.id LIMIT ${PAGE}`;

function sameList(a: readonly string[] | undefined, b: readonly string[] | undefined): boolean {
  return (a ?? []).join("\0") === (b ?? []).join("\0");
}

function changeFor(row: Row): Change | null {
  let before: StoredTags;
  try {
    before = JSON.parse(row.tags_raw) as StoredTags;
  } catch {
    return null;
  }
  if (before === null || typeof before !== "object") return null;
  const after = withPathTags(withoutPathTags(before), row.file_path, row.root);
  const same = PATH_FIELDS.every((field) => before[field] === after[field]) && sameList(before.fromPath, after.fromPath);
  return same ? null : { row, before, after };
}

// Inside a chunk's transaction, which takes the write lock as it begins
// (sqlite.ts), the row is read again and the change worked out from that: a
// rescan, #672's original years (scan/originalYears.ts) or the artist-credit
// pass may have written it since the page was read, and whatever they wrote
// stays. Answers whether the row changed.
function apply(db: Database, candidate: Row): boolean {
  const fresh = db.prepare("SELECT tags_raw, recording_node_id, match_source, missing_since FROM files WHERE id = ?").get(candidate.id) as
    Pick<Row, "tags_raw" | "recording_node_id" | "match_source" | "missing_since"> | undefined;
  if (!fresh) return false;
  const change = changeFor({ ...candidate, ...fresh });
  if (!change) return false;
  const { row, before, after } = change;
  const tagsRaw = JSON.stringify(after);
  db.prepare("UPDATE files SET tags_raw = ? WHERE id = ?").run(tagsRaw, row.id);
  if (before.trackNo !== after.trackNo) db.prepare("UPDATE files SET track_no = ? WHERE id = ?").run(after.trackNo, row.id);

  // The scan titles a recording by the file's title, or else its name. Only
  // a title still the one the scan gave it changes: a title anything else
  // set (a match, an edit) stays.
  const name = path.basename(row.file_path, path.extname(row.file_path));
  const was = before.title ?? name;
  const now = after.title ?? name;
  if (was !== now) {
    db.prepare("UPDATE nodes SET title = ?, updated_at = datetime('now') WHERE id = ? AND title = ?").run(now, row.recording_node_id, was);
  }

  // What collapse's last tier and the scan's enrichment do for a file whose
  // title or artist changed: the fuzzy match's columns for a file no other
  // tier matched, and a MusicBrainz lookup when what it searches with (the
  // recording's title and the artist) is new. A missing file is left to the
  // scan that finds it again, as the rest of the recompute leaves it.
  if (row.missing_since != null) return true;
  if (
    (before.title !== after.title || before.artist !== after.artist) &&
    (row.match_source === "unmatched" || row.match_source === "fuzzy_pending")
  ) {
    tryFuzzyMatch(db, { ...row, tags_raw: tagsRaw });
  }
  if (was !== now || before.artist !== after.artist) enqueueEnrichmentIfNeeded(db, row.recording_node_id);
  return true;
}

/** Gives every stored row the path's fields by this build's rules, once per
 *  version of them, and answers how many rows changed. */
export function applyPathTagsIfOwed(db: Database): number {
  if (!pathTagsOwed(db)) return 0;
  const page = db.prepare(CANDIDATES);
  let changed = 0;
  let after = 0;
  for (;;) {
    const rows = page.all(after) as Row[];
    if (rows.length === 0) break;
    after = rows[rows.length - 1]!.id;
    const candidates = rows.filter((row) => changeFor(row) !== null);
    writeInChunks(db, candidates, (row) => {
      if (apply(db, row)) changed++;
    });
  }
  // Only once every row is done: a run that stops partway leaves the rest,
  // and the version, to the next one.
  db.prepare("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(
    PATH_RULES_SETTING,
    PATH_RULES_VERSION,
  );
  return changed;
}
