// Package gifs is the server-side KLIPY catalogue: search, trending and media
// delivery for the RosTalk client. The client never talks to the provider: it
// receives opaque media ids and the server proxies the bytes.
//
// # Provider contract
//
// Chosen on 2026-11-30 from docs.klipy.com "Migrate from Tenor": the
// Tenor-compatible API is used because its cursor and response objects match
// the catalogue shape the client already understands.
//
//	GET https://api.klipy.com/v2/search
//	    ?key=&q=&limit=24&locale=ru_RU|en_US&contentfilter=high&pos=
//	GET https://api.klipy.com/v2/featured
//	    ?key=&limit=24&locale=ru_RU|en_US&contentfilter=high&pos=
//
// `key` is required; `pos` is the opaque `next` value of the previous page and
// is omitted on the first page. `locale` is an ISO 639-1 language with an
// optional ISO 3166-1 country, `contentfilter` is off|low|medium|high, and
// `limit` is 1..50. Search also accepts `q` (required there) and both accept
// `searchfilter`, `country`, `media_filter`, `random` and `ar_range`, which
// this package does not send.
//
// The 200 response is:
//
//	{
//	  "results": [
//	    {
//	      "id": "4551195970372378",
//	      "title": "Greetings: Man Waving Hello",
//	      "content_description": "A man waves hello",
//	      "media_formats": {
//	        "gif":        {"url": "...", "dims": [498, 498], "size": 2614179},
//	        "mediumgif":  {"url": "...", "dims": [640, 640], "size": 873745},
//	        "tinygif":    {"url": "...", "dims": [220, 220], "size": 149153},
//	        "nanogif":    {"url": "...", "dims": [90, 90], "size": 32170},
//	        "gifpreview": {"url": "...", "dims": [640, 640], "size": 25496},
//	        "webp":       {"url": "...", "dims": [640, 640], "size": 435968}
//	      },
//	      "created": 1700000000,
//	      "hasaudio": false,
//	      "itemurl": "https://klipy.com/view/..."
//	    }
//	  ],
//	  "next": "opaque-cursor",
//	  "locale": "en_US"
//	}
//
// Response and media objects are described on
// docs.klipy.com/migrate-from-tenor/response-objects; unknown fields are
// ignored and an item without `gif` or `mediumgif` is skipped. The shared file
// is the first allowed format of `mediumgif`, then `gif`: `mediumgif` is the
// smaller of the two, so it travels as an ordinary attachment more often, and
// `gif` remains the fallback when the provider omits it or points it at a host
// this server does not fetch. A disallowed host drops that format, not the
// item, when the other format is allowed. Nothing is transcoded or resized;
// the preview stays the provider's small format and falls back to the shared
// file with the 8 MiB GIF limit. Media URLs are
// minted by the provider and served from api.klipy.com or a klipy.com
// subdomain; the apex klipy.com is not accepted.
//
// Requests also carry `customer_id`, the stable pseudo-anonymous per-user
// value KLIPY documents on its native API, so results can be personalised.
// The Tenor-compatible pages do not list that parameter; a live-key check of
// its effect is pending.
//
// The key is a server secret. It must never appear in an error, a log record,
// a JSON document or a metric; Key and the closed Error set enforce that at
// the package boundary.
package gifs
