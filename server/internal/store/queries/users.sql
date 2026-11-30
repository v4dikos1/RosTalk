-- name: GetUserByPublicKey :one
SELECT * FROM users WHERE public_key = ?;

-- name: GetUserByID :one
SELECT * FROM users WHERE id = ?;

-- name: ListUsers :many
SELECT * FROM users ORDER BY id;

-- name: UpsertUser :one
INSERT INTO users (public_key, nickname, created_at, last_seen_at, last_ip)
VALUES (?, ?, ?, ?, ?)
ON CONFLICT (public_key) DO UPDATE SET
    nickname     = excluded.nickname,
    last_seen_at = excluded.last_seen_at,
    -- An empty address (a transport without one) must not erase the stored
    -- one: the roster filters bans by that value (stage P35).
    last_ip      = CASE WHEN excluded.last_ip <> '' THEN excluded.last_ip ELSE users.last_ip END
RETURNING *;

-- name: ListUserIDsByLastIP :many
SELECT id FROM users WHERE last_ip = ? ORDER BY id;

-- name: SetUserAdmin :one
UPDATE users SET is_admin = 1 WHERE public_key = ? RETURNING *;

-- name: CountAdmins :one
SELECT count(*) FROM users WHERE is_admin = 1;

-- name: CountUsers :one
SELECT count(*) FROM users;

-- name: UpdateUserNickname :exec
UPDATE users SET nickname = ?, last_seen_at = ? WHERE id = ?;

-- name: SetUserLastSeen :exec
UPDATE users SET last_seen_at = ? WHERE id = ?;

-- name: SetUserAvatar :exec
UPDATE users SET avatar_hash = ? WHERE id = ?;

-- name: CountUsersWithAvatar :one
SELECT count(*) FROM users WHERE avatar_hash = ?;

-- name: FindUserByNickname :one
SELECT * FROM users WHERE nickname = ? COLLATE NOCASE LIMIT 1;

