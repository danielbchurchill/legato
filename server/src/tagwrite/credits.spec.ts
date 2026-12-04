import { describe, expect, it } from "bun:test";
import { splitArtistCredit, splitJoinedNames, withLibrary, type ArtistEvidence } from "../scan/artist-credit.js";
import { renameCredits, renameInLine, type CreditFields } from "./credits.js";

const rename = (line: string, from: string, to: string, evidence: ArtistEvidence = []) =>
  renameInLine(line, from, to, splitArtistCredit, evidence);

// Issue #614: evidence beyond a list of names, as match/evidence.ts gives
// it: the names the library knows from other lines (#590), what
// MusicBrainz's artist search found or didn't (#607), and the lines the
// owner decided by hand (#595), each by its names or as one artist.
type Asked = { library?: string[]; found?: string[]; missing?: string[]; decisions?: Record<string, string[] | "whole"> };
const has = (names: string[] | undefined, name: string) => (names ?? []).some((n) => n.toLowerCase() === name.toLowerCase());
const asked = ({ library, found, missing, decisions }: Asked): ArtistEvidence =>
  withLibrary(
    [],
    library && ((name) => has(library, name)),
    (found || missing) && ((name) => (has(found, name) ? true : has(missing, name) ? false : undefined)),
    decisions &&
      ((line) => {
        const decision = Object.entries(decisions).find(([l]) => l.toLowerCase() === line.toLowerCase())?.[1];
        return decision === undefined ? undefined : decision === "whole" ? [line] : decision;
      }),
  );

describe("renameInLine", () => {
  it("renames only that artist's part of a multi-artist line", () => {
    expect(rename("JPEGMAFIA; Danny Brown", "Danny Brown", "Danny B.")).toBe("JPEGMAFIA; Danny B.");
    expect(rename("JPEGMAFIA; Danny Brown", "JPEGMAFIA", "Peggy")).toBe("Peggy; Danny Brown");
    expect(rename("Gorillaz feat. De La Soul", "De La Soul", "De La")).toBe("Gorillaz feat. De La");
    expect(rename("Gorillaz feat. De La Soul", "Gorillaz", "The Gorillaz")).toBe("The Gorillaz feat. De La Soul");
    expect(rename("Run The Jewels (feat. Zack de la Rocha)", "Zack de la Rocha", "Zack")).toBe("Run The Jewels (feat. Zack)");
    expect(rename("Mount Eerie / Julie Doiron", "Julie Doiron", "J. Doiron")).toBe("Mount Eerie / J. Doiron");
  });

  it("renames a line that is only that artist", () => {
    expect(rename("The Beatles", "The Beatles", "Beatles")).toBe("Beatles");
  });

  it("matches the name the way the scanner does, case and spacing aside", () => {
    expect(rename("JPEGMAFIA;  danny brown", "Danny Brown", "Danny B.")).toBe("JPEGMAFIA;  Danny B.");
  });

  it("leaves a name alone where it's only part of another one", () => {
    expect(rename("Peter Bjorn and John", "John", "Jon")).toBe("Peter Bjorn and John");
    expect(rename("Peter Bjorn and John; John", "John", "Jon")).toBe("Peter Bjorn and John; Jon");
    expect(rename("Simon & Garfunkel", "Simon", "Paul Simon")).toBe("Simon & Garfunkel");
    expect(rename("AC/DC", "AC", "Acca")).toBe("AC/DC");
  });

  it("renames a part the evidence splits a ',' or '&' line into", () => {
    const evidence = ["Cage The Elephant", "Alison Mosshart"];
    expect(rename("Cage The Elephant, Alison Mosshart", "Alison Mosshart", "Alison M.", evidence)).toBe(
      "Cage The Elephant, Alison M.",
    );
    expect(rename("Cage The Elephant, Alison Mosshart", "Alison Mosshart", "Alison M.")).toBe("Cage The Elephant, Alison Mosshart");
  });

  it("renames every mention when a tagger repeated the name", () => {
    expect(rename("Kanye West feat. Kanye West", "Kanye West", "Ye")).toBe("Ye feat. Ye");
  });

  // Issue #614: each of these split the line, so its parts are names to
  // rename, where a list of names alone left the line whole.
  it("renames a part the library split a ',' or '&' line into", () => {
    expect(rename("Ada Lark & Ben Moss", "Ben Moss", "Ben Moss Trio", asked({ library: ["Ada Lark", "Ben Moss"] }))).toBe(
      "Ada Lark & Ben Moss Trio",
    );
    expect(rename("Ada Lark & Ben Moss", "Ada Lark", "A. Lark", asked({ library: ["Ada Lark", "Ben Moss"] }))).toBe("A. Lark & Ben Moss");
    expect(rename("Ada Lark & Ben Moss", "Ben Moss", "Ben Moss Trio", asked({ library: ["Ada Lark"] }))).toBe("Ada Lark & Ben Moss");
  });

  it("renames a part MusicBrainz's artist search split a line into", () => {
    const evidence = asked({ found: ["Willie Nelson", "Merle Haggard"], missing: ["Willie Nelson & Merle Haggard"] });
    expect(rename("Willie Nelson & Merle Haggard", "Merle Haggard", "Merle Haggard Jr", evidence)).toBe("Willie Nelson & Merle Haggard Jr");
  });

  it("renames a part the owner split a line into, and a line they kept whole", () => {
    const evidence = asked({
      decisions: { "Willie Nelson & Somebody Unheard Of": ["Willie Nelson", "Somebody Unheard Of"], "Smith & Jones": "whole" },
      library: ["Smith", "Jones"],
    });
    expect(rename("Willie Nelson & Somebody Unheard Of", "Somebody Unheard Of", "Somebody Else", evidence)).toBe(
      "Willie Nelson & Somebody Else",
    );
    expect(rename("Smith & Jones", "Smith & Jones", "Smith & Jones Band", evidence)).toBe("Smith & Jones Band");
    // Kept whole, the line has no part called Smith.
    expect(rename("Smith & Jones", "Smith", "Smyth", evidence)).toBe("Smith & Jones");
  });

  it("renames a part the owner split out of several joined names", () => {
    const evidence = asked({ decisions: { "Crosby, Stills & Nash & Young": ["Crosby, Stills & Nash", "Young"] } });
    expect(rename("Crosby, Stills & Nash & Young", "Young", "Neil Young", evidence)).toBe("Crosby, Stills & Nash & Neil Young");
    expect(rename("Crosby, Stills & Nash & Young", "Crosby, Stills & Nash", "CSN", evidence)).toBe("CSN & Young");
    expect(rename("Crosby, Stills & Nash & Young", "Nash", "Graham Nash", evidence)).toBe("Crosby, Stills & Nash & Young");
  });

  it("splits producer lines only on evidence, as the scanner does", () => {
    expect(renameInLine("Rick Rubin", "Rick Rubin", "Rubin", splitJoinedNames)).toBe("Rubin");
    expect(renameInLine("Rick Rubin & Jay", "Rick Rubin", "Rubin", splitJoinedNames)).toBe("Rick Rubin & Jay");
    expect(renameInLine("Rick Rubin & Jay", "Rick Rubin", "Rubin", splitJoinedNames, ["Rick Rubin", "Jay"])).toBe("Rubin & Jay");
  });
});

const credits = (overrides: Partial<CreditFields> = {}): CreditFields => ({
  performers: [],
  artists: [],
  albumArtist: "",
  producer: [],
  engineer: [],
  ...overrides,
});

describe("renameCredits", () => {
  it("is empty for a file that doesn't credit the artist", () => {
    expect(renameCredits(credits({ performers: ["Fairport Convention"] }), "Air", "AIR", [], [])).toEqual({});
  });

  it("rewrites every field the artist is credited in, and only those", () => {
    const changes = renameCredits(
      credits({
        performers: ["JPEGMAFIA; Danny Brown"],
        artists: ["JPEGMAFIA", "Danny Brown"],
        albumArtist: "JPEGMAFIA; Danny Brown",
        producer: ["Danny Brown"],
        engineer: ["Someone Else"],
      }),
      "Danny Brown",
      "Danny B.",
      ["JPEGMAFIA", "Danny Brown"],
      [],
    );
    expect(changes).toEqual({
      artist: "JPEGMAFIA; Danny B.",
      artists: ["JPEGMAFIA", "Danny B."],
      albumArtist: "JPEGMAFIA; Danny B.",
      producer: ["Danny B."],
    });
  });

  it("renames a featured artist named only in the ARTISTS list", () => {
    const changes = renameCredits(credits({ performers: ["Gorillaz"], artists: ["Gorillaz", "De La Soul"] }), "De La Soul", "De La", [], []);
    expect(changes).toEqual({ artists: ["Gorillaz", "De La"] });
  });

  it("writes every artist value of a file that has several", () => {
    const changes = renameCredits(credits({ performers: ["JPEGMAFIA", "Danny Brown"] }), "Danny Brown", "Danny B.", [], []);
    expect(changes).toEqual({ performers: ["JPEGMAFIA", "Danny B."] });
  });

  // MusicBrainz's credit still spells the old name after a rename, so a
  // line it alone was splitting would stop splitting. The ARTISTS list keeps
  // the split, the way Picard writes it.
  it("writes the ARTISTS list when only MusicBrainz's evidence split the line", () => {
    const changes = renameCredits(
      credits({ performers: ["Cage The Elephant, Alison Mosshart"] }),
      "Alison Mosshart",
      "Alison M.",
      ["Cage The Elephant", "Alison Mosshart"],
      [],
    );
    expect(changes).toEqual({ artist: "Cage The Elephant, Alison M.", artists: ["Cage The Elephant", "Alison M."] });
  });

  // Issue #614: the library's answers and MusicBrainz's search are about the
  // old name, as its credit is.
  it("writes the ARTISTS list when the library or MusicBrainz's search split the line", () => {
    expect(
      renameCredits(
        credits({ performers: ["Ada Lark & Ben Moss"] }),
        "Ben Moss",
        "Ben Moss Trio",
        asked({ library: ["Ada Lark", "Ben Moss"] }),
        [],
      ),
    ).toEqual({
      artist: "Ada Lark & Ben Moss Trio",
      artists: ["Ada Lark", "Ben Moss Trio"],
    });
    const evidence = asked({ found: ["Willie Nelson", "Merle Haggard"], missing: ["Willie Nelson & Merle Haggard"] });
    expect(
      renameCredits(credits({ performers: ["Willie Nelson & Merle Haggard"] }), "Merle Haggard", "Merle Haggard Jr", evidence, []),
    ).toEqual({
      artist: "Willie Nelson & Merle Haggard Jr",
      artists: ["Willie Nelson", "Merle Haggard Jr"],
    });
  });

  // The owner's decision follows the rename in the database instead, so
  // undoing it later still leaves the line to the rules.
  it("doesn't add an ARTISTS list for a line the owner decided", () => {
    const evidence = asked({
      decisions: { "Willie Nelson & Somebody Unheard Of": ["Willie Nelson", "Somebody Unheard Of"], "Smith & Jones": "whole" },
      library: ["Willie Nelson", "Somebody Unheard Of", "Smith", "Jones"],
    });
    expect(
      renameCredits(credits({ performers: ["Willie Nelson & Somebody Unheard Of"] }), "Somebody Unheard Of", "Somebody Else", evidence, []),
    ).toEqual({
      artist: "Willie Nelson & Somebody Else",
    });
    // Kept whole, though the library knows a Smith and a Jones and would
    // otherwise split the new line.
    expect(renameCredits(credits({ performers: ["Smith & Jones"] }), "Smith & Jones", "Jones & Smith", evidence, [])).toEqual({
      artist: "Jones & Smith",
    });
  });

  it("doesn't add an ARTISTS list where the separators split the line on their own", () => {
    const changes = renameCredits(credits({ performers: ["JPEGMAFIA; Danny Brown"] }), "Danny Brown", "Danny B.", [], []);
    expect(changes).toEqual({ artist: "JPEGMAFIA; Danny B." });
  });
});
