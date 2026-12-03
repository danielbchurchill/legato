-- #592: the map options' one "people" chip (the showCreditNodes setting)
-- becomes a chip per role: producers, engineers, mixers, mastering, players
-- and others (src/panels/mapShow.ts). A new map starts with every role off,
-- but a map that existed before keeps what it showed.
--
-- Until #592 the map had a place only for producers and engineers
-- (layout/seed.ts seeded no one else), so "people on" drew exactly those
-- two roles. It becomes producers and engineers on and the other four off;
-- turning all six on would add people that map never drew and settle them
-- into its layout. "People off" becomes all six off.
--
-- Never set is the case that needs telling apart. Since #549 the chip was on
-- until someone turned it off, so a library that already has a map, one with
-- positions rows (layout/seed.ts writes them for every node on the map once
-- a scan has run), showed its producers and engineers and keeps them. A data
-- dir with no positions, new or never scanned, has no map yet, gets no rows
-- here, and so starts with every role off, as a new map does.
--
-- INSERT OR IGNORE, so nothing already set is changed. showCreditNodes stays
-- where it is: nothing reads it any more, and an older client pointed at
-- this server still finds the value it had.
WITH people(shown) AS (
  SELECT COALESCE(
    (SELECT value = 'true' FROM settings WHERE key = 'showCreditNodes'),
    (SELECT 1 FROM positions WHERE granularity = 'tracks' LIMIT 1)
  )
),
roles(key, drawn) AS (
  VALUES
    ('showProducers', 1),
    ('showEngineers', 1),
    ('showMixers', 0),
    ('showMastering', 0),
    ('showPlayers', 0),
    ('showOtherPeople', 0)
)
INSERT OR IGNORE INTO settings (key, value)
SELECT roles.key, CASE WHEN people.shown AND roles.drawn THEN 'true' ELSE 'false' END
FROM people, roles
WHERE people.shown IS NOT NULL;

-- Everyone credited with a role gets a place on the map now, where only
-- producers and engineers had one (layout/seed.ts, creditRoles.ts). A scan's
-- recompute places them, but the chips for the new roles shouldn't wait for
-- the next scan, so each person without a place gets the seed that
-- recompute would give them: the middle of every track any role of theirs
-- is on, counted once per credit, or the origin when none of those tracks
-- has a place yet (centroidSeeds). A person who is also an artist of yours
-- is an artist node, and keeps the artist seed (#273). Nobody who has a
-- place moves, and nothing else changes (#274).
INSERT OR IGNORE INTO positions (node_id, granularity, seed_x, seed_y, seed_version)
SELECT person.id, 'tracks', COALESCE(AVG(track.seed_x), 0), COALESCE(AVG(track.seed_y), 0), 1
FROM nodes person
JOIN edges credit ON credit.to_node = person.id
  AND credit.type IN ('produced_by', 'engineered_by', 'mixed_by', 'mastered_by', 'performed_credit',
                      'arranged_by', 'conducted_by', 'remixed_by', 'dj_mixed_by')
LEFT JOIN positions track ON track.node_id = credit.from_node AND track.granularity = 'tracks'
  AND EXISTS (SELECT 1 FROM files f WHERE f.recording_node_id = credit.from_node)
WHERE person.type = 'credit'
GROUP BY person.id;
