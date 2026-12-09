-- Legato v4 (#638): a node someone dropped by hand is "placed". The map's
-- physics holds it where it was dropped, the line-clearance force leaves it
-- alone, and its pin shows on hover. The drop's spot is already user_x/user_y
-- and settled_x/settled_y (0036); this says it stays there. Every row from
-- before reads as not placed, so a node dragged under #46's rules (a drop
-- was only a starting point) keeps drifting as it did. "Tidy map" and
-- "release placement" clear it (layout/settled.ts), and so does "rebuild
-- map" (routes/layout.ts).
ALTER TABLE positions ADD COLUMN placed INTEGER NOT NULL DEFAULT 0;
