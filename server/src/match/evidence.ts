import type { Database } from "../sqlite.js";
import type { MbArtistCredit } from "../enrich/mbClient.js";
import { extraCreditedArtists, splitArtistCredit, titleGuestsNamedOnTheirOwn, withLibrary, type ArtistEvidence } from "../scan/artist-credit.js";
import { artistNameKey, artistsByKeyQuery } from "./artistLookup.js";
import { musicBrainzArtists } from "./musicBrainzArtists.js";
import { lineDecisions } from "./artistLineDecisions.js";

// Issue #273: the names that let splitArtistCredit (scan/artist-credit.ts)
// split a credit line joined by "," or "&". The separators can't tell
// "Cage The Elephant, Alison Mosshart" from "Crosby, Stills & Nash". These
// can, because each source names artists one at a time.

/** Keeps MusicBrainz's artist credit for a matched recording in
 *  field_provenance, where every other fact MusicBrainz reports about a
 *  recording goes. A null credit is still written: it records that
 *  MusicBrainz was asked and had none, so enrich/artistCredit.ts doesn't
 *  ask again. */
export function recordArtistCredit(db: Database, recordingNodeId: number, credit: MbArtistCredit | null): void {
  db.prepare(
    "INSERT INTO field_provenance (node_id, field, value, source, confidence) VALUES (?, 'artist_credit', ?, 'musicbrainz', 1)",
  ).run(recordingNodeId, credit ? JSON.stringify(credit) : null);
}

export function hasArtistCredit(db: Database, recordingNodeId: number): boolean {
  return (
    db.prepare("SELECT 1 FROM field_provenance WHERE node_id = ? AND field = 'artist_credit'").get(recordingNodeId) !=
    null
  );
}

function artistCreditNames(db: Database, recordingNodeId: number): string[] {
  const row = db
    .prepare(
      "SELECT value FROM field_provenance WHERE node_id = ? AND field = 'artist_credit' ORDER BY id DESC LIMIT 1",
    )
    .get(recordingNodeId) as { value: string | null } | undefined;
  if (!row?.value) return [];
  try {
    return (JSON.parse(row.value) as MbArtistCredit).flatMap((entry) => [entry.name, entry.artist]);
  } catch {
    return [];
  }
}

type EvidenceTags = { artists?: string[] | null; featuredArtists?: string[] | null };

/** Names that can split this recording's performer line: the file's ARTISTS
 *  values and MusicBrainz's artist credit. featuredArtists is included
 *  because a library scanned before scan/artist-credit.ts existed stored
 *  the whole ARTISTS list there. Issue #590: and the library, through
 *  libraryArtists below. Issue #607: and what MusicBrainz's artist search
 *  said about the line and its names (match/musicBrainzArtists.ts). Issue
 *  #595: and the owner's decisions, which outrank all of it
 *  (match/artistLineDecisions.ts). */
export function performerEvidence(db: Database, recordingNodeId: number, tags: EvidenceTags): ArtistEvidence {
  return withLibrary(
    explicitPerformerEvidence(db, recordingNodeId, tags),
    libraryArtists(db, recordingNodeId),
    musicBrainzArtists(db),
    lineDecisions(db),
  );
}

function explicitPerformerEvidence(db: Database, recordingNodeId: number, tags: EvidenceTags): string[] {
  return [...(tags.artists ?? []), ...(tags.featuredArtists ?? []), ...artistCreditNames(db, recordingNodeId)];
}

// Issue #590: whether a name is already an artist in the library from some
// other line. An artist node of that name (by match/artistLookup.ts's rule,
// the one the split name would then find) that another recording with a
// file credits as its performer or featured artist, by a line that names it
// without the library's help: on its own, through the separators, or
// through that recording's own ARTISTS tag or MusicBrainz credit. A guest
// its title names (#591) counts the same way.
//
// That last condition is what makes the order of arrival not matter. Two
// joined lines that share a name nobody credits alone ("Cage The Elephant,
// Alison Mosshart" and "Alison Mosshart & Jamie Hince", with no Alison
// Mosshart record) would otherwise each make her an artist for the other
// once one of them split, and which one was scanned first would decide
// whether both split or neither. Counted this way, neither does, whatever
// the order, and a split never rests on another split the library made.

// The recordings that credit an artist node of this name, other than this
// one, as their performer or featured artist, and still have a file.
// Both spellings of the name's key, as artistLookup.ts looks them up, on
// migration 0030's index.
const CREDITED_ELSEWHERE_SQL = `SELECT DISTINCT e.from_node AS recording FROM nodes a
    JOIN edges e ON e.to_node = a.id AND e.source = 'local' AND e.type IN ('performed_by', 'featured_artist')
   WHERE a.type = 'artist' AND lower(trim(a.title)) IN (?, ?) AND e.from_node != ?
     AND EXISTS (SELECT 1 FROM files f WHERE f.recording_node_id = e.from_node AND f.missing_since IS NULL)
   LIMIT 50`;

type LineTags = EvidenceTags & { artist?: string | null; title?: string | null };

/** Names a recording's own tags credit as performers without asking the
 *  library: its artist line split by the separators and its own evidence,
 *  its featured artists, and the guests its title names, split the same
 *  way (#591). A guest named as "X of Y" or "More X" counts only once its
 *  own evidence decides which (#619). */
function namesCreditedOnTheirOwn(db: Database, recordingNodeId: number): Set<string> {
  const files = db
    .prepare("SELECT tags_raw FROM files WHERE recording_node_id = ? AND missing_since IS NULL")
    .all(recordingNodeId) as { tags_raw: string | null }[];
  const keys = new Set<string>();
  for (const file of files) {
    let tags: LineTags;
    try {
      tags = JSON.parse(file.tags_raw ?? "null") as LineTags;
    } catch {
      continue;
    }
    if (!tags) continue;
    const explicit = explicitPerformerEvidence(db, recordingNodeId, tags);
    const credited = [
      ...splitArtistCredit(tags.artist, explicit),
      ...extraCreditedArtists(tags.artist, tags.featuredArtists),
      ...titleGuestsNamedOnTheirOwn(tags.title, explicit),
    ];
    for (const name of credited) keys.add(artistNameKey(name));
  }
  return keys;
}

/** Issue #590: the library half of a recording's performer evidence, asked
 *  only of a part joined by "," or "&" that the explicit evidence didn't
 *  split. Each name's answer is kept for the one derive that asks. */
export function libraryArtists(db: Database, recordingNodeId: number): (name: string) => boolean {
  const answers = new Map<string, boolean>();
  return (name) => {
    const key = artistNameKey(name);
    if (key.length === 0) return false;
    const known = answers.get(key);
    if (known !== undefined) return known;
    const { params } = artistsByKeyQuery(name);
    const recordings = db.prepare(CREDITED_ELSEWHERE_SQL).all(...params, recordingNodeId) as { recording: number }[];
    const answer = recordings.some(({ recording }) => namesCreditedOnTheirOwn(db, recording).has(key));
    answers.set(key, answer);
    return answer;
  };
}

/** Names that can split a producer or engineer line: the performer
 *  evidence, plus everyone MusicBrainz's relations credit on this recording
 *  one by one (enrich/credits.ts). The Fiona Apple production credit on
 *  Fetch the Bolt Cutters is four producer relations there. The relations
 *  aren't used for the performer line, where a duo's members are credited
 *  the same way ("Daryl Hall & John Oates" lists both as vocalists) and
 *  would split the act. A plain list, without the library: producer and
 *  engineer lines split only on what MusicBrainz or the file says (#319). */
export function creditEvidence(db: Database, recordingNodeId: number, performers: readonly string[]): string[] {
  const related = db
    .prepare(
      `SELECT DISTINCT n.title FROM edges e JOIN nodes n ON n.id = e.to_node
        WHERE e.from_node = ? AND e.source = 'musicbrainz'`,
    )
    .all(recordingNodeId) as { title: string }[];
  return [...performers, ...related.map((r) => r.title)];
}
