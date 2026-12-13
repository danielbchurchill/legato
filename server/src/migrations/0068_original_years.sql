-- #672: the year a record first came out, beside the year its own files
-- give it. A reissue's year made an artist's career look decades long and
-- moved albums to the wrong decade in Insights. A track's original year is
-- the earliest of its files' original date, original year and own date, and
-- its album's MusicBrainz first-release date (entities/originalYears.ts).
-- Recompute fills these (entities/aggregate.ts), so they're NULL until the
-- first one after this; what reads them falls back to year_min and year_max
-- meanwhile. year_min and year_max stay the album's own year, which is what
-- the app shows for an album everywhere but Insights.
ALTER TABLE recordings ADD COLUMN original_year INTEGER;
ALTER TABLE albums ADD COLUMN original_year_min INTEGER;
ALTER TABLE albums ADD COLUMN original_year_max INTEGER;
