-- Raise the daily activity cap to 50 snowflakes: 10 from chat and 40 from
-- voice. SQLite cannot widen a CHECK constraint in place, so replay the table
-- with the same columns and defaults and copy every row across.
CREATE TABLE ny_days_replacement (
    season TEXT NOT NULL,
    user_id INTEGER NOT NULL,
    day TEXT NOT NULL CHECK (length(day) = 10 AND day GLOB '2026-12-[0-3][0-9]'
                            AND day BETWEEN '2026-12-01' AND '2026-12-31'),
    claimed_item TEXT DEFAULT NULL,
    watered INTEGER NOT NULL DEFAULT 0 CHECK (watered IN (0, 1)),
    voice_flakes INTEGER NOT NULL DEFAULT 0 CHECK (voice_flakes BETWEEN 0 AND 40),
    chat_flakes INTEGER NOT NULL DEFAULT 0 CHECK (chat_flakes BETWEEN 0 AND 10),
    PRIMARY KEY (season, user_id, day),
    FOREIGN KEY (season, user_id) REFERENCES ny_players (season, user_id) ON DELETE CASCADE
) STRICT;

INSERT INTO ny_days_replacement
    (season, user_id, day, claimed_item, watered, voice_flakes, chat_flakes)
SELECT season, user_id, day, claimed_item, watered, voice_flakes, chat_flakes
FROM ny_days;

DROP TABLE ny_days;

ALTER TABLE ny_days_replacement RENAME TO ny_days;
