import { describe, expect, it } from "bun:test";
import {
  extraCreditedArtists,
  guestInsideQuestions,
  joinedParts,
  musicBrainzQuestions,
  namesAtJoiners,
  splitArtistCredit,
  titleFeatureClauses,
  titleFeaturedArtists,
  titleGuestsNamedOnTheirOwn,
  titleHasGuestPhrase,
  withLibrary,
  type ArtistEvidence,
} from "./artist-credit.js";

describe("splitArtistCredit", () => {
  it("splits a semicolon-joined credit into its artists", () => {
    expect(splitArtistCredit("JPEGMAFIA; Danny Brown")).toEqual(["JPEGMAFIA", "Danny Brown"]);
    expect(splitArtistCredit("JPEGMAFIA; Danny Brown; redveil")).toEqual([
      "JPEGMAFIA",
      "Danny Brown",
      "redveil",
    ]);
  });

  it("keeps the credited order, primary first", () => {
    expect(splitArtistCredit("Pussy Riot; Big Freedia")[0]).toBe("Pussy Riot");
  });

  it("tolerates semicolons without surrounding spaces", () => {
    expect(splitArtistCredit("A;B ;C ; D")).toEqual(["A", "B", "C", "D"]);
  });

  // The whole reason the separator list is short. Each of these is one act.
  it("never splits on and, ampersand, or comma", () => {
    expect(splitArtistCredit("Peter Bjorn and John")).toEqual(["Peter Bjorn and John"]);
    expect(splitArtistCredit("George Martin and His Orchestra")).toEqual([
      "George Martin and His Orchestra",
    ]);
    expect(splitArtistCredit("Simon & Garfunkel")).toEqual(["Simon & Garfunkel"]);
    expect(splitArtistCredit("Earth, Wind & Fire")).toEqual(["Earth, Wind & Fire"]);
  });

  it("splits on a spaced slash but not a bare one", () => {
    expect(splitArtistCredit("Aphex Twin / Squarepusher")).toEqual(["Aphex Twin", "Squarepusher"]);
    expect(splitArtistCredit("AC/DC")).toEqual(["AC/DC"]);
  });

  it("splits feature clauses in every spelling", () => {
    expect(splitArtistCredit("Kendrick Lamar feat. SZA")).toEqual(["Kendrick Lamar", "SZA"]);
    expect(splitArtistCredit("Kendrick Lamar feat SZA")).toEqual(["Kendrick Lamar", "SZA"]);
    expect(splitArtistCredit("Kendrick Lamar ft. SZA")).toEqual(["Kendrick Lamar", "SZA"]);
    expect(splitArtistCredit("Kendrick Lamar FEATURING SZA")).toEqual(["Kendrick Lamar", "SZA"]);
    expect(splitArtistCredit("The Beatles with Billy Preston")).toEqual([
      "The Beatles",
      "Billy Preston",
    ]);
  });

  it("splits a bracketed feature clause without leaving brackets behind", () => {
    expect(splitArtistCredit("The Roots (feat. Erykah Badu)")).toEqual(["The Roots", "Erykah Badu"]);
    expect(splitArtistCredit("The Roots [ft. Erykah Badu]")).toEqual(["The Roots", "Erykah Badu"]);
  });

  // Folding bracketed clauses before splitting, rather than trimming stray
  // brackets after, is what makes this pass.
  it("leaves a name whose own brackets are unbalanced alone", () => {
    expect(splitArtistCredit("Sunn O)))")).toEqual(["Sunn O)))"]);
    expect(splitArtistCredit("Sunn O))) feat. Scott Walker")).toEqual(["Sunn O)))", "Scott Walker"]);
  });

  it("drops empties and case-insensitive repeats", () => {
    expect(splitArtistCredit("Burial;;Burial ; burial")).toEqual(["Burial"]);
    expect(splitArtistCredit("  ")).toEqual([]);
    expect(splitArtistCredit(null)).toEqual([]);
    expect(splitArtistCredit(undefined)).toEqual([]);
  });
});

// Issue #273: "," and "&" split only when the file or MusicBrainz names
// each artist on its own.
describe("splitArtistCredit with evidence", () => {
  it("splits a comma-joined line its ARTISTS tag lists separately", () => {
    expect(
      splitArtistCredit("Cage The Elephant, Alison Mosshart", ["Cage The Elephant", "Alison Mosshart"]),
    ).toEqual(["Cage The Elephant", "Alison Mosshart"]);
  });

  it("splits a line of commas and an ampersand, keeping the tag's spelling and order", () => {
    expect(
      splitArtistCredit("Fiona Apple, Sebastian Steinberg, David Garza & Amy Aileen Wood", [
        "Amy Aileen Wood",
        "fiona apple",
        "David Garza",
        "Sebastian Steinberg",
      ]),
    ).toEqual(["Fiona Apple", "Sebastian Steinberg", "David Garza", "Amy Aileen Wood"]);
  });

  it("leaves a duo whole when the evidence names the duo", () => {
    expect(splitArtistCredit("Simon & Garfunkel", ["Simon & Garfunkel"])).toEqual(["Simon & Garfunkel"]);
    expect(splitArtistCredit("Crosby, Stills & Nash", ["Crosby, Stills & Nash", "Neil Young"])).toEqual([
      "Crosby, Stills & Nash",
    ]);
  });

  // MusicBrainz relations name Paul Simon and Art Garfunkel as performers on
  // Simon & Garfunkel records. Neither is spelled "Simon" or "Garfunkel".
  it("leaves a line whole when the evidence doesn't account for every name", () => {
    expect(splitArtistCredit("Simon & Garfunkel", ["Paul Simon", "Art Garfunkel"])).toEqual([
      "Simon & Garfunkel",
    ]);
    expect(splitArtistCredit("Cage The Elephant, Alison Mosshart", ["Cage The Elephant"])).toEqual([
      "Cage The Elephant, Alison Mosshart",
    ]);
  });

  it("keeps a name that contains a joiner whole while splitting around it", () => {
    expect(splitArtistCredit("Earth, Wind & Fire & The Emotions", ["Earth, Wind & Fire", "The Emotions"])).toEqual([
      "Earth, Wind & Fire",
      "The Emotions",
    ]);
  });

  it("splits only on comma and ampersand, never on and", () => {
    expect(
      splitArtistCredit("George Martin and His Orchestra", ["George Martin", "His Orchestra"]),
    ).toEqual(["George Martin and His Orchestra"]);
    expect(splitArtistCredit("Peter Bjorn and John", ["Peter", "Bjorn", "John"])).toEqual(["Peter Bjorn and John"]);
  });

  it("won't leave a possessive name standing alone", () => {
    expect(splitArtistCredit("Joe Loss & His Orchestra", ["Joe Loss", "His Orchestra"])).toEqual([
      "Joe Loss & His Orchestra",
    ]);
  });

  it("applies evidence to each part after the separators split", () => {
    expect(
      splitArtistCredit("Cage The Elephant, Alison Mosshart feat. Beck", ["Cage The Elephant", "Alison Mosshart"]),
    ).toEqual(["Cage The Elephant", "Alison Mosshart", "Beck"]);
  });
});

// Issue #590: "," and "&" split when every name on the line is already an
// artist the library knows from some other line. `inLibrary` stands in for
// match/evidence.ts's libraryArtists, case aside as the library's lookup is.
function library(...names: string[]): ArtistEvidence {
  const known = new Set(names.map((name) => name.toLowerCase()));
  return withLibrary([], (name) => known.has(name.toLowerCase()));
}

describe("splitArtistCredit with the library", () => {
  it("splits a comma line when the library knows each name", () => {
    expect(splitArtistCredit("Cage The Elephant, Alison Mosshart", library("Cage The Elephant", "Alison Mosshart"))).toEqual([
      "Cage The Elephant",
      "Alison Mosshart",
    ]);
  });

  it("splits ampersand and serial-comma lines of three or more", () => {
    const known = library("Queen", "David Bowie", "Annie Lennox");
    expect(splitArtistCredit("Queen & David Bowie", known)).toEqual(["Queen", "David Bowie"]);
    expect(splitArtistCredit("Queen, David Bowie, & Annie Lennox", known)).toEqual(["Queen", "David Bowie", "Annie Lennox"]);
    expect(splitArtistCredit("Queen, David Bowie & Annie Lennox", known)).toEqual(["Queen", "David Bowie", "Annie Lennox"]);
  });

  it("keeps the line's spelling and order, whatever case the library has", () => {
    expect(splitArtistCredit("alison mosshart & CAGE THE ELEPHANT", library("Cage The Elephant", "Alison Mosshart"))).toEqual([
      "alison mosshart",
      "CAGE THE ELEPHANT",
    ]);
  });

  it("leaves a line whole when the library doesn't know every name on it", () => {
    expect(splitArtistCredit("Cage The Elephant, Alison Mosshart", library("Cage The Elephant"))).toEqual([
      "Cage The Elephant, Alison Mosshart",
    ]);
    expect(splitArtistCredit("Queen, David Bowie & Annie Lennox", library("Queen", "David Bowie"))).toEqual([
      "Queen, David Bowie & Annie Lennox",
    ]);
  });

  it("keeps a known name that contains a joiner whole, and prefers it to its pieces", () => {
    expect(splitArtistCredit("Earth, Wind & Fire & The Emotions", library("Earth, Wind & Fire", "The Emotions"))).toEqual([
      "Earth, Wind & Fire",
      "The Emotions",
    ]);
    expect(
      splitArtistCredit("Earth, Wind & Fire & The Emotions", library("Earth", "Wind", "Fire", "Earth, Wind & Fire", "The Emotions")),
    ).toEqual(["Earth, Wind & Fire", "The Emotions"]);
  });

  // A line credited whole on another recording is the same unsplit line,
  // not an artist, so it can't stand in the way of a split either.
  it("never takes the whole line as one of its names", () => {
    const known = library("Cage The Elephant, Alison Mosshart", "Cage The Elephant", "Alison Mosshart");
    expect(splitArtistCredit("Cage The Elephant, Alison Mosshart", known)).toEqual(["Cage The Elephant", "Alison Mosshart"]);
  });

  it("splits each part the separators leave, and leaves the separators' parts to them", () => {
    expect(splitArtistCredit("Cage The Elephant, Alison Mosshart feat. Beck", library("Cage The Elephant", "Alison Mosshart"))).toEqual([
      "Cage The Elephant",
      "Alison Mosshart",
      "Beck",
    ]);
  });

  it("lets the file's or MusicBrainz's evidence decide before the library", () => {
    const evidence = withLibrary(["Earth, Wind & Fire", "The Emotions"], library("Earth", "Wind", "Fire", "The Emotions").inLibrary);
    expect(splitArtistCredit("Earth, Wind & Fire & The Emotions", evidence)).toEqual(["Earth, Wind & Fire", "The Emotions"]);
  });

  // The names that must stay whole (#590, and this module's header): each
  // against a library holding the near misses a real one might.
  describe("leaves every act that is one act whole", () => {
    it("Earth, Wind & Fire, with Earth and Fire in the library", () => {
      expect(splitArtistCredit("Earth, Wind & Fire", library("Earth", "Fire", "The Emotions"))).toEqual(["Earth, Wind & Fire"]);
    });

    // A MusicBrainz credit naming the act outranks a library that happens to
    // know every word of it.
    it("Earth, Wind & Fire, even with Earth, Wind and Fire all in the library, when MusicBrainz names it", () => {
      const evidence = withLibrary(["Earth, Wind & Fire"], library("Earth", "Wind", "Fire").inLibrary);
      expect(splitArtistCredit("Earth, Wind & Fire", evidence)).toEqual(["Earth, Wind & Fire"]);
    });

    it("Crosby, Stills & Nash, with its members, Stills, and Crosby, Stills, Nash & Young in the library", () => {
      const known = library("David Crosby", "Stephen Stills", "Graham Nash", "Neil Young", "Stills", "Crosby, Stills, Nash & Young");
      expect(splitArtistCredit("Crosby, Stills & Nash", known)).toEqual(["Crosby, Stills & Nash"]);
    });

    it("Tyler, The Creator, with a Tyler in the library", () => {
      expect(splitArtistCredit("Tyler, The Creator", library("Tyler", "Tyler Childers", "Creator Destructor"))).toEqual([
        "Tyler, The Creator",
      ]);
    });

    it("Simon & Garfunkel, with Paul Simon, Art Garfunkel and a Simon in the library", () => {
      expect(splitArtistCredit("Simon & Garfunkel", library("Paul Simon", "Art Garfunkel", "Simon"))).toEqual(["Simon & Garfunkel"]);
    });

    it("Florence + the Machine: a plus is no joiner", () => {
      expect(splitArtistCredit("Florence + the Machine", library("Florence", "the Machine"))).toEqual(["Florence + the Machine"]);
    });

    it("Peter Bjorn and John: and is no joiner", () => {
      expect(splitArtistCredit("Peter Bjorn and John", library("Peter Bjorn", "Peter", "Bjorn", "John"))).toEqual([
        "Peter Bjorn and John",
      ]);
    });

    it("George Martin and His Orchestra: and is no joiner", () => {
      expect(splitArtistCredit("George Martin and His Orchestra", library("George Martin", "His Orchestra"))).toEqual([
        "George Martin and His Orchestra",
      ]);
    });

    // DEPENDENT_NAME: a possessive never stands alone.
    it("Joe Loss & His Orchestra, with both halves in the library", () => {
      expect(splitArtistCredit("Joe Loss & His Orchestra", library("Joe Loss", "His Orchestra"))).toEqual(["Joe Loss & His Orchestra"]);
      expect(splitArtistCredit("Joe Loss & Her Band", library("Joe Loss", "Her Band"))).toEqual(["Joe Loss & Her Band"]);
    });

    it("AC/DC and Sunn O))), which have no joiner at all", () => {
      expect(splitArtistCredit("AC/DC", library("AC", "DC"))).toEqual(["AC/DC"]);
      expect(splitArtistCredit("Sunn O)))", library("Sunn", "O"))).toEqual(["Sunn O)))"]);
    });
  });
});

// Issue #591: a guest named in the title.
describe("titleFeaturedArtists", () => {
  it("reads every bracketed feature clause the issue names", () => {
    expect(titleFeaturedArtists("Baby I'm Bleeding (feat. Danny Brown)")).toEqual(["Danny Brown"]);
    expect(titleFeaturedArtists("Baby I'm Bleeding (feat Danny Brown)")).toEqual(["Danny Brown"]);
    expect(titleFeaturedArtists("Baby I'm Bleeding [ft. Danny Brown]")).toEqual(["Danny Brown"]);
    expect(titleFeaturedArtists("Baby I'm Bleeding (ft Danny Brown)")).toEqual(["Danny Brown"]);
    expect(titleFeaturedArtists("Baby I'm Bleeding (featuring Danny Brown)")).toEqual(["Danny Brown"]);
    expect(titleFeaturedArtists("Baby I'm Bleeding (FEAT. Danny Brown)")).toEqual(["Danny Brown"]);
  });

  it("reads an unbracketed feat. at the end of the title", () => {
    expect(titleFeaturedArtists("Baby I'm Bleeding feat. Danny Brown")).toEqual(["Danny Brown"]);
    expect(titleFeaturedArtists("Baby I'm Bleeding FEAT. Danny Brown")).toEqual(["Danny Brown"]);
    // A bracket after it is the title's again, not the guest's.
    expect(titleFeaturedArtists("Baby I'm Bleeding feat. Danny Brown [Remastered 2021]")).toEqual(["Danny Brown"]);
  });

  it("counts with only inside brackets", () => {
    expect(titleFeaturedArtists("Stay (with Justin Bieber)")).toEqual(["Justin Bieber"]);
    expect(titleFeaturedArtists("Stay [With Justin Bieber]")).toEqual(["Justin Bieber"]);
    expect(titleFeaturedArtists("Dances with Wolves")).toEqual([]);
    expect(titleFeaturedArtists("Walking with a Ghost")).toEqual([]);
  });

  it("finds no guest in a title that only looks like a clause", () => {
    for (const title of [
      "Live at the Feat",
      "A Remarkable Feat of Engineering",
      "Feat. of Clay",
      "Live in Ft. Worth",
      "Heart of the Feat (Live)",
      "Without You (Remastered)",
      "Featherweight",
      "The Feature",
      "Song (Danny Brown Remix)",
      "Sunn O))) (Live)",
    ]) {
      expect({ title, guests: titleFeaturedArtists(title) }).toEqual({ title, guests: [] });
    }
    expect(titleFeaturedArtists(null)).toEqual([]);
    expect(titleFeaturedArtists("")).toEqual([]);
  });

  it("reads every clause in the title, in order, once each", () => {
    expect(titleFeaturedArtists("Song (feat. Danny Brown) [with Kenny Beats]")).toEqual(["Danny Brown", "Kenny Beats"]);
    expect(titleFeaturedArtists("Song (feat. Danny Brown) [Remix] feat. danny brown")).toEqual(["Danny Brown"]);
  });

  // The rules an artist line splits by: separators always, "," and "&" on
  // evidence, "and" never.
  it("splits several guests in one clause by the artist line's rules", () => {
    expect(titleFeaturedArtists("Song (feat. Danny Brown; Kenny Beats)")).toEqual(["Danny Brown", "Kenny Beats"]);
    expect(titleFeaturedArtists("Song (feat. Danny Brown & Kenny Beats)")).toEqual(["Danny Brown & Kenny Beats"]);
    expect(titleFeaturedArtists("Song (feat. Danny Brown & Kenny Beats)", ["Danny Brown", "Kenny Beats"])).toEqual([
      "Danny Brown",
      "Kenny Beats",
    ]);
    expect(titleFeaturedArtists("Song (feat. Robyn, Lykke Li & Danny Brown)", ["Robyn", "Lykke Li", "Danny Brown"])).toEqual([
      "Robyn",
      "Lykke Li",
      "Danny Brown",
    ]);
    expect(titleFeaturedArtists("Song (feat. Robyn, Peter Bjorn and John)", ["Robyn", "Peter Bjorn and John"])).toEqual([
      "Robyn",
      "Peter Bjorn and John",
    ]);
    expect(titleFeaturedArtists("Song feat. Earth, Wind & Fire")).toEqual(["Earth, Wind & Fire"]);
    expect(titleFeaturedArtists("Song (with Simon & Garfunkel)", ["Paul Simon", "Art Garfunkel"])).toEqual(["Simon & Garfunkel"]);
  });
});

// Issue #607: what MusicBrainz's artist search said, as
// match/musicBrainzArtists.ts answers it: true, false, or undefined when
// not asked. Case aside, as the fold is.
function musicBrainz(answers: Record<string, boolean>, library: string[] = [], names: string[] = []): ArtistEvidence {
  const said = new Map(Object.entries(answers).map(([name, found]) => [name.toLowerCase(), found]));
  const known = new Set(library.map((name) => name.toLowerCase()));
  return withLibrary(
    names,
    (name) => known.has(name.toLowerCase()),
    (name) => said.get(name.toLowerCase()),
  );
}

// Every run of two or more adjacent names on a line, the whole line left
// out, the way the search is asked about them.
function runsOf(line: string): string[] {
  const names = line.split(/\s*(?:,\s*&|,|&)\s*/);
  const joiners = line.match(/\s*(?:,\s*&|,|&)\s*/g) ?? [];
  const runs: string[] = [];
  for (let first = 0; first < names.length; first++) {
    for (let last = first + 1; last < names.length; last++) {
      if (first === 0 && last === names.length - 1) continue;
      runs.push(names.slice(first, last + 1).reduce((text, name, i) => (i === 0 ? name : text + joiners[first + i - 1] + name), ""));
    }
  }
  return runs;
}

// MusicBrainz's answers for a line it doesn't have whole: every name on it
// found, every run of names not, then `found` on top.
function namesOnly(line: string, found: Record<string, boolean> = {}): Record<string, boolean> {
  const names = line.split(/\s*(?:,\s*&|,|&)\s*/);
  return {
    [line]: false,
    ...Object.fromEntries(runsOf(line).map((run) => [run, false])),
    ...Object.fromEntries(names.map((name) => [name, true])),
    ...found,
  };
}

describe("splitArtistCredit with MusicBrainz's answers (#607)", () => {
  it("splits a duet whose whole line is no artist and whose names both are", () => {
    const answers = musicBrainz({ "Willie Nelson & Merle Haggard": false, "Willie Nelson": true, "Merle Haggard": true });
    expect(splitArtistCredit("Willie Nelson & Merle Haggard", answers)).toEqual(["Willie Nelson", "Merle Haggard"]);
  });

  it("splits a line of commas and ampersands the same way", () => {
    const line = "Willie Nelson, Johnny Cash, Waylon Jennings & Kris Kristofferson";
    expect(splitArtistCredit(line, musicBrainz(namesOnly(line)))).toEqual([
      "Willie Nelson",
      "Johnny Cash",
      "Waylon Jennings",
      "Kris Kristofferson",
    ]);
  });

  it("takes a name the library knows without asking about it", () => {
    const answers = musicBrainz({ "Willie Nelson & Merle Haggard": false, "Merle Haggard": true }, ["Willie Nelson"]);
    expect(splitArtistCredit("Willie Nelson & Merle Haggard", answers)).toEqual(["Willie Nelson", "Merle Haggard"]);
  });

  it("keeps a line whole that MusicBrainz has as one artist", () => {
    expect(splitArtistCredit("Belle & Sebastian", musicBrainz({ "Belle & Sebastian": true }))).toEqual(["Belle & Sebastian"]);
  });

  // MusicBrainz having the whole line outranks the library.
  it("undoes a split the library made when the whole line is an artist", () => {
    expect(splitArtistCredit("Belle & Sebastian", musicBrainz({}, ["Belle", "Sebastian"]))).toEqual(["Belle", "Sebastian"]);
    expect(splitArtistCredit("Belle & Sebastian", musicBrainz({ "Belle & Sebastian": true }, ["Belle", "Sebastian"]))).toEqual([
      "Belle & Sebastian",
    ]);
  });

  it("lets the library's split stand where MusicBrainz doesn't have the whole line", () => {
    expect(splitArtistCredit("Belle & Sebastian", musicBrainz({ "Belle & Sebastian": false }, ["Belle", "Sebastian"]))).toEqual([
      "Belle",
      "Sebastian",
    ]);
  });

  it("leaves a line whole while any name is unknown, or not yet asked about", () => {
    const line = "Willie Nelson & Merle Haggard";
    expect(splitArtistCredit(line, musicBrainz({ [line]: false, "Willie Nelson": true, "Merle Haggard": false }))).toEqual([line]);
    expect(splitArtistCredit(line, musicBrainz({ [line]: false, "Willie Nelson": true }))).toEqual([line]);
    expect(splitArtistCredit(line, musicBrainz({ "Willie Nelson": true, "Merle Haggard": true }))).toEqual([line]);
  });

  // The file and MusicBrainz's credit for the recording itself decide first.
  it("lets the ARTISTS tag or the recording's own credit decide before the search", () => {
    const tagged = musicBrainz({ "Belle & Sebastian": true }, [], ["Belle", "Sebastian"]);
    expect(splitArtistCredit("Belle & Sebastian", tagged)).toEqual(["Belle", "Sebastian"]);
    const credited = musicBrainz({ "Earth, Wind & Fire": false, Earth: true, Wind: true, Fire: true }, [], ["Earth, Wind & Fire"]);
    expect(splitArtistCredit("Earth, Wind & Fire", credited)).toEqual(["Earth, Wind & Fire"]);
  });

  it("keeps #273's and #590's rules: no possessive alone, and no split on and", () => {
    const loss = musicBrainz({ "Joe Loss & His Orchestra": false, "Joe Loss": true, "His Orchestra": true });
    expect(splitArtistCredit("Joe Loss & His Orchestra", loss)).toEqual(["Joe Loss & His Orchestra"]);
    const peter = musicBrainz({ "Peter Bjorn and John": false, Peter: true, Bjorn: true, John: true });
    expect(splitArtistCredit("Peter Bjorn and John", peter)).toEqual(["Peter Bjorn and John"]);
  });

  it("splits a title's feature clause by the same rules", () => {
    const line = "Kendrick Lamar & Ab-Soul & Earl Sweatshirt";
    expect(titleFeaturedArtists(`Really Doe (feat. ${line})`, musicBrainz(namesOnly(line)))).toEqual([
      "Kendrick Lamar",
      "Ab-Soul",
      "Earl Sweatshirt",
    ]);
  });

  // The hole the review found: a band with a joiner in its own name, joined
  // to a guest, isn't torn into its words because each word is some
  // artist's name. MusicBrainz's real answers: every name below is an
  // artist there, the band is, and the whole line isn't.
  describe("keeps a band with a joiner in its name whole beside a guest", () => {
    const cases: [string, string, string][] = [
      ["Earth, Wind & Fire & The Emotions", "Earth, Wind & Fire", "The Emotions"],
      ["Tom Petty & The Heartbreakers, Stevie Nicks", "Tom Petty & The Heartbreakers", "Stevie Nicks"],
      ["Simon & Garfunkel, James Taylor", "Simon & Garfunkel", "James Taylor"],
      ["Crosby, Stills & Nash & Neil Young", "Crosby, Stills & Nash", "Neil Young"],
    ];
    for (const [line, band, guest] of cases) {
      it(line, () => {
        expect(splitArtistCredit(line, musicBrainz(namesOnly(line, { [band]: true })))).toEqual([band, guest]);
      });
    }

    it("and leaves it whole while the band's run hasn't been asked about", () => {
      const line = "Earth, Wind & Fire & The Emotions";
      const { "Earth, Wind & Fire": _band, ...unasked } = namesOnly(line);
      expect(splitArtistCredit(line, musicBrainz(unasked))).toEqual([line]);
    });
  });

  // "Stills & Nash" is a run of this line and an artist too ("Crosby &
  // Nash" is one as well, but Stills sits between them here, so it's no
  // run). The longer run decides.
  it("prefers the longer run when a shorter one inside it is an artist too", () => {
    const line = "Crosby, Stills & Nash & Neil Young";
    const answers = namesOnly(line, { "Crosby, Stills & Nash": true, "Stills & Nash": true, "Crosby & Nash": true });
    expect(splitArtistCredit(line, musicBrainz(answers))).toEqual(["Crosby, Stills & Nash", "Neil Young"]);
  });
});

describe("musicBrainzQuestions (#607)", () => {
  const duet = "Willie Nelson & Merle Haggard";

  it("asks about the whole line first", () => {
    expect(musicBrainzQuestions(duet, musicBrainz({}))).toEqual([duet]);
  });

  it("then about each name the library doesn't know and nobody has asked about", () => {
    expect(musicBrainzQuestions(duet, musicBrainz({ [duet]: false }))).toEqual(["Willie Nelson", "Merle Haggard"]);
    expect(musicBrainzQuestions(duet, musicBrainz({ [duet]: false, "Willie Nelson": true }))).toEqual(["Merle Haggard"]);
    expect(musicBrainzQuestions(duet, musicBrainz({ [duet]: false }, ["Willie Nelson"]))).toEqual(["Merle Haggard"]);
    expect(musicBrainzQuestions(duet, musicBrainz({ [duet]: false, "Willie Nelson": true, "Merle Haggard": true }))).toEqual([]);
  });

  it("asks nothing more once the whole line is an artist, or a name can't be covered", () => {
    expect(musicBrainzQuestions("Belle & Sebastian", musicBrainz({ "Belle & Sebastian": true }))).toEqual([]);
    const line = "Willie Nelson, Johnny Cash & Nobody Atall";
    // Nobody Atall isn't an artist, but "Johnny Cash & Nobody Atall" might be.
    expect(musicBrainzQuestions(line, musicBrainz({ [line]: false, "Nobody Atall": false }))).toEqual([
      "Willie Nelson, Johnny Cash",
      "Johnny Cash & Nobody Atall",
    ]);
    const answered = { [line]: false, "Nobody Atall": false, "Johnny Cash & Nobody Atall": false };
    expect(musicBrainzQuestions(line, musicBrainz(answered))).toEqual([]);
  });

  it("asks about runs from the longest down, and nothing inside a run it found", () => {
    const line = "Earth, Wind & Fire & The Emotions";
    expect(musicBrainzQuestions(line, musicBrainz({ [line]: false }))).toEqual(["Earth, Wind & Fire", "Wind & Fire & The Emotions"]);
    const band = { [line]: false, "Earth, Wind & Fire": true, "Wind & Fire & The Emotions": false };
    expect(musicBrainzQuestions(line, musicBrainz(band))).toEqual(["Fire & The Emotions"]);
    expect(musicBrainzQuestions(line, musicBrainz({ ...band, "Fire & The Emotions": false }))).toEqual(["The Emotions"]);
  });

  // Answers are shared between lines, so the names alone don't close it.
  it("asks about a run though every name on it was found for other lines", () => {
    const line = "Earth, Wind & Fire & The Emotions";
    const names = { [line]: false, Earth: true, Wind: true, Fire: true, "The Emotions": true };
    expect(musicBrainzQuestions(line, musicBrainz(names))).toEqual(["Earth, Wind & Fire", "Wind & Fire & The Emotions"]);
  });

  it("takes a run the library knows without asking about it", () => {
    const line = "Earth, Wind & Fire & The Emotions";
    expect(musicBrainzQuestions(line, musicBrainz({ [line]: false }, ["Earth, Wind & Fire"]))).toEqual(["Wind & Fire & The Emotions"]);
  });

  // The questions a whole lookup asks, a round at a time, against answers
  // MusicBrainz would give.
  function asked(line: string, answers: Record<string, boolean>, library: string[] = []): string[][] {
    const said: Record<string, boolean> = {};
    const rounds: string[][] = [];
    for (;;) {
      const questions = musicBrainzQuestions(line, musicBrainz(said, library));
      if (questions.length === 0) return rounds;
      rounds.push(questions);
      for (const question of questions) said[question] = answers[question] ?? false;
    }
  }

  it("asks a two-name line what it always has: the line, then each unknown name", () => {
    expect(asked(duet, namesOnly(duet))).toEqual([[duet], ["Willie Nelson", "Merle Haggard"]]);
    expect(asked(duet, namesOnly(duet), ["Willie Nelson"])).toEqual([[duet], ["Merle Haggard"]]);
  });

  it("asks a four-name line about its runs only as far as they can still change it", () => {
    const line = "Earth, Wind & Fire & The Emotions";
    expect(asked(line, namesOnly(line, { "Earth, Wind & Fire": true }))).toEqual([
      [line],
      ["Earth, Wind & Fire", "Wind & Fire & The Emotions"],
      ["Fire & The Emotions"],
      ["The Emotions"],
    ]);
    const four = "Willie Nelson, Johnny Cash, Waylon Jennings & Kris Kristofferson";
    expect(asked(four, namesOnly(four)).flat()).toHaveLength(1 + 2 + 3 + 4);
  });

  it("asks only about the whole line when the library has split it", () => {
    expect(musicBrainzQuestions("Belle & Sebastian", musicBrainz({}, ["Belle", "Sebastian"]))).toEqual(["Belle & Sebastian"]);
    expect(musicBrainzQuestions("Belle & Sebastian", musicBrainz({ "Belle & Sebastian": false }, ["Belle", "Sebastian"]))).toEqual([]);
  });

  it("asks nothing when the file or the recording's credit decides", () => {
    expect(musicBrainzQuestions(duet, musicBrainz({}, [], ["Willie Nelson", "Merle Haggard"]))).toEqual([]);
    expect(musicBrainzQuestions("Earth, Wind & Fire", musicBrainz({}, [], ["Earth, Wind & Fire"]))).toEqual([]);
  });

  it("asks nothing about a line that can't split whatever the answers", () => {
    expect(musicBrainzQuestions("Joe Loss & His Orchestra", musicBrainz({}))).toEqual([]);
    expect(musicBrainzQuestions("Peter Bjorn and John", musicBrainz({}))).toEqual([]);
    // More than six names: this rule doesn't try it, and the library's own
    // limit of twelve stays.
    const seven = Array.from({ length: 7 }, (_, i) => `Singer ${i + 1}`).join(", ");
    expect(musicBrainzQuestions(seven, musicBrainz({}))).toEqual([]);
    expect(splitArtistCredit(seven, musicBrainz(namesOnly(seven)))).toEqual([seven]);
    const six = Array.from({ length: 6 }, (_, i) => `Singer ${i + 1}`).join(", ");
    expect(musicBrainzQuestions(six, musicBrainz({}))).toEqual([six]);
    expect(asked(six, namesOnly(six)).flat()).toHaveLength(1 + 20);
  });

  // normalizeArtistName keeps a-z and 0-9 only, so these can't be compared.
  it("asks nothing about a line in a script the fold can't keep", () => {
    expect(musicBrainzQuestions("\u30c0\u30ea\u30eb & \u30aa\u30fc\u30c4", musicBrainz({}))).toEqual([]);
    expect(musicBrainzQuestions("Sigur R\u00f3s & Bj\u00f6rk", musicBrainz({}))).toEqual(["Sigur R\u00f3s & Bj\u00f6rk"]);
  });

  it("asks nothing without MusicBrainz's answers on the evidence", () => {
    expect(musicBrainzQuestions(duet, withLibrary([], () => false))).toEqual([]);
  });
});

describe("joinedParts and titleFeatureClauses (#607)", () => {
  it("give the parts a lookup is about", () => {
    expect(joinedParts("Cage The Elephant, Alison Mosshart feat. Beck")).toEqual(["Cage The Elephant, Alison Mosshart"]);
    expect(joinedParts("JPEGMAFIA; Danny Brown")).toEqual([]);
    expect(joinedParts(null)).toEqual([]);
    expect(titleFeatureClauses("Really Doe (feat. Kendrick Lamar & Ab-Soul & Earl Sweatshirt)")).toEqual([
      "Kendrick Lamar & Ab-Soul & Earl Sweatshirt",
    ]);
  });
});

describe("extraCreditedArtists", () => {
  it("drops ARTISTS entries that decompose an ensemble the credit keeps whole", () => {
    expect(
      extraCreditedArtists("George Martin and His Orchestra", ["George Martin", "His Orchestra"]),
    ).toEqual([]);
  });

  it("drops ARTISTS entries the credit already splits into", () => {
    expect(extraCreditedArtists("JPEGMAFIA; Danny Brown", ["JPEGMAFIA", "Danny Brown"])).toEqual([]);
    expect(extraCreditedArtists("The Beatles with Billy Preston", ["The Beatles", "Billy Preston"])).toEqual(
      [],
    );
  });

  it("keeps a genuine featured credit the ARTIST tag never mentions", () => {
    expect(extraCreditedArtists("JPEGMAFIA", ["JPEGMAFIA", "Danny Brown"])).toEqual(["Danny Brown"]);
  });

  // "air" sits inside "Fairport" — a raw substring test would swallow a real
  // featured artist.
  it("matches whole names, not substrings", () => {
    expect(extraCreditedArtists("Fairport Convention", ["Fairport Convention", "Air"])).toEqual(["Air"]);
  });

  it("handles missing or empty ARTISTS", () => {
    expect(extraCreditedArtists("The Beatles", null)).toEqual([]);
    expect(extraCreditedArtists("The Beatles", [])).toEqual([]);
    expect(extraCreditedArtists(null, ["Someone"])).toEqual(["Someone"]);
  });
});

// Issue #595: the owner's decision about a joined line outranks every rule.
describe("splitArtistCredit with a decision by hand (#595)", () => {
  const decided = (decisions: Record<string, string[]>) => (line: string) => decisions[line.toLowerCase()];

  it("splits a line into the names the owner chose, whatever else knows", () => {
    const evidence = withLibrary([], () => false, () => true, decided({ "willie nelson & somebody unheard of": ["Willie Nelson", "Somebody"] }));
    expect(splitArtistCredit("Willie Nelson & Somebody Unheard Of feat. Guest", evidence)).toEqual(["Willie Nelson", "Somebody", "Guest"]);
  });

  it("keeps a line whole that the file's ARTISTS, the library and MusicBrainz's search would split", () => {
    const evidence = withLibrary(
      ["Smith", "Jones"],
      () => true,
      (name) => name !== "Smith & Jones",
      decided({ "smith & jones": ["Smith & Jones"] }),
    );
    expect(splitArtistCredit("Smith & Jones", evidence)).toEqual(["Smith & Jones"]);
    expect(titleFeaturedArtists("Sketch (feat. Smith & Jones)", evidence)).toEqual(["Smith & Jones"]);
  });

  it("only reads it for a line with a joiner, and asks MusicBrainz nothing about a line decided", () => {
    const evidence = withLibrary(["Peter Bjorn", "John"], () => false, () => undefined, decided({ "peter bjorn and john": ["Peter Bjorn", "John"] }));
    expect(splitArtistCredit("Peter Bjorn and John", evidence)).toEqual(["Peter Bjorn and John"]);
    const asked = withLibrary([], () => false, () => undefined, decided({ "smith & jones": ["Smith & Jones"] }));
    expect(musicBrainzQuestions("Smith & Jones", asked)).toEqual([]);
    expect(musicBrainzQuestions("Smith & Wesson", asked)).toEqual(["Smith & Wesson"]);
  });

  it("proposes the names at each joiner", () => {
    expect(namesAtJoiners("Earth, Wind  & Fire & The Emotions")).toEqual(["Earth", "Wind", "Fire", "The Emotions"]);
    expect(namesAtJoiners("Peter Bjorn and John")).toEqual([]);
  });
});

// Issue #619: a guest the title names by more than their name, "feat. X of
// Y" or "feat. More X", is X when something knows X and nothing knows the
// whole phrase. The two phrases are the issue's, from real tags.
describe("titleFeaturedArtists with a guest named as X of Y or More X (#619)", () => {
  const me = "ME! (feat. Brendon Urie of Panic! At The Disco)";
  const urie = "Brendon Urie of Panic! At The Disco";
  const snow = "Snow On The Beach (feat. More Lana Del Rey)";

  it("credits the artist the recording's MusicBrainz credit names behind the phrase", () => {
    // MusicBrainz's real credits: each entry's credited name, then its artist.
    const meCredit = ["Headliner", "Headliner", "Brendon Urie of Panic! at the Disco", "Brendon Urie"];
    expect(titleFeaturedArtists(me, meCredit)).toEqual(["Brendon Urie"]);
    expect(titleFeaturedArtists(snow, ["Headliner", "Headliner", "Lana Del Rey", "Lana Del Rey"])).toEqual(["Lana Del Rey"]);
    // Or the file's ARTISTS tag, the way Picard writes it.
    expect(titleFeaturedArtists(me, ["Headliner", "Brendon Urie"])).toEqual(["Brendon Urie"]);
  });

  it("credits a name the library knows when nothing knows the whole phrase", () => {
    expect(titleFeaturedArtists(me, library("Brendon Urie"))).toEqual(["Brendon Urie"]);
    expect(titleFeaturedArtists(snow, library("Lana Del Rey"))).toEqual(["Lana Del Rey"]);
    expect(titleFeaturedArtists("Song (feat. brendon urie OF Panic! At The Disco)", library("Brendon Urie"))).toEqual(["brendon urie"]);
  });

  it("credits a name MusicBrainz's search found once it has said the whole phrase is no artist", () => {
    expect(titleFeaturedArtists(me, musicBrainz({ [urie]: false, "Brendon Urie": true }))).toEqual(["Brendon Urie"]);
    expect(titleFeaturedArtists(snow, musicBrainz({ "More Lana Del Rey": false, "Lana Del Rey": true }))).toEqual(["Lana Del Rey"]);
    // Not on part of its answers.
    expect(titleFeaturedArtists(me, musicBrainz({ "Brendon Urie": true }))).toEqual([urie]);
    expect(titleFeaturedArtists(me, musicBrainz({ [urie]: false }))).toEqual([urie]);
    expect(titleFeaturedArtists(me, musicBrainz({ [urie]: false, "Brendon Urie": false }))).toEqual([urie]);
  });

  it("keeps the phrase whole when nothing knows the name inside it", () => {
    expect(titleFeaturedArtists(me)).toEqual([urie]);
    expect(titleFeaturedArtists(snow)).toEqual(["More Lana Del Rey"]);
    expect(titleFeaturedArtists(me, library("Panic! At The Disco"))).toEqual([urie]);
    expect(titleFeaturedArtists(snow, library("Lana"))).toEqual(["More Lana Del Rey"]);
  });

  describe("keeps a band whose own name has of in it, or starts with More, whole", () => {
    it("when nothing knows a name inside it", () => {
      for (const band of ["Queens of the Stone Age", "Sons of Kemet", "Children of Bodom", "Fields of the Nephilim", "More Fire Crew"]) {
        expect(titleFeaturedArtists(`Song (feat. ${band})`, musicBrainz({ [band]: true }))).toEqual([band]);
        expect(titleFeaturedArtists(`Song (feat. ${band})`, library(band))).toEqual([band]);
        expect(titleFeaturedArtists(`Song (feat. ${band})`)).toEqual([band]);
      }
    });

    it("when a name inside it is an artist too, but something knows the whole band", () => {
      const band = "Daughter of Swords";
      const title = `Song (feat. ${band})`;
      expect(titleFeaturedArtists(title, library("Daughter", band))).toEqual([band]);
      expect(titleFeaturedArtists(title, musicBrainz({ [band]: true }, ["Daughter"]))).toEqual([band]);
      expect(titleFeaturedArtists(title, musicBrainz({ [band]: true, Daughter: true }))).toEqual([band]);
      expect(titleFeaturedArtists(title, withLibrary([band], () => true))).toEqual([band]);
      expect(titleFeaturedArtists("Song (feat. More Fire Crew)", musicBrainz({ "More Fire Crew": true }, ["Fire Crew"]))).toEqual([
        "More Fire Crew",
      ]);
    });

    it("when its name starts with Of, which has no name before it", () => {
      expect(titleFeaturedArtists("Song (feat. Of Montreal)", library("Montreal", "Of"))).toEqual(["Of Montreal"]);
    });
  });

  it("prefers the longest name inside the phrase that something knows", () => {
    const title = "Song (feat. Alex Fielding of Queens of the Stone Age)";
    expect(titleFeaturedArtists(title, library("Alex Fielding"))).toEqual(["Alex Fielding"]);
    expect(titleFeaturedArtists("Song (feat. More Alex Fielding of The Example Band)", library("Alex Fielding"))).toEqual(["Alex Fielding"]);
    expect(titleFeaturedArtists("Song (feat. Sons of Kemet of London)", library("Sons", "Sons of Kemet"))).toEqual(["Sons of Kemet"]);
  });

  it("reads each guest of a clause, after the clause splits", () => {
    expect(titleFeaturedArtists(`Song (feat. ${urie}; More Lana Del Rey)`, library("Brendon Urie", "Lana Del Rey"))).toEqual([
      "Brendon Urie",
      "Lana Del Rey",
    ]);
    expect(titleFeaturedArtists(`Song (feat. Brendon Urie; ${urie})`, library("Brendon Urie"))).toEqual(["Brendon Urie"]);
  });

  it("leaves the artist line alone", () => {
    expect(splitArtistCredit(urie, library("Brendon Urie"))).toEqual([urie]);
    expect(splitArtistCredit("Headliner feat. More Lana Del Rey", library("Lana Del Rey"))).toEqual([
      "Headliner",
      "More Lana Del Rey",
    ]);
    // And a title's "of" outside a feature clause is no guest at all.
    expect(titleFeaturedArtists("Queen of Hearts", library("Queen"))).toEqual([]);
    expect(titleFeaturedArtists("One More Time", library("Time"))).toEqual([]);
  });
});

describe("titleGuestsNamedOnTheirOwn (#619)", () => {
  it("leaves out a phrase the recording's own evidence hasn't decided", () => {
    expect(titleGuestsNamedOnTheirOwn("ME! (feat. Brendon Urie of Panic! At The Disco)", [])).toEqual([]);
    expect(titleGuestsNamedOnTheirOwn("Song (feat. Danny Brown; More Lana Del Rey)", [])).toEqual(["Danny Brown"]);
  });

  it("counts the name the evidence decides, the name inside or the whole band", () => {
    expect(titleGuestsNamedOnTheirOwn("ME! (feat. Brendon Urie of Panic! At The Disco)", ["Brendon Urie"])).toEqual(["Brendon Urie"]);
    expect(titleGuestsNamedOnTheirOwn("Song (feat. Daughter of Swords)", ["Daughter of Swords"])).toEqual(["Daughter of Swords"]);
  });
});

describe("titleHasGuestPhrase (#619)", () => {
  it("is true only for a guest named as X of Y or More X", () => {
    expect(titleHasGuestPhrase("ME! (feat. Brendon Urie of Panic! At The Disco)")).toBe(true);
    expect(titleHasGuestPhrase("Snow On The Beach (feat. More Lana Del Rey)")).toBe(true);
    expect(titleHasGuestPhrase("Song feat. Queens of the Stone Age")).toBe(true);
    expect(titleHasGuestPhrase("Song (feat. Danny Brown)")).toBe(false);
    expect(titleHasGuestPhrase("Song (feat. Of Montreal)")).toBe(false);
    expect(titleHasGuestPhrase("Queen of Hearts")).toBe(false);
    expect(titleHasGuestPhrase("One More Time")).toBe(false);
    expect(titleHasGuestPhrase(null)).toBe(false);
  });
});

describe("guestInsideQuestions (#619)", () => {
  const me = "ME! (feat. Brendon Urie of Panic! At The Disco)";
  const urie = "Brendon Urie of Panic! At The Disco";

  it("asks about the whole phrase first", () => {
    expect(guestInsideQuestions(me, musicBrainz({}))).toEqual([urie]);
    expect(guestInsideQuestions("Snow On The Beach (feat. More Lana Del Rey)", musicBrainz({}))).toEqual(["More Lana Del Rey"]);
  });

  it("then about the names inside it, only once the phrase is no artist", () => {
    expect(guestInsideQuestions(me, musicBrainz({ [urie]: false }))).toEqual(["Brendon Urie"]);
    expect(guestInsideQuestions(me, musicBrainz({ [urie]: true }))).toEqual([]);
    expect(guestInsideQuestions(me, musicBrainz({ [urie]: false, "Brendon Urie": true }))).toEqual([]);
    expect(guestInsideQuestions(me, musicBrainz({ [urie]: false, "Brendon Urie": false }))).toEqual([]);
    expect(guestInsideQuestions("Song (feat. A of B of C)", musicBrainz({ "A of B of C": false, A: true }))).toEqual(["A of B"]);
  });

  it("asks only about the phrase when the library knows a name inside it", () => {
    expect(guestInsideQuestions(me, musicBrainz({}, ["Brendon Urie"]))).toEqual([urie]);
    expect(guestInsideQuestions(me, musicBrainz({ [urie]: false }, ["Brendon Urie"]))).toEqual([]);
  });

  it("asks nothing when the recording's evidence or the library decides, or without MusicBrainz's answers", () => {
    expect(guestInsideQuestions(me, musicBrainz({}, [], ["Brendon Urie"]))).toEqual([]);
    expect(guestInsideQuestions(me, musicBrainz({}, [], [urie]))).toEqual([]);
    expect(guestInsideQuestions(me, musicBrainz({}, [urie]))).toEqual([]);
    expect(guestInsideQuestions(me, library("Brendon Urie"))).toEqual([]);
    expect(guestInsideQuestions("Song (feat. Danny Brown)", musicBrainz({}))).toEqual([]);
    expect(guestInsideQuestions("Queen of Hearts", musicBrainz({}))).toEqual([]);
  });
});
