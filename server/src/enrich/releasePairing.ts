import type { MbReleaseTrack } from "./mbClient.js";

/* Issue #594: which of an album's files is which track of a release the
 * owner set by hand. Each file goes by its disc and track number first, and
 * a pairing by number only stands when the title or the length agrees with
 * the release's track, so a file numbered wrong isn't given a stranger's
 * recording. A file with no number, or whose number didn't hold, goes by
 * its title, and then the length has to agree too where both are known. The
 * review shows every file it placed, every file it couldn't with why, and
 * the release's tracks no file took.
 *
 * Unlike assignTracks (releaseMatch.ts), which pairs an automatic album
 * match by number alone, nothing here is written until the owner has seen
 * the pairing, and the checks are there so that what they see is right. */

export type AlbumFile = {
  fileId: number;
  title: string;
  discNo: number | null;
  trackNo: number | null;
  durationMs: number | null;
};

export type PlacedFile = {
  fileId: number;
  track: MbReleaseTrack;
  /** How it was placed: by its numbers, or by its title. */
  by: "number" | "title";
  titleAgrees: boolean;
  /** The file's length less the release track's, when both are known. */
  lengthDeltaMs: number | null;
};
export type UnplacedFile = { fileId: number; reason: string };
export type Pairing = { placed: PlacedFile[]; unplaced: UnplacedFile[]; missing: MbReleaseTrack[] };

/** How far a file's length may be from the release track's and still be
 *  the same recording. Rips and MusicBrainz's lengths usually agree within
 *  a second or two; a different edit or a live take is further off. */
export const LENGTH_TOLERANCE_MS = 5_000;

// Case, accents, punctuation, and "&" against "and" make no difference.
function fold(title: string): string {
  return title
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/['’]/g, "")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

// A title without the qualifiers taggers and releases add and drop:
// "(Remastered 2009)", "[Live]", " - 2019 Mix".
function bare(title: string): string {
  return title.replace(/\s*[([][^)\]]*[)\]]/g, "").replace(/\s+[-–—]\s+.*$/, "");
}

export function titlesAgree(file: string, release: string | null | undefined): boolean {
  if (!release) return false;
  if (fold(file) === fold(release)) return true;
  const a = fold(bare(file));
  return a !== "" && a === fold(bare(release));
}

function lengthDelta(file: AlbumFile, track: MbReleaseTrack): number | null {
  return file.durationMs != null && track.durationMs != null ? file.durationMs - track.durationMs : null;
}

function lengthAgrees(delta: number | null): boolean {
  return delta != null && Math.abs(delta) <= LENGTH_TOLERANCE_MS;
}

export function formatLength(ms: number | null | undefined): string {
  if (ms == null) return "an unknown length";
  const seconds = Math.round(ms / 1000);
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}

/** "track 3", or "track 3 on disc 2" on a release of more than one disc. */
function trackWords(disc: number, position: number, discs: number): string {
  return discs > 1 ? `track ${position} on disc ${disc}` : `track ${position}`;
}

export function pairAlbumWithRelease(files: readonly AlbumFile[], tracks: readonly MbReleaseTrack[], mediumCount: number): Pairing {
  const discs = Math.max(mediumCount, new Set(tracks.map((t) => t.mediumPosition)).size, 1);
  const byDiscAndPosition = new Map(tracks.map((t) => [`${t.mediumPosition}:${t.position}`, t]));
  const byAbsolute = new Map(tracks.map((t) => [t.absolutePosition, t]));
  const taken = new Set<MbReleaseTrack>();
  const placed: PlacedFile[] = [];
  const reasons = new Map<number, string>();

  // A file with no disc number on a release of several discs can only go by
  // a running number (1 to 24 across two discs of 12), and only when no two
  // such files share one: numbers that start again on each disc can't say
  // which disc a file is on.
  const discless = files.filter((f) => f.discNo == null && f.trackNo != null);
  const runningNumbers = discs === 1 || new Set(discless.map((f) => f.trackNo)).size === discless.length;

  const numbered = (file: AlbumFile): MbReleaseTrack | undefined => {
    if (file.trackNo == null) return undefined;
    const disc = file.discNo ?? (discs === 1 ? 1 : null);
    const onDisc = disc != null ? byDiscAndPosition.get(`${disc}:${file.trackNo}`) : undefined;
    if (onDisc) return onDisc;
    // A set numbered straight through, its files all tagged disc 1 or with
    // no disc at all.
    if ((disc == null && runningNumbers) || disc === 1) return byAbsolute.get(file.trackNo);
    return undefined;
  };

  const place = (file: AlbumFile, track: MbReleaseTrack, by: PlacedFile["by"]) => {
    taken.add(track);
    placed.push({ fileId: file.fileId, track, by, titleAgrees: titlesAgree(file.title, track.title), lengthDeltaMs: lengthDelta(file, track) });
  };

  // By number, those whose title agrees first, so a file numbered the same
  // as another doesn't take the track from the one that's really it. Then
  // those whose length agrees though the title doesn't: a title tagged in
  // another language, or with the featured artist written into it.
  const left = new Set(files);
  for (const accept of [(f: AlbumFile, t: MbReleaseTrack) => titlesAgree(f.title, t.title), (f: AlbumFile, t: MbReleaseTrack) => lengthAgrees(lengthDelta(f, t))]) {
    for (const file of [...left]) {
      const track = numbered(file);
      if (!track || taken.has(track) || !accept(file, track)) continue;
      place(file, track, "number");
      left.delete(file);
    }
  }

  // By title, among the tracks nothing has taken, the nearest length first.
  for (const file of [...left]) {
    const candidates = tracks
      .filter((t) => !taken.has(t) && titlesAgree(file.title, t.title))
      .sort((a, b) => Math.abs(lengthDelta(file, a) ?? 0) - Math.abs(lengthDelta(file, b) ?? 0));
    const track = candidates.find((t) => {
      const delta = lengthDelta(file, t);
      return delta == null || lengthAgrees(delta);
    });
    if (track) {
      place(file, track, "title");
      left.delete(file);
      continue;
    }
    reasons.set(file.fileId, whyNot(file, numbered(file), candidates[0], taken, discs));
  }

  return {
    placed,
    unplaced: files.filter((f) => left.has(f)).map((f) => ({ fileId: f.fileId, reason: reasons.get(f.fileId) ?? "" })),
    missing: tracks.filter((t) => !taken.has(t)),
  };
}

// Why a file wasn't placed, in words the review shows under its name.
function whyNot(
  file: AlbumFile,
  byNumber: MbReleaseTrack | undefined,
  byTitle: MbReleaseTrack | undefined,
  taken: Set<MbReleaseTrack>,
  discs: number,
): string {
  if (byTitle) {
    return `“${byTitle.title}” on the release is ${formatLength(byTitle.durationMs)}, and this file is ${formatLength(file.durationMs)}`;
  }
  if (byNumber && taken.has(byNumber)) {
    return `Another file is ${trackWords(byNumber.mediumPosition, byNumber.position, discs)}`;
  }
  if (byNumber) {
    return `${capitalise(trackWords(byNumber.mediumPosition, byNumber.position, discs))} on the release is “${byNumber.title ?? "untitled"}” (${formatLength(byNumber.durationMs)}), and this file is “${file.title}” (${formatLength(file.durationMs)})`;
  }
  if (file.trackNo != null && file.discNo == null && discs > 1 && !file.title) return "It has no disc number or title to go by";
  if (file.trackNo != null && file.discNo == null && discs > 1) return `No track on the release is called “${file.title}”, and it has no disc number`;
  if (file.trackNo != null) {
    return `The release has no ${trackWords(file.discNo ?? 1, file.trackNo, discs)}, and no track called “${file.title}”`;
  }
  return `No track on the release is called “${file.title}”`;
}

function capitalise(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}
