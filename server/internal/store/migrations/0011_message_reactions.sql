-- Stage P39: emoji reactions. One row per (message, user, emoji).
--
-- A reaction is identified by the message, its author and the emoji, so adding
-- the same emoji twice is a no-op and removing an absent one changes nothing.
-- The message and user foreign keys cascade: a deleted message (or account)
-- takes its reactions with it, and the retention sweeper needs no extra step.
-- Emoji length is checked in bytes by the server; the column CHECK bounds the
-- stored text as a second line of defence.

CREATE TABLE message_reactions (
    message_id INTEGER NOT NULL REFERENCES messages (id) ON DELETE CASCADE,
    user_id    INTEGER NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    emoji      TEXT    NOT NULL,
    created_at INTEGER NOT NULL,
    PRIMARY KEY (message_id, user_id, emoji),
    CHECK (length(emoji) BETWEEN 1 AND 32),
    CHECK (created_at >= 0)
);

CREATE INDEX message_reactions_message_idx ON message_reactions (message_id, created_at);
