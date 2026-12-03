-- Issue #594: a MusicBrainz match the owner made by hand, kept file by file
-- so that nothing automatic replaces it. A rescan of the file puts it back
-- on its recording before any other tier is tried (match/collapse.ts), and
-- an automatic match never overwrites it (enrich/worker.ts's applyMatch).
--
-- Keyed by the file, as 0003's merge_overrides is, because a file's row
-- outlives every node it's filed under: a rescan, a re-derive or a merge
-- can move the file to another recording or album node, and the decision
-- moves with it. A release set on an album writes one row per track it
-- placed, with the release; a track matched on its own from Library health
-- (#272) writes its recording alone.
--
-- release_title is the release's title as MusicBrainz has it, kept for what
-- the album says it was matched to, since the album keeps its own title as
-- tagged.
CREATE TABLE matches_by_hand (
  file_id INTEGER PRIMARY KEY REFERENCES files(id) ON DELETE CASCADE,
  recording_mbid TEXT NOT NULL,
  release_mbid TEXT,
  release_group_mbid TEXT,
  release_title TEXT,
  decided_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX matches_by_hand_release_idx ON matches_by_hand(release_mbid) WHERE release_mbid IS NOT NULL;
