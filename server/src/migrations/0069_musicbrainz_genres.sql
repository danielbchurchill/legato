-- #678: MusicBrainz's genres for the artists and albums enrichment already
-- looks up, which Insights' Sounds alike pairs artists by. Each lookup that
-- asks MusicBrainz about an artist or a release group asks for its genres
-- in the same request (enrich/genres.ts).
--
-- Keyed by the artist's or the release group's MusicBrainz id, not by a
-- node: a node reaches its id through field_provenance ('artist_mbid',
-- 'release_group_mbid'), which merges and prunes already carry. A table
-- that pointed at nodes would hold an artist past the membership bound's
-- prune, which keeps any node a table it doesn't know references.
-- `genres` is MusicBrainz's list as [name, votes] pairs, most votes first;
-- '[]' when it lists none, which is an answer too.
CREATE TABLE musicbrainz_genres (
  mbid TEXT PRIMARY KEY,
  genres TEXT NOT NULL,
  fetched_at TEXT NOT NULL DEFAULT (datetime('now'))
) WITHOUT ROWID;

-- 'genre_lookup' asks for the genres of an artist or an album whose
-- MusicBrainz id an earlier lookup found, for a library looked up before
-- genres were kept. One request each, through the same rate-limited queue.
-- SQLite has no ALTER ... CHECK, so widening the job_type list means the
-- same rebuild-and-swap 0014, 0019, 0024 and 0035 used.
CREATE TABLE enrich_jobs_new (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  node_id INTEGER REFERENCES nodes(id),
  job_type TEXT NOT NULL CHECK (
    job_type IN (
      'recording_lookup', 'cover_art_lookup', 'artist_image_lookup', 'description_lookup', 'artist_member_lookup',
      'artist_credit_lookup', 'genre_lookup'
    )
  ),
  status TEXT NOT NULL DEFAULT 'queued' CHECK (status IN ('queued','running','done','error','deferred')),
  attempts INTEGER NOT NULL DEFAULT 0,
  next_attempt_at TEXT NOT NULL DEFAULT (datetime('now')),
  priority INTEGER NOT NULL DEFAULT 0,
  last_error TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

INSERT INTO enrich_jobs_new (id, node_id, job_type, status, attempts, next_attempt_at, priority, last_error, created_at, updated_at)
  SELECT id, node_id, job_type, status, attempts, next_attempt_at, priority, last_error, created_at, updated_at FROM enrich_jobs;

DROP TABLE enrich_jobs;
ALTER TABLE enrich_jobs_new RENAME TO enrich_jobs;

CREATE INDEX enrich_jobs_status_next_attempt_idx ON enrich_jobs(status, next_attempt_at);
CREATE INDEX enrich_jobs_node_id_idx ON enrich_jobs(node_id);

-- A library looked up before this has its ids and none of the genres: each
-- of its artists with an album of their own (Insights' artists) and each
-- album gets a lookup, here, so no start or scan has to queue them. Behind
-- every other lookup (priority -1), since the queue drains highest first:
-- a new album's own lookups shouldn't wait out hours of these. With lookups
-- off, none. enrich/queue.ts queues the same after each recompute, for an
-- id found later by a path that doesn't ask for genres itself.
INSERT INTO enrich_jobs (node_id, job_type, status, priority)
SELECT DISTINCT n.id, 'genre_lookup', 'queued', -1
  FROM field_provenance fp
  JOIN nodes n ON n.id = fp.node_id
 WHERE fp.value IS NOT NULL
   AND (
     (fp.field = 'artist_mbid' AND n.type = 'artist'
       AND EXISTS (SELECT 1 FROM albums al WHERE al.primary_artist_node_id = n.id))
     OR (fp.field = 'release_group_mbid' AND n.type = 'release')
   )
   AND NOT EXISTS (SELECT 1 FROM settings WHERE key = 'enrichmentEnabled' AND value = 'false')
 ORDER BY n.id;

-- Sounds alike's pairs were made by a rule this replaces (insights/
-- similar.ts). Without its state row, the first start after this runs one
-- recompute, as the first start with Insights did (index.ts), and the panel
-- says it's working until then, rather than showing the old rule's pairs.
DELETE FROM insight_similar_artists;
DELETE FROM insight_state;
