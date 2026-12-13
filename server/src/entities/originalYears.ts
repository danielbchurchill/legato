import type { Database } from "../sqlite.js";

/* #672: the year a record first came out.
 *
 * A file's own year (released_in, match/edges.ts) is what the app shows for
 * a track and an album, and a reissue's is the reissue's: a 2011 remaster of
 * a 1971 album is 2011 there. Insights asks a different question, when the
 * music came out, and a reissue's year made a career look decades long and
 * moved albums to the wrong decade. So a track's original year is the
 * earliest year anything says it came out:
 *
 *   - its files' original date (ORIGINALDATE, TDOR) and original year
 *     (ORIGINALYEAR, TORY, TXXX:originalyear), which taggers such as Picard
 *     write from the release group's first release (scan/tags.ts);
 *   - its album's MusicBrainz first-release date (field_provenance's
 *     first_release_date, written by enrich/credits.ts);
 *   - its files' own date.
 *
 * The issue asked for the own date only when none of the others is known.
 * The earliest of all four is the rule instead: an album you hold dated 1965
 * can't have first come out in 1971, and an automatic MusicBrainz match to
 * the wrong release group (a later compilation of the same title) would
 * otherwise move a 1965 album to the compilation's year.
 *
 * Recompute keeps a track's in recordings.original_year and an album's
 * earliest and latest in albums.original_year_min and _max (migration 0068,
 * entities/aggregate.ts). A MusicBrainz date can land after the recompute,
 * since enrichment doesn't start one, so what Insights reads at request time
 * folds the album's date in again (insights/listening.ts). */

/** The year a date or a year tag starts with, when it's four digits. */
export function yearOf(value: unknown): number | null {
  if (typeof value === "number") return Number.isInteger(value) && value >= 1000 && value <= 9999 ? value : null;
  if (typeof value !== "string") return null;
  const match = /^(\d{4})/.exec(value.trim());
  if (!match) return null;
  const year = Number(match[1]);
  return year >= 1000 ? year : null;
}

/** The earlier of two years, either of which may be unknown. */
export function earliest(a: number | null | undefined, b: number | null | undefined): number | null {
  if (a == null) return b ?? null;
  if (b == null) return a;
  return Math.min(a, b);
}

/** What a file's tags_raw says about when its music came out. */
export type CopyDates = {
  releaseDate?: unknown;
  pressingDate?: unknown;
  originalDate?: unknown;
  originalYear?: unknown;
};

/** The earliest year one file gives its music. */
export function copyOriginalYear(dates: CopyDates): number | null {
  return [dates.releaseDate, dates.pressingDate, dates.originalDate, dates.originalYear]
    .map(yearOf)
    .reduce<number | null>((min, year) => earliest(min, year), null);
}

/** The columns of a file's tags_raw copyOriginalYear reads, for a SELECT
 *  over files `f`. json_extract, so no file's whole tags are parsed. */
export const COPY_DATES_SQL = `CASE WHEN json_valid(f.tags_raw) THEN json_extract(f.tags_raw, '$.releaseDate') END AS releaseDate,
       CASE WHEN json_valid(f.tags_raw) THEN json_extract(f.tags_raw, '$.pressingDate') END AS pressingDate,
       CASE WHEN json_valid(f.tags_raw) THEN json_extract(f.tags_raw, '$.originalDate') END AS originalDate,
       CASE WHEN json_valid(f.tags_raw) THEN json_extract(f.tags_raw, '$.originalYear') END AS originalYear`;

/** Each recording's earliest year by its present files' tags, without its
 *  album's MusicBrainz date. */
export function fileOriginalYears(db: Database): Map<number, number> {
  const out = new Map<number, number>();
  for (const row of db
    .prepare(`SELECT f.recording_node_id AS id, ${COPY_DATES_SQL} FROM files f WHERE f.missing_since IS NULL`)
    .all() as ({ id: number } & CopyDates)[]) {
    const year = copyOriginalYear(row);
    if (year == null) continue;
    const had = out.get(row.id);
    if (had == null || year < had) out.set(row.id, year);
  }
  return out;
}

/** The MusicBrainz first-release date the details tab shows for an album
 *  (nodeMetadata.ts): the active value, the most confident and then the
 *  newest first. As a correlated subquery on an album id column. */
export function firstReleaseYearSql(albumColumn: string): string {
  return `(SELECT CAST(substr(fp.value, 1, 4) AS INTEGER) FROM field_provenance fp
            WHERE fp.node_id = ${albumColumn} AND fp.field = 'first_release_date' AND fp.source = 'musicbrainz'
              AND fp.is_active = 1 AND fp.value GLOB '[0-9][0-9][0-9][0-9]*'
            ORDER BY fp.confidence DESC, fp.updated_at DESC, fp.id DESC LIMIT 1)`;
}

/** Every album's MusicBrainz first-release year, by the same rule, read in
 *  one pass for a recompute. */
export function firstReleaseYears(db: Database): Map<number, number> {
  const out = new Map<number, number>();
  for (const row of db
    .prepare(
      `SELECT node_id AS id, value FROM field_provenance
        WHERE field = 'first_release_date' AND source = 'musicbrainz' AND is_active = 1
          AND value GLOB '[0-9][0-9][0-9][0-9]*'
        ORDER BY node_id, confidence DESC, updated_at DESC, id DESC`,
    )
    .all() as { id: number; value: string }[]) {
    if (out.has(row.id)) continue;
    const year = yearOf(row.value);
    if (year != null) out.set(row.id, year);
  }
  return out;
}
