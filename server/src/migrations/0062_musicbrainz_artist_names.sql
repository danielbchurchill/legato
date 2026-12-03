-- Issue #607: what MusicBrainz's artist search said about a name, so a line
-- joined by "," or "&" that nothing else splits can be told apart as one act
-- ("Belle & Sebastian", "Ochs, Phil") or several ("Willie Nelson & Merle
-- Haggard"). The derive reads it (match/musicBrainzArtists.ts) and the
-- artist-credit lookup writes it (enrich/artistCredit.ts).
--
-- Keyed by the name's text, folded the way enrich/artistName.ts's
-- normalizeArtistName folds it, not by a node: the node named after a whole
-- line is retired when the line splits, and a rescan, or a re-derive of every
-- file, has to split the line the same way again without asking. A whole
-- line and a single name share the table, because they are the same
-- question: is there an artist called this?
--
-- found is 1 when a result's name, one of its aliases or its sort name folds
-- to name_key, 0 when none does. mbid is the artist found, kept for what may
-- want it later; nothing reads it yet. A by-hand decision (#595) is a
-- different fact, about a line rather than a name, and outranks this; it
-- isn't kept here.
CREATE TABLE musicbrainz_artist_names (
  name_key TEXT PRIMARY KEY,
  found INTEGER NOT NULL CHECK (found IN (0, 1)),
  mbid TEXT,
  asked_at TEXT NOT NULL DEFAULT (datetime('now'))
);
