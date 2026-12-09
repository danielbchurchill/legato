import type { Database } from "./sqlite.js";
import { resolveCoverForNode } from "./cover/extract.js";
import { CREDIT_ROLE_EDGES } from "./creditRoles.js";
import type { CreditRole } from "./routes/library.js";

/* A person's works (Legato v4, #637): every track they're credited on, by
 * album, with what they did on each, and who they worked with most. The
 * details panel's person (src/panels/details/PersonTracks.tsx and
 * PersonWorks.tsx) draws it, for a credit node and for an artist who is also
 * credited on other artists' tracks.
 *
 * Before this, a person's tracks were read in the client from the node's own
 * edges, with no album, no role and no length, so only the phone listed them.
 *
 * It reads the edges that exist; nothing is stored. Only a track with a file
 * on disk counts, as GET /library/credits counts a person's tracks, and a
 * file marked missing doesn't count either: playing it would fail.
 */

// What each line makes a person, in the order a track's roles are listed:
// the nouns of DESIGN.md's Words table, the ones GET /library/credits and the
// search palette's people rows say (routes/library.ts, ROLE_NOUNS), in
// CREDIT_ROLE_EDGES' order. Then an artist's own two lines, for an artist
// who is also credited: their own tracks, and the ones they're featured on.
// nodeCredits.ts's ROLE predates #592 and names three of the nine roles.
const CREDIT_WORDS = {
  produced_by: "producer",
  engineered_by: "engineer",
  mixed_by: "mixer",
  mastered_by: "mastering engineer",
  performed_credit: "player",
  arranged_by: "arranger",
  conducted_by: "conductor",
  remixed_by: "remixer",
  dj_mixed_by: "DJ mixer",
} as const satisfies Record<(typeof CREDIT_ROLE_EDGES)[number], CreditRole>;

const ROLE_WORD: Record<string, string> = {
  ...CREDIT_WORDS,
  performed_by: "artist",
  featured_artist: "featured",
};
const EDGE_TYPES = Object.keys(ROLE_WORD);
const ROLE_ORDER = Object.values(ROLE_WORD);

// A player's edge is labelled with the part MusicBrainz names
// (enrich/credits.ts), or with the kind of credit when it names none, which
// says nothing "player" doesn't.
const NO_PART = new Set(["instrument", "performer"]);

// The most people "works with" lists.
const WITH_LIMIT = 12;

export type WorkTrack = {
  id: number;
  title: string;
  trackNo: number | null;
  durationMs: number | null;
  /** What they did on it, in ROLE_WORD's order. */
  roles: string[];
  /** The parts they played ("guitar, bass, keys"), where MusicBrainz names any. */
  roleDetail?: string;
};

export type WorkRelease = {
  id: number;
  title: string;
  year: number | null;
  artistId: number | null;
  artistTitle: string | null;
  coverHash: string | null;
};

export type WorksWith = {
  id: number;
  title: string;
  type: string;
  /** Their role on the most shared tracks. */
  role: string;
  /** Every role they had on the shared tracks, most tracks first. */
  roles: string[];
  /** How many tracks they share. */
  count: number;
  hasImage: boolean;
  /** For an artist whose tracks these are: the album most of them are on. */
  album: { id: number; title: string } | null;
  /** A band the person is a member of, or a member of the band they are. */
  member: boolean;
};

export type NodeWorks = {
  totals: { tracks: number; albums: number; artists: number };
  /** Each role and on how many tracks, most tracks first. */
  roles: { role: string; count: number }[];
  albums: { release: WorkRelease; tracks: WorkTrack[] }[];
  /** Tracks on no album, by title. */
  loose: WorkTrack[];
  with: WorksWith[];
  /** The node has a picture of its own, or an artist's borrowed cover. */
  hasImage: boolean;
  /** Tracks whose artist is someone else: all of a credit's, and for an
   * artist, the ones that aren't their own. */
  elsewhere: number;
  /** Where the credits came from: 'local' (the files' tags), 'musicbrainz', 'manual'. */
  sources: string[];
  /** The years of the albums they're credited on, earliest and latest. */
  years: { from: number; to: number } | null;
};

type CreditEdge = { track: number; type: string; label: string | null; source: string };
type TrackRow = {
  id: number;
  title: string;
  durationMs: number | null;
  trackNo: number | null;
  discNo: number | null;
  albumId: number | null;
  artistId: number | null;
};

const collator = new Intl.Collator(undefined, { sensitivity: "base" });
const byRoleOrder = (a: string, b: string) => ROLE_ORDER.indexOf(a) - ROLE_ORDER.indexOf(b);
const placeholders = (n: number) => Array.from({ length: n }, () => "?").join(",");

export function nodeWorks(db: Database, nodeId: number): NodeWorks | null {
  const node = db.prepare("SELECT id FROM nodes WHERE id = ?").get(nodeId);
  if (!node) return null;

  const edges = db
    .prepare(
      `SELECT e.from_node AS track, e.type, e.label, e.source
       FROM edges e
       JOIN nodes t ON t.id = e.from_node AND t.type = 'recording'
       WHERE e.to_node = ? AND e.type IN (${placeholders(EDGE_TYPES.length)})
         AND EXISTS (SELECT 1 FROM files f WHERE f.recording_node_id = e.from_node AND f.missing_since IS NULL)
       ORDER BY e.id`,
    )
    .all(nodeId, ...EDGE_TYPES) as CreditEdge[];

  // Each track's roles and parts.
  const credited = new Map<number, { roles: Set<string>; parts: string[] }>();
  for (const edge of edges) {
    const entry = credited.get(edge.track) ?? { roles: new Set<string>(), parts: [] };
    entry.roles.add(ROLE_WORD[edge.type]);
    const part = edge.label?.trim();
    if (edge.type === "performed_credit" && part && !NO_PART.has(part) && !entry.parts.includes(part))
      entry.parts.push(part);
    credited.set(edge.track, entry);
  }
  const trackIds = [...credited.keys()];
  const hasImage = resolveCoverForNode(db, nodeId) != null;
  if (trackIds.length === 0) {
    return {
      totals: { tracks: 0, albums: 0, artists: 0 },
      roles: [],
      albums: [],
      loose: [],
      with: [],
      hasImage,
      elsewhere: 0,
      sources: [],
      years: null,
    };
  }

  // Each track's album is its first appears_on line to a record, as the
  // recompute decides it (entities/aggregate.ts); its artist is the one the
  // recompute stored, or its first performer.
  const ids = JSON.stringify(trackIds);
  const rows = db
    .prepare(
      `SELECT n.id, n.title, r.canonical_duration_ms AS durationMs, f.track_no AS trackNo, f.disc_no AS discNo,
              (SELECT e.to_node FROM edges e JOIN nodes rel ON rel.id = e.to_node AND rel.type = 'release'
                WHERE e.from_node = n.id AND e.type = 'appears_on' ORDER BY e.id LIMIT 1) AS albumId,
              COALESCE(r.artist_node_id,
                (SELECT e.to_node FROM edges e JOIN nodes a ON a.id = e.to_node AND a.type = 'artist'
                  WHERE e.from_node = n.id AND e.type = 'performed_by' ORDER BY e.id LIMIT 1)) AS artistId
       FROM json_each(?) j
       JOIN nodes n ON n.id = j.value
       LEFT JOIN recordings r ON r.node_id = n.id
       LEFT JOIN files f ON f.id = (SELECT MIN(id) FROM files WHERE recording_node_id = n.id AND missing_since IS NULL)`,
    )
    .all(ids) as TrackRow[];

  const toTrack = (row: TrackRow): WorkTrack => {
    const { roles, parts } = credited.get(row.id)!;
    return {
      id: row.id,
      title: row.title,
      trackNo: row.trackNo,
      durationMs: row.durationMs,
      roles: [...roles].sort(byRoleOrder),
      ...(parts.length > 0 ? { roleDetail: parts.join(", ") } : {}),
    };
  };
  const albumOrder = (a: TrackRow, b: TrackRow) =>
    (a.discNo ?? Infinity) - (b.discNo ?? Infinity) || (a.trackNo ?? Infinity) - (b.trackNo ?? Infinity) || a.id - b.id;

  // Albums: the ones with most of their tracks first, then the newest.
  const byAlbum = new Map<number, TrackRow[]>();
  const loose: TrackRow[] = [];
  for (const row of rows) {
    if (row.albumId == null) loose.push(row);
    else byAlbum.set(row.albumId, [...(byAlbum.get(row.albumId) ?? []), row]);
  }
  const albumIds = [...byAlbum.keys()];
  const releases = new Map(
    (
      db
        .prepare(
          `SELECT n.id, n.title, al.year_min AS year, al.primary_artist_node_id AS artistId, a.title AS artistTitle
           FROM json_each(?) j
           JOIN nodes n ON n.id = j.value
           LEFT JOIN albums al ON al.node_id = n.id
           LEFT JOIN nodes a ON a.id = al.primary_artist_node_id`,
        )
        .all(JSON.stringify(albumIds)) as Omit<WorkRelease, "coverHash">[]
    ).map((r) => [r.id, { ...r, coverHash: resolveCoverForNode(db, r.id)?.hash ?? null }]),
  );
  const albums = albumIds
    .map((id) => ({ release: releases.get(id)!, tracks: byAlbum.get(id)!.sort(albumOrder) }))
    .sort(
      (a, b) =>
        b.tracks.length - a.tracks.length ||
        (b.release.year ?? -Infinity) - (a.release.year ?? -Infinity) ||
        collator.compare(a.release.title, b.release.title) ||
        a.release.id - b.release.id,
    )
    .map(({ release, tracks }) => ({ release, tracks: tracks.map(toTrack) }));
  loose.sort((a, b) => collator.compare(a.title, b.title) || a.id - b.id);

  // Roles, most tracks first.
  const roleCounts = new Map<string, number>();
  for (const { roles } of credited.values())
    for (const role of roles) roleCounts.set(role, (roleCounts.get(role) ?? 0) + 1);
  const roles = [...roleCounts.entries()]
    .map(([role, count]) => ({ role, count }))
    .sort((a, b) => b.count - a.count || byRoleOrder(a.role, b.role));

  const artists = new Set(rows.map((r) => r.artistId).filter((id): id is number => id != null && id !== nodeId));
  const years = [...releases.values()].map((r) => r.year).filter((y): y is number => y != null);

  return {
    totals: { tracks: trackIds.length, albums: albumIds.length, artists: artists.size },
    roles,
    albums,
    loose: loose.map(toTrack),
    with: worksWith(db, nodeId, trackIds),
    hasImage,
    elsewhere: rows.filter((r) => r.artistId !== nodeId).length,
    sources: [...new Set(edges.map((e) => e.source))].sort(),
    years: years.length > 0 ? { from: Math.min(...years), to: Math.max(...years) } : null,
  };
}

/* The artists and people on the most of their tracks: everyone credited on
 * the same tracks, by any of the roles above, most shared tracks first. An
 * artist names the album most of the shared tracks are on. */
function worksWith(db: Database, nodeId: number, trackIds: number[]): WorksWith[] {
  const rows = db
    .prepare(
      `SELECT e.to_node AS id, e.from_node AS track, e.type,
              (SELECT a.to_node FROM edges a JOIN nodes rel ON rel.id = a.to_node AND rel.type = 'release'
                WHERE a.from_node = e.from_node AND a.type = 'appears_on' ORDER BY a.id LIMIT 1) AS albumId
       FROM edges e
       WHERE e.from_node IN (SELECT value FROM json_each(?))
         AND e.type IN (${placeholders(EDGE_TYPES.length)})
         AND e.to_node != ?`,
    )
    .all(JSON.stringify(trackIds), ...EDGE_TYPES, nodeId) as {
    id: number;
    track: number;
    type: string;
    albumId: number | null;
  }[];

  const people = new Map<
    number,
    { tracks: Set<number>; roles: Map<string, Set<number>>; albums: Map<number, number> }
  >();
  for (const row of rows) {
    const person = people.get(row.id) ?? { tracks: new Set<number>(), roles: new Map(), albums: new Map() };
    person.tracks.add(row.track);
    const role = ROLE_WORD[row.type];
    person.roles.set(role, (person.roles.get(role) ?? new Set()).add(row.track));
    if (row.type === "performed_by" && row.albumId != null)
      person.albums.set(row.albumId, (person.albums.get(row.albumId) ?? 0) + 1);
    people.set(row.id, person);
  }
  if (people.size === 0) return [];

  const top = [...people.entries()].map(([id, p]) => ({ id, count: p.tracks.size, p }));
  const names = new Map(
    (
      db
        .prepare("SELECT n.id, n.title, n.type FROM json_each(?) j JOIN nodes n ON n.id = j.value")
        .all(JSON.stringify(top.map((t) => t.id))) as { id: number; title: string; type: string }[]
    ).map((n) => [n.id, n]),
  );
  const chosen = top
    .filter((t) => names.has(t.id))
    .sort(
      (a, b) => b.count - a.count || collator.compare(names.get(a.id)!.title, names.get(b.id)!.title) || a.id - b.id,
    )
    .slice(0, WITH_LIMIT);

  const members = new Set(
    (
      db
        .prepare(
          `SELECT CASE WHEN from_node = ? THEN to_node ELSE from_node END AS id FROM edges
           WHERE type = 'member_of' AND (from_node = ? OR to_node = ?)`,
        )
        .all(nodeId, nodeId, nodeId) as { id: number }[]
    ).map((r) => r.id),
  );
  const albumTitle = db.prepare("SELECT title FROM nodes WHERE id = ?");

  return chosen.map(({ id, count, p }) => {
    const node = names.get(id)!;
    const roles = [...p.roles.entries()]
      .sort((a, b) => b[1].size - a[1].size || byRoleOrder(a[0], b[0]))
      .map(([role]) => role);
    const [albumId] = [...p.albums.entries()].sort((a, b) => b[1] - a[1] || a[0] - b[0])[0] ?? [];
    const album = albumId != null ? { id: albumId, title: (albumTitle.get(albumId) as { title: string }).title } : null;
    return {
      id,
      title: node.title,
      type: node.type,
      role: roles[0],
      roles,
      count,
      hasImage: resolveCoverForNode(db, id) != null,
      album,
      member: members.has(id),
    };
  });
}
