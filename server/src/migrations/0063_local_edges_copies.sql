-- Issue #618: a recording's local edges come from every present file it has,
-- read together (match/edges.ts), not from whichever file was derived last.
-- Deriving any file of a recording derives the recording, so a copy that
-- arrives, comes back or has new tags is covered by 0057's triggers, which
-- queue that file's own path. A copy that leaves isn't: the recording it
-- leaves still carries what that copy said, and its other copies may be in
-- album folders the leaving file's path doesn't queue. These queue them, so
-- the recording is derived again from the copies it has left.
--
-- A file leaves its recording when collapse moves it to another one, when it
-- goes missing, and when its row is deleted. A recording left with no
-- present file queues nothing and keeps its edges, as a recording whose
-- files have all gone always has.
CREATE TRIGGER files_queue_local_edges_copies_left
AFTER UPDATE OF recording_node_id, missing_since ON files
WHEN OLD.recording_node_id IS NOT NEW.recording_node_id
  OR (OLD.missing_since IS NULL AND NEW.missing_since IS NOT NULL)
BEGIN
  DELETE FROM local_edges_pending WHERE file_path IN
    (SELECT file_path FROM files WHERE recording_node_id = OLD.recording_node_id AND missing_since IS NULL AND id != NEW.id);
  INSERT INTO local_edges_pending (file_path)
    SELECT file_path FROM files WHERE recording_node_id = OLD.recording_node_id AND missing_since IS NULL AND id != NEW.id;
END;

CREATE TRIGGER files_queue_local_edges_copies_deleted AFTER DELETE ON files
BEGIN
  DELETE FROM local_edges_pending WHERE file_path IN
    (SELECT file_path FROM files WHERE recording_node_id = OLD.recording_node_id AND missing_since IS NULL);
  INSERT INTO local_edges_pending (file_path)
    SELECT file_path FROM files WHERE recording_node_id = OLD.recording_node_id AND missing_since IS NULL;
END;
