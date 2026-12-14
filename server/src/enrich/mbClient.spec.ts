import { readFileSync } from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it, spyOn } from "bun:test";
import {
  buildArtistNameQuery,
  buildRecordingQuery,
  fetchArtistMemberRelations,
  fetchGenres,
  fetchUrlRelations,
  parseArtistCredit,
  parseArtistNameSearch,
  parseArtistMemberRelations,
  parseGenres,
  parseGroupReleases,
  parseReleaseDetail,
  parseReleaseGroupSearch,
  type MbGenre,
  type RawReleaseDetail,
} from "./mbClient.js";

describe("buildRecordingQuery — M-2", () => {
  it("builds recording+artist only when nothing else is known", () => {
    expect(buildRecordingQuery({ artist: "Bob Dylan", title: "Visions of Johanna" })).toBe(
      'recording:"Visions of Johanna" AND artist:"Bob Dylan"',
    );
  });

  it("AND-requires the album when present — the real fix for the 196-candidate case", () => {
    const query = buildRecordingQuery({
      artist: "Bob Dylan",
      title: "Visions of Johanna",
      album: "Blonde On Blonde",
    });
    expect(query).toBe('recording:"Visions of Johanna" AND artist:"Bob Dylan" AND release:"Blonde On Blonde"');
  });

  it("adds track number, total tracks and year as bare (OR-boost) terms, not AND-required", () => {
    const query = buildRecordingQuery({
      artist: "Bob Dylan",
      title: "Visions of Johanna",
      album: "Blonde On Blonde",
      trackNo: 3,
      totalTracks: 14,
      date: "1966-06-20",
    });
    // Required clause first, then space-separated boosts — MusicBrainz's
    // public search index defaults space-separated terms to OR, so these
    // widen relevance without excluding a candidate whose *other* release
    // doesn't happen to carry the value (confirmed live: an AND-required
    // date dropped this exact query from 11 candidates to 1, wrongly).
    expect(query).toBe(
      'recording:"Visions of Johanna" AND artist:"Bob Dylan" AND release:"Blonde On Blonde" tnum:3 tracks:14 date:1966',
    );
  });

  it("only the leading year of a full date feeds the query", () => {
    const query = buildRecordingQuery({ artist: "x", title: "y", date: "1966-06-20" });
    expect(query).toContain("date:1966");
    expect(query).not.toContain("06-20");
  });

  it("escapes Lucene special characters in title and artist", () => {
    const query = buildRecordingQuery({ artist: "AC/DC", title: 'Rock (n\' Roll) "Ain\'t" Noise Pollution' });
    // Every Lucene special character the current escapeLucene set covers:
    // + - & | ! ( ) { } [ ] ^ " ~ * ? : \ /
    expect(query).toBe('recording:"Rock \\(n\' Roll\\) \\"Ain\'t\\" Noise Pollution" AND artist:"AC\\/DC"');
  });

  it("escapes the album field the same way", () => {
    const query = buildRecordingQuery({ artist: "x", title: "y", album: "Now & Then (Deluxe)" });
    expect(query).toContain('release:"Now \\& Then \\(Deluxe\\)"');
  });
});

// Trimmed-but-real shape: fetched live against GET /release/{mbid}?inc=
// recordings+artist-credits+labels+release-groups+recording-level-rels+
// artist-rels+isrcs for The Beatles' "Abbey Road" (GB CD, 9e53c190-...)
// while building M-8, to confirm field names/nesting rather than guess at
// them — trimmed to the fields parseReleaseDetail actually reads.
const ABBEY_ROAD: RawReleaseDetail = {
  id: "9e53c190-5621-3848-8ae4-39ad9f7d9ace",
  status: "Official",
  country: "GB",
  barcode: "077774644624",
  asin: "B000002UB3",
  disambiguation: "Apple logo on back cover",
  "text-representation": { language: "eng", script: "Latn" },
  "release-group": { id: "9162580e-5df4-32de-80cc-f45a8d8a9b1d", "first-release-date": "1969-09-26" },
  "label-info": [{ label: { name: "Parlophone" }, "catalog-number": "CDP 7 46446 2" }],
  media: [
    {
      format: "CD",
      tracks: [
        {
          position: 1,
          length: 259460,
          recording: {
            id: "485bbe7f-d0f7-4ffe-8adb-0f1093dd2dbf",
            length: 259360,
            isrcs: ["GBAYE0000944", "GBAYE0601690"],
            relations: [
              { type: "engineer", "target-type": "artist", artist: { name: "Geoff Emerick" }, attributes: [] },
              { type: "engineer", "target-type": "artist", artist: { name: "Phil McDonald" }, attributes: [] },
              {
                type: "instrument",
                "target-type": "artist",
                artist: { name: "George Harrison" },
                attributes: ["electric guitar"],
              },
              // Work relations exist in the real response too (this server
              // doesn't fetch work-rels) — target-type "work" is filtered
              // out rather than crashing on a missing artist name.
              { type: "performance", "target-type": "work", attributes: [] },
            ],
          },
        },
      ],
    },
  ],
};

describe("parseReleaseDetail — M-8's wider field harvest", () => {
  it("pulls release-level identifiers and facts", () => {
    const detail = parseReleaseDetail(ABBEY_ROAD);
    expect(detail.status).toBe("Official");
    expect(detail.country).toBe("GB");
    expect(detail.barcode).toBe("077774644624");
    expect(detail.asin).toBe("B000002UB3");
    expect(detail.disambiguation).toBe("Apple logo on back cover");
    expect(detail.language).toBe("eng");
    expect(detail.script).toBe("Latn");
    expect(detail.format).toBe("CD");
    expect(detail.releaseGroupMbid).toBe("9162580e-5df4-32de-80cc-f45a8d8a9b1d");
    expect(detail.firstReleaseDate).toBe("1969-09-26");
    expect(detail.labelName).toBe("Parlophone");
    expect(detail.catalogNumber).toBe("CDP 7 46446 2");
  });

  it("pulls a track's ISRC (first, when several) and its recording-level credits", () => {
    const detail = parseReleaseDetail(ABBEY_ROAD);
    const track = detail.tracks[0];
    expect(track.isrc).toBe("GBAYE0000944");
    expect(track.credits).toContainEqual({ type: "engineer", artistName: "Geoff Emerick", attributes: [] });
    expect(track.credits).toContainEqual({ type: "engineer", artistName: "Phil McDonald", attributes: [] });
    expect(track.credits).toContainEqual({
      type: "instrument",
      artistName: "George Harrison",
      attributes: ["electric guitar"],
    });
  });

  it("drops work relations rather than crashing on a missing artist name", () => {
    const detail = parseReleaseDetail(ABBEY_ROAD);
    expect(detail.tracks[0].credits.every((c) => c.type !== "performance")).toBe(true);
    expect(detail.tracks[0].credits).toHaveLength(3);
  });

  it("prefers the track's own length over the recording's canonical length", () => {
    const detail = parseReleaseDetail(ABBEY_ROAD);
    expect(detail.tracks[0].durationMs).toBe(259460);
  });

  // Issue #594: what a release set by hand is reviewed and written by.
  it("pulls the release's title, credit, date and discs, and each track's title and artist IDs", () => {
    const detail = parseReleaseDetail({
      id: "rel",
      title: "Abbey Road",
      date: "1969-09-26",
      "artist-credit": [{ name: "The Beatles", artist: { id: "b10bbbfc-cf9e-42e0-be17-e2c3e1d2600d", name: "The Beatles" } }],
      media: [
        { position: 1, tracks: [{ position: 1, title: "Come Together", recording: { id: "rec-1", title: "Come Together (2019 Mix)" } }] },
        {
          position: 2,
          tracks: [
            {
              position: 1,
              recording: {
                id: "rec-2",
                title: "Something",
                "artist-credit": [
                  { name: "Simon", joinphrase: " & ", artist: { id: "a-1", name: "Paul Simon" } },
                  { name: "Garfunkel", artist: { id: "a-2", name: "Art Garfunkel" } },
                ],
              },
            },
          ],
        },
      ],
    });
    expect(detail).toMatchObject({ title: "Abbey Road", artistCredit: "The Beatles", date: "1969-09-26", mediumCount: 2 });
    expect(detail.artistIds).toEqual(["b10bbbfc-cf9e-42e0-be17-e2c3e1d2600d"]);
    expect(detail.tracks.map((t) => [t.title, t.mediumPosition, t.artistIds])).toEqual([
      ["Come Together", 1, []],
      ["Something", 2, ["a-1", "a-2"]],
    ]);
  });

  it("handles a release with no media at all", () => {
    const detail = parseReleaseDetail({ id: "empty" });
    expect(detail.tracks).toEqual([]);
    expect(detail.format).toBeNull();
    expect(detail.labelName).toBeNull();
  });
});

// Issue #61: real shape confirmed against MusicBrainz's live API for The
// Beatles (a "backward" member-of-band relation per member, no direction
// key on a group's own relations to bands *it* was in) and cross-checked
// against George Harrison's own artist page (the same relationship comes
// back "forward", with no direction key at all).
// Issue #273: the shape a recording's or a track's "artist-credit" comes in.
describe("parseArtistCredit", () => {
  it("keeps each artist, its credited name, and the joiner after it", () => {
    expect(
      parseArtistCredit([
        { name: "Beyonce", joinphrase: " & ", artist: { name: "Beyoncé" } },
        { name: "JAY-Z", artist: { name: "JAY-Z" } },
      ]),
    ).toEqual([
      { name: "Beyonce", artist: "Beyoncé", joinphrase: " & " },
      { name: "JAY-Z", artist: "JAY-Z", joinphrase: "" },
    ]);
  });

  it("is null when there's no credit to keep", () => {
    expect(parseArtistCredit(undefined)).toBeNull();
    expect(parseArtistCredit([])).toBeNull();
    expect(parseArtistCredit([{ joinphrase: ", " }])).toBeNull();
  });

  it("takes a release track's own credit, falling back to its recording's", () => {
    const detail = parseReleaseDetail({
      id: "rel",
      media: [
        {
          tracks: [
            {
              position: 1,
              "artist-credit": [{ name: "Cage the Elephant", joinphrase: ", ", artist: { name: "Cage the Elephant" } }, { name: "Alison Mosshart", artist: { name: "Alison Mosshart" } }],
              recording: { id: "rec-1", "artist-credit": [{ name: "Cage the Elephant", artist: { name: "Cage the Elephant" } }] },
            },
            { position: 2, recording: { id: "rec-2", "artist-credit": [{ name: "Cage the Elephant", artist: { name: "Cage the Elephant" } }] } },
          ],
        },
      ],
    });
    expect(detail.tracks.map((t) => t.artistCredit?.map((c) => c.name))).toEqual([
      ["Cage the Elephant", "Alison Mosshart"],
      ["Cage the Elephant"],
    ]);
  });
});

describe("parseArtistMemberRelations — issue #61", () => {
  it("reads a group's own page: member relations come back 'backward', naming the member", () => {
    const relations = parseArtistMemberRelations([
      {
        type: "member of band",
        "target-type": "artist",
        direction: "backward",
        artist: { name: "George Harrison" },
      },
      {
        type: "member of band",
        "target-type": "artist",
        direction: "backward",
        artist: { name: "Paul McCartney" },
      },
    ]);
    expect(relations).toEqual([
      { direction: "backward", name: "George Harrison" },
      { direction: "backward", name: "Paul McCartney" },
    ]);
  });

  it("reads a member's own page: relations with no direction key are 'forward', naming the group", () => {
    const relations = parseArtistMemberRelations([
      { type: "member of band", "target-type": "artist", artist: { name: "The Beatles" } },
      { type: "member of band", "target-type": "artist", artist: { name: "The Traveling Wilburys" } },
    ]);
    expect(relations).toEqual([
      { direction: "forward", name: "The Beatles" },
      { direction: "forward", name: "The Traveling Wilburys" },
    ]);
  });

  it("carries the other artist's MusicBrainz id when the answer has one (issue #466)", () => {
    const relations = parseArtistMemberRelations([
      {
        type: "member of band",
        "target-type": "artist",
        artist: { name: "Traveling Wilburys", id: "4387b544-e4d0-4f18-b74e-d4a5ba1582ab" },
      },
      { type: "member of band", "target-type": "artist", artist: { name: "The Beatles" } },
    ]);
    expect(relations).toEqual([
      { direction: "forward", name: "Traveling Wilburys", mbid: "4387b544-e4d0-4f18-b74e-d4a5ba1582ab" },
      { direction: "forward", name: "The Beatles" },
    ]);
    expect("mbid" in relations[1]!).toBe(false);
  });

  it("drops relations of a different type or target-type, and ones missing an artist name", () => {
    const relations = parseArtistMemberRelations([
      { type: "founder of", "target-type": "artist", artist: { name: "Some Label" } },
      { type: "member of band", "target-type": "release-group", artist: { name: "Not Actually An Artist" } },
      { type: "member of band", "target-type": "artist" },
    ]);
    expect(relations).toEqual([]);
  });
});

// Issue #461: shapes trimmed from live responses for Fleetwood Mac's
// Rumours, captured 2026-11-03.
describe("parseReleaseGroupSearch", () => {
  it("reads each group's id, score, title and whole artist credit", () => {
    const groups = parseReleaseGroupSearch({
      "release-groups": [
        {
          id: "416bb5e5-c7d1-3977-8fd7-7c9daf6c2be6",
          score: 100,
          title: "Rumours",
          "primary-type": "Album",
          "first-release-date": "1977-02-04",
          "artist-credit": [{ name: "Fleetwood Mac", artist: { name: "Fleetwood Mac" } }],
        },
        {
          id: "00000000-0000-0000-0000-000000000001",
          score: 80,
          title: "Bookends",
          "artist-credit": [
            { name: "Simon", joinphrase: " & ", artist: { name: "Paul Simon" } },
            { name: "Garfunkel", artist: { name: "Art Garfunkel" } },
          ],
        },
      ],
    });
    expect(groups).toEqual([
      {
        mbid: "416bb5e5-c7d1-3977-8fd7-7c9daf6c2be6",
        score: 100,
        title: "Rumours",
        artist: "Fleetwood Mac",
        primaryType: "Album",
        firstReleaseDate: "1977-02-04",
      },
      {
        mbid: "00000000-0000-0000-0000-000000000001",
        score: 80,
        title: "Bookends",
        artist: "Simon & Garfunkel",
        primaryType: null,
        firstReleaseDate: null,
      },
    ]);
  });
});

describe("parseGroupReleases", () => {
  it("keeps what the Cover Art Archive holds for each edition", () => {
    const releases = parseGroupReleases({
      releases: [
        {
          id: "02face5e-6a23-4402-b4d7-fa752d031a35",
          title: "Rumours",
          date: "2011",
          country: "XW",
          status: "Official",
          disambiguation: "2001 remaster",
          "cover-art-archive": { darkened: false, front: true, artwork: true, count: 1, back: false },
        },
        {
          id: "0474591d-c366-44ee-b0e1-bc5ecd53e4d6",
          title: "Rumours",
          date: "",
          country: "AU",
          status: "Official",
          disambiguation: "",
          "cover-art-archive": { artwork: false, front: false, darkened: false, back: false, count: 0 },
        },
      ],
    });
    expect(releases).toEqual([
      {
        mbid: "02face5e-6a23-4402-b4d7-fa752d031a35",
        title: "Rumours",
        date: "2011",
        country: "XW",
        status: "Official",
        disambiguation: "2001 remaster",
        art: { artwork: true, front: true, back: false, count: 1, darkened: false },
      },
      {
        mbid: "0474591d-c366-44ee-b0e1-bc5ecd53e4d6",
        title: "Rumours",
        date: null,
        country: "AU",
        status: "Official",
        disambiguation: null,
        art: { artwork: false, front: false, back: false, count: 0, darkened: false },
      },
    ]);
  });
});

// Issue #607: real artist searches, captured and trimmed to what the parser
// reads (fixtures/artist-search-*.json).
function artistSearchFixture(name: string): { artists?: unknown[] } {
  return JSON.parse(readFileSync(path.join(import.meta.dir, "fixtures", `artist-search-${name}.json`), "utf8"));
}

describe("parseArtistNameSearch (#607)", () => {
  it("keeps each artist's name, sort name, aliases and their sort names", () => {
    const [phil] = parseArtistNameSearch(artistSearchFixture("ochs-phil") as never);
    expect(phil).toEqual({
      mbid: "80cd255d-995c-47f1-a5bc-cc34669a37a0",
      names: ["Phil Ochs", "Ochs, Phil", "Philip David Ochs", "Ochs, Philip David"],
    });
  });

  it("reads an alias, search hints included", () => {
    const [hallAndOates] = parseArtistNameSearch(artistSearchFixture("hall-oates") as never);
    expect(hallAndOates!.names).toContain("Daryl Hall & John Oates");
    expect(hallAndOates!.names).toContain("Hall & Oates");
    const [leon] = parseArtistNameSearch(artistSearchFixture("leon-russel") as never);
    expect(leon!.names).toContain("Leon Russel");
  });

  it("gives every result, the near misses after the artist meant", () => {
    expect(parseArtistNameSearch(artistSearchFixture("merle-haggard") as never).map((a) => a.names[0])).toEqual([
      "Merle Haggard",
      "The Strangers",
    ]);
  });

  it("answers an empty list when nothing is found", () => {
    expect(parseArtistNameSearch(artistSearchFixture("willie-nelson-merle-haggard") as never)).toEqual([]);
  });

  // An answer without the list isn't "no such artist", and mustn't be kept
  // as one.
  it("throws on a response without an artists list", () => {
    expect(() => parseArtistNameSearch({})).toThrow("without an artists list");
  });

  it("searches the name as a phrase in the name, the aliases and the sort name", () => {
    expect(buildArtistNameQuery("Hall & Oates")).toBe(
      'artist:"Hall \\& Oates" OR alias:"Hall \\& Oates" OR sortname:"Hall \\& Oates"',
    );
  });
});

// #678: real answers, captured with inc=genres and trimmed to what the
// parsers read (fixtures/release-genres-*.json, artist-genres-*.json).
function genreFixture(name: string): Record<string, unknown> {
  return JSON.parse(readFileSync(path.join(import.meta.dir, "fixtures", `${name}.json`), "utf8"));
}

describe("parseGenres (#678)", () => {
  it("keeps each genre's name and votes, most votes first", () => {
    expect(parseGenres(genreFixture("artist-genres-joy-division").genres as never)).toEqual([
      { name: "post-punk", count: 24 },
      { name: "new wave", count: 7 },
      { name: "gothic rock", count: 5 },
      { name: "rock", count: 1 },
    ]);
  });

  it("tells a list of none from no list at all", () => {
    expect(parseGenres([])).toEqual([]);
    expect(parseGenres(undefined)).toBeUndefined();
    expect(parseGenres([{ name: "" }, { count: 3 }, { name: "jazz" }] as never)).toEqual([{ name: "jazz", count: 1 }]);
  });
});

describe("parseReleaseDetail's genres (#678)", () => {
  it("reads the release group's genres and each credited artist's from a release lookup", () => {
    const detail = parseReleaseDetail(genreFixture("release-genres-unknown-pleasures") as RawReleaseDetail);
    expect(detail.releaseGroupMbid).toBe("42352def-1aab-3000-b548-895ebd869cb6");
    expect(detail.genres?.map((g) => g.name)).toEqual(["post-punk", "gothic rock", "rock", "new wave", "gothic"]);
    expect(detail.artistGenres).toEqual([
      {
        mbid: "9a58fda3-f4ed-4080-a3a5-f457aac9fcdd",
        genres: [
          { name: "post-punk", count: 24 },
          { name: "new wave", count: 7 },
          { name: "gothic rock", count: 5 },
          { name: "rock", count: 1 },
        ],
      },
    ]);
  });

  it("has none for a lookup that didn't ask for them", () => {
    const detail = parseReleaseDetail(ABBEY_ROAD);
    expect(detail.genres).toBeUndefined();
    expect(detail.artistGenres).toEqual([]);
  });
});

describe("the lookups that carry genres (#678)", () => {
  const answered: string[] = [];
  let fetchSpy: ReturnType<typeof spyOn<typeof globalThis, "fetch">> | null = null;
  function answer(body: unknown, status = 200): void {
    fetchSpy = spyOn(globalThis, "fetch").mockImplementation((async (url: string) => {
      answered.push(String(url));
      return new Response(JSON.stringify(body), { status });
    }) as never);
  }
  afterEach(() => {
    fetchSpy?.mockRestore();
    fetchSpy = null;
    answered.length = 0;
  });

  it("asks for an artist's genres with its links, in the one request", async () => {
    answer(genreFixture("artist-genres-joy-division"));
    const got: MbGenre[][] = [];
    const relations = await fetchUrlRelations("artist", "jd", (genres) => got.push(genres));
    expect(answered).toEqual(["https://musicbrainz.org/ws/2/artist/jd?inc=url-rels+genres&fmt=json"]);
    expect(relations).toEqual([{ type: "wikidata", url: "https://www.wikidata.org/wiki/Q172763" }]);
    expect(got[0]?.[0]).toEqual({ name: "post-punk", count: 24 });
  });

  it("asks for them with an artist's band members too", async () => {
    answer({ relations: [], genres: [{ name: "krautrock", count: 2 }] });
    const got: MbGenre[][] = [];
    await fetchArtistMemberRelations("can", (genres) => got.push(genres));
    expect(answered).toEqual(["https://musicbrainz.org/ws/2/artist/can?inc=artist-rels+genres&fmt=json"]);
    expect(got).toEqual([[{ name: "krautrock", count: 2 }]]);
  });

  it("asks for a release group's alone, and says when it's gone", async () => {
    answer({ genres: [] });
    expect(await fetchGenres("release-group", "up")).toEqual([]);
    expect(answered).toEqual(["https://musicbrainz.org/ws/2/release-group/up?inc=genres&fmt=json"]);
    fetchSpy?.mockRestore();
    answer({ error: "Not Found" }, 404);
    expect(await fetchGenres("artist", "gone")).toBeNull();
  });
});
