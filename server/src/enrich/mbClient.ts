// Required by MusicBrainz's API usage policy: a real UA identifying the
// application plus contact info, not a browser-spoofed or generic string.
// Exported so coverArchive.ts's Cover Art Archive requests (same MetaBrainz
// Foundation, separate service, no shared rate limit) send the same
// courtesy identification rather than inventing a second UA string.
export const USER_AGENT = "Legato/0.1.0 (hello@legato.fm)";
const API_ROOT = "https://musicbrainz.org/ws/2";

// MusicBrainz rate-limits by IP at roughly 1 req/sec — this throttle is
// process-global (module-level, not per-call) since every enrichment
// request in this server shares the same limit regardless of which job
// triggered it.
const MIN_INTERVAL_MS = 1100;
let lastRequestAt = 0;

async function throttle(): Promise<void> {
  const wait = lastRequestAt + MIN_INTERVAL_MS - Date.now();
  if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
  lastRequestAt = Date.now();
}

// One recording can appear on several distinct releases (a studio LP, a
// live bootleg, a box set...) — textSearch.ts scores each and takes the
// best match, the same way Picard weighs every release a recording
// belongs to rather than picking one arbitrarily.
export type MbReleaseCandidate = {
  title: string | null;
  releaseType: string | null; // release-group's primary-type: "Album", "Live", "Compilation", ...
  date: string | null;
  trackCount: number | null; // the medium's own track-count, not summed across discs
  trackNo: number | null;
};

// Issue #273: who MusicBrainz credits a recording to, artist by artist, with
// the text joining each to the next ("Cage the Elephant" + ", " + "Alison
// Mosshart"). `name` is the name as credited, `artist` the artist's own,
// which can differ ("Beyonce" credited, "Beyoncé" the artist). It's the
// evidence that splits a tag line joined by "," or "&" (match/evidence.ts).
export type MbArtistCredit = { name: string; artist: string; joinphrase: string }[];

type RawArtistCredit = {
  name?: string;
  joinphrase?: string;
  artist?: { id?: string; name?: string; genres?: RawGenre[] };
}[];

// #678: a genre MusicBrainz lists for an artist, a release group or a
// release, with how many people voted for it. `inc=genres` asks for them,
// and on a release lookup it brings the release group's and each credited
// artist's as well, at no extra request. Its names are MusicBrainz's own
// list ("post-punk", "alternative rock"), lower case.
export type MbGenre = { name: string; count: number };

type RawGenre = { name?: string; count?: number };

/** A `genres` list, most votes first, or undefined when the answer carried
 *  none: a list MusicBrainz didn't send isn't a list of no genres. */
export function parseGenres(raw: RawGenre[] | undefined): MbGenre[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  return raw
    .flatMap((g) =>
      typeof g.name === "string" && g.name.trim() !== ""
        ? [{ name: g.name.trim(), count: typeof g.count === "number" && g.count > 0 ? g.count : 1 }]
        : [],
    )
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
}

/** What a lookup carried genres for, besides what it was asked: called with
 *  the entity's own list when the answer had one. */
export type OnGenres = (genres: MbGenre[]) => void;

// Issue #594: the MusicBrainz IDs of the artists a credit names, in credit
// order, which a match made by hand writes into the files.
function artistCreditIds(raw: RawArtistCredit | undefined): string[] {
  return (raw ?? []).flatMap((entry) => (entry.artist?.id ? [entry.artist.id] : []));
}

// The credit as printed, "Simon & Garfunkel", for the review to show.
function artistCreditText(raw: RawArtistCredit | undefined): string | null {
  const text = (raw ?? []).map((entry) => `${entry.name ?? entry.artist?.name ?? ""}${entry.joinphrase ?? ""}`).join("");
  return text.trim() || null;
}

export function parseArtistCredit(raw: RawArtistCredit | undefined): MbArtistCredit | null {
  const credit = (raw ?? []).flatMap((entry) => {
    const name = entry.name ?? entry.artist?.name;
    return name ? [{ name, artist: entry.artist?.name ?? name, joinphrase: entry.joinphrase ?? "" }] : [];
  });
  return credit.length > 0 ? credit : null;
}

export type MbRecordingCandidate = {
  mbid: string;
  score: number;
  title: string;
  artist: string | null;
  // Optional so a candidate built by hand in a spec doesn't need one.
  artistCredit?: MbArtistCredit | null;
  durationMs: number | null;
  releases: MbReleaseCandidate[];
};

export type RecordingSearchInput = {
  artist: string;
  title: string;
  album?: string | null;
  trackNo?: number | null;
  totalTracks?: number | null;
  date?: string | null; // a full date string; only the leading year feeds the query
};

function escapeLucene(value: string): string {
  // MusicBrainz search queries are Lucene syntax — escape characters that
  // would otherwise break the query or let user-derived tag text (not
  // actually untrusted here, but still arbitrary strings) act as syntax.
  return value.replace(/([+\-&|!(){}[\]^"~*?:\\/])/g, "\\$1");
}

function extractYear(dateStr: string | null | undefined): number | null {
  if (!dateStr) return null;
  const match = /^(\d{4})/.exec(dateStr);
  return match ? Number(match[1]) : null;
}

// M-2: recording+artist alone returns everything with that title by that
// artist — for a real case in this library, "Visions of Johanna"/"Bob
// Dylan", that's 196 candidates, live bootlegs and outtakes included,
// every one scored 100 by MB's own text relevance. Widening the query
// with what the local tags already hold cuts that to 11 (confirmed live
// against the real API while building this).
//
// recording/artist/release are required (AND) — release narrows hugely
// (196 -> 11 for the case above) without meaningfully risking a false
// negative, since Lucene's phrase matching tolerates the small
// punctuation/casing drift real tags have against MB's title. tnum/
// tracks/date are left as bare, unjoined terms instead: Lucene's default
// operator for the public search index is OR, so they boost MB's own
// relevance score for a release that matches without excluding a
// recording whose *other* releases just don't happen to carry that
// value — confirmed live: adding `date:1966` as a required AND dropped
// the same query from 11 candidates to 1, and not the correct one.
export function buildRecordingQuery(input: RecordingSearchInput): string {
  const required = [`recording:"${escapeLucene(input.title)}"`, `artist:"${escapeLucene(input.artist)}"`];
  if (input.album) required.push(`release:"${escapeLucene(input.album)}"`);

  const boosts: string[] = [];
  if (input.trackNo != null) boosts.push(`tnum:${input.trackNo}`);
  if (input.totalTracks != null) boosts.push(`tracks:${input.totalTracks}`);
  const year = extractYear(input.date);
  if (year != null) boosts.push(`date:${year}`);

  return [required.join(" AND "), ...boosts].join(" ").trim();
}

type RawTrack = { number?: string | null };
type RawMedium = { position?: number; "track-count"?: number; track?: RawTrack[] };
type RawRelease = {
  title?: string;
  date?: string;
  "release-group"?: { "primary-type"?: string };
  media?: RawMedium[];
};
type RawRecording = {
  id: string;
  score: number;
  title: string;
  length?: number | null;
  "artist-credit"?: RawArtistCredit;
  releases?: RawRelease[];
};

function mapRelease(r: RawRelease): MbReleaseCandidate {
  const medium = r.media?.[0];
  // Vinyl releases number tracks "A3"/"B1" rather than plainly — Number()
  // on those is NaN, not a real track number.
  const rawTrackNo = medium?.track?.[0]?.number;
  const parsedTrackNo = rawTrackNo != null ? Number(rawTrackNo) : null;
  return {
    title: r.title ?? null,
    releaseType: r["release-group"]?.["primary-type"] ?? null,
    date: r.date ?? null,
    trackCount: medium?.["track-count"] ?? null,
    trackNo: parsedTrackNo != null && !Number.isNaN(parsedTrackNo) ? parsedTrackNo : null,
  };
}

export async function searchRecording(input: RecordingSearchInput): Promise<MbRecordingCandidate[]> {
  await throttle();

  const query = buildRecordingQuery(input);
  const url = `${API_ROOT}/recording?query=${encodeURIComponent(query)}&fmt=json&limit=15`;

  const res = await fetch(url, { headers: { "User-Agent": USER_AGENT, Accept: "application/json" } });
  if (!res.ok) {
    throw new Error(`MusicBrainz search failed: ${res.status} ${res.statusText}`);
  }

  const data = (await res.json()) as { recordings?: RawRecording[] };

  return (data.recordings ?? []).map((r) => ({
    mbid: r.id,
    score: r.score,
    title: r.title,
    artist: r["artist-credit"]?.[0]?.name ?? null,
    artistCredit: parseArtistCredit(r["artist-credit"]),
    durationMs: r.length ?? null,
    releases: (r.releases ?? []).map(mapRelease),
  }));
}

// M-6: release ("album-first") search input and results — a completely
// separate query shape from RecordingSearchInput above, searching MB's
// /release endpoint instead of /recording.
export type ReleaseSearchInput = {
  album: string;
  albumartist?: string | null;
  totalTracks?: number | null;
  date?: string | null;
};

export type MbReleaseCandidateSearch = {
  mbid: string;
  score: number;
  title: string;
  artist: string | null;
  releaseType: string | null;
  date: string | null;
  totalTracks: number | null;
};

// release+artist required; tracks/date left as bare boost terms for the
// same reason as buildRecordingQuery above — a required date can exclude
// the very edition that's otherwise the best match.
export function buildReleaseQuery(input: ReleaseSearchInput): string {
  const required = [`release:"${escapeLucene(input.album)}"`];
  if (input.albumartist) required.push(`artist:"${escapeLucene(input.albumartist)}"`);

  const boosts: string[] = [];
  if (input.totalTracks != null) boosts.push(`tracks:${input.totalTracks}`);
  const year = extractYear(input.date);
  if (year != null) boosts.push(`date:${year}`);

  return [required.join(" AND "), ...boosts].join(" ").trim();
}

type RawReleaseSearchResult = {
  id: string;
  score: number;
  title: string;
  date?: string;
  "track-count"?: number;
  "artist-credit"?: { name: string }[];
  "release-group"?: { "primary-type"?: string };
};

export async function searchRelease(input: ReleaseSearchInput): Promise<MbReleaseCandidateSearch[]> {
  await throttle();

  const query = buildReleaseQuery(input);
  const url = `${API_ROOT}/release?query=${encodeURIComponent(query)}&fmt=json&limit=15`;

  const res = await fetch(url, { headers: { "User-Agent": USER_AGENT, Accept: "application/json" } });
  if (!res.ok) {
    throw new Error(`MusicBrainz release search failed: ${res.status} ${res.statusText}`);
  }

  const data = (await res.json()) as { releases?: RawReleaseSearchResult[] };

  return (data.releases ?? []).map((r) => ({
    mbid: r.id,
    score: r.score,
    title: r.title,
    artist: r["artist-credit"]?.[0]?.name ?? null,
    releaseType: r["release-group"]?.["primary-type"] ?? null,
    date: r.date ?? null,
    totalTracks: r["track-count"] ?? null,
  }));
}

// Issue #461: the cover picker looks an album up by its release group, the
// record as opposed to one edition of it, because every edition's art is a
// candidate. An album M-8 never matched has no release-group id, so it's
// found by its title and artist. `artist` is the whole credit as printed
// ("Simon & Garfunkel"), joined the way MusicBrainz joins it.
export type MbReleaseGroupCandidate = {
  mbid: string;
  score: number;
  title: string;
  artist: string | null;
  primaryType: string | null;
  firstReleaseDate: string | null;
};

type RawReleaseGroupSearchResult = {
  id: string;
  score: number;
  title: string;
  "primary-type"?: string;
  "first-release-date"?: string;
  "artist-credit"?: RawArtistCredit;
};

export function parseReleaseGroupSearch(data: { "release-groups"?: RawReleaseGroupSearchResult[] }): MbReleaseGroupCandidate[] {
  return (data["release-groups"] ?? []).map((group) => {
    const credit = parseArtistCredit(group["artist-credit"]);
    return {
      mbid: group.id,
      score: group.score,
      title: group.title,
      artist: credit ? credit.map((c) => c.name + c.joinphrase).join("").trim() : null,
      primaryType: group["primary-type"] ?? null,
      firstReleaseDate: group["first-release-date"] || null,
    };
  });
}

export async function searchReleaseGroup(title: string, artist: string): Promise<MbReleaseGroupCandidate[]> {
  await throttle();

  const query = `releasegroup:"${escapeLucene(title)}" AND artist:"${escapeLucene(artist)}"`;
  const url = `${API_ROOT}/release-group?query=${encodeURIComponent(query)}&fmt=json&limit=10`;
  const res = await fetch(url, { headers: { "User-Agent": USER_AGENT, Accept: "application/json" } });
  if (!res.ok) {
    throw new Error(`MusicBrainz release-group search failed: ${res.status} ${res.statusText}`);
  }
  return parseReleaseGroupSearch((await res.json()) as { "release-groups"?: RawReleaseGroupSearchResult[] });
}

// One edition of a release group, with what the Cover Art Archive holds for
// it. MusicBrainz's release browse carries CAA's own summary of each release
// (has a front, has a back, how many images, hidden for copyright), so the
// picker knows which editions have art without asking CAA about each.
export type MbGroupRelease = {
  mbid: string;
  title: string;
  date: string | null;
  country: string | null;
  status: string | null;
  disambiguation: string | null;
  art: { artwork: boolean; front: boolean; back: boolean; count: number; darkened: boolean };
};

type RawGroupRelease = {
  id: string;
  title?: string;
  date?: string;
  country?: string | null;
  status?: string | null;
  disambiguation?: string;
  "cover-art-archive"?: { artwork?: boolean; front?: boolean; back?: boolean; count?: number; darkened?: boolean };
};

export function parseGroupReleases(data: { releases?: RawGroupRelease[] }): MbGroupRelease[] {
  return (data.releases ?? []).map((release) => {
    const art = release["cover-art-archive"] ?? {};
    return {
      mbid: release.id,
      title: release.title ?? "",
      date: release.date || null,
      country: release.country || null,
      status: release.status || null,
      disambiguation: release.disambiguation || null,
      art: {
        artwork: art.artwork === true,
        front: art.front === true,
        back: art.back === true,
        count: art.count ?? 0,
        darkened: art.darkened === true,
      },
    };
  });
}

// MusicBrainz browses at most 100 a page. A release group with more than
// MAX_GROUP_RELEASES editions is rare (Rumours has 81, Abbey Road 74), and
// each page costs a second of the shared rate limit, so the browse stops
// there rather than holding the picker for a minute.
const BROWSE_PAGE = 100;
export const MAX_GROUP_RELEASES = 400;

export async function browseReleaseGroupReleases(releaseGroupMbid: string): Promise<MbGroupRelease[]> {
  const releases: MbGroupRelease[] = [];
  for (let offset = 0; offset < MAX_GROUP_RELEASES; offset += BROWSE_PAGE) {
    await throttle();
    const url = `${API_ROOT}/release?release-group=${releaseGroupMbid}&fmt=json&limit=${BROWSE_PAGE}&offset=${offset}`;
    const res = await fetch(url, { headers: { "User-Agent": USER_AGENT, Accept: "application/json" } });
    if (res.status === 404) return releases;
    if (!res.ok) {
      throw new Error(`MusicBrainz release browse failed: ${res.status} ${res.statusText}`);
    }
    const data = (await res.json()) as { "release-count"?: number; releases?: RawGroupRelease[] };
    const page = parseGroupReleases(data);
    releases.push(...page);
    if (page.length < BROWSE_PAGE || releases.length >= (data["release-count"] ?? 0)) break;
  }
  return releases;
}

// M-8: an artist relation attached to a recording — producer, engineer,
// mix, mastering, conductor, arranger, remixer, DJ-mixer are typically bare
// (attributes: []); vocal/instrument/performer relations carry the actual
// instrument or vocal part in attributes (["electric guitar"]), which is
// what a bare "performer" credit can't express on its own.
export type MbCredit = { type: string; artistName: string; attributes: string[] };

export type MbReleaseTrack = {
  // Position within this track's own medium — 1-based and, on a multi-disc
  // release, NOT unique across the release: a 2-LP set numbers both sides
  // from 1. Pair it with mediumPosition, or use absolutePosition, whenever
  // a track needs identifying; on its own it collides.
  position: number;
  mediumPosition: number;
  // Running position across the whole release (disc 1 track 1 is 1, and
  // the first track of disc 2 continues rather than restarting). This is
  // the one that matches a library tagged with flat track numbers, which
  // is how a 14-track double LP ripped to one folder is usually numbered.
  absolutePosition: number;
  recordingMbid: string;
  durationMs: number | null;
  isrc: string | null;
  credits: MbCredit[];
  // Optional for the same reason as MbRecordingCandidate's.
  artistCredit?: MbArtistCredit | null;
  // Issue #594: the track's title on this release, and its artists' IDs,
  // for pairing an album with a release set by hand and writing the IDs.
  // Optional, as artistCredit is, for tracks a spec builds by hand.
  title?: string | null;
  artistIds?: string[];
};

export type MbReleaseDetail = {
  mbid: string;
  status: string | null;
  country: string | null;
  barcode: string | null;
  asin: string | null;
  disambiguation: string | null;
  language: string | null;
  script: string | null;
  format: string | null;
  releaseGroupMbid: string | null;
  firstReleaseDate: string | null;
  labelName: string | null;
  catalogNumber: string | null;
  tracks: MbReleaseTrack[];
  // Issue #594: what the review of a release set by hand shows, and the
  // album artists' IDs it writes. Optional for releases a spec builds.
  title?: string | null;
  artistCredit?: string | null;
  artistIds?: string[];
  date?: string | null;
  mediumCount?: number;
  // #678: the release group's genres, and each credited artist's, from the
  // same request. Optional, as the fields above are, for releases a spec
  // builds; undefined when the answer carried no list.
  genres?: MbGenre[];
  artistGenres?: { mbid: string; genres: MbGenre[] }[];
};

type RawArtistRel = {
  type: string;
  "target-type": string;
  artist?: { name: string };
  attributes?: string[];
};
type RawDetailTrack = {
  position: number;
  title?: string;
  length?: number | null;
  "artist-credit"?: RawArtistCredit;
  recording?: {
    id: string;
    title?: string;
    length?: number | null;
    isrcs?: string[];
    relations?: RawArtistRel[];
    "artist-credit"?: RawArtistCredit;
  };
};
type RawDetailMedium = { position?: number; format?: string | null; tracks?: RawDetailTrack[] };
type RawLabelInfo = { "catalog-number"?: string | null; label?: { name?: string | null } };
type RawReleaseGroup = { id?: string; "first-release-date"?: string | null; genres?: RawGenre[] };
export type RawReleaseDetail = {
  id: string;
  title?: string;
  date?: string | null;
  "artist-credit"?: RawArtistCredit;
  status?: string | null;
  country?: string | null;
  barcode?: string | null;
  asin?: string | null;
  disambiguation?: string | null;
  "text-representation"?: { language?: string | null; script?: string | null };
  "release-group"?: RawReleaseGroup;
  "label-info"?: RawLabelInfo[];
  media?: RawDetailMedium[];
  genres?: RawGenre[];
};

// #678: each credited artist's genres, by their MusicBrainz id. An artist
// credited twice ("X & X") is listed once.
function artistCreditGenres(raw: RawArtistCredit | undefined): { mbid: string; genres: MbGenre[] }[] {
  const out = new Map<string, MbGenre[]>();
  for (const entry of raw ?? []) {
    const genres = parseGenres(entry.artist?.genres);
    if (entry.artist?.id && genres && !out.has(entry.artist.id)) out.set(entry.artist.id, genres);
  }
  return [...out].map(([mbid, genres]) => ({ mbid, genres }));
}

// Pure parsing, split out from the fetch so M-8's field mapping is
// unit-testable against a captured real response (no network, no
// database) rather than only exercised live. Real shape confirmed against
// a live GET /release/{mbid}?inc=...recording-level-rels+artist-rels+isrcs
// while building this (a Beatles "Abbey Road" release): recording.relations[]
// carries type/artist/attributes, recording.isrcs[] sits alongside it, and
// label-info[]/release-group/text-representation are exactly the shape
// used below.
export function parseReleaseDetail(data: RawReleaseDetail): MbReleaseDetail {
  const tracks: MbReleaseTrack[] = [];
  // Counts every track the release lists, including any skipped below for
  // want of a recording id — absolutePosition has to keep step with the
  // real running order or every track after a gap is off by one.
  let absolutePosition = 0;
  for (const [index, medium] of (data.media ?? []).entries()) {
    const mediumPosition = medium.position ?? index + 1;
    for (const t of medium.tracks ?? []) {
      absolutePosition += 1;
      const recordingMbid = t.recording?.id;
      if (recordingMbid == null) continue;
      const credits: MbCredit[] = (t.recording?.relations ?? [])
        .filter((r) => r["target-type"] === "artist" && r.artist?.name)
        .map((r) => ({ type: r.type, artistName: r.artist!.name, attributes: r.attributes ?? [] }));
      tracks.push({
        position: t.position,
        mediumPosition,
        absolutePosition,
        // The track's own length can differ slightly from the recording's
        // canonical length (a different edit/fade) — the track length is
        // what actually played on *this* release, so it wins when both exist.
        durationMs: t.length ?? t.recording?.length ?? null,
        recordingMbid,
        isrc: t.recording?.isrcs?.[0] ?? null,
        credits,
        // The track's credit is the one printed on this release; the
        // recording's is the fallback when a release leaves it off.
        artistCredit: parseArtistCredit(t["artist-credit"] ?? t.recording?.["artist-credit"]),
        title: t.title ?? t.recording?.title ?? null,
        artistIds: artistCreditIds(t["artist-credit"] ?? t.recording?.["artist-credit"]),
      });
    }
  }

  const labelInfo = data["label-info"]?.[0];

  return {
    mbid: data.id,
    status: data.status ?? null,
    country: data.country ?? null,
    barcode: data.barcode ?? null,
    asin: data.asin ?? null,
    disambiguation: data.disambiguation || null,
    language: data["text-representation"]?.language ?? null,
    script: data["text-representation"]?.script ?? null,
    format: data.media?.[0]?.format ?? null,
    releaseGroupMbid: data["release-group"]?.id ?? null,
    firstReleaseDate: data["release-group"]?.["first-release-date"] ?? null,
    labelName: labelInfo?.label?.name ?? null,
    catalogNumber: labelInfo?.["catalog-number"] ?? null,
    tracks,
    title: data.title ?? null,
    artistCredit: artistCreditText(data["artist-credit"]),
    artistIds: artistCreditIds(data["artist-credit"]),
    date: data.date || null,
    mediumCount: data.media?.length ?? 0,
    // The release group's: a release's own list is almost always empty,
    // and the album is the group, not this one edition of it.
    genres: parseGenres(data["release-group"]?.genres),
    artistGenres: artistCreditGenres(data["artist-credit"]),
  };
}

// inc=recordings+artist-credits+labels+release-groups is the one request
// that replaces N per-recording lookups — every track's real recording
// MBID comes back in a single call. recording-level-rels+artist-rels+isrcs
// are M-8's wider field harvest, fetched in this same request rather than
// a second one per album. #678: genres too, which on a release lookup
// brings the release group's and the credited artists' (confirmed live
// against Joy Division's "Unknown Pleasures", fixtures/release-genres-*).
export async function fetchReleaseDetail(mbid: string): Promise<MbReleaseDetail | null> {
  await throttle();

  const url = `${API_ROOT}/release/${mbid}?inc=recordings+artist-credits+labels+release-groups+recording-level-rels+artist-rels+isrcs+genres&fmt=json`;
  const res = await fetch(url, { headers: { "User-Agent": USER_AGENT, Accept: "application/json" } });
  if (res.status === 404) return null;
  if (!res.ok) {
    throw new Error(`MusicBrainz release lookup failed: ${res.status} ${res.statusText}`);
  }

  const data = (await res.json()) as RawReleaseDetail;
  return parseReleaseDetail(data);
}

// Issue #273: the artist credit for a recording this library has already
// matched, for one matched before the credit was kept (enrich/
// artistCredit.ts). Same host and entity as lookupReleaseGroupForRecording
// below, asking for the credit instead of the releases. null means
// MusicBrainz has no such recording, or no credit on it.
export async function fetchRecordingArtistCredit(mbid: string): Promise<MbArtistCredit | null> {
  await throttle();

  const url = `${API_ROOT}/recording/${mbid}?inc=artist-credits&fmt=json`;
  const res = await fetch(url, { headers: { "User-Agent": USER_AGENT, Accept: "application/json" } });
  if (res.status === 404) return null;
  if (!res.ok) {
    throw new Error(`MusicBrainz recording lookup failed: ${res.status} ${res.statusText}`);
  }

  const data = (await res.json()) as { "artist-credit"?: RawArtistCredit };
  return parseArtistCredit(data["artist-credit"]);
}

// Cover Art Archive keys images by release (or release-group), never by
// recording — a matched recording (from searchRecording, above) only gives
// this server the one MBID that's actually of any use to CAA: this second
// lookup resolves it to the release-group its first known release belongs
// to. Only called once a recording has already matched (enrich/worker.ts),
// so throttling shares the same 1req/sec budget as the search that got us
// here.
export async function lookupReleaseGroupForRecording(mbid: string): Promise<string | null> {
  await throttle();

  const url = `${API_ROOT}/recording/${mbid}?inc=releases+release-groups&fmt=json`;
  const res = await fetch(url, { headers: { "User-Agent": USER_AGENT, Accept: "application/json" } });
  if (res.status === 404) return null;
  if (!res.ok) {
    throw new Error(`MusicBrainz recording lookup failed: ${res.status} ${res.statusText}`);
  }

  const data = (await res.json()) as { releases?: { "release-group"?: { id: string } }[] };
  return data.releases?.[0]?.["release-group"]?.id ?? null;
}

// Issue #272: a recording MBID a person pasted into the maintenance view,
// checked before anything is written. Null when MusicBrainz has no such
// recording. A merged recording's old MBID still resolves, and `mbid` is
// whatever MusicBrainz answers with, so the node gets the current one.
export async function lookupRecording(mbid: string): Promise<{ mbid: string; title: string } | null> {
  await throttle();

  const url = `${API_ROOT}/recording/${mbid}?fmt=json`;
  const res = await fetch(url, { headers: { "User-Agent": USER_AGENT, Accept: "application/json" } });
  if (res.status === 404) return null;
  if (!res.ok) {
    throw new Error(`MusicBrainz recording lookup failed: ${res.status} ${res.statusText}`);
  }

  const data = (await res.json()) as { id: string; title: string };
  return { mbid: data.id, title: data.title };
}

export type MbArtistCandidate = {
  mbid: string;
  name: string;
  /** MusicBrainz's own relevance score, 0-100. */
  score: number;
  /** MB's own tiebreaker text for artists sharing a name ("US rapper"). */
  disambiguation: string | null;
};

// Artist nodes are built from tag text and carry no MBID of their own (only
// recordings get one, from the match pipeline), so anything that needs to ask
// MusicBrainz about an artist has to resolve one by name first.
//
// artist:"..." rather than a bare query, so the name is matched as a phrase
// against the artist field instead of loosely against everything MB indexes.
// The caller still has to check the result actually names the same artist —
// MB scores a phrase hit 100 whether or not it is the one you meant, exactly
// as it does for recordings (see buildRecordingQuery's M-2 note).
export async function searchArtist(name: string): Promise<MbArtistCandidate[]> {
  await throttle();

  const query = `artist:"${escapeLucene(name)}"`;
  const url = `${API_ROOT}/artist?query=${encodeURIComponent(query)}&fmt=json&limit=5`;

  const res = await fetch(url, { headers: { "User-Agent": USER_AGENT, Accept: "application/json" } });
  if (!res.ok) {
    throw new Error(`MusicBrainz artist search failed: ${res.status} ${res.statusText}`);
  }

  const data = (await res.json()) as {
    artists?: { id: string; name: string; score: number; disambiguation?: string }[];
  };
  return (data.artists ?? []).map((a) => ({
    mbid: a.id,
    name: a.name,
    score: a.score,
    disambiguation: a.disambiguation ?? null,
  }));
}

// Issue #607: an artist a search found, with every name it goes by: its
// name, its sort name ("Ochs, Phil"), and each alias with the alias's own
// sort name ("Hall & Oates" for Daryl Hall & John Oates, and search hints
// like "Leon Russel" for Leon Russell). enrich/artistCredit.ts asks whether
// any of them is the name it searched for.
export type MbArtistNames = { mbid: string; names: string[] };

type RawArtistNameResult = {
  id?: string;
  name?: string;
  "sort-name"?: string;
  aliases?: { name?: string; "sort-name"?: string }[];
};

// Split from the fetch so the mapping is unit-testable against captured real
// responses. A response without an artists list isn't an answer, and
// throws: a search that came back wrong must never be kept as "no such
// artist".
export function parseArtistNameSearch(data: { artists?: RawArtistNameResult[] }): MbArtistNames[] {
  if (!Array.isArray(data.artists)) throw new Error("MusicBrainz artist search answered without an artists list");
  return data.artists.flatMap((artist) => {
    if (typeof artist.id !== "string" || typeof artist.name !== "string") return [];
    const names = [
      artist.name,
      artist["sort-name"],
      ...(artist.aliases ?? []).flatMap((alias) => [alias.name, alias["sort-name"]]),
    ].filter((name): name is string => typeof name === "string" && name.length > 0);
    return [{ mbid: artist.id, names: [...new Set(names)] }];
  });
}

/** The name as a phrase in the artist's name, its aliases or its sort name,
 *  the three fields a name can be found by. */
export function buildArtistNameQuery(name: string): string {
  const phrase = `"${escapeLucene(name)}"`;
  return `artist:${phrase} OR alias:${phrase} OR sortname:${phrase}`;
}

/** Issue #607: the artists MusicBrainz finds by a name, read for their
 *  aliases and sort names. A wider query than searchArtist's, which is
 *  left as its caller (worker.ts's photo and description lookups) has
 *  always had it. The score isn't kept: a phrase hit scores 100 whether or
 *  not it's the artist meant, so only the names decide. */
export async function searchArtistByAnyName(name: string): Promise<MbArtistNames[]> {
  await throttle();

  const url = `${API_ROOT}/artist?query=${encodeURIComponent(buildArtistNameQuery(name))}&fmt=json&limit=10`;
  const res = await fetch(url, { headers: { "User-Agent": USER_AGENT, Accept: "application/json" } });
  if (!res.ok) {
    throw new Error(`MusicBrainz artist search failed: ${res.status} ${res.statusText}`);
  }
  return parseArtistNameSearch((await res.json()) as { artists?: RawArtistNameResult[] });
}

// Issue #61: a "member of band" relation between two artist entities.
// MusicBrainz's relationship model fixes entity0 as the individual member
// and entity1 as the group regardless of which side is queried — the raw
// JSON carries "direction": "backward" only when the queried artist is the
// group (entity1); when the queried artist is the member (entity0) the
// relation is the natural/forward direction and the API omits the
// direction key entirely. `name` is always the *other* artist's name, so
// the caller has to read `direction` to know which side of "X is a member
// of Y" the queried artist is on. Issue #466: `mbid` is the other artist's
// MusicBrainz id, which enrich/members.ts finds its node by before its name.
export type MbArtistRelation = { direction: "forward" | "backward"; name: string; mbid?: string };

type RawArtistMemberRel = {
  type?: string;
  "target-type"?: string;
  direction?: string;
  artist?: { name?: string; id?: string };
};

// Split from the fetch below so the field mapping is unit-testable against
// a captured real response, same reasoning as parseReleaseDetail (M-8).
export function parseArtistMemberRelations(relations: RawArtistMemberRel[]): MbArtistRelation[] {
  return relations
    .filter((r) => r.type === "member of band" && r["target-type"] === "artist" && r.artist?.name)
    .map((r) => ({
      direction: r.direction === "backward" ? ("backward" as const) : ("forward" as const),
      name: r.artist!.name!,
      ...(r.artist!.id ? { mbid: r.artist!.id } : {}),
    }));
}

// Artist nodes carry no MBID of their own (see resolveArtistMbid in
// worker.ts) — the caller is expected to have already resolved one before
// reaching here, the same precondition fetchUrlRelations's artist branch
// depends on. #678: the artist's genres come in the same request, handed to
// `onGenres`.
export async function fetchArtistMemberRelations(mbid: string, onGenres?: OnGenres): Promise<MbArtistRelation[]> {
  await throttle();

  const url = `${API_ROOT}/artist/${mbid}?inc=artist-rels+genres&fmt=json`;
  const res = await fetch(url, { headers: { "User-Agent": USER_AGENT, Accept: "application/json" } });
  if (res.status === 404) return [];
  if (!res.ok) {
    throw new Error(`MusicBrainz artist relations lookup failed: ${res.status} ${res.statusText}`);
  }

  const data = (await res.json()) as { relations?: RawArtistMemberRel[]; genres?: RawGenre[] };
  const genres = parseGenres(data.genres);
  if (genres && onGenres) onGenres(genres);
  return parseArtistMemberRelations(data.relations ?? []);
}

export type MbUrlRelation = { type: string; url: string };

// An entity's external links. The one this project cares about is 'wikidata',
// which is the route to an encyclopedia article about the artist or album:
// MusicBrainz itself stores no prose, but it does store the identity mapping
// that makes finding the right article possible without guessing at a title.
//
// Works for any MB entity type that has url relations; 'artist' and
// 'release-group' are the two used today. Confirmed live: a modern artist
// carries 'wikidata' and no 'wikipedia' relation at all — MB migrated those
// years ago — so a caller that only looks for 'wikipedia' finds nothing.
//
// #678: the entity's genres come in the same request, handed to `onGenres`.
// Every artist and album gets one of these (worker.ts's description
// lookup), so it's how a library's genres arrive.
export async function fetchUrlRelations(
  entity: "artist" | "release-group",
  mbid: string,
  onGenres?: OnGenres,
): Promise<MbUrlRelation[]> {
  await throttle();

  const url = `${API_ROOT}/${entity}/${mbid}?inc=url-rels+genres&fmt=json`;
  const res = await fetch(url, { headers: { "User-Agent": USER_AGENT, Accept: "application/json" } });
  if (res.status === 404) return [];
  if (!res.ok) {
    throw new Error(`MusicBrainz ${entity} lookup failed: ${res.status} ${res.statusText}`);
  }

  const data = (await res.json()) as {
    relations?: { type?: string; url?: { resource?: string } }[];
    genres?: RawGenre[];
  };
  const genres = parseGenres(data.genres);
  if (genres && onGenres) onGenres(genres);
  return (data.relations ?? []).flatMap((relation) =>
    relation.type && relation.url?.resource ? [{ type: relation.type, url: relation.url.resource }] : [],
  );
}

/** #678: an artist's or a release group's genres alone, for one whose id an
 *  earlier lookup found before genres were kept (enrich/genres.ts). null
 *  when MusicBrainz has no such entity any more. */
export async function fetchGenres(entity: "artist" | "release-group", mbid: string): Promise<MbGenre[] | null> {
  await throttle();

  const url = `${API_ROOT}/${entity}/${mbid}?inc=genres&fmt=json`;
  const res = await fetch(url, { headers: { "User-Agent": USER_AGENT, Accept: "application/json" } });
  if (res.status === 404) return null;
  if (!res.ok) {
    throw new Error(`MusicBrainz ${entity} genre lookup failed: ${res.status} ${res.statusText}`);
  }

  const data = (await res.json()) as { genres?: RawGenre[] };
  // Asked for genres and sent none at all: MusicBrainz lists none.
  return parseGenres(data.genres) ?? [];
}
