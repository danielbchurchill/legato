import { describe, expect, it } from "bun:test";
import type { Genre, MusicBrainzGenres } from "../enrich/genres.js";
import {
  computeSimilarArtists,
  MIN_GENRE_SCORE,
  NEIGHBOURS,
  rarity,
  sharedYears,
  type SimilarArtist,
  type TrackFeatures,
} from "./similar.js";

/* #678: Sounds alike's scoring and reasons, over fixture artists. Their
 * genres are close to what MusicBrainz lists for each (Joy Division's own
 * and "Unknown Pleasures"' are its live answer, enrich/fixtures/), trimmed
 * to the genres with the most votes, and their years are when their
 * records first came out. */

type Fixture = {
  /** MusicBrainz's genres for the artist, [name, votes]. */
  genres?: [string, number][];
  /** Its albums: each one's year, track count, and MusicBrainz's genres. */
  albums?: { year: number; tracks?: number; genres?: [string, number][]; tags?: string[] }[];
};

const LIBRARY: Record<string, Fixture> = {
  "Joy Division": {
    genres: [
      ["post-punk", 24],
      ["new wave", 7],
      ["gothic rock", 5],
      ["rock", 1],
    ],
    albums: [
      {
        year: 1979,
        genres: [
          ["post-punk", 19],
          ["gothic rock", 5],
          ["rock", 4],
          ["new wave", 3],
          ["gothic", 1],
        ],
      },
      {
        year: 1980,
        genres: [
          ["post-punk", 12],
          ["gothic rock", 4],
        ],
      },
    ],
  },
  Bauhaus: {
    genres: [
      ["gothic rock", 15],
      ["post-punk", 10],
      ["deathrock", 3],
      ["new wave", 2],
    ],
    albums: [{ year: 1980 }, { year: 1983 }],
  },
  "Siouxsie and the Banshees": {
    genres: [
      ["post-punk", 14],
      ["gothic rock", 9],
      ["new wave", 6],
      ["rock", 2],
    ],
    albums: [{ year: 1978 }, { year: 1981 }, { year: 1986 }],
  },
  "Cocteau Twins": {
    genres: [
      ["dream pop", 20],
      ["ethereal wave", 12],
      ["shoegaze", 3],
    ],
    albums: [{ year: 1984 }, { year: 1990 }],
  },
  "Dead Can Dance": {
    genres: [
      ["ethereal wave", 10],
      ["darkwave", 9],
      ["neoclassical darkwave", 6],
    ],
    albums: [{ year: 1985 }, { year: 1993 }],
  },
  "Nick Drake": {
    genres: [
      ["folk", 12],
      ["singer-songwriter", 8],
      ["chamber folk", 4],
    ],
    albums: [{ year: 1969 }, { year: 1970 }, { year: 1972 }],
  },
  "Vashti Bunyan": {
    genres: [
      ["folk", 6],
      ["psychedelic folk", 3],
      ["chamber folk", 2],
    ],
    albums: [{ year: 1970 }],
  },
  "Joni Mitchell": {
    genres: [
      ["folk", 10],
      ["singer-songwriter", 12],
      ["folk pop", 4],
      ["rock", 2],
    ],
    albums: [{ year: 1971 }, { year: 1974 }],
  },
  "Tom Petty": {
    genres: [
      ["rock", 20],
      ["heartland rock", 8],
      ["roots rock", 4],
    ],
    albums: [{ year: 1979 }, { year: 1989 }],
  },
  "Bruce Springsteen": {
    genres: [
      ["rock", 18],
      ["heartland rock", 12],
      ["singer-songwriter", 3],
    ],
    albums: [{ year: 1975 }, { year: 1984 }],
  },
  "The Rolling Stones": {
    genres: [
      ["rock", 25],
      ["blues rock", 10],
      ["rock and roll", 6],
    ],
    albums: [{ year: 1969 }, { year: 1971 }],
  },
  "Led Zeppelin": {
    genres: [
      ["hard rock", 22],
      ["blues rock", 12],
      ["rock", 10],
    ],
    albums: [{ year: 1969 }, { year: 1971 }],
  },
  "The Beatles": {
    genres: [
      ["rock", 20],
      ["pop rock", 12],
      ["psychedelic pop", 5],
    ],
    albums: [{ year: 1966 }, { year: 1969 }],
  },
  Kraftwerk: {
    genres: [
      ["electronic", 15],
      ["synth-pop", 9],
      ["krautrock", 8],
    ],
    albums: [{ year: 1978 }, { year: 1981 }],
  },
  "Depeche Mode": {
    genres: [
      ["synth-pop", 18],
      ["new wave", 8],
      ["electronic", 5],
    ],
    albums: [{ year: 1986 }, { year: 1990 }],
  },
  "Miles Davis": {
    genres: [
      ["jazz", 20],
      ["modal jazz", 9],
      ["cool jazz", 6],
    ],
    albums: [{ year: 1959 }, { year: 1970 }],
  },
  "John Coltrane": {
    genres: [
      ["jazz", 18],
      ["hard bop", 8],
      ["modal jazz", 7],
    ],
    albums: [{ year: 1959 }, { year: 1965 }],
  },
  "Radio Static": {
    // Nothing MusicBrainz knows; its files call it rock and pop.
    albums: [{ year: 2005, tags: ["Rock", "Pop"] }],
  },
};

/** Tracks and MusicBrainz genres for `library`, artists numbered from 1 in
 *  order and albums from 1000. */
function build(library: Record<string, Fixture>): {
  tracks: TrackFeatures[];
  mb: MusicBrainzGenres;
  id: (name: string) => number;
  name: (id: number) => string;
} {
  const names = Object.keys(library);
  const tracks: TrackFeatures[] = [];
  const mb: MusicBrainzGenres = { artists: new Map(), albums: new Map() };
  const genres = (list: [string, number][]): Genre[] => list.map(([name, count]) => ({ name, count }));
  let album = 1000;
  names.forEach((artistName, i) => {
    const artist = i + 1;
    const fixture = library[artistName]!;
    if (fixture.genres) mb.artists.set(artist, genres(fixture.genres));
    for (const a of fixture.albums ?? []) {
      album++;
      if (a.genres) mb.albums.set(album, genres(a.genres));
      for (let t = 0; t < (a.tracks ?? 8); t++) tracks.push({ artist, album, genres: a.tags ?? [], year: a.year });
    }
  });
  return { tracks, mb, id: (n) => names.indexOf(n) + 1, name: (id) => names[id - 1]! };
}

/** Each pair once, best first, as names. */
function pairs(found: SimilarArtist[], name: (id: number) => string): { pair: string[]; row: SimilarArtist }[] {
  const seen = new Set<string>();
  return [...found]
    .sort((a, b) => b.score - a.score || a.artist - b.artist)
    .flatMap((row) => {
      const key = [row.artist, row.other].sort((a, b) => a - b).join(":");
      if (seen.has(key)) return [];
      seen.add(key);
      return [{ pair: [name(row.artist), name(row.other)].sort(), row }];
    });
}

describe("Sounds alike's pairs (#678)", () => {
  it("pairs artists by the less common genres they share", () => {
    const { tracks, mb, name } = build(LIBRARY);
    const found = pairs(computeSimilarArtists(tracks, mb), name).map((p) => p.pair.join(" + "));
    expect(found).toContain("Bauhaus + Joy Division");
    expect(found).toContain("John Coltrane + Miles Davis");
    expect(found).toContain("Nick Drake + Vashti Bunyan");
    expect(found).toContain("Cocteau Twins + Dead Can Dance");
    expect(found).toContain("Bruce Springsteen + Tom Petty");
    // Rock is a third of these artists', and says nothing about two of
    // them: The Beatles share only rock with Tom Petty, and aren't paired
    // with him or anyone else on it.
    expect(found.some((p) => p.includes("The Beatles"))).toBe(false);
    // Nor are artists from one era who share no genre.
    expect(found).not.toContain("Joy Division + Kraftwerk");
  });

  it("says which genres two artists share, the most telling first, by MusicBrainz's names", () => {
    const { tracks, mb, name } = build(LIBRARY);
    const by = new Map(pairs(computeSimilarArtists(tracks, mb), name).map((p) => [p.pair.join(" + "), p.row]));
    expect(by.get("John Coltrane + Miles Davis")!.shared.genres).toEqual(["jazz", "modal jazz"]);
    expect(by.get("Bauhaus + Joy Division")!.shared.genres).toEqual(["post-punk", "gothic rock"]);
    expect(by.get("Cocteau Twins + Dead Can Dance")!.shared.genres).toEqual(["ethereal wave"]);
  });

  it("says the years both are from: the span when it's short, else the decade, else nothing", () => {
    const { tracks, mb, name } = build(LIBRARY);
    const by = new Map(pairs(computeSimilarArtists(tracks, mb), name).map((p) => [p.pair.join(" + "), p.row]));
    expect(by.get("Bauhaus + Joy Division")!.shared.years).toEqual([1979, 1983]);
    expect(by.get("Nick Drake + Vashti Bunyan")!.shared.years).toEqual([1969, 1972]);
    // 1959 to 1970: neither one short span nor one decade.
    expect(by.get("John Coltrane + Miles Davis")!.shared.years).toBeNull();
  });

  it("ranks the pair closer in years first, where the genres are as alike", () => {
    const { tracks, mb, id } = build({
      A: { genres: [["darkwave", 1]], albums: [{ year: 1984 }] },
      B: { genres: [["darkwave", 1]], albums: [{ year: 1986 }] },
      C: { genres: [["darkwave", 1]], albums: [{ year: 2012 }] },
      ...filler(40),
    });
    const ofA = computeSimilarArtists(tracks, mb).filter((p) => p.artist === id("A"));
    expect(ofA.map((p) => p.other)).toEqual([id("B"), id("C")]);
    expect(ofA[0]!.score).toBeGreaterThan(ofA[1]!.score);
  });

  it("goes by years apart, not by which side of the library's middle each is on", () => {
    // Two artists either side of the middle, a year apart, are as close as
    // two at one end a year apart.
    const { tracks, mb, id } = build({
      A: { genres: [["krautrock", 1]], albums: [{ year: 1974 }] },
      B: { genres: [["krautrock", 1]], albums: [{ year: 1975 }] },
      C: { genres: [["zeuhl", 1]], albums: [{ year: 1960 }] },
      D: { genres: [["zeuhl", 1]], albums: [{ year: 1961 }] },
      ...filler(40),
    });
    const score = (a: string, b: string) =>
      computeSimilarArtists(tracks, mb).find((p) => p.artist === id(a) && p.other === id(b))!.score;
    expect(score("A", "B")).toBe(score("C", "D"));
  });

  it("needs a genre in common: years alone, or nothing at all, make no pair", () => {
    const { tracks, mb } = build({
      A: { genres: [["krautrock", 1]], albums: [{ year: 1974 }] },
      B: { genres: [["zeuhl", 1]], albums: [{ year: 1974 }] },
      C: { albums: [{ year: 1974 }] },
      D: { albums: [{ year: 1974 }] },
    });
    expect(computeSimilarArtists(tracks, mb)).toEqual([]);
  });

  it("keeps each artist's closest few, every one past the threshold", () => {
    const { tracks, mb } = build({
      ...Object.fromEntries(
        Array.from({ length: 8 }, (_, i) => [
          `Folk ${i}`,
          { genres: [["psychedelic folk", 1]], albums: [{ year: 1970 }] },
        ]),
      ),
      ...filler(100),
    } as Record<string, Fixture>);
    const found = computeSimilarArtists(tracks, mb);
    for (let artist = 1; artist <= 8; artist++)
      expect(found.filter((p) => p.artist === artist).length).toBe(NEIGHBOURS);
    expect(found.every((p) => p.score >= MIN_GENRE_SCORE)).toBe(true);
  });
});

describe("Sounds alike's genres", () => {
  it("folds file tags onto MusicBrainz's names: case, punctuation, '&' and 'and', and alt for alternative", () => {
    const { tracks, mb, name } = build({
      "Tagged A": { albums: [{ year: 1991, tags: ["Alt-Rock", "Post-Rock"] }] },
      "Tagged B": { albums: [{ year: 1992, tags: ["post rock"] }] },
      Looked: {
        genres: [
          ["post-rock", 3],
          ["alternative rock", 1],
        ],
        albums: [{ year: 1993 }],
      },
      ...filler(40),
    });
    const found = pairs(computeSimilarArtists(tracks, mb), name);
    const row = found.find((p) => p.pair.join(" + ") === "Looked + Tagged A")!.row;
    // MusicBrainz's name, whichever spelling the files use.
    expect(row.shared.genres).toEqual(["post-rock", "alternative rock"]);
    expect(found.map((p) => p.pair.join(" + "))).toContain("Tagged A + Tagged B");
  });

  it("names a genre only files have by its commonest spelling, the longer of two as common", () => {
    const { tracks, mb, name } = build({
      Short: { albums: [{ year: 1989, tags: ["Alt-Rock"] }] },
      Long: { albums: [{ year: 1991, tags: ["Alternative Rock"] }] },
      ...filler(40),
    });
    const [row] = pairs(computeSimilarArtists(tracks, mb), name);
    expect(row!.pair).toEqual(["Long", "Short"]);
    expect(row!.row.shared.genres).toEqual(["alternative rock"]);
  });

  it("counts an artist's file tags only when MusicBrainz has no genres for it", () => {
    const { tracks, mb, name } = build({
      Looked: { genres: [["shoegaze", 4]], albums: [{ year: 1991, tags: ["Ska"] }] },
      Tagged: { albums: [{ year: 1991, tags: ["Ska"] }] },
      Other: { albums: [{ year: 1991, tags: ["Shoegaze"] }] },
      ...filler(40),
    });
    const found = pairs(computeSimilarArtists(tracks, mb), name).map((p) => p.pair.join(" + "));
    expect(found).toEqual(["Looked + Other"]);
  });

  it("weighs an artist's albums by how many of its tracks are on each", () => {
    const { tracks, mb, name } = build({
      Main: {
        albums: [
          { year: 1995, tracks: 12, genres: [["trip hop", 5]] },
          { year: 1996, tracks: 1, genres: [["ska punk", 5]] },
        ],
      },
      "Trip hop": { genres: [["trip hop", 1]], albums: [{ year: 1995 }] },
      "Ska punk": { genres: [["ska punk", 1]], albums: [{ year: 1995 }] },
      ...filler(40),
    });
    const found = pairs(computeSimilarArtists(tracks, mb), name).map((p) => p.pair.join(" + "));
    // A twelfth of an album of ska punk is under the threshold.
    expect(found).toEqual(["Main + Trip hop"]);
  });
});

describe("rarity", () => {
  it("is 1 for a genre only two artists have, and 0 for one a quarter of them have", () => {
    expect(rarity(2, 1000)).toBe(1);
    expect(rarity(250, 1000)).toBe(0);
    expect(rarity(600, 1000)).toBe(0);
    expect(rarity(20, 1000)).toBeGreaterThan(rarity(100, 1000));
    // A library of eight: only a genre two of them share counts.
    expect(rarity(2, 8)).toBe(1);
    expect(rarity(3, 8)).toBe(0);
  });
});

describe("sharedYears", () => {
  it("names the span when it's six years or fewer, else the decade both are in", () => {
    expect(sharedYears([1979, 1980], [1980, 1984])).toEqual([1979, 1984]);
    expect(sharedYears([1979, 1979], [1979, 1979])).toEqual([1979, 1979]);
    expect(sharedYears([1980, 1981], [1986, 1989])).toEqual([1980, 1989]);
    expect(sharedYears([1978, 1981], [1985, 1986])).toBeNull();
    expect(sharedYears([1979, 1980], null)).toBeNull();
  });
});

/** `count` artists with nothing in common with anyone, so the fixture's
 *  genres are as rare as they'd be in a library: among a dozen artists, a
 *  genre three of them have is a quarter's, and counts for nothing. */
function filler(count: number): Record<string, Fixture> {
  return Object.fromEntries(
    Array.from({ length: count }, (_, i) => [
      `Filler ${i}`,
      { genres: [[`filler genre ${i}`, 1]], albums: [{ year: 2000 }] },
    ]),
  ) as Record<string, Fixture>;
}
