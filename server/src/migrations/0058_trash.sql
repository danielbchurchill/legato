-- Issue #593: what's in the trash. A delete moves a track's or an album's
-- files into `.legato-trash/` at the top of the library folder they're in,
-- keeping their path under it (trash/move.ts), and takes them out of the
-- library: their files rows and nodes go (trash/forget.ts). A row here is
-- what a restore needs to put them back, and what Settings lists.
--
-- memories is JSON (trash/forget.ts's Memories): the play history,
-- favourites and playlist entries the delete took with the nodes, and when
-- each track and album was added, keyed by the files' original paths, which
-- a restore gives back to the nodes the rescanned files land on.
CREATE TABLE trash_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  kind TEXT NOT NULL CHECK (kind IN ('track', 'album')),
  title TEXT NOT NULL,
  artist TEXT,
  deleted_at TEXT NOT NULL DEFAULT (datetime('now')),
  file_count INTEGER NOT NULL,
  bytes INTEGER NOT NULL,
  memories TEXT NOT NULL DEFAULT '{}'
);

CREATE INDEX trash_items_deleted_at ON trash_items (deleted_at);

-- One rename each: a whole album folder in one, or a single file. A restore
-- renames each back; emptying removes what trash_path names.
--
-- root_path is the library folder the move was made in, by path rather than
-- a foreign key: removing a library folder from Legato leaves its trash on
-- the disk, and listable and emptiable here. A restore needs the folder to
-- still be one of Legato's. One item's moves can be in two library folders:
-- a track whose duplicates are in both.
CREATE TABLE trash_moves (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  item_id INTEGER NOT NULL REFERENCES trash_items(id) ON DELETE CASCADE,
  root_path TEXT NOT NULL,
  original_path TEXT NOT NULL,
  trash_path TEXT NOT NULL UNIQUE,
  is_dir INTEGER NOT NULL CHECK (is_dir IN (0, 1))
);

CREATE INDEX trash_moves_item ON trash_moves (item_id);
