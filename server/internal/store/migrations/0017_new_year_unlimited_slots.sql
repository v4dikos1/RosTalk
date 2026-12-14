-- Lift the fixed 20-place ornament cap: a server with unlimited placements
-- stores slot 20 and above. SQLite cannot widen a CHECK constraint in place,
-- so replay the table with the same columns and copy every row across.
CREATE TABLE ny_layout_replacement (
    season TEXT NOT NULL,
    user_id INTEGER NOT NULL,
    slot INTEGER NOT NULL CHECK (slot >= 0),
    item TEXT NOT NULL,
    x INTEGER NOT NULL CHECK (x BETWEEN 0 AND 1000),
    y INTEGER NOT NULL CHECK (y BETWEEN 0 AND 1000),
    scale INTEGER NOT NULL CHECK (scale BETWEEN 60 AND 140),
    rotation INTEGER NOT NULL CHECK (rotation BETWEEN -45 AND 45),
    PRIMARY KEY (season, user_id, slot),
    FOREIGN KEY (season, user_id, item) REFERENCES ny_inventory (season, user_id, item) ON DELETE CASCADE
) STRICT;

INSERT INTO ny_layout_replacement
    (season, user_id, slot, item, x, y, scale, rotation)
SELECT season, user_id, slot, item, x, y, scale, rotation
FROM ny_layout;

DROP TABLE ny_layout;

ALTER TABLE ny_layout_replacement RENAME TO ny_layout;
