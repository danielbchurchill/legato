import { foldsWhole } from "../enrich/artistName.js";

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
//
// Issue #607: and so does MusicBrainz's artist search, for the common line
// the library can't settle: a known artist joined to a guest it has nothing
// else by, "Willie Nelson & Merle Haggard". If the whole line is an artist
// there ("Belle & Sebastian", "Hall & Oates" as an alias, "Ochs, Phil" as a
// sort name), it's one act, and that outranks a split the library made. If
// it isn't, and every name on it is, it splits (splitOnMusicBrainz). The
// answers are asked for by enrich/artistCredit.ts and read through
// `musicBrainz` on the evidence (match/musicBrainzArtists.ts).
//
// Issue #595: and the owner's word outranks all of it. A line they split
// by hand is the names they chose, and one they kept whole stays whole,
// whatever the file, MusicBrainz or the library says. It's read through
// `byHand` on the evidence (match/artistLineDecisions.ts).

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

// Issue #607: MusicBrainz's search is asked about a line of at most this
// many names, and a longer one stays as the rest of the rules leave it.
// Each run of adjacent names can be a band with a joiner in its own name,
// so each is a question: six names are the whole line and 20 runs inside
// it, each a request, where the library's twelve are only lookups here.
const MOST_MUSICBRAINZ_NAMES = 6;

/** What can say where a line joined by "," or "&" divides: names that
 *  something other than the separators lists one by one (a file's ARTISTS
 *  tag, MusicBrainz's artist credit), and, from #590, `inLibrary`, which
 *  answers whether a name is already an artist in the library from some
 *  other line. A plain list is evidence without the library. Carried on
 *  the list rather than beside it so that every line split with the same
 *  evidence (match/evidence.ts's performerEvidence) takes the library up
 *  too.
 *
 *  Issue #607: `musicBrainz` answers whether MusicBrainz's artist search
 *  found an artist of that name: true, false, or undefined when it hasn't
 *  been asked.
 *
 *  Issue #595: `byHand` answers what the owner decided about a joined
 *  line: the names it splits into, the line alone when they kept it whole,
 *  or undefined when they haven't said. */
export type ArtistEvidence = readonly string[] & {
  readonly inLibrary?: (name: string) => boolean;
  readonly musicBrainz?: (name: string) => boolean | undefined;
  readonly byHand?: (line: string) => readonly string[] | undefined;
};

/** `names` as evidence that also asks the library, and MusicBrainz's
 *  answers and the owner's decisions when they're given. */
export function withLibrary(
  names: readonly string[],
  inLibrary: ((name: string) => boolean) | undefined,
  musicBrainz?: (name: string) => boolean | undefined,
  byHand?: (line: string) => readonly string[] | undefined,
): ArtistEvidence {
  if (!inLibrary && !musicBrainz && !byHand) return names;
  return Object.assign([...names], { inLibrary, musicBrainz, byHand });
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
function splitOnLibrary(text: string, evidence: ArtistEvidence): string[] | null {
  if (!evidence.inLibrary) return null;
  const known = libraryRuns(text, evidence);
  return known ? splitOnEvidence(text, known) : null;
}

// Where the joiners cut `text`: each name between them, by position. Empty
// when there's no joiner.
function cutAtJoiners(text: string): { start: number; end: number }[] {
  const names: { start: number; end: number }[] = [];
  let start = 0;
  for (const joiner of text.matchAll(JOINERS)) {
    names.push({ start, end: joiner.index });
    start = joiner.index + joiner[0].length;
  }
  if (names.length === 0) return [];
  names.push({ start, end: text.length });
  return names;
}

/** The names a line joined by "," or "&" is cut into at its joiners, or
 *  none when it has no joiner or more names than are ever tried. */
function namesOnLine(text: string): string[] {
  const cut = cutAtJoiners(text);
  if (cut.length < 2 || cut.length > MOST_LIBRARY_NAMES) return [];
  return cut.map(({ start, end }) => text.slice(start, end));
}

// Every run of whole names between the joiners that the library knows,
// longest first, the whole line left out. Null when the line can't be
// tried.
function libraryRuns(text: string, evidence: ArtistEvidence): string[] | null {
  const { inLibrary } = evidence;
  const names = cutAtJoiners(text);
  if (names.length < 2 || names.length > MOST_LIBRARY_NAMES) return null;
  const known: string[] = [];
  if (!inLibrary) return known;
  for (let first = 0; first < names.length; first++) {
    for (let last = first; last < names.length; last++) {
      if (first === 0 && last === names.length - 1) continue;
      const run = text.slice(names[first]!.start, names[last]!.end);
      if (run.length > 0 && inLibrary(run)) known.push(run);
    }
  }
  return known.sort((a, b) => b.length - a.length);
}

// Whether the file's ARTISTS tag or MusicBrainz's credit for the recording
// names the whole line as one artist, as a credit for "Earth, Wind & Fire"
// does. What's said about this recording outranks the library and
// MusicBrainz's search alike.
function namedWhole(text: string, evidence: ArtistEvidence): boolean {
  const whole = normalizeName(text);
  return evidence.some((name) => normalizeName(name) === whole);
}

/** A run of adjacent names on a line, by the positions of its first and
 *  last name among the joiners' cuts. */
type Run = { text: string; first: number; last: number };

// Every run of adjacent names on a line of two to six names, the whole line
// left out, longest first and then from the left: the order MusicBrainz's
// search is asked about them in. Null for a line this rule doesn't try.
function runsOnLine(text: string): { names: number; runs: Run[] } | null {
  const cut = cutAtJoiners(text);
  if (cut.length < 2 || cut.length > MOST_MUSICBRAINZ_NAMES) return null;
  const runs: Run[] = [];
  for (let first = 0; first < cut.length; first++) {
    for (let last = first; last < cut.length; last++) {
      if (first === 0 && last === cut.length - 1) continue;
      runs.push({ text: text.slice(cut[first]!.start, cut[last]!.end), first, last });
    }
  }
  runs.sort((a, b) => b.last - b.first - (a.last - a.first) || a.first - b.first);
  return { names: cut.length, runs };
}

function strictlyInside(run: Run, outer: Run): boolean {
  return outer.first <= run.first && run.last <= outer.last && outer.last - outer.first > run.last - run.first;
}

/** Issue #607: what the answers in hand say about the runs of a line
 *  MusicBrainz's search doesn't have whole. `found` are the runs it, or the
 *  library, has as artists ("Earth, Wind & Fire", and "The Emotions"). `open`
 *  are the runs nobody has asked about whose answer could still change the
 *  reading: none inside a found run, whose names splitOnEvidence reads as
 *  that run, longest first. Coverage alone doesn't close a line, because
 *  answers are shared between lines: "Earth", "Wind" and "Fire" found for
 *  others leave "Earth, Wind & Fire" to ask about. `hopeless` when some name
 *  can no longer be covered, every run holding it being no artist. */
function musicBrainzRuns(text: string, evidence: ArtistEvidence): { found: string[]; open: Run[]; hopeless: boolean } | null {
  const { inLibrary, musicBrainz } = evidence;
  const line = runsOnLine(text);
  if (!line || !musicBrainz) return null;
  const states = line.runs.map((run) => {
    const answer = musicBrainz(run.text);
    return { run, state: inLibrary?.(run.text) || answer === true ? "found" : answer === false ? "missing" : "open" };
  });
  const found = states.filter((s) => s.state === "found").map((s) => s.run);
  const open = states.filter((s) => s.state === "open" && !found.some((outer) => strictlyInside(s.run, outer))).map((s) => s.run);
  const hopeless = Array.from({ length: line.names }, (_, name) => name).some((name) =>
    states.every((s) => s.run.first > name || s.run.last < name || s.state === "missing"),
  );
  return { found: found.map((run) => run.text), open, hopeless };
}

/** Issue #607: reads a line MusicBrainz's search doesn't have as one artist
 *  as runs of names it, or the library, has: "Willie Nelson & Merle
 *  Haggard" with both found there, or Willie Nelson known to the library and
 *  Merle Haggard found there, and "Earth, Wind & Fire & The Emotions" as the
 *  band and The Emotions. splitOnEvidence decides, preferring the longest
 *  run, so a band found whole outranks the names inside it, and a
 *  possessive still never stands alone. Null while the whole line hasn't
 *  been asked about or was found, and while a run that could change the
 *  reading hasn't been: a line never splits on part of its answers. */
function splitOnMusicBrainz(text: string, evidence: ArtistEvidence): string[] | null {
  if (evidence.musicBrainz?.(text) !== false) return null;
  const runs = musicBrainzRuns(text, evidence);
  if (!runs || runs.hopeless || runs.open.length > 0) return null;
  return splitOnEvidence(text, [...runs.found].sort((a, b) => b.length - a.length));
}

/** The owner's decision about a joined line (#595), or undefined. Only a
 *  line with a joiner is one they can decide about: "Smith and Jones"
 *  isn't "Smith & Jones", though both fold to one key. */
function decidedByHand(text: string, evidence: ArtistEvidence): readonly string[] | undefined {
  return evidence.byHand && cutAtJoiners(text).length > 0 ? evidence.byHand(text) : undefined;
}

/** One part the separators left, split by what can say where it divides,
 *  in this order:
 *  0. the owner's decision, made by hand (#595): the names they chose, or
 *     the part whole, keyed by the part's folded text as #607's answers
 *     are, and carried on the evidence as `musicBrainz` is;
 *  1. the file's ARTISTS tag and MusicBrainz's credit for the recording
 *     (splitOnEvidence), and their naming the whole part as one act;
 *  2. MusicBrainz's search having the whole part as an artist (#607);
 *  3. the library knowing every name on it (splitOnLibrary, #590);
 *  4. MusicBrainz's search, or the library, having runs of names that
 *     make up the part, the longest preferred (splitOnMusicBrainz, #607). */
function splitPart(part: string, evidence: ArtistEvidence): string[] {
  const decided = decidedByHand(collapseSpaces(part), evidence);
  if (decided) return decided.length > 1 ? [...decided] : [part];
  const explicit = splitOnEvidence(part, evidence);
  if (explicit) return explicit;
  const text = collapseSpaces(part);
  if (namedWhole(text, evidence) || evidence.musicBrainz?.(text) === true) return [part];
  return splitOnLibrary(text, evidence) ?? splitOnMusicBrainz(text, evidence) ?? [part];
}

/** Issue #607: the names to ask MusicBrainz's artist search about next for
 *  one part of a line, so splitPart can decide it, a round at a time. The
 *  whole part first; only if that isn't an artist, the runs of adjacent
 *  names from the longest down, a length a round, single names last. A run
 *  the library knows, or one inside a run found already, isn't asked
 *  about, and nothing more is once the answers settle the part
 *  (musicBrainzRuns). So a line of two names asks about the line and each
 *  name the library doesn't know, as it always has. None when something
 *  else decides the part, when it can't split whatever the answers (a
 *  possessive would stand alone, some name can no longer be covered, there
 *  are more than six names), or when a name is in a script
 *  normalizeArtistName can't fold. " and " is no joiner, so a line it joins
 *  has no question either. */
export function musicBrainzQuestions(part: string, evidence: ArtistEvidence): string[] {
  const { musicBrainz } = evidence;
  // Issue #595: a line the owner decided needs no answers.
  if (!musicBrainz || decidedByHand(collapseSpaces(part), evidence) || splitOnEvidence(part, evidence)) return [];
  const text = collapseSpaces(part);
  const names = namesOnLine(text);
  if (names.length === 0 || names.length > MOST_MUSICBRAINZ_NAMES || names.some((name) => DEPENDENT_NAME.test(name))) return [];
  if (!foldsWhole(text) || !names.every(foldsWhole) || namedWhole(text, evidence)) return [];

  const whole = musicBrainz(text);
  if (whole === undefined) return [text];
  if (whole || splitOnLibrary(text, evidence)) return [];
  const runs = musicBrainzRuns(text, evidence);
  if (!runs || runs.hopeless || runs.open.length === 0) return [];
  const longest = runs.open[0]!.last - runs.open[0]!.first;
  return runs.open.filter((run) => run.last - run.first === longest).map((run) => run.text);
}

/** Issue #595: the names a joined line is cut into at each "," and "&",
 *  as the owner's split is first proposed, or none when it has no joiner
 *  or more names than are ever tried. */
export function namesAtJoiners(line: string): string[] {
  return namesOnLine(collapseSpaces(line)).map((name) => name.trim());
}

/** The parts of an artist line, after the separators, that are joined by
 *  "," or "&": what splitPart has to decide. */
export function joinedParts(credit: string | null | undefined): string[] {
  if (!credit) return [];
  return credit
    .replace(BRACKETED_FEATURE, "; $1")
    .split(CREDIT_SEPARATOR)
    .map(collapseSpaces)
    .filter((part) => cutAtJoiners(part).length > 0);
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
 *  that, as names the library already knows (splitOnLibrary, #590) or
 *  MusicBrainz's search has (#607): splitPart gives the order. */
export function splitArtistCredit(
  credit: string | null | undefined,
  evidence: ArtistEvidence = [],
): string[] {
  if (!credit) return [];
  const parts = credit
    .replace(BRACKETED_FEATURE, "; $1")
    .split(CREDIT_SEPARATOR)
    .flatMap((part) => splitPart(part, evidence));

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

// Issue #619: and a guest is sometimes named by more than their name.
// "feat. Brendon Urie of Panic! At The Disco" says which band he's from,
// and "feat. More Lana Del Rey" is a release's own title for a version with
// more of her on it. Read whole, each became an artist of its own. The name
// inside the phrase is credited instead, but only when something knows that
// name and nothing knows the whole phrase, because plenty of bands have
// "of" in their own names ("Queens of the Stone Age", "Sons of Kemet"), and
// a name can start with "More". In this order (guestInside):
//   1. the recording's own evidence naming the name inside, as MusicBrainz's
//      credit for a matched recording does: it credits the artist "Brendon
//      Urie" under the name "Brendon Urie of Panic! at the Disco";
//   2. the evidence, MusicBrainz's search (#607) or the library (#590)
//      knowing the whole phrase, which keeps it whole;
//   3. the library knowing the name inside;
//   4. MusicBrainz's search having the name inside, once it has said the
//      whole phrase isn't an artist: as with a joined line, never on part
//      of its answers (guestInsideQuestions asks, whole phrase first).
// Otherwise the phrase stays whole, as it always did. Only a title's guests
// are read this way: on an artist line, "X of Y" is the act as the file
// credits it.
const LEADING_MORE = /^more\s+(\S.*)$/i;
const OF = /\s+of\s+/gi;

/** The names a phrase could stand for, longest first: what follows a
 *  leading "More ", and what comes before each " of " in that. None when
 *  it has neither shape. "Of Montreal" has no " of " to cut at. */
function namesInside(text: string): string[] {
  const rest = LEADING_MORE.exec(text)?.[1];
  const base = rest ?? text;
  const beforeOf = [...base.matchAll(OF)].map((match) => base.slice(0, match.index)).filter((name) => name.length > 0);
  return [...(rest ? [rest] : []), ...beforeOf.reverse()];
}

/** The name `name` credits by the rules above: the name inside it, the
 *  phrase whole, or null when nothing decides, which the callers read as
 *  whole (titleFeaturedArtists) or as not yet named (titleGuestsNamedOnTheirOwn). */
function guestInside(name: string, evidence: ArtistEvidence): string | null {
  const text = collapseSpaces(name);
  const inside = namesInside(text);
  if (inside.length === 0) return name;
  const named = inside.find((candidate) => namedWhole(candidate, evidence));
  if (named) return named;
  const { inLibrary, musicBrainz } = evidence;
  const whole = musicBrainz?.(text);
  if (namedWhole(text, evidence) || whole === true || inLibrary?.(text)) return name;
  const known = inside.find((candidate) => inLibrary?.(candidate));
  if (known) return known;
  if (whole === false) return inside.find((candidate) => musicBrainz?.(candidate) === true) ?? null;
  return null;
}

// Each clause's guests, split by the artist line's rules, before #619's.
function titleGuestNames(title: string | null | undefined, evidence: ArtistEvidence): string[] {
  return titleFeatureClauses(title).flatMap((clause) => splitArtistCredit(clause, evidence));
}

function uniqueNames(names: readonly string[]): string[] {
  const seen = new Set<string>();
  const unique: string[] = [];
  for (const name of names) {
    const key = normalizeName(name);
    if (seen.has(key)) continue;
    seen.add(key);
    unique.push(name);
  }
  return unique;
}

/** The guests a track's title names in a feature clause, in title order,
 *  for featured_artist edges (match/edges.ts). The title itself is left as
 *  tagged: this only reads it. Each clause's guests split by the rules the
 *  artist line splits by, with the same evidence (splitArtistCredit), so
 *  "feat. X; Y" is two guests, "feat. X & Y" two when the file or
 *  MusicBrainz says so, and "feat. Peter Bjorn and John" one band. Issue
 *  #619: and "feat. X of Y" or "feat. More X" is X when the evidence says
 *  so (guestInside). */
export function titleFeaturedArtists(title: string | null | undefined, evidence: ArtistEvidence = []): string[] {
  return uniqueNames(titleGuestNames(title, evidence).map((name) => guestInside(name, evidence) ?? name));
}

/** Issue #619: the guests a title names that the recording's own evidence
 *  decides, for whether the library knows a name (match/evidence.ts). A
 *  phrase nothing has decided yet is left out rather than counted whole, so
 *  two titles naming "X of Y" never keep each other whole by each making
 *  the library know the phrase. */
export function titleGuestsNamedOnTheirOwn(title: string | null | undefined, explicit: readonly string[]): string[] {
  return uniqueNames(
    titleGuestNames(title, explicit).flatMap((name) => {
      const guest = guestInside(name, explicit);
      return guest === null ? [] : [guest];
    }),
  );
}

/** Issue #619: whether a guest the title names reads as "X of Y" or "More
 *  X", whose name the evidence may yet decide (enrich/artistCreditQueue.ts). */
export function titleHasGuestPhrase(title: string | null | undefined): boolean {
  return titleGuestNames(title, []).some((name) => namesInside(collapseSpaces(name)).length > 0);
}

/** Issue #619: whether a guest credited whole as "X of Y" or "More X"
 *  might now be the name inside it, because that name is an artist at all.
 *  The cheap first test of match/edges.ts's filesTheLibraryNowSplits, as
 *  splitting with `isArtist` alone is for a joined line. */
export function guestPhraseMayNameInside(name: string, isArtist: (name: string) => boolean): boolean {
  return namesInside(collapseSpaces(name)).some(isArtist);
}

/** Issue #619: whether a name reads as "X of Y" or "More X" at all. */
export function isGuestPhrase(name: string): boolean {
  return namesInside(collapseSpaces(name)).length > 0;
}

/** Issue #619: the name inside it that `title` now credits a guest it names
 *  as `phrase` by, or null when the title doesn't name that phrase or still
 *  credits it whole. For retiring the node the phrase was credited as
 *  (match/edges.ts's retireSplitLines). */
export function titleGuestReadInside(title: string | null | undefined, phrase: string, evidence: ArtistEvidence): string | null {
  const key = normalizeName(phrase);
  for (const name of titleGuestNames(title, evidence)) {
    if (normalizeName(name) !== key) continue;
    const guest = guestInside(name, evidence);
    if (guest !== null && normalizeName(guest) !== key) return guest;
  }
  return null;
}

/** Issue #619: the names to ask MusicBrainz's artist search about next for
 *  the guests a title names as "X of Y" or "More X": the whole phrase
 *  first, and only if it isn't an artist, the names inside it. None for a
 *  phrase something else decides, or once the answers do. */
export function guestInsideQuestions(title: string | null | undefined, evidence: ArtistEvidence): string[] {
  const { inLibrary, musicBrainz } = evidence;
  if (!musicBrainz) return [];
  return titleGuestNames(title, evidence).flatMap((name) => {
    const text = collapseSpaces(name);
    const inside = namesInside(text);
    if (inside.length === 0 || !foldsWhole(text)) return [];
    if (inside.some((candidate) => namedWhole(candidate, evidence)) || namedWhole(text, evidence) || inLibrary?.(text)) return [];
    const whole = musicBrainz(text);
    if (whole === undefined) return [text];
    if (whole || inside.some((candidate) => inLibrary?.(candidate))) return [];
    return inside.filter((candidate) => foldsWhole(candidate) && musicBrainz(candidate) === undefined);
  });
}

/** The feature clauses a title holds, each as written: "Danny Brown &
 *  Kenny Beats" from "Song (feat. Danny Brown & Kenny Beats)". */
export function titleFeatureClauses(title: string | null | undefined): string[] {
  if (!title) return [];
  const clauses = [...title.matchAll(TITLE_BRACKETED_FEATURE)].map((match) => match[1] ?? "");
  const trailing = TITLE_TRAILING_FEATURE.exec(title.replace(TITLE_BRACKETED_FEATURE, ""));
  if (trailing) clauses.push(trailing[1] ?? "");
  return clauses;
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
