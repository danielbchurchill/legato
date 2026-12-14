import { beforeEach, describe, expect, it } from "bun:test";
import type { Database } from "../sqlite.js";
import { openDb } from "../db.js";
import { libraryChanged } from "../libraryRevision.js";
import { connect } from "./cards.js";
import { loadModel, type Ref } from "./model.js";
import { connectAny, pathTracks } from "./path.js";
import { recomputeInsights } from "./recompute.js";
import { wilburysLibrary } from "./testLibrary.js";

let db: Database;

beforeEach(() => {
  db = openDb(":memory:");
  libraryChanged();
});

function ready() {
  const library = wilburysLibrary(db);
  recomputeInsights(db);
  libraryChanged();
  return library;
}

const titles = (nodes: Ref[]) => nodes.map((n) => n.title);

describe("the path between any two nodes (#640)", () => {
  it("joins a track to an album across two artists, entering each through its artist or its credits", () => {
    const { albums } = ready();
    const path = connectAny(db, loadModel(db), albums.fullMoon.tracks[0]!, albums.abbeyRoad.id);
    // Full Moon Fever was produced by Jeff Lynne, who produced George
    // Harrison, who is a Beatle, whose Abbey Road it is: four links, where
    // going through Tom Petty and the Wilburys would take five.
    expect(titles(path!.nodes)).toEqual(["Full Moon Fever 1", "Jeff Lynne", "George Harrison", "The Beatles", "Abbey Road"]);
    expect(path!.links.map((l) => l.kind)).toEqual(["producer", "producer", "member", "by"]);
    // The track stands on the artist's side of the credit: it "was
    // produced by" Jeff Lynne. Abbey Road "is by" The Beatles, read from them.
    expect(path!.links[0]!.artistFirst).toBe(true);
    expect(path!.links[3]!.artistFirst).toBe(true);
    expect(path!.nodes[0]).toEqual({ id: albums.fullMoon.tracks[0]!, title: "Full Moon Fever 1", type: "recording" });
    expect(path!.nodes[4]).toEqual({ id: albums.abbeyRoad.id, title: "Abbey Road", type: "release" });
    // An album's tie is witnessed by one of its tracks, for the map to draw.
    expect(path!.focus).toContain(albums.abbeyRoad.tracks[0]!);
  });

  it("joins a person to an artist", () => {
    const { lib, id } = ready();
    const path = connectAny(db, loadModel(db), lib.node("credit", "George Martin"), id("Bob Dylan"));
    expect(titles(path!.nodes)).toEqual(["George Martin", "The Beatles", "George Harrison", "Traveling Wilburys", "Bob Dylan"]);
    expect(path!.links.map((l) => l.kind)).toEqual(["producer", "member", "member", "member"]);
  });

  it("takes a track to its own album in one step, and a node to itself in none", () => {
    const { albums } = ready();
    const model = loadModel(db);
    const path = connectAny(db, model, albums.blonde.tracks[1]!, albums.blonde.id);
    expect(titles(path!.nodes)).toEqual(["Blonde on Blonde 2", "Blonde on Blonde"]);
    expect(path!.links).toEqual([{ kind: "on", artistFirst: true, weight: 1 }]);
    expect(titles(connectAny(db, model, albums.blonde.id, albums.blonde.id)!.nodes)).toEqual(["Blonde on Blonde"]);
  });

  // #679: the map can show labels, so one can be an end, joined through
  // the albums of yours it put out.
  it("joins a label to an artist through an album of theirs it put out", () => {
    const { lib, id } = ready();
    const model = loadModel(db);
    const path = connectAny(db, model, lib.node("label", "Columbia"), id("Bob Dylan"));
    expect(titles(path!.nodes)).toEqual(["Columbia", "Bob Dylan"]);
    expect(path!.links.map((l) => l.kind)).toEqual(["label"]);
    const far = connectAny(db, model, lib.node("label", "MCA"), id("The Beatles"));
    expect(far!.nodes[0]).toEqual({ id: lib.node("label", "MCA"), title: "MCA", type: "label" });
    expect(far!.nodes.at(-1)!.title).toBe("The Beatles");
  });

  it("has no path when nothing joins them, or from something that isn't a track, an album, an artist, a person or a label", () => {
    const { lib, albums, id } = ready();
    const model = loadModel(db);
    expect(connectAny(db, model, albums.pinkMoon.tracks[0]!, id("Bob Dylan"))).toBeNull();
    expect(connectAny(db, model, albums.pinkMoon.id, albums.diamondDay.tracks[0]!)).toBeNull();
    expect(connectAny(db, model, lib.node("year", "1966"), id("Bob Dylan"))).toBeNull();
    // A label nothing of yours is on is outside the web.
    expect(connectAny(db, model, lib.node("label", "Nobody's Records"), id("Bob Dylan"))).toBeNull();
    expect(connectAny(db, model, 999_999, id("Bob Dylan"))).toBeNull();
    // An artist at either end has to be yours, as it does for Insights.
    expect(connectAny(db, model, albums.blonde.tracks[0]!, id("Roy Orbison"))).toBeNull();
  });

  it("answers two artists exactly as Insights' path always has", () => {
    ready();
    const model = loadModel(db);
    const artists = [...model.artists.keys()];
    for (const from of artists) {
      for (const to of artists) expect(connectAny(db, model, from, to)).toEqual(connect(model, from, to));
    }
  });
});

describe("playing the path", () => {
  it("takes a track for itself, an album's first, an artist's most played, and a person's with the artist before them", () => {
    const { lib, albums, id } = ready();
    lib.play(albums.fullMoon.tracks[1]!, 3);
    const tracks = pathTracks(db, [albums.abbeyRoad.id, id("George Harrison"), id("Jeff Lynne"), id("Tom Petty"), albums.blonde.tracks[1]!]);
    expect(tracks.map((t) => t?.title ?? null)).toEqual([
      "Abbey Road 1",
      // Nothing of his played: his first, from his earliest year.
      "All Things Must Pass 1",
      // Jeff Lynne performs nothing here; he produced George Harrison's Cloud Nine.
      "Cloud Nine 1",
      "Full Moon Fever 2",
      "Blonde on Blonde 2",
    ]);
  });

  // #679: a label's stop plays a track it put out, by the artist beside it
  // on the path first.
  it("takes a label's track by the artist beside it on the path", () => {
    const { lib, id } = ready();
    const tracks = pathTracks(db, [lib.node("label", "Columbia"), id("Johnny Cash")]);
    expect(tracks.map((t) => t?.title ?? null)).toEqual(["At Folsom Prison 1", "At Folsom Prison 2"]);
  });

  it("never picks a track twice, and has nothing for a stop with nothing to play", () => {
    const { lib, albums, id } = ready();
    const tracks = pathTracks(db, [albums.fullMoon.tracks[0]!, id("Tom Petty"), lib.node("label", "MCA")]);
    expect(tracks.map((t) => t?.title ?? null)).toEqual(["Full Moon Fever 1", "Full Moon Fever 2", null]);
  });
});
