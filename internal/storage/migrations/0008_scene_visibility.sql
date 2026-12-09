-- The visibility window: the rectangle of a scene's map that players see,
-- in pixels of the map image ((visible_x, visible_y) is its top-left
-- corner). All four NULL means the whole map is revealed, which is what
-- existing scenes keep. The server also checks that the rectangle lies
-- within the map, whose size is stored with the image.
ALTER TABLE scenes ADD COLUMN visible_x REAL CHECK (visible_x >= 0);
ALTER TABLE scenes ADD COLUMN visible_y REAL CHECK (visible_y >= 0);
ALTER TABLE scenes ADD COLUMN visible_width REAL CHECK (visible_width > 0);
ALTER TABLE scenes ADD COLUMN visible_height REAL CHECK (
    CASE WHEN visible_height IS NULL
        THEN visible_x IS NULL AND visible_y IS NULL AND visible_width IS NULL
        ELSE visible_height > 0 AND visible_x IS NOT NULL AND visible_y IS NOT NULL AND visible_width IS NOT NULL
    END);
