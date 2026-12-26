CREATE TABLE ny_trades (
    id TEXT PRIMARY KEY,
    season TEXT NOT NULL,
    sender INTEGER NOT NULL,
    recipient INTEGER NOT NULL CHECK (recipient <> sender),
    offered TEXT NOT NULL,
    wanted TEXT NOT NULL CHECK (wanted <> offered),
    status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','accepted','closed')),
    created_ms INTEGER NOT NULL,
    FOREIGN KEY (season, sender) REFERENCES ny_players (season, user_id) ON DELETE CASCADE,
    FOREIGN KEY (season, recipient) REFERENCES ny_players (season, user_id) ON DELETE CASCADE
) STRICT;
CREATE INDEX ny_sent ON ny_trades (season, sender, status);
CREATE INDEX ny_received ON ny_trades (season, recipient, status);
CREATE UNIQUE INDEX ny_pair ON ny_trades (season, sender, recipient) WHERE status = 'pending';
