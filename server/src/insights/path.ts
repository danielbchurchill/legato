import type { Database } from "../sqlite.js";
import { CREDIT_ROLE_EDGES } from "../creditRoles.js";
import { playTotal } from "../playCounts.js";
import { adjacent, connect, connectThrough, type ExtraAdjacency, type Path, type PathTie } from "./cards.js";
import { CREDIT_KINDS } from "./links.js";
import { ref, type Model, type Ref } from "./model.js";

/* #640: the path between any two nodes, for the map's "path between two".
 * #468's "How are these connected?" joins two of your artists through the
 * people, bands, tracks and labels they share (cards.ts's `connect`). The map
 * asks the same of a track, an album, an artist or a person.
 *
 * A track or an album enters the web through its artists and the people
 * credited on it: Tombstone Blues is by Bob Dylan, and Full Moon Fever was
 * produced by Jeff Lynne. A track also reaches its own album. Those are the
 * only ways in; from there the search is #468's, over the same ties, so two
 * artists' path is exactly the one Insights finds (and is found by `connect`
 * itself, unchanged).
 *
 * An artist at either end has to be yours, as it does for Insights. A person
 * has to be tied to an artist of yours, which is what puts them in the web,
 * and so does a record label (#679), through an album of theirs it put out:
 * the map can show labels now, so one can be an end. Anything else (a year)
 * has no path. */

type NodeRow = { id: number; title: string; type: string };

/** The credit edges that name a person's part in a track, and the tie each
 *  makes. Mastering and DJ mixes aren't among them, as in links.ts. */
const CREDIT_EDGE_TYPES = Object.keys(CREDIT_KINDS);
const CREDIT_EDGE_SQL = CREDIT_EDGE_TYPES.map((type) => `'${type}'`).join(", ");

function nodeRow(db: Database, id: number): NodeRow | null {
  return (db.prepare("SELECT id, title, type FROM nodes WHERE id = ?").get(id) as NodeRow | undefined) ?? null;
}

/** Whether the search can start or end at a node of the web itself. */
function inWeb(model: Model, node: NodeRow): boolean {
  if (node.type === "artist") return model.artists.has(node.id);
  if (node.type === "credit" || node.type === "label") return model.byVia.has(node.id);
  return false;
}

/** Whether a node a track or an album ties to is somewhere the search can
 *  go on from: one of your artists, or anyone tied to one. */
const reachable = (model: Model, id: number) => model.artists.has(id) || model.byVia.has(id);

/** The ways into a track or an album: its artists, its guests, the people
 *  credited on it, and, for a track, its album. Each tie counts the tracks
 *  that carry it and keeps the first as its witness, so the map can draw it
 *  through a real line. */
function entryTies(db: Database, model: Model, node: NodeRow): PathTie[] {
  const tracks =
    node.type === "recording"
      ? [node.id]
      : (
          db
            .prepare("SELECT from_node AS id FROM edges WHERE to_node = ? AND type = 'appears_on' ORDER BY from_node")
            .all(node.id) as { id: number }[]
        ).map((r) => r.id);
  if (tracks.length === 0) return [];
  const rows: { track: number; other: number; type: string }[] = [];
  const edges = db.prepare(
    `SELECT from_node AS track, to_node AS other, type FROM edges
      WHERE from_node = ? AND type IN ('performed_by', 'featured_artist', 'appears_on', ${CREDIT_EDGE_SQL})
      ORDER BY id`,
  );
  for (const track of tracks) rows.push(...(edges.all(track) as typeof rows));

  const ties = new Map<string, PathTie>();
  for (const { track, other, type } of rows) {
    if (other === node.id) continue;
    let tie: PathTie | null = null;
    if (type === "appears_on") {
      // Only a track reaches its album; an album's tracks aren't ways out.
      if (node.type === "recording") tie = { artist: node.id, via: other, kind: "on", weight: 1, witness: null };
    } else if (!reachable(model, other)) {
      continue;
    } else if (type === "performed_by" || type === "featured_artist") {
      tie = { artist: other, via: node.id, kind: type === "performed_by" ? "by" : "featuring", weight: 1, witness: null };
    } else {
      const kind = CREDIT_KINDS[type];
      if (kind) tie = { artist: node.id, via: other, kind, weight: 1, witness: null };
    }
    if (!tie) continue;
    const key = `${other}:${tie.kind}`;
    const had = ties.get(key);
    if (had) had.weight += 1;
    // An album's tie is witnessed by the track that carries it.
    else ties.set(key, { ...tie, witness: node.type === "release" ? track : null });
  }
  return [...ties.values()];
}

/** The shortest way between any two nodes, each step named, or null. Two
 *  artists take #468's `connect` exactly. */
export function connectAny(db: Database, model: Model, from: number, to: number): Path | null {
  const a = nodeRow(db, from);
  const b = nodeRow(db, to);
  if (!a || !b) return null;
  if (a.type === "artist" && b.type === "artist") return connect(model, from, to);

  const named = new Map<number, Ref>();
  const extra = new Map<number, ReturnType<typeof adjacent>[]>();
  const add = (at: number, step: ReturnType<typeof adjacent>) => {
    const list = extra.get(at);
    if (list) list.push(step);
    else extra.set(at, [step]);
  };
  for (const end of [a, b]) {
    if (inWeb(model, end)) continue;
    if (end.type !== "recording" && end.type !== "release") return null;
    named.set(end.id, { id: end.id, title: end.title, type: end.type });
    for (const tie of entryTies(db, model, end)) {
      const other = tie.artist === end.id ? tie.via : tie.artist;
      add(end.id, adjacent(other, tie));
      add(other, adjacent(end.id, tie));
      // A track's album, when it's the other end, needs a name too.
      if (!named.has(other) && !ref(model, other)) {
        const row = nodeRow(db, other);
        if (row) named.set(other, { id: row.id, title: row.title, type: row.type });
      }
    }
  }
  if (from === to) return { nodes: [named.get(from) ?? ref(model, from)!], links: [], focus: [from] };
  return connectThrough(model, from, to, extra as ExtraAdjacency, (id) => named.get(id) ?? ref(model, id));
}

/* ---- Playing the path ----------------------------------------------------------- */

/** A stop's track, for "play the path": its id and its title. */
export type StopTrack = { id: number; title: string };

const HAS_FILE = "EXISTS (SELECT 1 FROM files pf WHERE pf.recording_node_id = n.id AND pf.missing_since IS NULL)";

/* Tracks in the order an album plays them, an artist's and a person's
 * most played first. "First" is an artist's earliest year, then the disc
 * and track order. */
const ORDER_BY_PLAYS = `ORDER BY plays DESC, year IS NULL, year, disc_no, track_no, n.id`;
const TRACK_COLUMNS = `n.id, n.title,
  (SELECT COALESCE(${playTotal("p")}, 0) FROM plays p WHERE p.recording_node_id = n.id) AS plays,
  (SELECT MIN(y.title) FROM edges ry JOIN nodes y ON y.id = ry.to_node WHERE ry.from_node = n.id AND ry.type = 'released_in') AS year,
  (SELECT MIN(f.disc_no) FROM files f WHERE f.recording_node_id = n.id) AS disc_no,
  (SELECT MIN(f.track_no) FROM files f WHERE f.recording_node_id = n.id) AS track_no`;

const ROLE_SQL = CREDIT_ROLE_EDGES.map((type) => `'${type}'`).join(", ");

/** One track per stop of a path, in order: a track is itself, an album its
 *  first track, an artist their most played (or else their first), and a
 *  person a track they're credited on with the artist before them on the
 *  path (or the one after, or anyone), as is an artist with no tracks of
 *  their own. A label (#679) is picked the way a person is, from the tracks
 *  it put out. No track is picked twice: a stop whose pick is taken gives
 *  its next. A stop with nothing to play (a track whose file is missing) is
 *  null. */
export function pathTracks(db: Database, stops: number[]): (StopTrack | null)[] {
  const used = new Set<number>();
  const rows = stops.map((id) => nodeRow(db, id));
  const albumTracks = db.prepare(
    `SELECT n.id, n.title, MIN(f.id) FROM edges e JOIN nodes n ON n.id = e.from_node
      LEFT JOIN files f ON f.recording_node_id = n.id
      WHERE e.to_node = ? AND e.type = 'appears_on' AND ${HAS_FILE}
      GROUP BY n.id ORDER BY f.disc_no, f.track_no, n.id`,
  );
  const artistTracks = db.prepare(
    `SELECT ${TRACK_COLUMNS} FROM edges e JOIN nodes n ON n.id = e.from_node
      WHERE e.to_node = ? AND e.type = 'performed_by' AND ${HAS_FILE}
      GROUP BY n.id ${ORDER_BY_PLAYS}`,
  );
  // The tracks a person is credited on, or a label put out, with the
  // artist either side of them on the path first.
  const tracksBeside = (edgeTypes: string) =>
    db.prepare(
      `SELECT ${TRACK_COLUMNS},
         MAX(CASE WHEN EXISTS (SELECT 1 FROM edges pe WHERE pe.from_node = n.id AND pe.type = 'performed_by' AND pe.to_node = ?) THEN 1 ELSE 0 END) AS withBefore,
         MAX(CASE WHEN EXISTS (SELECT 1 FROM edges pe WHERE pe.from_node = n.id AND pe.type = 'performed_by' AND pe.to_node = ?) THEN 1 ELSE 0 END) AS withAfter
        FROM edges e JOIN nodes n ON n.id = e.from_node
        WHERE e.to_node = ? AND e.type IN (${edgeTypes}) AND ${HAS_FILE}
        GROUP BY n.id ORDER BY withBefore DESC, withAfter DESC, plays DESC, year IS NULL, year, disc_no, track_no, n.id`,
    );
  const personTracks = tracksBeside(ROLE_SQL);
  const labelTracks = tracksBeside("'released_on'");
  const ownTrack = db.prepare(`SELECT n.id, n.title FROM nodes n WHERE n.id = ? AND n.type = 'recording' AND ${HAS_FILE}`);

  const artistAt = (i: number): number => {
    const row = rows[i];
    return row && row.type === "artist" ? row.id : -1;
  };
  return rows.map((row, i) => {
    if (!row) return null;
    let candidates: StopTrack[] = [];
    if (row.type === "recording") candidates = ownTrack.all(row.id) as StopTrack[];
    else if (row.type === "release") candidates = albumTracks.all(row.id) as StopTrack[];
    // Someone credited on a track is an artist node when an artist has
    // their name (#273): their own tracks first, then the ones they're on.
    else if (row.type === "artist")
      candidates = [
        ...(artistTracks.all(row.id) as StopTrack[]),
        ...(personTracks.all(artistAt(i - 1), artistAt(i + 1), row.id) as StopTrack[]),
      ];
    else if (row.type === "credit") candidates = personTracks.all(artistAt(i - 1), artistAt(i + 1), row.id) as StopTrack[];
    else if (row.type === "label") candidates = labelTracks.all(artistAt(i - 1), artistAt(i + 1), row.id) as StopTrack[];
    const pick = candidates.find((t) => !used.has(t.id));
    if (!pick) return null;
    used.add(pick.id);
    return { id: pick.id, title: pick.title };
  });
}
