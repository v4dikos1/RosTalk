// Package allowlist is the gateway's own SSRF guard. The RosTalk server checks
// that a link is https with a dotted domain, but any participant with the
// stream permission can still ask the gateway to fetch a public site. The
// gateway therefore accepts only the source domains it knows.
package allowlist

import (
	"errors"
	"net"
	"net/url"
	"strings"

	"github.com/v4dikos1/RosTalk/tools/music-gateway/internal/gwerr"
)

// Input validates the track link a participant pasted. It returns the
// normalised host name for logging.
func Input(raw string) (string, error) {
	u, err := parseHTTPS(raw)
	if err != nil {
		return "", err
	}
	host := normaliseHost(u.Hostname())
	if host == "" || net.ParseIP(host) != nil {
		return "", unsupported("link host is not a domain name")
	}
	if host != "youtube.com" && !strings.HasSuffix(host, ".youtube.com") && host != "youtu.be" {
		return "", unsupported("link host is not allowed")
	}
	return host, nil
}

// Direct validates the media URL printed by yt-dlp. Only HTTPS responses from
// the source's media CDN are accepted.
func Direct(raw string) (string, error) {
	u, err := parseHTTPS(raw)
	if err != nil {
		return "", err
	}
	host := normaliseHost(u.Hostname())
	if host == "" || net.ParseIP(host) != nil {
		return "", unsupported("direct host is not a domain name")
	}
	if host != "googlevideo.com" && !strings.HasSuffix(host, ".googlevideo.com") {
		return "", unsupported("direct host is not allowed")
	}
	return host, nil
}

func parseHTTPS(raw string) (*url.URL, error) {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return nil, unsupported("empty URL")
	}
	u, err := url.Parse(raw)
	if err != nil {
		return nil, unsupported("malformed URL")
	}
	if !strings.EqualFold(u.Scheme, "https") {
		return nil, unsupported("only https is allowed")
	}
	if u.User != nil {
		return nil, unsupported("userinfo is not allowed")
	}
	if u.Host == "" || u.Hostname() == "" {
		return nil, unsupported("missing host")
	}
	if u.Opaque != "" {
		return nil, unsupported("opaque URL is not allowed")
	}
	return u, nil
}

func normaliseHost(host string) string {
	host = strings.ToLower(strings.TrimSpace(host))
	return strings.TrimSuffix(host, ".")
}

func unsupported(reason string) error {
	return gwerr.New(gwerr.Unsupported, errors.New(reason))
}
