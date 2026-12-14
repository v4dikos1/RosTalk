# RosTalk HTTP API `/api/v1`

Stage 3.2 adds a bearer-token HTTP API for bots and scripts. It is a thin
transport over the same control-plane operations the client uses: permissions,
hierarchy and the audit log are the code in `internal/perms`, `internal/roles`
and `internal/control`, not a second rule set.

- Full contract: [`openapi.yaml`](openapi.yaml).
- Base URL: `https://<LAN IP>:7443/api/v1` (the same certificate as the client;
  pin it with `--cacert` or the fingerprint from the invite link, ADR 0001).
- Every request needs `Authorization: Bearer <token>`.
- A token acts as exactly **one role**. Create it in the client under
  **Settings → Server → API** (or with `POST /tokens` using an existing
  administrator token). The plaintext is shown once; the database stores only
  its SHA-256 hash.
- Errors are JSON: `{"error":{"code":"permission_denied","message":"..."}}`.
  `401` — missing/unknown/expired/revoked token; `403` — the role may not do
  this; `404` — the object does not exist or is not visible; `400` — malformed
  input; `409` — the server refused the change.
- Secrets are never logged. Audit entries of API actions have `actorId: 0` and
  `actorName: "api:<token name>"`.

## Shared listening (control plane)

Stage P41 adds shared listening to a voice channel. It is carried by the
control protocol, not by this HTTP API: there are no `/music` endpoints and the
track never passes through the media plane. Every participant plays the track
in its own SoundCloud widget, so the server only synchronises the link, the
state and a position.

- `ClientFrame.set_channel_music` (`25`) carries one of `MusicStart`,
  `MusicPause`, `MusicResume`, `MusicSeek` or `MusicStop`. Every successful
  action is answered with `Ack`; everyone who may see the channel then receives
  `ChannelUpdated` with the new `Channel.music`.
- `Channel.music` is absent when nothing plays. It carries the canonical track
  `url`, `started_by`, `paused`, `position_ms` and a monotonic `revision`.
  `position_ms` is computed when the frame is built; clients correct drift
  locally instead of sharing a clock and ignore a revision that is not newer
  than the one they hold.
- Only a public full SoundCloud track link is accepted:
  `https://soundcloud.com/<user>/<track>`. `m.` and `www.` are normalised to
  `soundcloud.com`; query and fragment are dropped. `on.soundcloud.com` short
  links, sets, profiles, unlisted `/s-<secret>` links, `http`, non-SoundCloud
  hosts and links longer than 512 bytes are rejected with `INVALID_REQUEST`.
  An unlisted link is refused because `Channel.music` is broadcast to everyone
  who can view the channel. The URL is never logged and never echoed in an
  error.
- The caller must be in a normal voice channel with `PERMISSION_STREAM` to
  start a track. The starter and a moderator (`PERMISSION_MUTE_MEMBERS`) may
  pause, resume, seek, replace or stop it; `FINISHED` and `FAILED` are accepted
  only from the starter. A second track in the same channel is refused with
  `REJECTED`.
- At most ten `set_channel_music` requests per ten seconds per session; further
  requests get `RATE_LIMITED`. State lives in server memory only: it ends when
  the starter leaves the channel, when the channel is deleted and on restart.

## SoundCloud track search

Search uses the public SoundCloud web catalogue (ADR 0064). No application keys
or administrator setup are involved.

- `GET /music/search?q=<text>` requires a connected user session (an API token
  acting as a role is rejected). The query is 2–100 characters. A successful
  response is a JSON array of `{url, title, author}` with canonical public
  track links; private links, other services and duplicates are dropped.
- The limits are five searches per minute per user and 30 per minute for the
  whole server, with `429 rate_limited` beyond that. If the SoundCloud site
  changes and search cannot recover, the answer is `502
  music_search_unavailable`; it does not ask the administrator for keys.
- `GET /music/settings` requires `manage_server` and returns
  `{"source":"web"}`. `PUT /music/settings` is kept for older clients but no
  longer changes anything and does not read credentials.
- Queries, the public client id, cookies and track URLs are never logged.

## Smoke test

```sh
HOST=192.168.0.13:7443
TOKEN=... # from Settings → Server → API, shown once

# 200: the token has the right
curl --cacert rostalk-ca.pem -H "Authorization: Bearer $TOKEN" \
  "https://$HOST/api/v1/users?online=true"

# 403: a Member token trying to kick
curl --cacert rostalk-ca.pem -X POST -H "Authorization: Bearer $MEMBER_TOKEN" \
  -H 'Content-Type: application/json' -d '{"reason":"test"}' \
  "https://$HOST/api/v1/members/42/kick"
```

With a development server whose certificate is self-signed, `-k` is acceptable
for a local smoke test only.

## Users and channels

```sh
curl -H "Authorization: Bearer $TOKEN" "https://$HOST/api/v1/users"
curl -H "Authorization: Bearer $TOKEN" "https://$HOST/api/v1/users?q=anya&online=true"
curl -H "Authorization: Bearer $TOKEN" "https://$HOST/api/v1/channels"
```

`GET /channels` returns only channels the token role may view.

## Invites

```sh
# Create: role 3 (Member), 7 days, 5 logins. The url is in this reply only.
curl -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
  -d '{"roleId":3,"maxUses":5,"expiresInSeconds":604800}' \
  "https://$HOST/api/v1/invites"

curl -H "Authorization: Bearer $TOKEN" \
  "https://$HOST/api/v1/invites?include_inactive=true"

curl -X DELETE -H "Authorization: Bearer $TOKEN" \
  "https://$HOST/api/v1/invites/12"
```

## Moderation

```sh
# Kick (reason is optional)
curl -X POST -H "Authorization: Bearer $TOKEN" \
  -H 'Content-Type: application/json' -d '{"reason":"AFK"}' \
  "https://$HOST/api/v1/members/42/kick"

# Ban by key and address for one day
curl -X POST -H "Authorization: Bearer $TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{"reason":"spam","byKey":true,"byIp":true,"expiresInSeconds":86400}' \
  "https://$HOST/api/v1/members/42/ban"

# Move to channel 7; 0 removes the user from every channel
curl -X POST -H "Authorization: Bearer $TOKEN" \
  -H 'Content-Type: application/json' -d '{"channelId":7}' \
  "https://$HOST/api/v1/members/42/move"

curl -H "Authorization: Bearer $TOKEN" "https://$HOST/api/v1/bans"
curl -X DELETE -H "Authorization: Bearer $TOKEN" \
  "https://$HOST/api/v1/bans/ip/203.0.113.7"
```

An unknown or invisible channel returns `404`; a destination the target may not
join returns `403`, exactly like the client protocol.

## Audit

```sh
curl -H "Authorization: Bearer $TOKEN" \
  "https://$HOST/api/v1/audit?limit=50&action=member."
# next page
curl -H "Authorization: Bearer $TOKEN" \
  "https://$HOST/api/v1/audit?limit=50&before_id=1200"
```

## Tokens

```sh
curl -H "Authorization: Bearer $TOKEN" "https://$HOST/api/v1/tokens"

# Mint a token for the Moderator role, valid for 30 days
curl -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
  -d '{"name":"deploy-bot","roleId":2,"expiresInSeconds":2592000}' \
  "https://$HOST/api/v1/tokens"

curl -X DELETE -H "Authorization: Bearer $TOKEN" \
  "https://$HOST/api/v1/tokens/4"
```

Revocation and expiry are checked on every request, so a revoked token fails
with `401` immediately. A token whose role was deleted stays valid but has no
rights and receives `403 permission_denied`.

## Chat

The chat HTTP endpoints are used by the desktop core's loopback proxy and
authenticate with the per-session token that the server returns in `Welcome`
(see ADR 0022). An API token created with `POST /tokens` acts as a role and is
**not** accepted here: messages belong to a user.

```sh
SESSION=... # from Welcome.http_token; never leaves the client core
TOKEN_HEADER="Authorization: Bearer $SESSION"

# Newest page of a text channel
curl -H "$TOKEN_HEADER" \
  "https://$HOST/api/v1/chat/history?channelId=7&limit=50"

# Older page: pass nextCursor from the previous reply
curl -H "$TOKEN_HEADER" \
  "https://$HOST/api/v1/chat/history?channelId=7&cursor=$CURSOR"

# Direct conversation with user 42
curl -H "$TOKEN_HEADER" \
  "https://$HOST/api/v1/chat/history?peerId=42"

# Upload (raw bytes); send the returned id with SendMessage over the WebSocket
curl -X POST -H "$TOKEN_HEADER" -H 'Content-Type: application/octet-stream' \
  --data-binary @photo.png \
  "https://$HOST/api/v1/chat/attachments?channelId=7&name=photo.png"

# Download; images, video and audio are inline, other files (PDF, text,
# archives) are attachments
curl -OJ -H "$TOKEN_HEADER" \
  "https://$HOST/api/v1/chat/attachments/15"
```

The type is sniffed from the first 512 bytes, never from the file name. PNG,
JPEG, GIF, WebP, `video/mp4`, `video/webm`, `audio/mpeg`, `audio/ogg`,
`audio/wav`, PDF, plain UTF-8 text, ZIP, RAR, 7z and `application/octet-stream`
are accepted; HTML, SVG and XML are rejected with `415 unsupported_type`.
Images and media are served `inline`; archives and other files always carry
`Content-Disposition: attachment` and `X-Content-Type-Options: nosniff`.
Attachment reads use `http.ServeContent`, so `Range` requests answer `206` and
a player can seek. Uploads are written to a temporary file as they arrive; the
size limit and the disk quota are checked during the transfer.

Messages are sent, edited and deleted over the control WebSocket
(`ChatSend`, `EditMessage`, `DeleteMessage`, `ChatHistory`, `MarkRead`);
live updates arrive as `MessageCreated`, `MessageUpdated`, `MessageDeleted`
and `UnreadUpdated` events. The HTTP endpoints are only the paged history and
the file bytes, which are awkward inside the protobuf state channel.

Reactions use the control WebSocket too: `ReactMessage` adds or removes the
caller's emoji (the reply is an `Ack`) and every participant receives
`ReactionsUpdated` with the complete list for that message, so a client replaces
its copy instead of patching it. Reactions need the same rights as sending; a
message accepts at most 20 different emoji, one emoji is at most 32 bytes, and a
message that cannot be seen is reported as `not_found`. Deleting a message
removes its reactions with it. A history message carries `reactions` only when
it has any (`userIds` may be truncated to 100 while `count` stays exact):

```json
{
  "id": 42,
  "channelId": 7,
  "senderId": 3,
  "body": "hello",
  "reactions": [
    {"emoji": "👍", "count": 2, "userIds": [4, 5]},
    {"emoji": "🔥", "count": 1, "userIds": [6]}
  ],
  "attachments": [],
  "mentionUserIds": []
}
```

Editing is restricted to the author: `manage_messages` allows deleting and
moderating another user's message, but not rewriting it (ADR 0025).

Limits: `max_attachment_bytes` (25 MiB by default, 1 MiB…2 GiB),
`attachment_quota_bytes` (1 GiB) and `message_retention_days` (0 = forever)
live in the settings table. The effective attachment limit is also part of
`ServerInfo.max_attachment_bytes`, so the client checks the same number the
server enforces. Change the limits in the admin UI (Server → General) or with:

```sh
rostalk-server admin settings set max_attachment_bytes 33554432
rostalk-server admin settings set message_retention_days 90
```

The retention sweeper runs every 15 minutes in batches and also removes
unclaimed uploads older than one hour.

History can be exported as JSON Lines; the server streams it in batches:

```sh
curl -OJ -H "$TOKEN_HEADER" \
  "https://$HOST/api/v1/chat/export?channelId=7"
```

## GIF catalogue

The server owns one KLIPY key for the whole server; clients never talk to the
provider. `ServerInfo.gif_enabled` (protocol field 11) is true only when an
administrator has switched the catalogue on and a usable key is configured.
When it is false, clients hide the picker entirely. The same flag arrives in the
snapshot and in `ServerUpdated`.

Browsing and media use the user session token from `Welcome`, like chat: an API
token acting as a role is rejected with `403`, and the user needs `attach_files`
because a chosen GIF becomes a normal attachment. Settings and the key accept a
session or an API token whose role has `manage_server`, exactly like the server
icon.

| Method and path | Credential and right | Purpose |
|---|---|---|
| `GET /gifs/trending?cursor&locale` | session + `attach_files` | one page of trending GIFs |
| `GET /gifs/search?q&cursor&locale` | session + `attach_files` | one page of search results |
| `GET /gifs/media/{id}` | session + `attach_files` | preview or full GIF bytes |
| `GET /gifs/settings` | session or token + `manage_server` | switch, key source and key health |
| `PUT /gifs/settings` | session or token + `manage_server` | change the switch |
| `PUT /gifs/key` | session or token + `manage_server` | validate and store a key |
| `DELETE /gifs/key` | session or token + `manage_server` | remove the key |

```sh
# Trending page for Russian results
curl -H "$TOKEN_HEADER" \
  "https://$HOST/api/v1/gifs/trending?locale=ru"

# Search; pass the opaque cursor from the previous reply as cursor
curl -H "$TOKEN_HEADER" \
  "https://$HOST/api/v1/gifs/search?q=cat&locale=en"

# Bytes of a preview (32 lowercase hex characters)
curl -H "$TOKEN_HEADER" \
  "https://$HOST/api/v1/gifs/media/0f1e2d3c4b5a69788796a5b4c3d2e1f0" \
  -o preview.gif
```

A page is `{"items":[{"id","previewId","width","height","title"}],"next":"..."}`
with `next` null on the last page. `id` and `previewId` are opaque server ids,
never provider URLs; an unknown, expired or evicted id returns
`404 not_found`. The query is trimmed and must be 2–100 characters; `cursor` is
at most 2048 characters; `locale` is `ru` or `en`, and any other value falls
back to `en`. Extra query parameters are ignored.

The administrator sees
`{"enabled":bool,"configured":bool,"source":"none|file|env","health":"unknown|ok|key_rejected|unavailable","failures":{reason:count}}`
from `GET` and after a successful `PUT`. `enabled` is the stored switch,
`configured` says a usable key exists, `source` says where it came from,
`health` is the last observed provider state, and `failures` counts closed
reasons since start (page skips `no_gif`, `bad_url`, `host`, `url_long`,
`id_invalid`; media failures `id_unknown`, `too_large`, `bad_signature`,
`status_4xx`, `status_5xx`, `timeout`, `network`, `rate_limited`, `cooldown`).
The counters never contain a URL, a query or the key, and only `manage_server`
can read them. `PUT /gifs/settings` takes
`{"enabled":true}`. `PUT /gifs/key` takes `{"key":"..."}`: the key must be 8–512
visible ASCII characters, the server checks it with one provider request, and
only then stores it; a rejected key is not saved. Bodies must be
`application/json`, at most 1 KiB, with no unknown fields. `DELETE /gifs/key`
returns `204` and removes the stored key. The key itself is never returned by
any route.

The key lives in `<data>/gif-api-key` with mode 0600, or in
`ROSTALK_GIF_API_KEY`. When the variable is set it wins and `PUT` and `DELETE`
answer `409 key_managed_by_environment`; the switch still works. Changing the
key through the API clears the page cache and the id table immediately. A manual
file edit applies after a restart. The catalogue is off by default; while it is
off or has no key, the server makes no outbound request.

Successful catalogue and settings replies carry `Cache-Control: no-store`.
Media carries `Content-Type` from its signature (`image/gif`, or `image/webp` for
a preview), `X-Content-Type-Options: nosniff`,
`Content-Disposition: inline`, `Content-Security-Policy: default-src 'none'; sandbox`,
and `Cache-Control: private, max-age=600` (zero when the media cache is off).

Error codes:

| Status | `code` | When |
|---|---|---|
| 400 | `invalid_request` | empty or short query, long cursor, bad JSON |
| 400 | `invalid_key` | the key fails the length or character check |
| 400 | `key_rejected` | KLIPY rejected the key during `PUT /gifs/key` |
| 401 | `unauthenticated` | missing, expired or revoked session/token, or a banned session |
| 403 | `permission_denied` | API token on the catalogue; no `attach_files` or `manage_server` |
| 404 | `not_found` | unknown media id, or the route does not exist |
| 409 | `gif_not_configured` | the catalogue is switched off or has no key |
| 409 | `key_managed_by_environment` | `PUT` or `DELETE /gifs/key` while the key comes from the environment |
| 429 | `rate_limited` | a user, actor, server or provider limit; `Retry-After` says when to retry and the JSON body carries the same integer as `retry_after` |
| 502 | `gif_unavailable` | any provider failure, including a rejected key seen by a member and an API page above 512 KiB |
| 502 | `gif_bad_media` | the bytes are not a GIF (or a WebP preview) by signature |
| 502 | `gif_too_large` | the full GIF exceeded 8 MiB or the preview 1 MiB |
| 504 | `gif_timeout` | a provider phase exceeded its time budget |

Limits are enforced per user and per server: trending and search allow a burst
of 10 and then one every 2 seconds per user; media allows a burst of 120 and
then 20 per second per user; settings and key allow a burst of 5 and then one
every 10 seconds per actor. Outbound provider requests are limited to a burst of
30 and then one per second for the whole server, and a provider `429` pauses
calls for `Retry-After` (60 seconds by default, at most 300). Media downloads
from the provider are capped at eight in flight; further requests wait for a
free slot (bounded by the request context) instead of failing, and no body
buffer is allocated before the slot is held.

Search text and result metadata pass through the server and are visible to its
operator, though the text is not written to the log. KLIPY sees the server's IP
address, the query and a stable pseudonymous per-user `customer_id`; it does not
see the client's address, nickname or identity key. The page cache is shared, so
the pseudonym is sent only when the server actually fetches a page.

## Music source cookies

Some external music sources refuse anonymous extraction and answer a bot check.
The administrator can store one Netscape cookie file for the whole server. The
gateway that plays the track receives it; participants do not need an account.

| Method and path | Credential and right | Purpose |
|---|---|---|
| `GET /music-cookies` | session or token + `manage_server` | whether a file is stored |
| `PUT /music-cookies` | session or token + `manage_server` | store or replace the file |
| `DELETE /music-cookies` | session or token + `manage_server` | remove the file |

`PUT` takes `{"cookies":"..."}` with the text of a Netscape `cookies.txt`, at
most 512 KiB, and answers `{"configured":bool,"source":"none|file"}`; the
contents are never returned by any route. `DELETE` answers `204` and is
idempotent. The file lives in `<data>/music-cookies.txt` with mode 0600, is
written atomically, and is sent only over the loopback link to the trusted music
gateway when a track starts. It never reaches a log.

| Status | `code` | When |
|---|---|---|
| 400 | `invalid_request` | wrong content type, bad JSON or trailing data |
| 400 | `invalid_cookies` | the text is empty or not a Netscape cookie file |
| 403 | `permission_denied` | no `manage_server` |
| 409 | `music_cookies_unavailable` | the server has no music gateway configured |
| 413 | `cookies_too_large` | the file exceeds 512 KiB |

## Avatars

Every user carries an `avatarHash` (see `User` in the snapshot and
`UserUpdated` events). An empty string means "no avatar". The bytes live at
`GET /api/v1/avatars/{hash}` and never change for one hash, so clients cache
them forever. The desktop core loads them through its loopback proxy; the page
never talks to the server.

These endpoints use the user session token from `Welcome`, like chat. An API
token acts as a role and is rejected.

```sh
# Set your own avatar: PNG, JPEG, WebP or GIF up to 4 MiB
curl -X PUT -H "$TOKEN_HEADER" -H 'Content-Type: image/png' \
  --data-binary @me.png "https://$HOST/api/v1/avatars/me"
# {"avatarHash":"9f86d0…"}

# Read any avatar (the shape is already 256x256, immutable)
curl -H "$TOKEN_HEADER" \
  "https://$HOST/api/v1/avatars/9f86d0…" -o avatar.png

# Remove your own
curl -X DELETE -H "$TOKEN_HEADER" \
  "https://$HOST/api/v1/avatars/me"
```

Only the owner changes a picture. There is no route that resets another
user's avatar, not even for `manage_server`: a client that still calls the old
`DELETE /api/v1/members/{id}/avatar` gets `404 not_found` and the target keeps
its hash and file (ADR 0035).

The server decodes the picture, centre-crops it to a square, scales it to
256×256 and re-encodes it as PNG (when it has transparency) or JPEG. The upload
name and declared type are ignored; the type is read from the bytes. The same
picture uploaded by two users is stored once. Changes are rate limited (five
quick changes, then one every 20 s) and each change is written to the audit log
(`avatar.update`, `avatar.clear`). Historical `member.avatar_reset` entries
written before ADR 0035 stay readable; new ones are never written.

### Server icon

`ServerInfo.icon_hash` carries the content hash of the server icon, an empty
string when the server has none. The bytes use the same store and the same
`GET /api/v1/avatars/{hash}` route as user avatars, so nothing else is needed
to display the icon. Changing it requires `manage_server`; a user session token
and an API token acting as a role are both accepted and checked the same way.

```sh
# Set the server icon: PNG, JPEG, WebP or GIF up to 4 MiB
curl -X PUT -H "$TOKEN_HEADER" -H 'Content-Type: image/png' \
  --data-binary @server.png "https://$HOST/api/v1/server/icon"
# {"iconHash":"9f86d0…"}

# Remove it
curl -X DELETE -H "$TOKEN_HEADER" \
  "https://$HOST/api/v1/server/icon"
```

The server re-encodes the picture like a user avatar. A file is only deleted
when neither a user avatar nor the server icon references its hash, so an icon
and an avatar may share one picture. Changes are written to the audit log as
`server.icon_update` and `server.icon_clear`; a token appears there as
`api:<name>`.

## New Year event

Use the session bearer issued in `Welcome` for every route under
`/api/v1/events/new-year`. The Rust loopback proxy forwards the active
method and path pairs under `/events/new-year`. Send GETs with an empty body
and omit query strings. Send PUTs and POSTs with one `application/json`
object. Successful responses are JSON with status 200 and
`Cache-Control: no-store`.

| Method and suffix | Request | Success |
|---|---|---|
| GET `/support` | Empty | `apiVersion: 1`, `season: "2026-12"`, current `phase`, and `phaseEndsInMs` according to the server clock (zero when closed) |
| GET `/me` | Empty | State, with empty progress when the caller has yet to enroll |
| PUT `/me/enrollment` | `{}` | State after idempotent enrollment |
| POST `/me/claim` | `{"day":"2026-12-01"}` | `{itemId, state}` after claiming one catalog item |
| POST `/me/water` (deprecated) | `{"day":"2026-12-01"}` | Current state for an enrolled player on the current active day |
| POST `/me/spins` | `{requestId, includeDecor?}`, where the ID is a lowercase UUID v4 | `{receipt, state}`, with the item, duplicate flag, refund and cost in the receipt |
| PUT `/me/layout` | `{version, background, placements, decor?}` | State after replacing the layout |
| GET `/trees/{id}` | Canonical positive decimal user ID up to signed 64-bit max | `{tree: {growthDays, background, placements, decor}}` or `{tree: null}` |

The season is active from local midnight December 1 until local midnight
January 1, then in read-only gallery mode through January 15. Before the
season, support and state report `upcoming`, and the client neither offers
nor opens the tree: it appears exactly on December 1 in the season zone.
Claiming needs the active phase and is available once per server day.
After the gallery, support reports `closed`. State includes `zone`, `day`,
`nextDayAt`, the snowflake balance, claims, inventory, layout, available
backgrounds and the latest 20 ledger entries. Times are UTC RFC3339 and day
keys are local ISO dates. The legacy fields `water`, `wateredDays` and
`growthDays` report `0`, `[]` and `31`. The deprecated watering endpoint
only refreshes state and is omitted from the current loopback proxy.

Enrollment enables activity accrual even when the client closes or disables
the plugin. Qualifying five-minute voice checkpoints earn 2 flakes up to
24 per day. Accepted channel text earns 1 flake at least 60 seconds apart
up to 6 per day. Roulette costs 6 flakes, with a 2-flake refund if the item
is already owned. Use a lowercase canonical UUID v4 for each deliberate spin.
A committed ID returns its original receipt and fresh state on replay,
including in the gallery. Support and tree reads leave participation unchanged.

Send at most `maxPlacements` placements in back-to-front order, within owned
quantities. It is 20 by default and reported as 0 when the server lifts the
cap with `ROSTALK_NEW_YEAR_UNLIMITED_PLACEMENTS`.
Both `dusk` and `aurora` are available from the start. Reset with an empty
placements array and `dusk`. Submit the current layout version.
An identical replay returns the current state. Each placement uses integer
`x`, `y`, `scale`, and `rotation`. The crown accepts `140 <= y <= 930`
and `abs(x - 500) <= floor(0.42 * y) - 35`, with `scale` from 60 to 140
percent and `rotation` from -45 to 45 degrees. Tree viewing is available in
the active season and gallery for self and visible online members.
Scene decorations are a bit mask in `decor`: lights and star (1), presents
(2), snowman (4) and reindeer (8). Lights and star are available by default.
`unlockedDecor` in the player's state advertises the supported feature and
the bits they can enable. A layout write that omits `decor` retains the
saved selection. A selection containing an unearned decoration is rejected.
When the state includes `unlockedDecor`, a client can send `includeDecor: true`
to add one item to each of three rarity pools in the case. Presents are rare,
snowmen are epic and reindeer are legendary. A repeat grants the usual 2-flake
refund. Calendar rewards and case requests without the flag draw from the
base catalog. Scene items are returned in the case receipt and represented
by their bits in state.

| Status | Event codes |
|---|---|
| 400 | `invalid_request`, `invalid_layout` |
| 401 | `unauthenticated` for a missing, expired or revoked session |
| 403 | `permission_denied` for a role-only token |
| 404 | `not_found` for an unavailable route or an unknown, offline or hidden peer |
| 409 | `event_closed`, `not_enrolled`, `day_changed`, `already_claimed`, `insufficient_flakes`, `layout_conflict`, `not_owned` |
| 413 | `file_too_large` above 256 bytes, or 4096 for layout |
| 415 | `unsupported_media_type` for a mutation with a different media type |
| 429 | `rate_limited` after a burst of 8 mutations per user, refilling one per second. `Retry-After: 1`. |
| 500 | `internal` |

Set `ROSTALK_NEW_YEAR_TZ` to an IANA timezone before the season is first
initialized. The server uses a valid `TZ` from its process environment when
the event setting is empty, then UTC. In Docker these are the environment
variables inside the server container. Startup logs the effective zone and
the database preserves it for the season across restarts. If the server needs
to initialize a season and the explicit event zone is invalid, chat continues
with the event unavailable. Set
`ROSTALK_NEW_YEAR_DISABLED=true` to leave the event routes and activity hooks
out. Set `ROSTALK_NEW_YEAR_UNLIMITED_PLACEMENTS=true` to accept layouts of any
size; state then reports `maxPlacements` 0. Season records expire at local
midnight February 1. An enabled server
purges them at startup or at the expiry boundary.
