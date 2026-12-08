-- #642: History (plays/history.ts) reads Legato's own plays newest first
-- and pages back through them by time, `before` a session's start. Without
-- this, every page sorted the whole table: the one index holding started_at
-- (0054's) begins with recording_node_id, so a read across every track
-- can't take its order from it.
--
-- An imported total (0056) is in here too, with Music's last play date or
-- '' for none. History leaves those rows out by source, after the index has
-- found them; they're one row per track, so they never crowd a page.
CREATE INDEX plays_started_at_idx ON plays (started_at);
