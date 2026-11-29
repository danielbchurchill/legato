import { describe, expect, it } from "bun:test";
import {
  collisions,
  findReleases,
  folderName,
  keptFiles,
  matchKey,
  parseFolderName,
  place,
  relativeToRelease,
  walkOrder,
  type ChosenFolder,
  type FileTags,
  type Release,
} from "./plan.js";

// The cases the maintainer's private copy script was written against
// (#529), ported from its unittest suite, plus what the server adds.

type Entry = string | [string, FileTags];

function chosen(name: string, ...entries: Entry[]): ChosenFolder {
  return {
    name,
    files: entries.map((entry) => (typeof entry === "string" ? { path: entry, size: 1 } : { path: entry[0], size: 1, tags: entry[1] })),
  };
}

function tagged(paths: string[], tags: FileTags): Entry[] {
  return paths.map((path) => [path, tags] as Entry);
}

function layout(release: Release): string[] {
  return release.files.map((file) => relativeToRelease(release, file)).sort();
}

const none = () => {
  throw new Error("asked the server about an album folder that doesn't exist");
};

describe("finding albums", () => {
  it("keeps a flat album's side files and drops junk", () => {
    const folder = chosen(
      "Days",
      ...tagged(["01. Song.flac", "02. Song.flac", "Cover.jpg", "Days.cue"], { artist: "The Mountain Goats", album: "Days" }),
      ".DS_Store",
      "._01. Song.flac",
      "Torrent_downloaded_from_example.txt",
      "Thumbs.db",
    );
    const [release, ...rest] = findReleases(folder, 0);
    expect(rest).toEqual([]);
    expect(layout(release!)).toEqual(["01. Song.flac", "02. Song.flac", "Cover.jpg", "Days.cue"]);
    expect([release!.artist, release!.album]).toEqual(["The Mountain Goats", "Days"]);
  });

  it("keeps disc folders inside their album", () => {
    const folder = chosen(
      "Downloads",
      ...tagged(["Wildflowers/CD1/01 - Wildflowers.flac", "Wildflowers/CD2/01 - Something.flac", "Wildflowers/Disc 3/01.flac"], {
        artist: "Tom Petty",
        album: "Wildflowers & All The Rest",
      }),
      "Wildflowers/folder.jpg",
      "Wildflowers/CD1/cover.jpg",
    );
    const releases = findReleases(folder, 0);
    expect(releases.map((r) => r.source)).toEqual(["Wildflowers"]);
    expect(layout(releases[0]!)).toEqual([
      "CD1/01 - Wildflowers.flac",
      "CD1/cover.jpg",
      "CD2/01 - Something.flac",
      "Disc 3/01.flac",
      "folder.jpg",
    ]);
  });

  it("copies a chosen folder of disc folders as one album", () => {
    const folder = chosen(
      "Past Masters",
      ...tagged(["Disc 1/01 Love Me Do.flac", "Disc 2/01 Day Tripper.flac"], { artist: "The Beatles", album: "Past Masters" }),
    );
    const releases = findReleases(folder, 0);
    expect(releases.map((r) => r.source)).toEqual([""]);
    expect(layout(releases[0]!)).toEqual(["Disc 1/01 Love Me Do.flac", "Disc 2/01 Day Tripper.flac"]);
  });

  it("keeps a bonus folder with tracks inside the album, named by the album's own tracks", () => {
    const folder = chosen(
      "Downloads",
      ["Beat the Champ/01 - Southwestern Territory.flac", { artist: "The Mountain Goats", album: "Beat the Champ" }],
      ["Beat the Champ/Blood Capsules 12-inch/01 - Blood Capsules.flac", { artist: "The Mountain Goats", album: "Blood Capsules" }],
      "Beat the Champ/Spectrograms/01.png",
    );
    const [release, ...rest] = findReleases(folder, 0);
    expect(rest).toEqual([]);
    expect(release!.album).toBe("Beat the Champ");
    expect(layout(release!)).toContain("Blood Capsules 12-inch/01 - Blood Capsules.flac");
    expect(layout(release!)).toContain("Spectrograms/01.png");
  });

  it("finds one album per subfolder of an artist's folder", () => {
    const folder = chosen(
      "Fiona Apple",
      ["Tidal/01. Sleep to Dream.flac", { artist: "Fiona Apple", album: "Tidal" }],
      ["Fetch The Bolt Cutters/01. I Want You To Love Me.flac", { artist: "Fiona Apple", album: "Fetch The Bolt Cutters" }],
      "artist.jpg",
    );
    expect(
      findReleases(folder, 0)
        .map((r) => r.album)
        .sort(),
    ).toEqual(["Fetch The Bolt Cutters", "Tidal"]);
  });

  it("makes one album of one split across plain folders", () => {
    const folder = chosen(
      "Downloads",
      ...tagged(["Set/Part One/01.flac", "Set/Part Two/01.flac"], { artist: "Bruce Cockburn", album: "Live" }),
      "Set/booklet.pdf",
    );
    const releases = findReleases(folder, 0);
    expect(releases.map((r) => r.source)).toEqual(["Set"]);
    expect(layout(releases[0]!)).toEqual(["Part One/01.flac", "Part Two/01.flac", "booklet.pdf"]);
  });

  it("leaves a split album beside other albums for the person to sort out", () => {
    const folder = chosen("Downloads", ...tagged(["Part One/01.flac", "Part Two/01.flac"], { artist: "Bruce Cockburn", album: "Live" }), [
      "Other/01.flac",
      { artist: "Fiona Apple", album: "Tidal" },
    ]);
    const releases = findReleases(folder, 0);
    expect(releases).toHaveLength(3);
    expect(collisions(place(releases, new Map(), none))).toHaveLength(1);
  });

  it("drops whole junk folders, the scanner's included", () => {
    const folder = chosen("Days", ["01.flac", { artist: "A", album: "B" }], "@eaDir/01.flac/SYNOFILE_THUMB_M.jpg", ".AppleDouble/x");
    expect(keptFiles(folder.files).map((f) => f.path)).toEqual(["01.flac"]);
  });

  it("walks a folder's own files before its subfolders'", () => {
    const paths = ["b/x.flac", "a.flac", "a/z.flac", "c.flac", "a/b/y.flac"];
    expect([...paths].sort(walkOrder)).toEqual(["a.flac", "c.flac", "a/z.flac", "a/b/y.flac", "b/x.flac"]);
  });
});

describe("naming", () => {
  it("prefers the album artist to the track artists", () => {
    const folder = chosen(
      "Downloads",
      ["A/01.flac", { artist: "JPEGMAFIA", albumArtist: "JPEGMAFIA", album: "SCARING THE HOES" }],
      ["A/02.flac", { artist: "JPEGMAFIA feat. Danny Brown", albumArtist: "JPEGMAFIA", album: "SCARING THE HOES" }],
    );
    const [release] = findReleases(folder, 0);
    expect(release!.artist).toBe("JPEGMAFIA");
    expect(release!.notes).toEqual([]);
  });

  it("counts featured artists as the main artist", () => {
    const folder = chosen(
      "Downloads",
      ...tagged(["A/01.flac", "A/02.flac"], { artist: "Genesis Owusu", album: "STRUGGLER" }),
      ["A/03.flac", { artist: "Genesis Owusu feat. Kirin J Callinan", album: "STRUGGLER" }],
      ["A/04.flac", { artist: "Genesis Owusu;Kirin J Callinan", album: "STRUGGLER" }],
    );
    expect(findReleases(folder, 0)[0]!.artist).toBe("Genesis Owusu");
  });

  it("files a compilation with no album artist under Various Artists, with a note", () => {
    const folder = chosen(
      "Downloads",
      ["A/01.flac", { artist: "One", album: "Mix" }],
      ["A/02.flac", { artist: "Two", album: "Mix" }],
      ["A/03.flac", { artist: "Three", album: "Mix" }],
    );
    const [release] = findReleases(folder, 0);
    expect(release!.artist).toBe("Various Artists");
    expect(release!.notes.length).toBeGreaterThan(0);
  });

  it("names untagged files from their folder, and says so", () => {
    const folder = chosen("Downloads", "The Mountain Goats - Days [2026] [Hi-Res] [FLAC-24Bit]-Sc4r3cr0w/01.flac");
    const [release] = findReleases(folder, 0);
    expect([release!.artist, release!.album]).toEqual(["The Mountain Goats", "Days"]);
    expect(release!.notes).toHaveLength(2);
  });

  it("names an untagged chosen folder from its own name", () => {
    const [release] = findReleases(chosen("Bob Dylan - 1966 - Blonde On Blonde", "01.flac"), 0);
    expect([release!.artist, release!.album]).toEqual(["Bob Dylan", "Blonde On Blonde"]);
  });

  it("reads artist and album out of folder names", () => {
    const cases: Record<string, [string, string]> = {
      "The Mountain Goats - Days [2026] [Hi-Res] [FLAC-24Bit]-Sc4r3cr0w": ["The Mountain Goats", "Days"],
      "2015 - Beat the Champ": ["", "Beat the Champ"],
      "Bob Dylan - 1966 - Blonde On Blonde": ["Bob Dylan", "Blonde On Blonde"],
      "Melophobia (2013) [FLAC]": ["", "Melophobia"],
      "Tidal (24bit-96kHz)": ["", "Tidal"],
      "Greatest Hits (1970-2020)": ["", "Greatest Hits (1970-2020)"],
      "Wildflowers & All The Rest (Deluxe)": ["", "Wildflowers & All The Rest (Deluxe)"],
      "Cage_The_Elephant-Thank_You_Happy_Birthday-2011-FLAC": ["Cage The Elephant", "Thank You Happy Birthday"],
      Revolver: ["", "Revolver"],
    };
    for (const [name, expected] of Object.entries(cases)) expect([name, parseFolderName(name)]).toEqual([name, expected]);
  });

  it("makes names safe the way real libraries already have them", () => {
    expect(folderName("SCARING THE HOES: DLC PACK", "x")).toBe("SCARING THE HOES_ DLC PACK");
    expect(folderName("AC/DC", "x")).toBe("AC_DC");
    expect(folderName("...And Justice for All", "x")).toBe("And Justice for All");
    expect(folderName("  Help!  ", "x")).toBe("Help!");
    expect(folderName("...", "Unknown Album")).toBe("Unknown Album");
    expect(new TextEncoder().encode(folderName("é".repeat(300), "x")).length).toBeLessThanOrEqual(200);
  });

  it("composes decomposed names, so two spellings of é share a folder", () => {
    expect(folderName("Café", "x")).toBe("Café");
    expect(matchKey("Café")).toBe(matchKey("CAFÉ"));
  });
});

describe("placing", () => {
  it("keeps the library's spelling of folders that already exist", () => {
    const folder = chosen(
      "Downloads",
      ...tagged(["A/01 - Evergreen.flac", "A/02 - Mind Over Matter.flac"], { artist: "Young The Giant", album: "Mind over Matter" }),
    );
    const survey = new Map([
      ["Young the Giant", ["Mind Over Matter"]],
      ["Fiona Apple", ["Tidal"]],
    ]);
    const asked: string[] = [];
    const [release] = place(findReleases(folder, 0), survey, (destination) => {
      asked.push(destination);
      return ["01 - Evergreen.flac", "cover.jpg"];
    });
    expect(`${release!.artistDir}/${release!.albumDir}`).toBe("Young the Giant/Mind Over Matter");
    expect(release!.artistExists && release!.albumExists).toBe(true);
    expect(asked).toEqual(["Young the Giant/Mind Over Matter"]);
    expect(release!.files.filter((f) => !release!.onServer.has(relativeToRelease(release!, f))).map((f) => f.path)).toEqual([
      "A/02 - Mind Over Matter.flac",
    ]);
  });

  it("matches a curly apostrophe to a straight one", () => {
    const folder = chosen("Downloads", ["A/01.m4a", { artist: "Cage The Elephant", album: "Tell Me I’m Pretty" }]);
    const [release] = place(findReleases(folder, 0), new Map([["Cage The Elephant", ["Tell Me I'm Pretty"]]]), () => []);
    expect(release!.albumDir).toBe("Tell Me I'm Pretty");
  });

  it("gives a new artist a new folder without asking what's in it", () => {
    const folder = chosen("Downloads", ["A/01.flac", { artist: "Pussy Riot", album: "MATRIARCHY NOW" }]);
    const [release] = place(findReleases(folder, 0), new Map([["Fiona Apple", ["Tidal"]]]), none);
    expect(`${release!.artistDir}/${release!.albumDir}`).toBe("Pussy Riot/MATRIARCHY NOW");
    expect(release!.artistExists).toBe(false);
    expect(release!.onServer.size).toBe(0);
  });

  it("matches files already in the library whatever their Unicode form", () => {
    const folder = chosen("Downloads", ["A/01 - Café.flac", { artist: "X", album: "Y" }]);
    const [release] = place(findReleases(folder, 0), new Map([["X", ["Y"]]]), () => ["01 - Café.flac"]);
    expect(release!.onServer.has(relativeToRelease(release!, release!.files[0]!))).toBe(true);
  });

  it("doesn't count a skipped album as a collision", () => {
    const folders = [chosen("One", ["01.flac", { artist: "X", album: "Y" }]), chosen("Two", ["01.flac", { artist: "X", album: "Y" }])];
    const releases = folders.flatMap((folder, index) => findReleases(folder, index));
    expect(collisions(place(releases, new Map(), none))).toEqual([[0, 1]]);
    expect(collisions(place(releases, new Map(), none, (r) => r.folder === 1))).toEqual([]);
  });
});
