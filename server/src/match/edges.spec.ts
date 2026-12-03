import { beforeEach, describe, expect, it } from "bun:test";
import type { Database } from "../sqlite.js";
import { openDb } from "../db.js";
import { deriveLocalEdges, deriveRecordingEdges, findOrCreatePerson } from "./edges.js";
import { recordArtistCredit } from "./evidence.js";
import { AlbumFolders } from "./releases.js";

let db: Database;

beforeEach(() => {
  db = openDb(":memory:");
});

function insertFile(tags: Record<string, unknown>): number {
  const node = db.prepare("INSERT INTO nodes (type, title) VALUES ('recording', 'x') RETURNING id").get() as {
    id: number;
  };
  db.prepare("INSERT INTO recordings (node_id) VALUES (?)").run(node.id);
  const root = db.prepare("INSERT INTO library_roots (path) VALUES (?) RETURNING id").get(`/fake/${node.id}`) as {
    id: number;
  };
  const file = db
    .prepare(
      `INSERT INTO files (recording_node_id, library_root_id, file_path, file_mtime, file_size, tags_raw)
       VALUES (?, ?, ?, datetime('now'), 0, ?) RETURNING id`,
    )
    .get(node.id, root.id, `/fake/${node.id}.flac`, JSON.stringify(tags)) as { id: number };
  return file.id;
}

function edgesFrom(nodeId: number): { type: string; other_id: number; other_type: string; other_title: string }[] {
  return db
    .prepare(
      `SELECT e.type, n.id AS other_id, n.type AS other_type, n.title AS other_title
       FROM edges e JOIN nodes n ON n.id = e.to_node
       WHERE e.from_node = ?
       ORDER BY e.type, n.title`,
    )
    .all(nodeId) as { type: string; other_id: number; other_type: string; other_title: string }[];
}

describe("deriveLocalEdges — multi-artist credits", () => {
  function performersOf(tags: Record<string, unknown>): string[] {
    const fileId = insertFile(tags);
    const { recording_node_id: nodeId } = db
      .prepare("SELECT recording_node_id FROM files WHERE id = ?")
      .get(fileId) as { recording_node_id: number };
    deriveLocalEdges(db, fileId);
    // Edge id order, not title order — credit order is the contract.
    return (
      db
        .prepare(
          `SELECT n.title FROM edges e JOIN nodes n ON n.id = e.to_node
           WHERE e.from_node = ? AND e.type = 'performed_by' ORDER BY e.id`,
        )
        .all(nodeId) as { title: string }[]
    ).map((r) => r.title);
  }

  it("gives every artist in a semicolon credit its own node", () => {
    expect(performersOf({ artist: "JPEGMAFIA; Danny Brown" })).toEqual(["JPEGMAFIA", "Danny Brown"]);
  });

  it("reuses one node for an artist credited across different collaborations", () => {
    performersOf({ artist: "Pussy Riot; Big Freedia" });
    performersOf({ artist: "Pussy Riot; salem ilese" });
    const pussyRiot = db.prepare("SELECT id FROM nodes WHERE type = 'artist' AND title = 'Pussy Riot'").all();
    expect(pussyRiot).toHaveLength(1);
    // Three artists total, not four — no combined "Pussy Riot; X" node.
    expect(db.prepare("SELECT id FROM nodes WHERE type = 'artist'").all()).toHaveLength(3);
  });

  it("keeps a band whose name contains 'and' as a single node", () => {
    expect(performersOf({ artist: "Peter Bjorn and John" })).toEqual(["Peter Bjorn and John"]);
  });

  it("keeps an ensemble whole and does not mint nodes from its ARTISTS breakdown", () => {
    const performers = performersOf({
      artist: "George Martin and His Orchestra",
      featuredArtists: ["George Martin", "His Orchestra"],
    });
    expect(performers).toEqual(["George Martin and His Orchestra"]);
    const artists = db.prepare("SELECT title FROM nodes WHERE type = 'artist'").all() as { title: string }[];
    expect(artists.map((a) => a.title)).toEqual(["George Martin and His Orchestra"]);
  });

  it("derives no performed_by edge at all when the credit is missing", () => {
    expect(performersOf({ album: "Untitled" })).toEqual([]);
  });
});

describe("deriveLocalEdges — widened credit/label edges", () => {
  it("derives a released_on edge to a label node", () => {
    const fileId = insertFile({ artist: "The Beatles", label: "Apple Records" });
    const { recording_node_id: nodeId } = db
      .prepare("SELECT recording_node_id FROM files WHERE id = ?")
      .get(fileId) as { recording_node_id: number };

    deriveLocalEdges(db, fileId);

    const edges = edgesFrom(nodeId);
    const labelEdge = edges.find((e) => e.type === "released_on");
    expect(labelEdge?.other_type).toBe("label");
    expect(labelEdge?.other_title).toBe("Apple Records");
  });

  it("derives produced_by/engineered_by edges to 'credit' nodes, one per name", () => {
    const fileId = insertFile({
      artist: "The Beatles",
      producer: ["George Martin"],
      engineer: ["Geoff Emerick", "Phil McDonald"],
    });
    const { recording_node_id: nodeId } = db
      .prepare("SELECT recording_node_id FROM files WHERE id = ?")
      .get(fileId) as { recording_node_id: number };

    deriveLocalEdges(db, fileId);

    const edges = edgesFrom(nodeId);
    expect(edges.filter((e) => e.type === "produced_by").map((e) => e.other_title)).toEqual(["George Martin"]);
    expect(edges.every((e) => e.type !== "produced_by" || e.other_type === "credit")).toBe(true);
    expect(edges.filter((e) => e.type === "engineered_by").map((e) => e.other_title)).toEqual([
      "Geoff Emerick",
      "Phil McDonald",
    ]);
  });

  it("derives featured_artist edges to 'artist' nodes, distinct from performed_by's node type", () => {
    const fileId = insertFile({ artist: "The Beatles", featuredArtists: ["Billy Preston"] });
    const { recording_node_id: nodeId } = db
      .prepare("SELECT recording_node_id FROM files WHERE id = ?")
      .get(fileId) as { recording_node_id: number };

    deriveLocalEdges(db, fileId);

    const edges = edgesFrom(nodeId);
    const featured = edges.find((e) => e.type === "featured_artist");
    expect(featured?.other_type).toBe("artist");
    expect(featured?.other_title).toBe("Billy Preston");
  });

  it("a producer credited on two different tracks collapses to one 'credit' node", () => {
    const fileId1 = insertFile({ artist: "The Beatles", producer: ["George Martin"] });
    const fileId2 = insertFile({ artist: "The Beatles", producer: ["George Martin"] });
    deriveLocalEdges(db, fileId1);
    deriveLocalEdges(db, fileId2);

    const creditNodes = db.prepare("SELECT COUNT(*) AS n FROM nodes WHERE type = 'credit'").get() as { n: number };
    expect(creditNodes.n).toBe(1);
  });

  it("derives a released_in edge from releaseDate's leading year (M-7)", () => {
    const fileId = insertFile({ artist: "The Beatles", releaseDate: "1969-09-26" });
    const { recording_node_id: nodeId } = db
      .prepare("SELECT recording_node_id FROM files WHERE id = ?")
      .get(fileId) as { recording_node_id: number };

    deriveLocalEdges(db, fileId);

    const yearEdge = edgesFrom(nodeId).find((e) => e.type === "released_in");
    expect(yearEdge?.other_type).toBe("year");
    expect(yearEdge?.other_title).toBe("1969");
  });

  it("a bare 4-digit releaseDate still derives a year edge", () => {
    const fileId = insertFile({ artist: "The Beatles", releaseDate: "1969" });
    const { recording_node_id: nodeId } = db
      .prepare("SELECT recording_node_id FROM files WHERE id = ?")
      .get(fileId) as { recording_node_id: number };

    deriveLocalEdges(db, fileId);

    expect(edgesFrom(nodeId).find((e) => e.type === "released_in")?.other_title).toBe("1969");
  });

  it("no released_in edge when releaseDate is absent", () => {
    const fileId = insertFile({ artist: "The Beatles" });
    const { recording_node_id: nodeId } = db
      .prepare("SELECT recording_node_id FROM files WHERE id = ?")
      .get(fileId) as { recording_node_id: number };

    deriveLocalEdges(db, fileId);

    expect(edgesFrom(nodeId).find((e) => e.type === "released_in")).toBeUndefined();
  });

  it("re-derives cleanly on a second call — no duplicate edges", () => {
    const fileId = insertFile({ artist: "The Beatles", label: "Apple Records", producer: ["George Martin"] });
    const { recording_node_id: nodeId } = db
      .prepare("SELECT recording_node_id FROM files WHERE id = ?")
      .get(fileId) as { recording_node_id: number };

    deriveLocalEdges(db, fileId);
    deriveLocalEdges(db, fileId);

    expect(edgesFrom(nodeId)).toHaveLength(3); // performed_by, released_on, produced_by
  });
});

function recordingOf(fileId: number): number {
  return (db.prepare("SELECT recording_node_id FROM files WHERE id = ?").get(fileId) as { recording_node_id: number })
    .recording_node_id;
}

function personEdges(nodeId: number, type: string): string[] {
  return (
    db
      .prepare(
        `SELECT n.title FROM edges e JOIN nodes n ON n.id = e.to_node
          WHERE e.from_node = ? AND e.type = ? ORDER BY e.id`,
      )
      .all(nodeId, type) as { title: string }[]
  ).map((r) => r.title);
}

function nodeNamed(type: string, title: string): number | undefined {
  return (db.prepare("SELECT id FROM nodes WHERE type = ? AND title = ?").get(type, title) as { id: number } | undefined)
    ?.id;
}

// Issue #273, cause 1: a line joined by "," or "&" splits when the file or
// MusicBrainz names its artists one by one, and stays whole otherwise.
describe("deriveLocalEdges — lines joined by comma or ampersand", () => {
  it("splits a performer line its ARTISTS tag lists as two artists", () => {
    const fileId = insertFile({
      artist: "Cage The Elephant, Alison Mosshart",
      artists: ["Cage The Elephant", "Alison Mosshart"],
    });
    deriveLocalEdges(db, fileId);

    expect(personEdges(recordingOf(fileId), "performed_by")).toEqual(["Cage The Elephant", "Alison Mosshart"]);
    expect(nodeNamed("artist", "Cage The Elephant, Alison Mosshart")).toBeUndefined();
  });

  it("splits a performer line on MusicBrainz's artist credit when the file has no ARTISTS tag", () => {
    const fileId = insertFile({ artist: "Cage The Elephant, Alison Mosshart" });
    recordArtistCredit(db, recordingOf(fileId), [
      { name: "Cage the Elephant", artist: "Cage the Elephant", joinphrase: " feat. " },
      { name: "Alison Mosshart", artist: "Alison Mosshart", joinphrase: "" },
    ]);
    deriveLocalEdges(db, fileId);

    // The tag's own spelling, not MusicBrainz's.
    expect(personEdges(recordingOf(fileId), "performed_by")).toEqual(["Cage The Elephant", "Alison Mosshart"]);
  });

  it("leaves a duo named with an ampersand whole", () => {
    const fileId = insertFile({ artist: "Simon & Garfunkel", artists: ["Simon & Garfunkel"] });
    recordArtistCredit(db, recordingOf(fileId), [{ name: "Simon & Garfunkel", artist: "Simon & Garfunkel", joinphrase: "" }]);
    // MusicBrainz credits each of them as a vocalist too. That isn't evidence
    // for the performer line.
    const paul = makeCredit("Paul Simon");
    const art = makeCredit("Art Garfunkel");
    for (const person of [paul, art]) {
      db.prepare("INSERT INTO edges (from_node, to_node, type, source, label) VALUES (?, ?, 'performed_credit', 'musicbrainz', 'vocals')").run(
        recordingOf(fileId),
        person,
      );
    }
    deriveLocalEdges(db, fileId);

    expect(personEdges(recordingOf(fileId), "performed_by")).toEqual(["Simon & Garfunkel"]);
  });

  it("leaves a comma line whole when nothing but the comma says it's two artists", () => {
    const fileId = insertFile({ artist: "Crosby, Stills & Nash" });
    deriveLocalEdges(db, fileId);

    expect(personEdges(recordingOf(fileId), "performed_by")).toEqual(["Crosby, Stills & Nash"]);
  });

  it("splits a producer line on the producers MusicBrainz credits one by one", () => {
    const fileId = insertFile({
      artist: "Fiona Apple",
      producer: ["Fiona Apple, Sebastian Steinberg, David Garza & Amy Aileen Wood"],
    });
    const recording = recordingOf(fileId);
    for (const name of ["Fiona Apple", "Amy Aileen Wood", "Sebastian Steinberg", "David Garza"]) {
      db.prepare("INSERT INTO edges (from_node, to_node, type, source) VALUES (?, ?, 'produced_by', 'musicbrainz')").run(
        recording,
        findOrCreatePerson(db, "credit", name),
      );
    }
    deriveLocalEdges(db, fileId);

    expect(
      (
        db
          .prepare(
            `SELECT n.title FROM edges e JOIN nodes n ON n.id = e.to_node
              WHERE e.from_node = ? AND e.type = 'produced_by' AND e.source = 'local' ORDER BY e.id`,
          )
          .all(recording) as { title: string }[]
      ).map((r) => r.title),
    ).toEqual(["Fiona Apple", "Sebastian Steinberg", "David Garza", "Amy Aileen Wood"]);
    // Fiona Apple produced and performed it: one node, an artist.
    expect(db.prepare("SELECT type FROM nodes WHERE title = 'Fiona Apple'").all()).toEqual([{ type: "artist" }]);
  });
});

// Issue #590: a line joined by "," or "&" also splits as it's scanned, with
// no lookup, when every name on it is already an artist in the library from
// some other line.
describe("deriveLocalEdges — lines the library splits", () => {
  function derived(tags: Record<string, unknown>): number {
    const fileId = insertFile(tags);
    deriveLocalEdges(db, fileId);
    return fileId;
  }

  function performers(fileId: number): string[] {
    return personEdges(recordingOf(fileId), "performed_by");
  }

  function retag(fileId: number, tags: Record<string, unknown>): void {
    db.prepare("UPDATE files SET tags_raw = ? WHERE id = ?").run(JSON.stringify(tags), fileId);
  }

  it("splits a comma line when each name is an artist from another line, with no ARTISTS tag or lookup", () => {
    derived({ artist: "Cage The Elephant" });
    derived({ artist: "Alison Mosshart" });
    const line = derived({ artist: "Cage The Elephant, Alison Mosshart" });

    expect(performers(line)).toEqual(["Cage The Elephant", "Alison Mosshart"]);
    expect(nodeNamed("artist", "Cage The Elephant, Alison Mosshart")).toBeUndefined();
    expect(db.prepare("SELECT COUNT(*) AS n FROM nodes WHERE type = 'artist'").get()).toEqual({ n: 2 });
  });

  it("leaves it whole while one of the names is no artist in the library", () => {
    derived({ artist: "Cage The Elephant" });
    const line = derived({ artist: "Cage The Elephant, Alison Mosshart" });

    expect(performers(line)).toEqual(["Cage The Elephant, Alison Mosshart"]);
  });

  it("finds each name by the library's own artist rule, case and a leading 'The' aside", () => {
    derived({ artist: "The Kills" });
    derived({ artist: "alison mosshart" });
    const line = derived({ artist: "Kills & Alison Mosshart" });

    expect(performers(line)).toEqual(["The Kills", "alison mosshart"]);
  });

  it("counts a name another recording's ARTISTS tag or MusicBrainz credit splits out", () => {
    derived({ artist: "Cage The Elephant" });
    derived({ artist: "Alison Mosshart, Jamie Hince", artists: ["Alison Mosshart", "Jamie Hince"] });
    const credited = insertFile({ artist: "Beck, Jamie Hince" });
    recordArtistCredit(db, recordingOf(credited), [
      { name: "Beck", artist: "Beck", joinphrase: ", " },
      { name: "Jamie Hince", artist: "Jamie Hince", joinphrase: "" },
    ]);
    deriveLocalEdges(db, credited);

    expect(performers(derived({ artist: "Cage The Elephant, Alison Mosshart" }))).toEqual(["Cage The Elephant", "Alison Mosshart"]);
    expect(performers(derived({ artist: "Beck & Cage The Elephant" }))).toEqual(["Beck", "Cage The Elephant"]);
  });

  it("counts an artist another recording features", () => {
    derived({ artist: "Cage The Elephant" });
    derived({ artist: "The Kills", featuredArtists: ["Alison Mosshart"] });

    expect(performers(derived({ artist: "Cage The Elephant, Alison Mosshart" }))).toEqual(["Cage The Elephant", "Alison Mosshart"]);
  });

  // "From some other line": the recording's own split isn't evidence for
  // itself, so the line is a function of the rest of the library, not of
  // what it was last time.
  it("doesn't count what this recording itself credits", () => {
    const line = derived({ artist: "Glass Harbor, Juniper Vale", artists: ["Glass Harbor", "Juniper Vale"] });
    expect(performers(line)).toEqual(["Glass Harbor", "Juniper Vale"]);

    retag(line, { artist: "Glass Harbor, Juniper Vale", artists: null });
    deriveLocalEdges(db, line);

    expect(performers(line)).toEqual(["Glass Harbor, Juniper Vale"]);
  });

  it("doesn't count an artist whose only file is missing", () => {
    derived({ artist: "Cage The Elephant" });
    const alison = derived({ artist: "Alison Mosshart" });
    db.prepare("UPDATE files SET missing_since = datetime('now') WHERE id = ?").run(alison);

    expect(performers(derived({ artist: "Cage The Elephant, Alison Mosshart" }))).toEqual(["Cage The Elephant, Alison Mosshart"]);
  });

  // Two joined lines that share a name nobody credits alone. Counting the
  // other's split would let the two hold each other up once either split,
  // and whether they did would depend on the order they were derived in.
  it("never rests a split on another split the library made, whichever line is derived first", () => {
    for (const order of [
      ["Cage The Elephant, Alison Mosshart", "Alison Mosshart & Jamie Hince"],
      ["Alison Mosshart & Jamie Hince", "Cage The Elephant, Alison Mosshart"],
    ]) {
      db = openDb(":memory:");
      derived({ artist: "Cage The Elephant" });
      derived({ artist: "Jamie Hince" });
      const alison = derived({ artist: "Alison Mosshart" });
      const lines = order.map((artist) => derived({ artist }));
      expect(lines.map(performers)).toEqual(order.map((artist) => artist.split(/, | & /)));

      // Her own record goes missing: nothing names her on its own any more.
      db.prepare("UPDATE files SET missing_since = datetime('now') WHERE id = ?").run(alison);
      for (const line of lines) deriveLocalEdges(db, line);

      expect(lines.map(performers)).toEqual(order.map((artist) => [artist]));
    }
  });

  it("lets a MusicBrainz credit naming the whole act keep it whole, though the library knows every word of it", () => {
    for (const word of ["Earth", "Wind", "Fire"]) derived({ artist: word });
    const fileId = insertFile({ artist: "Earth, Wind & Fire" });
    recordArtistCredit(db, recordingOf(fileId), [{ name: "Earth, Wind & Fire", artist: "Earth, Wind & Fire", joinphrase: "" }]);
    deriveLocalEdges(db, fileId);

    expect(performers(fileId)).toEqual(["Earth, Wind & Fire"]);
  });

  // The names that must stay whole (#590 and scan/artist-credit.ts's
  // header), in one library holding the near misses a real one might.
  it("leaves every act that is one act whole, in a library of near misses", () => {
    for (const artist of [
      "Earth",
      "Fire",
      "The Emotions",
      "David Crosby",
      "Stephen Stills",
      "The Stills",
      "Graham Nash",
      "Crosby, Stills, Nash & Young",
      "Tyler",
      "Tyler Childers",
      "Paul Simon",
      "Art Garfunkel",
      "Florence",
      "The Machine",
      "Peter Bjorn",
      "John",
      "George Martin",
      "His Orchestra",
      "Joe Loss",
      "AC",
      "DC",
    ]) {
      derived({ artist });
    }
    const acts = [
      "Earth, Wind & Fire",
      "Crosby, Stills & Nash",
      "Tyler, The Creator",
      "Simon & Garfunkel",
      "Florence + the Machine",
      "Peter Bjorn and John",
      "George Martin and His Orchestra",
      "Joe Loss & His Orchestra",
      "AC/DC",
    ];
    const lines = acts.map((artist) => derived({ artist }));

    expect(lines.map(performers)).toEqual(acts.map((act) => [act]));
  });

  it("leaves producer and engineer lines to MusicBrainz's evidence", () => {
    derived({ artist: "Fiona Apple" });
    derived({ artist: "Sebastian Steinberg" });
    const fileId = derived({ artist: "Fiona Apple", producer: ["Fiona Apple & Sebastian Steinberg"] });

    expect(personEdges(recordingOf(fileId), "produced_by")).toEqual(["Fiona Apple & Sebastian Steinberg"]);
  });

  it("retires the joined node into the line's first artist once the library splits it", () => {
    const line = derived({ artist: "Cage The Elephant, Alison Mosshart" });
    const joined = nodeNamed("artist", "Cage The Elephant, Alison Mosshart")!;
    db.prepare("INSERT INTO favourites (node_id) VALUES (?)").run(joined);
    derived({ artist: "Cage The Elephant" });
    derived({ artist: "Alison Mosshart" });

    deriveLocalEdges(db, line);

    expect(performers(line)).toEqual(["Cage The Elephant", "Alison Mosshart"]);
    expect(db.prepare("SELECT id FROM nodes WHERE id = ?").get(joined)).toBeUndefined();
    expect(db.prepare("SELECT node_id FROM favourites").all()).toEqual([{ node_id: nodeNamed("artist", "Cage The Elephant")! }]);
  });
});

// Issue #591: a guest named in the track's title is linked the way a guest
// in its tags is.
describe("deriveLocalEdges — guests the title names", () => {
  function derived(tags: Record<string, unknown>): number {
    const fileId = insertFile(tags);
    deriveLocalEdges(db, fileId);
    return recordingOf(fileId);
  }

  function linksTo(recording: number, title: string): string[] {
    return (
      db
        .prepare(
          `SELECT e.type FROM edges e JOIN nodes n ON n.id = e.to_node
            WHERE e.from_node = ? AND n.title = ? AND e.source = 'local' ORDER BY e.type`,
        )
        .all(recording, title) as { type: string }[]
    ).map((r) => r.type);
  }

  it("gives a guest in the title the featured_artist edge a guest in the ARTISTS tag gets", () => {
    const fromTitle = derived({ artist: "JPEGMAFIA", title: "Baby I'm Bleeding (feat. Danny Brown)" });
    const fromTags = derived({ artist: "JPEGMAFIA", title: "Baby I'm Bleeding", featuredArtists: ["Danny Brown"] });

    expect(edgesFrom(fromTitle).filter((e) => e.other_type === "artist")).toEqual(
      edgesFrom(fromTags).filter((e) => e.other_type === "artist"),
    );
    expect(personEdges(fromTitle, "featured_artist")).toEqual(["Danny Brown"]);
    expect(personEdges(fromTitle, "performed_by")).toEqual(["JPEGMAFIA"]);
  });

  it("reads each form the issue names", () => {
    for (const title of [
      "Song (feat. Danny Brown)",
      "Song [ft. Danny Brown]",
      "Song (featuring Danny Brown)",
      "Song feat. Danny Brown",
      "Song (with Danny Brown)",
    ]) {
      expect({ title, guests: personEdges(derived({ artist: "JPEGMAFIA", title }), "featured_artist") }).toEqual({
        title,
        guests: ["Danny Brown"],
      });
    }
  });

  it("links no one from a title that only looks like a clause", () => {
    for (const title of ["Dances with Wolves", "Live at the Feat", "Live in Ft. Worth", "A Remarkable Feat of Engineering"]) {
      expect({ title, guests: personEdges(derived({ artist: "Kevin Costner", title }), "featured_artist") }).toEqual({ title, guests: [] });
    }
  });

  it("links a guest who is already an artist in the library to that artist's node", () => {
    const own = derived({ artist: "Danny Brown", title: "Ain't It Funny" });
    const danny = nodeNamed("artist", "Danny Brown")!;
    const guest = derived({ artist: "JPEGMAFIA", title: "Baby I'm Bleeding (feat. danny brown)" });

    expect(edgesFrom(guest).find((e) => e.type === "featured_artist")?.other_id).toBe(danny);
    expect(edgesFrom(own).find((e) => e.type === "performed_by")?.other_id).toBe(danny);
    expect(db.prepare("SELECT COUNT(*) AS n FROM nodes WHERE type = 'artist' AND lower(title) = 'danny brown'").get()).toEqual({ n: 1 });
  });

  it("splits several guests in one clause by the artist line's rules", () => {
    const evidenced = derived({
      artist: "JPEGMAFIA",
      title: "Song (feat. Danny Brown & Kenny Beats)",
      artists: ["JPEGMAFIA", "Danny Brown", "Kenny Beats"],
      featuredArtists: ["Danny Brown", "Kenny Beats"],
    });
    expect(personEdges(evidenced, "featured_artist")).toEqual(["Danny Brown", "Kenny Beats"]);

    const credited = insertFile({ artist: "JPEGMAFIA", title: "Song (feat. Robyn, Lykke Li & Kenny Beats)" });
    recordArtistCredit(db, recordingOf(credited), [
      { name: "JPEGMAFIA", artist: "JPEGMAFIA", joinphrase: " feat. " },
      { name: "Robyn", artist: "Robyn", joinphrase: ", " },
      { name: "Lykke Li", artist: "Lykke Li", joinphrase: " & " },
      { name: "Kenny Beats", artist: "Kenny Beats", joinphrase: "" },
    ]);
    deriveLocalEdges(db, credited);
    expect(personEdges(recordingOf(credited), "featured_artist")).toEqual(["Robyn", "Lykke Li", "Kenny Beats"]);

    expect(personEdges(derived({ artist: "JPEGMAFIA", title: "Song (feat. Danny Brown; Kenny Beats)" }), "featured_artist")).toEqual([
      "Danny Brown",
      "Kenny Beats",
    ]);
    // Nothing says these are two, so they stay one, as in an artist line.
    expect(personEdges(derived({ artist: "JPEGMAFIA", title: "Song (feat. Simon & Garfunkel)" }), "featured_artist")).toEqual([
      "Simon & Garfunkel",
    ]);
  });

  it("gives a guest named in both the title and the tags one edge", () => {
    const inArtist = derived({ artist: "JPEGMAFIA feat. Danny Brown", title: "Song (feat. Danny Brown)" });
    expect(linksTo(inArtist, "Danny Brown")).toEqual(["performed_by"]);

    const inArtists = derived({ artist: "JPEGMAFIA", title: "Song (feat. Danny Brown)", featuredArtists: ["Danny Brown"] });
    expect(linksTo(inArtists, "Danny Brown")).toEqual(["featured_artist"]);

    const theArtist = derived({ artist: "Danny Brown", title: "Song (with Danny Brown)" });
    expect(linksTo(theArtist, "Danny Brown")).toEqual(["performed_by"]);
  });

  it("leaves the title as tagged and writes no file", () => {
    const fileId = insertFile({ artist: "JPEGMAFIA", title: "Baby I'm Bleeding (feat. Danny Brown)" });
    db.prepare("UPDATE nodes SET title = ? WHERE id = ?").run("Baby I'm Bleeding (feat. Danny Brown)", recordingOf(fileId));
    const before = db.prepare("SELECT tags_raw, file_mtime FROM files WHERE id = ?").get(fileId);
    deriveLocalEdges(db, fileId);

    expect(db.prepare("SELECT title FROM nodes WHERE id = ?").get(recordingOf(fileId))).toEqual({
      title: "Baby I'm Bleeding (feat. Danny Brown)",
    });
    expect(db.prepare("SELECT tags_raw, file_mtime FROM files WHERE id = ?").get(fileId)).toEqual(before);
    expect(db.prepare("SELECT COUNT(*) AS n FROM tag_writes").get()).toEqual({ n: 0 });
  });

  // The rules an artist line splits by include #590's: names the library
  // already knows from some other line.
  it("splits a clause's guests on artists the library already knows", () => {
    derived({ artist: "Danny Brown", title: "Ain't It Funny" });
    derived({ artist: "Kenny Beats", title: "Still" });

    expect(personEdges(derived({ artist: "JPEGMAFIA", title: "Song (feat. Danny Brown & Kenny Beats)" }), "featured_artist")).toEqual([
      "Danny Brown",
      "Kenny Beats",
    ]);
    expect(personEdges(derived({ artist: "JPEGMAFIA", title: "Song feat. Danny Brown, Kenny Beats" }), "featured_artist")).toEqual([
      "Danny Brown",
      "Kenny Beats",
    ]);
  });

  it("makes a guest the title names alone an artist the library knows for other lines", () => {
    derived({ artist: "Cage The Elephant", title: "Cigarette Daydreams" });
    derived({ artist: "The Kills", title: "Doing It to Death (feat. Alison Mosshart)" });

    expect(personEdges(derived({ artist: "Cage The Elephant, Alison Mosshart" }), "performed_by")).toEqual([
      "Cage The Elephant",
      "Alison Mosshart",
    ]);
  });

  // As with two artist lines: a split the library made, in a title or not,
  // never makes a name known to another line.
  // Three titles, so each line derived still has two others naming him: the
  // one being derived has dropped its own edges, which alone would hide it.
  it("never rests a split on another title's split the library made", () => {
    const others = ["Kenny Beats", "Robyn", "Lykke Li"];
    for (const artist of others) derived({ artist, title: `${artist} Song` });
    const own = insertFile({ artist: "Danny Brown", title: "Ain't It Funny" });
    deriveLocalEdges(db, own);
    const songs = others.map((guest) => insertFile({ artist: "JPEGMAFIA", title: `Song (feat. Danny Brown & ${guest})` }));
    for (const fileId of songs) deriveLocalEdges(db, fileId);
    const guests = () => songs.map((fileId) => personEdges(recordingOf(fileId), "featured_artist"));
    expect(guests()).toEqual(others.map((guest) => ["Danny Brown", guest]));

    // His own record goes missing: only the splits still name him.
    db.prepare("UPDATE files SET missing_since = datetime('now') WHERE id = ?").run(own);
    for (const fileId of songs) deriveLocalEdges(db, fileId);

    expect(guests()).toEqual(others.map((guest) => [`Danny Brown & ${guest}`]));
  });

  it("re-derives a guest away when the title loses the clause", () => {
    const fileId = insertFile({ artist: "JPEGMAFIA", title: "Song (feat. Danny Brown)" });
    deriveLocalEdges(db, fileId);
    db.prepare("UPDATE files SET tags_raw = ? WHERE id = ?").run(JSON.stringify({ artist: "JPEGMAFIA", title: "Song" }), fileId);
    deriveLocalEdges(db, fileId);

    expect(personEdges(recordingOf(fileId), "featured_artist")).toEqual([]);
  });
});

function makeCredit(title: string): number {
  return (db.prepare("INSERT INTO nodes (type, title) VALUES ('credit', ?) RETURNING id").get(title) as { id: number }).id;
}

// Issue #273, cause 2: one person, one node.
describe("findOrCreatePerson", () => {
  it("puts a producer credit on the artist node of the same name", () => {
    const fileId = insertFile({ artist: "Bob Dylan", producer: ["bob dylan"] });
    deriveLocalEdges(db, fileId);

    expect(db.prepare("SELECT type, title FROM nodes WHERE type IN ('artist', 'credit')").all()).toEqual([
      { type: "artist", title: "Bob Dylan" },
    ]);
    expect(edgesFrom(recordingOf(fileId)).map((e) => e.type)).toEqual(["performed_by", "produced_by"]);
  });

  it("turns a credit node into the artist when that person performs, keeping its id and favourite", () => {
    const credit = makeCredit("Alison Mosshart");
    db.prepare("INSERT INTO favourites (node_id) VALUES (?)").run(credit);

    expect(findOrCreatePerson(db, "artist", "Alison Mosshart")).toBe(credit);
    expect(db.prepare("SELECT type FROM nodes WHERE id = ?").get(credit)).toEqual({ type: "artist" });
    expect(db.prepare("SELECT node_id FROM favourites").all()).toEqual([{ node_id: credit }]);
  });

  it("still makes a credit node for someone who is only ever credited", () => {
    const id = findOrCreatePerson(db, "credit", "Bob Johnston");
    expect(db.prepare("SELECT type FROM nodes WHERE id = ?").get(id)).toEqual({ type: "credit" });
    expect(findOrCreatePerson(db, "credit", "BOB JOHNSTON")).toBe(id);
  });
});

// The upgrade path: a library scanned before #273 has the joined node, and
// the evidence arrives later (enrich/artistCredit.ts).
describe("deriveRecordingEdges — retiring a joined node", () => {
  function joinedLibrary() {
    const fileId = insertFile({ artist: "Cage The Elephant, Alison Mosshart" });
    deriveLocalEdges(db, fileId);
    const recording = recordingOf(fileId);
    const joined = nodeNamed("artist", "Cage The Elephant, Alison Mosshart")!;
    return { fileId, recording, joined };
  }

  function addEvidence(fileId: number): void {
    const tags = JSON.parse(
      (db.prepare("SELECT tags_raw FROM files WHERE id = ?").get(fileId) as { tags_raw: string }).tags_raw,
    ) as Record<string, unknown>;
    db.prepare("UPDATE files SET tags_raw = ? WHERE id = ?").run(
      JSON.stringify({ ...tags, artists: ["Cage The Elephant", "Alison Mosshart"] }),
      fileId,
    );
  }

  it("hands the joined node's favourite, connections and position to the line's first artist", () => {
    const { fileId, recording, joined } = joinedLibrary();
    const beck = findOrCreatePerson(db, "artist", "Beck");
    db.prepare("INSERT INTO favourites (node_id) VALUES (?)").run(joined);
    db.prepare("INSERT INTO edges (from_node, to_node, type, source) VALUES (?, ?, 'personal', 'manual')").run(joined, beck);
    db.prepare(
      "INSERT INTO positions (node_id, granularity, seed_x, seed_y, user_x, user_y) VALUES (?, 'tracks', 1, 2, 3, 4)",
    ).run(joined);

    addEvidence(fileId);
    deriveRecordingEdges(db, recording);

    const cage = nodeNamed("artist", "Cage The Elephant")!;
    expect(db.prepare("SELECT id FROM nodes WHERE id = ?").get(joined)).toBeUndefined();
    expect(personEdges(recording, "performed_by")).toEqual(["Cage The Elephant", "Alison Mosshart"]);
    expect(db.prepare("SELECT node_id FROM favourites").all()).toEqual([{ node_id: cage }]);
    expect(db.prepare("SELECT from_node, to_node FROM edges WHERE source = 'manual'").all()).toEqual([
      { from_node: cage, to_node: beck },
    ]);
    expect(db.prepare("SELECT node_id, user_x, user_y FROM positions").all()).toEqual([
      { node_id: cage, user_x: 3, user_y: 4 },
    ]);
  });

  it("doesn't hand the artist what enrichment found under the joined name", () => {
    const { fileId, recording, joined } = joinedLibrary();
    db.prepare("INSERT INTO descriptions (node_id, body, source, found) VALUES (?, NULL, 'wikipedia', 0)").run(joined);
    db.prepare("INSERT INTO cover_art (node_id, source, hash) VALUES (?, 'artist_image', 'joined-photo')").run(joined);
    db.prepare("INSERT INTO cover_art (node_id, source, hash) VALUES (?, 'manual', 'chosen-by-user')").run(joined);
    db.prepare(
      "INSERT INTO field_provenance (node_id, field, value, source) VALUES (?, 'artist_mbid', NULL, 'musicbrainz')",
    ).run(joined);
    db.prepare("INSERT INTO enrich_jobs (node_id, job_type, status) VALUES (?, 'artist_image_lookup', 'done')").run(joined);

    addEvidence(fileId);
    deriveRecordingEdges(db, recording);

    const cage = nodeNamed("artist", "Cage The Elephant")!;
    expect(db.prepare("SELECT COUNT(*) AS n FROM descriptions").get()).toEqual({ n: 0 });
    expect(db.prepare("SELECT node_id, source FROM cover_art").all()).toEqual([{ node_id: cage, source: "manual" }]);
    expect(db.prepare("SELECT COUNT(*) AS n FROM field_provenance").get()).toEqual({ n: 0 });
    expect(db.prepare("SELECT COUNT(*) AS n FROM enrich_jobs").get()).toEqual({ n: 0 });
  });

  it("keeps the joined node while another recording still credits it without evidence", () => {
    const { fileId, recording, joined } = joinedLibrary();
    const other = insertFile({ artist: "Cage The Elephant, Alison Mosshart" });
    deriveLocalEdges(db, other);

    addEvidence(fileId);
    deriveRecordingEdges(db, recording);

    expect(personEdges(recording, "performed_by")).toEqual(["Cage The Elephant", "Alison Mosshart"]);
    expect(personEdges(recordingOf(other), "performed_by")).toEqual(["Cage The Elephant, Alison Mosshart"]);
    expect(db.prepare("SELECT id FROM nodes WHERE id = ?").get(joined)).toEqual({ id: joined });
  });

  it("leaves an artist alone when a tag edit, not a split, drops it", () => {
    const fileId = insertFile({ artist: "Foo" });
    deriveLocalEdges(db, fileId);
    const foo = nodeNamed("artist", "Foo")!;
    db.prepare("UPDATE files SET tags_raw = ? WHERE id = ?").run(JSON.stringify({ artist: "Bar" }), fileId);

    deriveLocalEdges(db, fileId);

    expect(db.prepare("SELECT id FROM nodes WHERE id = ?").get(foo)).toEqual({ id: foo });
  });
});

// Issue #281: recompute derives every file on its worker's connection while
// the request loop's can be deriving one too, so a file is derived whole or
// not at all, never half on top of the other's half.
describe("deriveLocalEdges — one transaction", () => {
  it("leaves the edges as they were when it fails part-way", () => {
    const fileId = insertFile({ artist: "The Beatles", album: "Abbey Road" });
    deriveLocalEdges(db, fileId);
    const recording = recordingOf(fileId);
    const before = edgesFrom(recording);
    expect(before.map((e) => e.type)).toEqual(["appears_on", "performed_by"]);

    db.exec(
      `CREATE TEMP TRIGGER fail_appears_on BEFORE INSERT ON edges WHEN NEW.type = 'appears_on'
       BEGIN SELECT RAISE(ABORT, 'boom'); END`,
    );
    expect(() => deriveLocalEdges(db, fileId)).toThrow("boom");
    expect(edgesFrom(recording)).toEqual(before);
  });
});

// Issue #466: an artist from a tag is found by match/artistLookup.ts's
// rule, as a band-membership answer's artist is.
describe("deriveLocalEdges — artist names that differ only by 'The'", () => {
  function performerOf(fileId: number): number {
    deriveLocalEdges(db, fileId);
    const row = db
      .prepare(
        `SELECT e.to_node AS id FROM edges e JOIN files f ON f.recording_node_id = e.from_node
          WHERE f.id = ? AND e.type = 'performed_by' ORDER BY e.id LIMIT 1`,
      )
      .get(fileId) as { id: number };
    return row.id;
  }

  function artistTitles(): string[] {
    return (db.prepare("SELECT title FROM nodes WHERE type = 'artist' ORDER BY id").all() as { title: string }[]).map(
      (r) => r.title,
    );
  }

  function giveMbid(nodeId: number, mbid: string): void {
    db.prepare(
      "INSERT INTO field_provenance (node_id, field, value, source, confidence) VALUES (?, 'artist_mbid', ?, 'musicbrainz', 0.9)",
    ).run(nodeId, mbid);
  }

  it("makes 'Traveling Wilburys' in one file and 'The Traveling Wilburys' in another one artist", () => {
    const first = performerOf(insertFile({ artist: "The Traveling Wilburys", album: "Vol. 1" }));
    const second = performerOf(insertFile({ artist: "Traveling Wilburys", album: "Vol. 3" }));
    const third = performerOf(insertFile({ artist: "the traveling wilburys ", album: "Collection" }));

    expect(second).toBe(first);
    expect(third).toBe(first);
    expect(artistTitles()).toEqual(["The Traveling Wilburys"]);
  });

  it("keeps them two artists when the file's MusicBrainz artist id and the node's differ", () => {
    const tagged = performerOf(insertFile({ artist: "The Doors", album: "L.A. Woman" }));
    giveMbid(tagged, "mbid-the-doors");

    const other = performerOf(insertFile({ artist: "Doors", album: "Tribute", mbArtistId: "mbid-tribute-act" }));
    const same = performerOf(insertFile({ artist: "Doors", album: "Strange Days", mbArtistId: "mbid-the-doors" }));

    expect(other).not.toBe(tagged);
    expect(same).toBe(tagged);
    expect(artistTitles()).toEqual(["The Doors", "Doors"]);
  });

  it("doesn't read the tag's MusicBrainz id against anyone but a credit's only artist", () => {
    // The id is the first credited artist's, so it says nothing about
    // "Doors" in a credit that names two.
    const tagged = performerOf(insertFile({ artist: "The Doors", album: "L.A. Woman" }));
    giveMbid(tagged, "mbid-the-doors");

    performerOf(insertFile({ artist: "Jim Morrison; Doors", album: "An American Prayer", mbArtistId: "mbid-jim" }));

    expect(artistTitles()).toEqual(["The Doors", "Jim Morrison"]);
  });

  it("lands a producer credit on the artist whose name differs only by 'The'", () => {
    const band = performerOf(insertFile({ artist: "The Traveling Wilburys", album: "Vol. 1" }));
    const fileId = insertFile({ artist: "Roy Orbison", album: "Mystery Girl", producer: ["Traveling Wilburys"] });
    deriveLocalEdges(db, fileId);

    const producer = db
      .prepare(
        `SELECT e.to_node AS id FROM edges e JOIN files f ON f.recording_node_id = e.from_node
          WHERE f.id = ? AND e.type = 'produced_by'`,
      )
      .get(fileId) as { id: number };
    expect(producer.id).toBe(band);
  });
});

// Issue #383: the Tracks table reads a track's artist, album and format from
// its recordings row. A file derived on its own (the watcher, a rescan, a tag
// write) brings them up to date with its edges, as reading them from the
// edges always did; a pass leaves them to the recompute it ends in.
describe("deriveLocalEdges — the track's stored keys", () => {
  const keysOf = (fileId: number) =>
    db
      .prepare(
        `SELECT r.artist_node_id AS artist, album.title AS album, r.format
         FROM files f JOIN recordings r ON r.node_id = f.recording_node_id
         LEFT JOIN nodes album ON album.id = r.album_node_id
         WHERE f.id = ?`,
      )
      .get(fileId) as { artist: number | null; album: string | null; format: string | null };

  it("follow a file's tags as soon as it's derived on its own", () => {
    const fileId = insertFile({ artist: "Foo", album: "First" });
    db.prepare("UPDATE files SET format = 'FLAC' WHERE id = ?").run(fileId);
    deriveLocalEdges(db, fileId);
    expect(keysOf(fileId)).toEqual({ artist: nodeNamed("artist", "Foo")!, album: "First", format: "FLAC" });

    db.prepare("UPDATE files SET tags_raw = ?, format = 'MPEG' WHERE id = ?").run(JSON.stringify({ artist: "Bar", album: "Second" }), fileId);
    deriveLocalEdges(db, fileId);
    expect(keysOf(fileId)).toEqual({ artist: nodeNamed("artist", "Bar")!, album: "Second", format: "MPEG" });
  });

  it("are left to the recompute in a pass", () => {
    const fileId = insertFile({ artist: "Foo", album: "First" });
    deriveLocalEdges(db, fileId, new AlbumFolders(db));
    expect(keysOf(fileId)).toEqual({ artist: null, album: null, format: null });
  });
});
