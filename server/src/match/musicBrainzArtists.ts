import type { Database } from "../sqlite.js";
import { foldsWhole, normalizeArtistName } from "../enrich/artistName.js";

// Issue #607: what MusicBrainz's artist search said about a name, kept in
// migration 0062's table by the name's folded text. The derive reads it
// through performerEvidence (match/evidence.ts) to split a line joined by
// "," or "&" that nothing else splits (scan/artist-credit.ts's splitPart),
// and the artist-credit lookup writes it (enrich/artistCredit.ts). Keyed by
// text, not by a node, so a rescan or a re-derive of every file splits a
// line the same way again without asking.

/** The table's key for a name: normalizeArtistName's fold, the one the
 *  search results are compared by, so an answer can't be kept under one
 *  spelling and looked for under another. Null for a name that doesn't fold
 *  whole (enrich/artistName.ts's foldsWhole), which is never asked about. */
export function musicBrainzNameKey(name: string): string | null {
  return foldsWhole(name) ? normalizeArtistName(name) : null;
}

/** MusicBrainz's answer for a name: true when its search found an artist of
 *  that name, false when it didn't, undefined when it hasn't been asked.
 *  Each answer is read once for the derive that asks. */
export function musicBrainzArtists(db: Database): (name: string) => boolean | undefined {
  const read = db.prepare("SELECT found FROM musicbrainz_artist_names WHERE name_key = ?");
  const answers = new Map<string, boolean | undefined>();
  return (name) => {
    const key = musicBrainzNameKey(name);
    if (key === null) return undefined;
    if (answers.has(key)) return answers.get(key);
    const row = read.get(key) as { found: number } | undefined;
    const answer = row === undefined ? undefined : row.found === 1;
    answers.set(key, answer);
    return answer;
  };
}

/** Keeps what the search said about `name`. A name asked about again (a
 *  retried job) keeps the newer answer. */
export function recordMusicBrainzArtist(db: Database, name: string, mbid: string | null): void {
  const key = musicBrainzNameKey(name);
  if (key === null) return;
  db.prepare(
    `INSERT INTO musicbrainz_artist_names (name_key, found, mbid) VALUES (?, ?, ?)
     ON CONFLICT (name_key) DO UPDATE SET found = excluded.found, mbid = excluded.mbid, asked_at = datetime('now')`,
  ).run(key, mbid === null ? 0 : 1, mbid);
}
