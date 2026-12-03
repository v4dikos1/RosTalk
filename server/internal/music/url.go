// Package music owns the shared-listening state of a voice channel (stage
// P41): the strict SoundCloud track-link parser, the neutral link check for an
// external audio gateway (stage P45), the per-channel state machine and the
// request rate limiter.
//
// P41 is the legal "listen together" path: the server only relays the track
// link and a playback position, and every participant plays the track in its
// own SoundCloud widget. P45 adds one server-side source: the server hands the
// link to a separate gateway and follows the position it reports. This package
// never downloads, decodes or stores media, and a link is never written to a
// log.
package music

import (
	"errors"
	"net"
	"net/url"
	"strings"
)

// MaxURLBytes is the longest accepted track link. Short links and query
// strings add noise, so the limit is deliberately far below any real track
// URL.
const MaxURLBytes = 512

// ErrInvalidURL is returned for anything that is not a canonical SoundCloud
// track link. It never carries the input, so callers may return it to the
// client and log it without leaking the URL.
var ErrInvalidURL = errors.New("invalid SoundCloud track link")

// ErrPrivateURL is returned for an unlisted track link (a `/s-<secret>`
// suffix). The server copies the track URL into Welcome and ChannelUpdated for
// everyone who can view the channel, so a secret must not be accepted until the
// protocol can deliver it only to the room that may play it.
var ErrPrivateURL = errors.New("private SoundCloud track link")

// ErrInvalidExternalURL is returned for a link the external music gateway
// should not receive. It never carries the input.
var ErrInvalidExternalURL = errors.New("invalid external track link")

// ParseExternalURL validates a link for the external music gateway. Unlike
// ParseTrackURL it does not know any provider: it only enforces what the
// server itself needs to stay safe and what the gateway contract requires —
// a plain https URL without credentials or control characters. The gateway
// decides whether the host is one it can resolve.
func ParseExternalURL(raw string) (string, error) {
	link := strings.TrimSpace(raw)
	if link == "" || len(link) > MaxURLBytes {
		return "", ErrInvalidExternalURL
	}
	if strings.ContainsRune(link, '\\') {
		return "", ErrInvalidExternalURL
	}
	for i := 0; i < len(link); i++ {
		if link[i] < 0x20 || link[i] == 0x7f {
			return "", ErrInvalidExternalURL
		}
	}

	parsed, err := url.Parse(link)
	if err != nil {
		return "", ErrInvalidExternalURL
	}
	if !strings.EqualFold(parsed.Scheme, "https") || parsed.Opaque != "" || parsed.User != nil {
		return "", ErrInvalidExternalURL
	}
	host := strings.ToLower(parsed.Hostname())
	if host == "" {
		return "", ErrInvalidExternalURL
	}
	// The gateway runs next to the server and fetches the link itself, so a
	// literal address, localhost or a single-label intranet name would turn a
	// music request into a request to the server's own network. Public sources
	// are reached by a dotted name only.
	if net.ParseIP(host) != nil || host == "localhost" ||
		strings.HasSuffix(host, ".localhost") || strings.HasSuffix(host, ".local") ||
		!strings.Contains(host, ".") {
		return "", ErrInvalidExternalURL
	}
	return link, nil
}

// ParseTrackURL validates a SoundCloud track link and returns its canonical
// form: https, no query or fragment, host soundcloud.com, and /<user>/<track>.
//
// It rejects everything that is not a public track: short on.soundcloud.com
// links, sets, profiles, unlisted `/s-<secret>` links, other hosts (including
// lookalikes and unicode hosts), plain http, credentials, ports, encoded
// separators, javascript: URLs and empty input. Short links are not expanded
// over the network: the owner decision is that the client must paste the full
// track link.
func ParseTrackURL(raw string) (string, error) {
	link := strings.TrimSpace(raw)
	if link == "" || len(link) > MaxURLBytes {
		return "", ErrInvalidURL
	}
	// A backslash is treated as a separator by browsers, so a link like
	// https://soundcloud.com\@evil.example would resolve elsewhere. Reject it
	// instead of guessing what a widget would do with it.
	if strings.ContainsRune(link, '\\') {
		return "", ErrInvalidURL
	}
	for i := 0; i < len(link); i++ {
		if link[i] < 0x20 || link[i] == 0x7f {
			return "", ErrInvalidURL
		}
	}

	parsed, err := url.Parse(link)
	if err != nil {
		return "", ErrInvalidURL
	}
	if !strings.EqualFold(parsed.Scheme, "https") || parsed.Opaque != "" || parsed.User != nil {
		return "", ErrInvalidURL
	}
	if parsed.Port() != "" {
		return "", ErrInvalidURL
	}
	switch strings.ToLower(parsed.Hostname()) {
	case "soundcloud.com", "www.soundcloud.com", "m.soundcloud.com":
	default:
		return "", ErrInvalidURL
	}
	// Encoded path separators would let one segment masquerade as two after
	// decoding. SoundCloud permalinks are plain ASCII, so no escape is needed.
	if strings.ContainsRune(parsed.EscapedPath(), '%') {
		return "", ErrInvalidURL
	}
	segments := strings.Split(strings.TrimPrefix(parsed.Path, "/"), "/")
	if len(segments) < 2 || len(segments) > 3 {
		return "", ErrInvalidURL
	}
	for _, segment := range segments {
		if !validSlug(segment) {
			return "", ErrInvalidURL
		}
	}
	// /<user>/sets/<name> is a playlist, never a track.
	if segments[1] == "sets" {
		return "", ErrInvalidURL
	}
	if len(segments) == 3 {
		// /<user>/<track>/s-<secret> is an unlisted track: its secret would be
		// broadcast to viewers who cannot join the room.
		if strings.HasPrefix(segments[2], "s-") {
			return "", ErrPrivateURL
		}
		return "", ErrInvalidURL
	}

	canonical := "https://soundcloud.com/" + strings.Join(segments, "/")
	if len(canonical) > MaxURLBytes {
		return "", ErrInvalidURL
	}
	return canonical, nil
}

// validSlug reports whether s looks like a SoundCloud permalink segment:
// ASCII letters, digits, hyphens and underscores only. Anything else (dots,
// percent escapes, unicode, spaces) is rejected so two different inputs can
// never normalise to the same canonical link.
func validSlug(s string) bool {
	if s == "" {
		return false
	}
	for i := 0; i < len(s); i++ {
		c := s[i]
		switch {
		case c >= 'a' && c <= 'z', c >= 'A' && c <= 'Z', c >= '0' && c <= '9', c == '-', c == '_':
		default:
			return false
		}
	}
	return true
}
