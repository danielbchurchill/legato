import type { Database } from "../sqlite.js";
import type { FieldDiff } from "./diff.js";
import type { TagFields } from "./fields.js";
import { applyTagWrite } from "./writer.js";

/* One reviewed tag_writes row written to its file: the write, the marker
 * the watcher's guard skips Legato's own writes by (guard.ts), and the
 * row's status. A failure is recorded on the row, which is how Library
 * health shows it. Shared by routes/tag-writes.ts and the MusicBrainz IDs a
 * release set by hand writes (#594, enrich/manualMatch.ts). */

export type TagWriteRow = { id: number; file_id: number; diff_json: string };

function message(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

export async function writeTagWriteRow(db: Database, row: TagWriteRow): Promise<{ ok: true } | { ok: false; error: string }> {
  const file = db.prepare("SELECT id, file_path FROM files WHERE id = ?").get(row.file_id) as { id: number; file_path: string };
  const diff = JSON.parse(row.diff_json) as FieldDiff[];
  const changes = Object.fromEntries(diff.map((d) => [d.field, d.newValue])) as TagFields;
  try {
    const { writeId, writtenMtime } = await applyTagWrite(file.file_path, changes);
    db.prepare("UPDATE files SET app_write_marker = ?, last_written_mtime = ? WHERE id = ?").run(writeId, writtenMtime, file.id);
    db.prepare("UPDATE tag_writes SET status = 'written', written_at = datetime('now') WHERE id = ?").run(row.id);
    return { ok: true };
  } catch (err) {
    db.prepare("UPDATE tag_writes SET status = 'failed', error_message = ? WHERE id = ?").run(message(err), row.id);
    return { ok: false, error: message(err) };
  }
}
