-- The last address a user authenticated from (stage P35). It is written on
-- every successful login from the transport address and never sent to clients;
-- the member roster hides users whose stored address has an active IP ban.
--
-- The column is additive and defaulted, so an older binary that does not know
-- it keeps working. The partial index keeps lookups cheap without indexing the
-- default empty value.
ALTER TABLE users ADD COLUMN last_ip TEXT NOT NULL DEFAULT '';

CREATE INDEX users_last_ip ON users (last_ip) WHERE last_ip <> '';
