import type { Database } from "./sqlite.js";
import { matchedByHand, releaseByHand } from "./match/byHand.js";
import { copyOriginalYear, earliest, yearOf, type CopyDates } from "./entities/originalYears.js";

/* The details panel's Metadata tab (src/panels/NodeDetails.tsx): release
 * date, release type, label and MBID, each with where it came from.
 *
 * A file's own tags win, because the tab is where they're edited and
 * written back. Where a tag is empty, the value MusicBrainz matched to the
 * record (field_provenance, written by enrich/) fills in, marked as such so
 * it never reads as something the files already say.
 *
 * Before this the tab read only the node's own files. A record has none
 * (files belong to its tracks), so every album showed "–" for all four,
 * even with its MusicBrainz release and label already stored.
 */

/** "hand" is a MusicBrainz match the owner made by hand (#594). */
export type MetadataSource = "tags" | "musicbrainz" | "hand";
export type MetadataValue = { value: string; source: MetadataSource };
export type NodeMetadata = {
  releaseDate: MetadataValue | null;
  releaseType: MetadataValue | null;
  label: MetadataValue | null;
  mbid: MetadataValue | null;
  /** #672: the year the record first came out, when that's earlier than
   *  the release date above: a reissue's details say "first released
   *  1971". Null when they agree, or either is unknown. */
  firstReleased: number | null;
};

type FileTags = {
  release_date: string | null;
  release_type: string | null;
  label: string | null;
  tags_raw: string | null;
};

// The file a record's or a track's tags are read from, the same one the
// tab's edit flow starts from (src/panels/useTagEdit.ts): a track's first
// file, or a record's first track's first file in album order.
function representativeFile(db: Database, nodeId: number, type: string): FileTags | null {
  if (type === "recording") {
    return (
      (db
        .prepare(
          "SELECT release_date, release_type, label, tags_raw FROM files WHERE recording_node_id = ? ORDER BY id LIMIT 1",
        )
        .get(nodeId) as FileTags | undefined) ?? null
    );
  }
  if (type === "release") {
    return (
      (db
        .prepare(
          `SELECT f.release_date, f.release_type, f.label, f.tags_raw
           FROM edges e JOIN files f ON f.recording_node_id = e.from_node
           WHERE e.to_node = ? AND e.type = 'appears_on'
           ORDER BY f.disc_no, f.track_no, f.id
           LIMIT 1`,
        )
        .get(nodeId) as FileTags | undefined) ?? null
    );
  }
  return null;
}

// The record a track's MusicBrainz release details hang off.
function releaseOf(db: Database, recordingId: number): number | null {
  const row = db
    .prepare("SELECT to_node AS id FROM edges WHERE from_node = ? AND type = 'appears_on' ORDER BY id LIMIT 1")
    .get(recordingId) as { id: number } | undefined;
  return row?.id ?? null;
}

// The active MusicBrainz value of one field on one node. Lookups can store
// the same value more than once; the most confident, most recent row wins.
function musicbrainz(db: Database, nodeId: number | null, field: string): string | null {
  if (nodeId == null) return null;
  const row = db
    .prepare(
      `SELECT value FROM field_provenance
       WHERE node_id = ? AND field = ? AND source = 'musicbrainz' AND is_active = 1
         AND value IS NOT NULL AND trim(value) != ''
       ORDER BY confidence DESC, updated_at DESC, id DESC
       LIMIT 1`,
    )
    .get(nodeId, field) as { value: string } | undefined;
  return row?.value ?? null;
}

// Issue #594: the release ID the album's files carry (MUSICBRAINZ_ALBUMID,
// a Picard-tagged album's, or one written by a release set by hand), the
// one most of them carry when they differ. So a tagged album shows its ID
// with lookups off, where before only MusicBrainz's own match could.
function taggedReleaseId(db: Database, releaseNodeId: number): string | null {
  const rows = db
    .prepare(
      `SELECT DISTINCT f.id, f.tags_raw FROM edges e JOIN files f ON f.recording_node_id = e.from_node
        WHERE e.to_node = ? AND e.type = 'appears_on' AND f.missing_since IS NULL`,
    )
    .all(releaseNodeId) as { tags_raw: string | null }[];
  const counts = new Map<string, number>();
  for (const row of rows) {
    let id: unknown;
    try {
      id = (JSON.parse(row.tags_raw ?? "null") as { mbReleaseId?: unknown } | null)?.mbReleaseId;
    } catch {
      continue;
    }
    if (typeof id === "string" && id.trim() !== "") counts.set(id, (counts.get(id) ?? 0) + 1);
  }
  let best: string | null = null;
  for (const [id, count] of counts) if (best === null || count > counts.get(best)!) best = id;
  return best;
}

// Which ID the MusicBrainz row shows, and where it came from: a match made
// by hand first, since it's the owner's word, then the files' own tag, then
// what an automatic match found.
function mbidOf(db: Database, nodeId: number, type: string, mbid: string | null): MetadataValue | null {
  if (type === "release") {
    const hand = releaseByHand(db, nodeId);
    if (hand) return { value: hand.mbid, source: "hand" };
    const tagged = taggedReleaseId(db, nodeId);
    if (tagged) return { value: tagged, source: "tags" };
    const matched = musicbrainz(db, nodeId, "release_mbid");
    return matched ? { value: matched, source: "musicbrainz" } : null;
  }
  if (type === "recording" && mbid) return { value: mbid, source: matchedByHand(db, nodeId) ? "hand" : "musicbrainz" };
  // nodes.mbid is set by matching (a track's recording MBID), not read
  // from a tag, so it counts as MusicBrainz's either way.
  const own = mbid ?? (type === "artist" ? musicbrainz(db, nodeId, "artist_mbid") : null);
  return own ? { value: own, source: "musicbrainz" } : null;
}

// #672: when the record first came out (entities/originalYears.ts): an
// album's earliest track, as the last recompute worked it out, a track's own
// by the same rule, and the file shown's own tags either way, then the
// album's MusicBrainz first release as it stands now, since one can land
// after the recompute. Said only where it's earlier than the date shown.
function firstReleased(
  db: Database,
  nodeId: number,
  type: string,
  release: number | null,
  file: FileTags | null,
  shown: MetadataValue | null,
): number | null {
  if (shown?.source !== "tags") return null;
  const own = yearOf(shown.value);
  if (own == null) return null;
  let tags: CopyDates = {};
  try {
    tags = (JSON.parse(file?.tags_raw ?? "null") as CopyDates | null) ?? {};
  } catch {}
  const stored =
    type === "release"
      ? (db.prepare("SELECT original_year_min AS year FROM albums WHERE node_id = ?").get(nodeId) as
          { year: number | null } | undefined)
      : (db.prepare("SELECT original_year AS year FROM recordings WHERE node_id = ?").get(nodeId) as
          { year: number | null } | undefined);
  const original = [
    stored?.year,
    copyOriginalYear(tags),
    yearOf(musicbrainz(db, release, "first_release_date")),
  ].reduce<number | null>((min, year) => earliest(min, year), null);
  return original != null && original < own ? original : null;
}

function pick(tag: string | null | undefined, fallback: string | null): MetadataValue | null {
  if (tag != null && tag.trim() !== "") return { value: tag, source: "tags" };
  if (fallback != null) return { value: fallback, source: "musicbrainz" };
  return null;
}

export function nodeMetadata(db: Database, nodeId: number): NodeMetadata | null {
  const node = db.prepare("SELECT type, mbid FROM nodes WHERE id = ?").get(nodeId) as
    { type: string; mbid: string | null } | undefined;
  if (!node) return null;

  const file = representativeFile(db, nodeId, node.type);
  const release = node.type === "release" ? nodeId : node.type === "recording" ? releaseOf(db, nodeId) : null;

  const releaseDate = pick(file?.release_date, musicbrainz(db, release, "first_release_date"));
  return {
    releaseDate,
    // MusicBrainz's lookups don't store a release type, so this is tags only.
    releaseType: pick(file?.release_type, null),
    label: pick(file?.label, musicbrainz(db, release, "label_name")),
    mbid: mbidOf(db, nodeId, node.type, node.mbid),
    firstReleased:
      node.type === "release" || node.type === "recording"
        ? firstReleased(db, nodeId, node.type, release, file, releaseDate)
        : null,
  };
}
