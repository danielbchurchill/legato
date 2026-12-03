// Turning one credit string into artist nodes is the whole ballgame for the
// artists graph: "JPEGMAFIA; Danny Brown" is two artists that must split,
// and "Peter Bjorn and John" is one band that must not. Nothing in the tag
// distinguishes them except which characters sit between the names, so the
// separator list below is the entire safety argument — and it is
// deliberately short.
//
// Split on these:
//   ";"          Picard and every Vorbis tagger's convention for genuinely
//                distinct credited artists. This is the one that matters.
//   " / "        Slash with surrounding whitespace. The whitespace is
//                load-bearing: a bare "/" would tear "AC/DC" in half.
//   feat./ft./featuring/with   Feature clauses, bracketed or not.
//                The title's own feature clauses are read for guests too
//                (titleFeaturedArtists, #591), more strictly.
//
// Never split on these, no matter how tempting:
//   "&"          Simon & Garfunkel, Earth, Wind & Fire, Florence + the Machine
//   ","          Earth, Wind & Fire again — the comma is inside the name
//   " and "      Peter Bjorn and John, George Martin and His Orchestra
//
// Both of those last two live in the real library this was written against.
// Splitting on "and" would invent an artist called "His Orchestra" and
// destroy a band called Peter Bjorn and John in the same pass.
//
// Issue #273: "," and "&" do split when something other than the separator
// names the artists on either side of it. "Cage The Elephant, Alison
// Mosshart" is two artists because the file's ARTISTS tag or MusicBrainz's
// artist credit lists them as two; "Crosby, Stills & Nash" stays whole
// because neither ever lists "Crosby" on its own. See splitOnEvidence.
//
// Issue #590: so does the library itself. A file with no ARTISTS tag waited
// for a MusicBrainz match to split, and one MusicBrainz couldn't match never
// did. When every name on the line is already an artist in the library from
// some other line ("Cage The Elephant" on their own albums, "Alison
// Mosshart" on hers), the line splits as it's scanned (splitOnLibrary). The
// acts above stay whole there too: nobody's library has an artist called
// "Crosby", "Stills" and "Nash", and the evidence of a MusicBrainz credit
// naming the whole act outranks the library.

// A bracketed feature clause is folded into a plain ";" before splitting,
// so brackets never survive into a name. Doing it this way rather than
// trimming stray brackets off the split parts afterward is what keeps
// "Sunn O)))" intact — a real band whose name genuinely ends in three
// unbalanced brackets, and which any blind bracket-strip silently renames.
const BRACKETED_FEATURE = /\s*[([]\s*(?:featuring|feat\.?|ft\.?|with)\s+([^)\]]*?)\s*[)\]]/gi;

const CREDIT_SEPARATOR = /\s*;\s*|\s+\/\s+|\s+(?:featuring|feat\.?|ft\.?|with)\s+/i;

// The only joiners evidence can split on. " and " stays out even with
// evidence: Picard tags "George Martin and His Orchestra" with ARTISTS of
// ["George Martin", "His Orchestra"], and that is still one ensemble.
const EVIDENCE_JOINER = /^\s*(?:,\s*&|,|&)\s*/;

// "Joe Loss & His Orchestra" can carry the same ARTISTS breakdown as the
// George Martin credit above, joined by "&" this time. A name that opens
// with a possessive belongs to the name before it, so a line that would
// leave one standing alone isn't split.
const DEPENDENT_NAME = /^(?:his|her|their)\s/i;

// Every joiner in a line, for cutting it into the names it could be made
// of. The same joiners as EVIDENCE_JOINER, which re-reads the cut.
const JOINERS = /\s*(?:,\s*&|,|&)\s*/g;

// A line of more names than this isn't cut into every run of them, and
// stays whole: twelve names already make 77 runs, each a lookup.
const MOST_LIBRARY_NAMES = 12;

/** What can say where a line joined by "," or "&" divides: names that
 *  something other than the separators lists one by one (a file's ARTISTS
 *  tag, MusicBrainz's artist credit), and, from #590, `inLibrary`, which
 *  answers whether a name is already an artist in the library from some
 *  other line. A plain list is evidence without the library. Carried on
 *  the list rather than beside it so that every line split with the same
 *  evidence (match/evidence.ts's performerEvidence) takes the library up
 *  too. */
export type ArtistEvidence = readonly string[] & { readonly inLibrary?: (name: string) => boolean };

/** `names` as evidence that also asks the library. */
export function withLibrary(names: readonly string[], inLibrary: ((name: string) => boolean) | undefined): ArtistEvidence {
  return inLibrary ? Object.assign([...names], { inLibrary }) : names;
}

function normalizeName(name: string): string {
  return name.trim().toLowerCase().replace(/\s+/g, " ");
}

function collapseSpaces(name: string): string {
  return name.trim().replace(/\s+/g, " ");
}

/** Reads `part` as two or more of the `evidence` names joined by "," or
 *  "&", the way a file's ARTISTS tag or a MusicBrainz artist credit lists
 *  them. Returns the names as the tag spells them, or null when the
 *  evidence doesn't account for every character between the joiners. A
 *  name that itself contains "," or "&" ("Earth, Wind & Fire & The
 *  Emotions") is matched whole, because each try consumes a full
 *  evidence name before it looks for a joiner. */
function splitOnEvidence(part: string, evidence: readonly string[]): string[] | null {
  const text = collapseSpaces(part);
  const names = [...new Set(evidence.map(collapseSpaces).filter((name) => name.length > 0))];
  if (names.length < 2) return null;

  const from = (start: number): string[] | null => {
    for (const name of names) {
      const candidate = text.slice(start, start + name.length);
      if (candidate.toLowerCase() !== name.toLowerCase()) continue;
      const end = start + name.length;
      if (end === text.length) return [candidate];
      const joiner = EVIDENCE_JOINER.exec(text.slice(end));
      if (!joiner) continue;
      const rest = from(end + joiner[0].length);
      if (rest) return [candidate, ...rest];
    }
    return null;
  };

  const split = from(0);
  if (!split || split.length < 2 || split.some((name) => DEPENDENT_NAME.test(name))) return null;
  return split;
}

/** Issue #590: reads `part` as names that are each already an artist in
 *  the library, joined by "," or "&". Every run of whole names between the
 *  joiners that `inLibrary` knows becomes evidence, longest first, and
 *  splitOnEvidence decides from there, so "Earth, Wind & Fire & The
 *  Emotions" splits in two around a band the library knows, and a
 *  possessive is never left standing alone. The whole line is never its
 *  own evidence: a line credited whole on another recording is the same
 *  unsplit line, not an artist. Nothing splits when the explicit evidence
 *  names the whole line as one artist, as a MusicBrainz credit for "Earth,
 *  Wind & Fire" does: what MusicBrainz says about this recording outranks
 *  what the rest of the library suggests. */
function splitOnLibrary(part: string, evidence: ArtistEvidence): string[] | null {
  const { inLibrary } = evidence;
  if (!inLibrary) return null;
  const text = collapseSpaces(part);
  const whole = normalizeName(text);
  if (evidence.some((name) => normalizeName(name) === whole)) return null;

  const names: { start: number; end: number }[] = [];
  let start = 0;
  for (const joiner of text.matchAll(JOINERS)) {
    names.push({ start, end: joiner.index });
    start = joiner.index + joiner[0].length;
  }
  names.push({ start, end: text.length });
  if (names.length < 2 || names.length > MOST_LIBRARY_NAMES) return null;

  const known: string[] = [];
  for (let first = 0; first < names.length; first++) {
    for (let last = first; last < names.length; last++) {
      if (first === 0 && last === names.length - 1) continue;
      const run = text.slice(names[first]!.start, names[last]!.end);
      if (run.length > 0 && inLibrary(run)) known.push(run);
    }
  }
  known.sort((a, b) => b.length - a.length);
  return splitOnEvidence(text, known);
}

/** Individual artists credited by one ARTIST tag, in credit order. The first
 *  entry is the primary performer — callers that need a single artist for a
 *  recording (album aggregates, layout seeding, article generation) all take
 *  the first, so this order is contractual, not incidental.
 *
 *  `evidence` is every name something other than the separators says is a
 *  separate artist on this recording: the file's ARTISTS values, the
 *  MusicBrainz artist credit. A part joined by "," or "&" splits only when
 *  it reads as those names and nothing else (splitOnEvidence), or, failing
 *  that, as names the library already knows (splitOnLibrary, #590). */
export function splitArtistCredit(
  credit: string | null | undefined,
  evidence: ArtistEvidence = [],
): string[] {
  if (!credit) return [];
  const parts = credit
    .replace(BRACKETED_FEATURE, "; $1")
    .split(CREDIT_SEPARATOR)
    .flatMap((part) => splitOnEvidence(part, evidence) ?? splitOnLibrary(part, evidence) ?? [part]);

  const seen = new Set<string>();
  const names: string[] = [];
  for (const part of parts) {
    const name = part.trim();
    if (name.length === 0) continue;
    // "X feat. X" and other tagger duplication would otherwise mint two
    // identical performed_by edges to the same node.
    const key = normalizeName(name);
    if (seen.has(key)) continue;
    seen.add(key);
    names.push(name);
  }
  return names;
}

// Issue #591: a guest named in the title, "Song (feat. Danny Brown)",
// which is how plenty of taggers and most store downloads credit one. In
// brackets, every feature word the artist line knows counts, "with"
// included: "(with X)" says who's with whom. Outside them, only "feat.",
// full stop and all, and only as the title's last words, because a title is
// prose. "Dances with Wolves" is a film, "A Remarkable Feat of Engineering"
// is a feat, and "Live in Ft. Worth" is a fort; none is a feature clause.
const TITLE_BRACKETED_FEATURE = /[([]\s*(?:featuring|feat\.?|ft\.?|with)\s+([^)\]]*?)\s*[)\]]/gi;
const TITLE_TRAILING_FEATURE = /\sfeat\.\s+([^([]+?)\s*(?:[([].*)?$/i;

/** The guests a track's title names in a feature clause, in title order,
 *  for featured_artist edges (match/edges.ts). The title itself is left as
 *  tagged: this only reads it. Each clause's guests split by the rules the
 *  artist line splits by, with the same evidence (splitArtistCredit), so
 *  "feat. X; Y" is two guests, "feat. X & Y" two when the file or
 *  MusicBrainz says so, and "feat. Peter Bjorn and John" one band. */
export function titleFeaturedArtists(title: string | null | undefined, evidence: readonly string[] = []): string[] {
  if (!title) return [];
  const clauses = [...title.matchAll(TITLE_BRACKETED_FEATURE)].map((match) => match[1] ?? "");
  const trailing = TITLE_TRAILING_FEATURE.exec(title.replace(TITLE_BRACKETED_FEATURE, ""));
  if (trailing) clauses.push(trailing[1] ?? "");

  const seen = new Set<string>();
  const guests: string[] = [];
  for (const name of clauses.flatMap((clause) => splitArtistCredit(clause, evidence))) {
    const key = normalizeName(name);
    if (seen.has(key)) continue;
    seen.add(key);
    guests.push(name);
  }
  return guests;
}

/** A producer or engineer line split by evidence alone, the separators
 *  above left out (match/edges.ts says why). Trimmed, whole, when the
 *  evidence doesn't account for it. */
export function splitJoinedNames(line: string, evidence: readonly string[]): string[] {
  const names = splitOnEvidence(line, evidence) ?? [line];
  return names.map((name) => name.trim()).filter((name) => name.length > 0);
}

// Whole-name match, not a raw substring test: ARTISTS listing "Air" against
// an ARTIST of "Fairport Convention" would otherwise be swallowed by the
// "air" inside "Fairport", and a genuine featured artist would vanish.
function creditMentions(credit: string, name: string): boolean {
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(?:^|[^\\p{L}\\p{N}])${escaped}(?:[^\\p{L}\\p{N}]|$)`, "u").test(credit);
}

/** The ARTISTS multi-value tag minus everything the ARTIST credit already
 *  accounts for — the genuine "featured artist" credits, with no dedicated
 *  tag of their own.
 *
 *  The subtraction is by mention, not by exact string equality, and that is
 *  the fix for a specific real failure: Picard writes ARTISTS from
 *  MusicBrainz's per-artist breakdown of a credit, so a Yellow Submarine
 *  track credited to "George Martin and His Orchestra" carries ARTISTS of
 *  ["George Martin", "His Orchestra"]. Exact-match subtraction kept both,
 *  and the graph grew three nodes for one ensemble. An ARTISTS entry that
 *  the credit string already names is a fragment of an act the graph is
 *  keeping whole, not a separate performer. */
export function extraCreditedArtists(
  credit: string | null | undefined,
  all: string[] | null | undefined,
): string[] {
  if (!all || all.length === 0) return [];
  const creditText = normalizeName(credit ?? "");
  const covered = new Set(splitArtistCredit(credit).map(normalizeName));

  const extras: string[] = [];
  const seen = new Set<string>();
  for (const name of all) {
    const key = normalizeName(name);
    if (key.length === 0 || seen.has(key)) continue;
    if (covered.has(key) || creditMentions(creditText, key)) continue;
    seen.add(key);
    extras.push(name.trim());
  }
  return extras;
}
