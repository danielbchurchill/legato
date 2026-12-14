import { describe, expect, it } from "bun:test";
import {
  bpmScore,
  closenessOf,
  foldGenre,
  genreScore,
  genresOf,
  inPlayingOrder,
  profileOf,
  SAME_ARTIST_RUN,
  UNKNOWN,
  yearScore,
  type Scored,
} from "./score.js";

describe("genres, folded", () => {
  it("compares after folding case, accents, punctuation and & against and", () => {
    expect(foldGenre("Rock & Roll")).toBe(foldGenre("rock and roll"));
    expect(foldGenre("Hip-Hop")).toBe(foldGenre("hip hop"));
    expect(foldGenre("R&B")).toBe(foldGenre("R and B"));
    expect(foldGenre("Música Popular")).toBe(foldGenre("musica popular"));
    expect(foldGenre("Rock")).not.toBe(foldGenre("Pop"));
  });

  it("reads a file's genres, each part of a joined one on its own", () => {
    expect(genresOf('["Folk; Rock", "Rock"]')).toEqual(["folk", "rock"]);
    expect(genresOf('["Folk/Rock & Roll"]')).toEqual(["folk", "rockandroll"]);
    expect(genresOf(null)).toEqual([]);
    expect(genresOf("not json")).toEqual([]);
  });
});

describe("a score's parts", () => {
  const track = profileOf([{ genres: ["rock"], year: 1971, bpm: 120 }]);

  it("closeness falls with each line further than the nearest, and is nothing where the lines don't reach", () => {
    expect(closenessOf(2, 2)).toBe(1);
    expect(closenessOf(4, 2)).toBe(0.5);
    expect(closenessOf(3, 1)).toBe(0.5);
    expect(closenessOf(null, 2)).toBe(0);
  });

  it("genre: a match, a miss, and halfway where either side has none", () => {
    expect(genreScore(track, ["rock"])).toBe(1);
    expect(genreScore(track, ["jazz"])).toBe(0);
    expect(genreScore(track, [])).toBe(UNKNOWN);
    expect(genreScore(profileOf([{ genres: [], year: null, bpm: null }]), ["rock"])).toBe(UNKNOWN);
  });

  it("an album's or an artist's genres count by how many of its tracks have them", () => {
    const album = profileOf([
      { genres: ["rock"], year: 1971, bpm: null },
      { genres: ["rock"], year: 1971, bpm: null },
      { genres: ["folk"], year: 1971, bpm: null },
    ]);
    expect(genreScore(album, ["rock"])).toBe(1);
    expect(genreScore(album, ["folk"])).toBe(0.5);
  });

  it("year: nearer scores more, ten years apart nothing, and halfway where either side has none", () => {
    expect(yearScore(track, 1971)).toBe(1);
    expect(yearScore(track, 1976)).toBe(0.5);
    expect(yearScore(track, 1985)).toBe(0);
    expect(yearScore(track, null)).toBe(UNKNOWN);
  });

  it("BPM only where both tracks are tagged", () => {
    expect(bpmScore(track, 120)).toBe(1);
    expect(bpmScore(track, 145)).toBe(0);
    expect(bpmScore(track, null)).toBe(UNKNOWN);
    expect(bpmScore(track, 0)).toBe(UNKNOWN);
    expect(bpmScore(profileOf([{ genres: [], year: null, bpm: null }]), 120)).toBe(UNKNOWN);
  });
});

describe("the playing order", () => {
  const scored = (id: number, artist: number | null, score: number): Scored => ({ id, artist, score });
  const runs = (order: Scored[]) => {
    let longest = 0;
    let count = 0;
    let last: number | null = null;
    for (const s of order) {
      count = s.artist != null && s.artist === last ? count + 1 : 1;
      last = s.artist;
      longest = Math.max(longest, count);
    }
    return longest;
  };

  it("plays best first, never more than two in a row by one artist while anyone else is left", () => {
    const candidates = [
      ...Array.from({ length: 10 }, (_, i) => scored(i + 1, 1, 0.9 - i * 0.01)),
      scored(20, 2, 0.5),
      scored(21, 2, 0.4),
      scored(22, 3, 0.3),
    ];
    const { order } = inPlayingOrder(candidates, 100);
    expect(order.map((s) => s.id)).toEqual([1, 2, 20, 3, 4, 21, 5, 6, 22, 7, 8, 9, 10]);
    expect(runs(order.slice(0, 9))).toBeLessThanOrEqual(SAME_ARTIST_RUN);
  });

  it("with nobody else left, the rest play in order", () => {
    const { order } = inPlayingOrder([scored(1, 1, 0.9), scored(2, 1, 0.8), scored(3, 1, 0.7), scored(4, 1, 0.6)], 10);
    expect(order.map((s) => s.id)).toEqual([1, 2, 3, 4]);
  });

  it("carries the run on from what played before, and stops at its limit", () => {
    const { order, run } = inPlayingOrder([scored(1, 1, 0.9), scored(2, 2, 0.1)], 1, { artist: 1, count: 2 });
    expect(order.map((s) => s.id)).toEqual([2]);
    expect(run).toEqual({ artist: 2, count: 1 });
  });

  it("doesn't hold back a track with no artist", () => {
    const { order } = inPlayingOrder(
      [scored(1, null, 0.9), scored(2, null, 0.8), scored(3, null, 0.7), scored(4, 1, 0.1)],
      10,
    );
    expect(order.map((s) => s.id)).toEqual([1, 2, 3, 4]);
  });
});
