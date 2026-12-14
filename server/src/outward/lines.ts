import type { Database } from "../sqlite.js";
import { CREDIT_ROLE_EDGES } from "../creditRoles.js";

/* #677: the map's lines, read from the server's database rather than the
 * graph the client holds, which GET /nodes caps at 5,000 nodes. The lines
 * are the ones the map draws between the nodes it draws (routes/nodes.ts):
 * a track's album, its artists, its guests and the people credited on it,
 * and band membership. A year and a label are left out: the map draws
 * neither, and every track of 1971 two lines from every other would make
 * them all close. */

export const MAP_LINES: readonly string[] = [
  "appears_on",
  "performed_by",
  "featured_artist",
  "member_of",
  ...CREDIT_ROLE_EDGES,
];

const CREDIT = new Set<string>(CREDIT_ROLE_EDGES);

/** One line at a node: the node at its other end, what it is, and whether
 *  it runs from this node (a track's appears_on) or to it (an album's). */
export type Line = { other: number; type: string; out: boolean };

const IN_LINES = MAP_LINES.map(() => "?").join(",");
/** Ids at a time in an IN list. */
const CHUNK = 400;

/** The map's lines at each node, read as they're asked for and kept for
 *  one station. */
export class Lines {
  readonly #db: Database;
  readonly #lines = new Map<number, Line[]>();
  readonly #types = new Map<number, string>();
  readonly #titles = new Map<number, string>();
  /** How many lines have been read, so a walk over a large library can
   *  stop before it reads them all. */
  read = 0;

  constructor(db: Database) {
    this.#db = db;
  }

  /** Reads the lines at every node given that hasn't been read yet. */
  load(ids: Iterable<number>): void {
    const missing = [...new Set(ids)].filter((id) => !this.#lines.has(id));
    for (let i = 0; i < missing.length; i += CHUNK) {
      const chunk = missing.slice(i, i + CHUNK);
      for (const id of chunk) this.#lines.set(id, []);
      const marks = chunk.map(() => "?").join(",");
      // Both ends, in the order the lines were made, so the first artist
      // of a track is the one it was first credited to.
      const rows = this.#db
        .prepare(
          `SELECT e.id, e.from_node AS at, e.to_node AS other, e.type, 1 AS out, n.type AS otherType
             FROM edges e JOIN nodes n ON n.id = e.to_node
            WHERE e.from_node IN (${marks}) AND e.type IN (${IN_LINES})
           UNION ALL
           SELECT e.id, e.to_node AS at, e.from_node AS other, e.type, 0 AS out, n.type AS otherType
             FROM edges e JOIN nodes n ON n.id = e.from_node
            WHERE e.to_node IN (${marks}) AND e.type IN (${IN_LINES})
           ORDER BY 1`,
        )
        .all(...chunk, ...MAP_LINES, ...chunk, ...MAP_LINES) as {
        at: number;
        other: number;
        type: string;
        out: number;
        otherType: string;
      }[];
      this.read += rows.length;
      for (const row of rows) {
        this.#lines.get(row.at)!.push({ other: row.other, type: row.type, out: row.out === 1 });
        this.#types.set(row.other, row.otherType);
      }
    }
  }

  readonly #near = new Map<number, number[]>();

  /** What each node given is joined to, either way, for the hops: the
   *  lines already read, else only the ids at their other ends, which is
   *  about half the work of reading them whole. */
  near(ids: readonly number[]): void {
    const missing = ids.filter((id) => !this.#lines.has(id) && !this.#near.has(id));
    for (let i = 0; i < missing.length; i += CHUNK) {
      const chunk = missing.slice(i, i + CHUNK);
      for (const id of chunk) this.#near.set(id, []);
      const marks = chunk.map(() => "?").join(",");
      const rows = this.#db
        .prepare(
          `SELECT from_node, to_node FROM edges WHERE from_node IN (${marks}) AND type IN (${IN_LINES})
           UNION ALL
           SELECT to_node, from_node FROM edges WHERE to_node IN (${marks}) AND type IN (${IN_LINES})`,
        )
        .values(...chunk, ...MAP_LINES, ...chunk, ...MAP_LINES) as [number, number][];
      this.read += rows.length;
      for (const [at, other] of rows) this.#near.get(at)!.push(other);
    }
  }

  /** The ids given, once every one's lines are read: for a list about to
   *  be walked one at a time, so it's read in a few queries, not one each. */
  loaded(ids: number[]): number[] {
    this.load(ids);
    return ids;
  }

  /** Every line at a node. */
  at(id: number): readonly Line[] {
    if (!this.#lines.has(id)) this.load([id]);
    return this.#lines.get(id)!;
  }

  /** The nodes a node's lines of one kind lead to, in order, each once. */
  #ends(id: number, out: boolean, test: (type: string) => boolean): number[] {
    const seen = new Set<number>();
    for (const line of this.at(id)) if (line.out === out && test(line.type)) seen.add(line.other);
    return [...seen];
  }

  /** A track's albums, and an album's tracks. */
  albumsOf = (track: number) => this.#ends(track, true, (t) => t === "appears_on");
  tracksOn = (album: number) => this.#ends(album, false, (t) => t === "appears_on");
  /** A track's artists, and an artist's tracks. */
  performersOf = (track: number) => this.#ends(track, true, (t) => t === "performed_by");
  tracksBy = (artist: number) => this.#ends(artist, false, (t) => t === "performed_by");
  /** A track's guests, and the tracks an artist is a guest on. */
  guestsOf = (track: number) => this.#ends(track, true, (t) => t === "featured_artist");
  guestOn = (artist: number) => this.#ends(artist, false, (t) => t === "featured_artist");
  /** The bands an artist is in, and a band's members. */
  bandsOf = (artist: number) => this.#ends(artist, true, (t) => t === "member_of");
  membersOf = (band: number) => this.#ends(band, false, (t) => t === "member_of");
  /** The people credited on a track, and the tracks a person is credited on. */
  creditsOf = (track: number) => this.#ends(track, true, (t) => CREDIT.has(t));
  creditedOn = (person: number) => this.#ends(person, false, (t) => CREDIT.has(t));

  /** Every node a node's lines join it to, either way. */
  neighbours(id: number): number[] {
    const near = this.#near.get(id);
    if (near) return near;
    return this.at(id).map((line) => line.other);
  }

  /** A node's type, read with the lines that reach it, or asked for. */
  typeOf(id: number): string | null {
    if (!this.#types.has(id)) this.#node(id);
    return this.#types.get(id) ?? null;
  }

  titleOf(id: number): string {
    if (!this.#titles.has(id)) this.#node(id);
    return this.#titles.get(id) ?? "";
  }

  #node(id: number): void {
    const row = this.#db.prepare("SELECT type, title FROM nodes WHERE id = ?").get(id) as
      { type: string; title: string } | undefined;
    if (!row) return;
    this.#types.set(id, row.type);
    this.#titles.set(id, row.title);
  }
}

/** Hops from the origin over the map's lines, either way, to every node
 *  reached: breadth first, a level at a time. It stops `extra` levels after
 *  every node in `wanted` has its hops, or at `maxHops`. Past `budget`
 *  lines read it stops where it is, so on a large library a station
 *  doesn't read most of the map to rank one artist's links: a wanted node
 *  it hadn't reached then is taken as one level further than it got, which
 *  is the least it can be. Anything else it didn't reach has none. */
export function hopsFrom(
  lines: Lines,
  origin: number,
  {
    wanted,
    extra = 0,
    maxHops = 10,
    budget = 30_000,
  }: { wanted?: ReadonlySet<number>; extra?: number; maxHops?: number; budget?: number } = {},
): Map<number, number> {
  const hops = new Map<number, number>([[origin, 0]]);
  let left = wanted ? [...wanted].filter((id) => id !== origin).length : Infinity;
  let frontier = [origin];
  const start = lines.read;
  // Once every wanted node has its hops, `extra` more levels.
  let past = 0;
  let spent = false;
  // Where a wanted node it didn't reach must be, at the least.
  let floor = 0;
  for (let depth = 1; depth <= maxHops && frontier.length > 0 && !spent; depth++) {
    if (left <= 0 && past++ >= extra) break;
    const next: number[] = [];
    for (let i = 0; i < frontier.length && !spent; i += CHUNK) {
      const chunk = frontier.slice(i, i + CHUNK);
      lines.near(chunk);
      for (const id of chunk) {
        for (const other of lines.neighbours(id)) {
          if (hops.has(other)) continue;
          hops.set(other, depth);
          next.push(other);
          if (wanted?.has(other)) left -= 1;
        }
      }
      spent = lines.read - start >= budget;
      // Spent with some of this level unread, a node could still be on it.
      if (spent) floor = i + CHUNK < frontier.length ? depth : depth + 1;
    }
    frontier = next;
  }
  if (spent && wanted && left > 0) for (const id of wanted) if (!hops.has(id)) hops.set(id, floor);
  return hops;
}
