-- Keep the id after the original is removed. Message ids are never reused,
-- and the read path then emits an unavailable preview instead of old text.
ALTER TABLE messages ADD COLUMN reply_to_message_id INTEGER CHECK (reply_to_message_id > 0);
