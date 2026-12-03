CREATE TABLE ny_spins_replacement (
    season TEXT NOT NULL,
    user_id INTEGER NOT NULL,
    request_id TEXT NOT NULL,
    item TEXT NOT NULL,
    duplicate INTEGER NOT NULL CHECK (duplicate IN (0, 1)),
    refund INTEGER NOT NULL CHECK (refund IN (0, duplicate * 2)),
    PRIMARY KEY (season, user_id, request_id),
    FOREIGN KEY (season, user_id) REFERENCES ny_players (season, user_id) ON DELETE CASCADE
) STRICT;

INSERT INTO ny_spins_replacement (season, user_id, request_id, item, duplicate, refund)
SELECT season, user_id, request_id, item, duplicate, refund FROM ny_spins;
DROP TABLE ny_spins;
ALTER TABLE ny_spins_replacement RENAME TO ny_spins;
