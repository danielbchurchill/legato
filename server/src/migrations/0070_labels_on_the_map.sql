-- #679: record labels become a kind the map can show, behind a "labels" chip
-- in the map options (src/panels/mapShow.ts), off by default. Until now a
-- label had no place on the map: layout/seed.ts seeded tracks, albums,
-- artists and credited people, and GET /nodes only serves what has a place.
--
-- A map that existed before shows what it showed, so labels are off there,
-- written down as 0061 wrote down the roles it kept. A data dir with no map
-- yet, new or never scanned, gets nothing here and starts from the chip's own
-- default, which is off too. INSERT OR IGNORE, so a value already set stays.
INSERT OR IGNORE INTO settings (key, value)
SELECT 'showLabels', 'false'
WHERE EXISTS (SELECT 1 FROM positions WHERE granularity = 'tracks');

-- Labels get a dot size of their own, which the map options' one "dot size"
-- slider writes with the others (src/canvas/nodeTypes.ts). The slider shows
-- the mean of every kind's size, a missing one counting as 1, so a library
-- that moved it starts its labels at what it shows now, and the slider
-- doesn't move when a fifth kind joins the mean. One that never moved it
-- has no sizes and gets none.
INSERT OR IGNORE INTO settings (key, value)
SELECT 'nodeSize:label', printf('%.2f', (SUM(CAST(value AS REAL)) + (4 - COUNT(*))) / 4.0)
FROM settings
WHERE key IN ('nodeSize:artist', 'nodeSize:release', 'nodeSize:recording', 'nodeSize:credit')
HAVING COUNT(*) > 0;

-- Every label a track names gets the place the next recompute would give it,
-- so the chip has something to draw before the next scan: the middle of the
-- placed tracks with a file that it put out, or the origin when none of them
-- has a place yet (centroidSeeds, layout/seed.ts). Nothing that has a place
-- moves (#274).
INSERT OR IGNORE INTO positions (node_id, granularity, seed_x, seed_y, seed_version)
SELECT label.id, 'tracks', COALESCE(AVG(track.seed_x), 0), COALESCE(AVG(track.seed_y), 0), 1
FROM nodes label
JOIN edges line ON line.to_node = label.id AND line.type = 'released_on'
LEFT JOIN positions track ON track.node_id = line.from_node AND track.granularity = 'tracks'
  AND EXISTS (SELECT 1 FROM files f WHERE f.recording_node_id = line.from_node)
WHERE label.type = 'label'
GROUP BY label.id;
