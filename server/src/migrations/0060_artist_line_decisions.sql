-- Issue #595: the owner's word on a line joined by "," or "&": several
-- artists, named as they chose ("split"), or one ("whole"). It outranks
-- everything else that decides such a line (scan/artist-credit.ts's
-- splitPart): the file's ARTISTS tag, MusicBrainz's credit for the
-- recording, the library (#590) and MusicBrainz's artist search (#607). No
-- scan, lookup or re-derive undoes it; only the owner can, from Library
-- health.
--
-- Keyed by the line's folded text, as 0062's answers are and for the same
-- reason: the node named after a whole line is retired when the line
-- splits, and a rescan or a re-derive of every file has to find the
-- decision again from the tags alone. 0062 keeps what MusicBrainz said
-- about a name; this is a different fact, about a line and from a person,
-- so it has its own table rather than a source column there.
--
-- line is the line as the owner saw it, for Library health to show. names
-- is the split's artists as a JSON array, in credit order, and NULL for a
-- line kept whole.
CREATE TABLE artist_line_decisions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  line_key TEXT NOT NULL UNIQUE,
  line TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('split', 'whole')),
  names TEXT,
  decided_at TEXT NOT NULL DEFAULT (datetime('now')),
  CHECK ((kind = 'split') = (names IS NOT NULL))
);
