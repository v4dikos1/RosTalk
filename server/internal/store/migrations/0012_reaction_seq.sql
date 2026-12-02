-- Stage P39 review: persistent insertion order for reactions.
--
-- created_at has millisecond resolution, so two reactions of different emoji
-- added in the same millisecond had no stable order; the list query then broke
-- the tie by user id, which is not the order the users reacted in. seq is a
-- monotonic insertion counter: existing rows take their rowid (the order
-- SQLite stored them in) and new rows take max(seq) + 1 in the insert.
--
-- The column stays nullable only for the INSTANT between this ALTER and the
-- backfill below; every row written afterwards carries a value.

ALTER TABLE message_reactions ADD COLUMN seq INTEGER;

UPDATE message_reactions SET seq = rowid WHERE seq IS NULL;

-- The ordering no longer reads created_at, so the old index is replaced by one
-- that serves both the WHERE and the ORDER BY of ListMessageReactions.
DROP INDEX message_reactions_message_idx;

CREATE INDEX message_reactions_message_seq_idx ON message_reactions (message_id, seq);
