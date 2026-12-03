package music

import (
	"errors"
	"strings"
	"testing"
)

func TestParseTrackURL(t *testing.T) {
	tests := []struct {
		name string
		raw  string
		want string
	}{
		{
			name: "plain track",
			raw:  "https://soundcloud.com/artist/track",
			want: "https://soundcloud.com/artist/track",
		},
		{
			name: "query and fragment are dropped",
			raw:  "https://soundcloud.com/artist/track?si=abc123#t=30",
			want: "https://soundcloud.com/artist/track",
		},
		{
			name: "mobile host is normalised",
			raw:  "https://m.soundcloud.com/artist/track",
			want: "https://soundcloud.com/artist/track",
		},
		{
			name: "www host is normalised",
			raw:  "https://www.soundcloud.com/artist/track",
			want: "https://soundcloud.com/artist/track",
		},
		{
			name: "uppercase scheme and host are normalised",
			raw:  "HTTPS://SOUNDCLOUD.COM/Artist/Track_2",
			want: "https://soundcloud.com/Artist/Track_2",
		},
		{
			name: "surrounding spaces are ignored",
			raw:  "  https://soundcloud.com/artist/track  ",
			want: "https://soundcloud.com/artist/track",
		},
	}
	for _, test := range tests {
		t.Run(test.name, func(t *testing.T) {
			got, err := ParseTrackURL(test.raw)
			if err != nil {
				t.Fatalf("ParseTrackURL(%q) error: %v", test.raw, err)
			}
			if got != test.want {
				t.Fatalf("ParseTrackURL(%q) = %q, want %q", test.raw, got, test.want)
			}
		})
	}
}

func TestParseTrackURLRejectsNonTracks(t *testing.T) {
	tooLong := "https://soundcloud.com/artist/" + strings.Repeat("a", MaxURLBytes)
	tests := []struct {
		name string
		raw  string
	}{
		{name: "empty", raw: ""},
		{name: "spaces", raw: "   "},
		{name: "short link", raw: "https://on.soundcloud.com/abc123"},
		{name: "http", raw: "http://soundcloud.com/artist/track"},
		{name: "profile", raw: "https://soundcloud.com/artist"},
		{name: "profile trailing slash", raw: "https://soundcloud.com/artist/"},
		{name: "set", raw: "https://soundcloud.com/artist/sets/my-set"},
		{name: "sets tab", raw: "https://soundcloud.com/artist/sets"},
		{name: "foreign lookalike host", raw: "https://soundcloud.com.evil.tld/artist/track"},
		{name: "foreign prefix host", raw: "https://evilsoundcloud.com/artist/track"},
		{name: "userinfo trick", raw: "https://soundcloud.com@example.com/artist/track"},
		{name: "explicit port", raw: "https://soundcloud.com:443/artist/track"},
		{name: "trailing dot host", raw: "https://soundcloud.com./artist/track"},
		{name: "unicode host", raw: "https://ѕoundcloud.com/artist/track"},
		{name: "punycode host", raw: "https://xn--soundcloud-8ve.com/artist/track"},
		{name: "too long", raw: tooLong},
		{name: "javascript", raw: "javascript:alert(1)"},
		{name: "encoded slash", raw: "https://soundcloud.com/artist/track%2Fsecret"},
		{name: "third segment is not a secret", raw: "https://soundcloud.com/artist/track/extra"},
		{name: "four segments", raw: "https://soundcloud.com/artist/track/s-abc/extra"},
		{name: "double slash", raw: "https://soundcloud.com/artist//track"},
		{name: "dot segment", raw: "https://soundcloud.com/artist/.."},
		{name: "dot in slug", raw: "https://soundcloud.com/artist/track.mp3"},
		{name: "backslash", raw: "https://soundcloud.com\\@evil.tld/artist/track"},
		{name: "control character", raw: "https://soundcloud.com/artist/track\x00"},
		{name: "no scheme", raw: "soundcloud.com/artist/track"},
		{name: "scheme relative", raw: "//soundcloud.com/artist/track"},
		{name: "localhost", raw: "https://localhost/artist/track"},
	}
	for _, test := range tests {
		t.Run(test.name, func(t *testing.T) {
			if got, err := ParseTrackURL(test.raw); err == nil {
				t.Fatalf("ParseTrackURL(%q) = %q, want an error", test.raw, got)
			}
		})
	}
}

// TestParseTrackURLRejectsPrivateLinks pins the private-link policy: the
// server copies the URL into Welcome and ChannelUpdated for every viewer, so
// an `/s-<secret>` suffix must never be accepted.
func TestParseTrackURLRejectsPrivateLinks(t *testing.T) {
	for _, raw := range []string{
		"https://soundcloud.com/artist/track/s-AbC123",
		"https://soundcloud.com/artist/track/s-",
		"https://m.soundcloud.com/artist/track/s-xyz",
	} {
		if got, err := ParseTrackURL(raw); !errors.Is(err, ErrPrivateURL) {
			t.Fatalf("ParseTrackURL(%q) = %q, %v; want ErrPrivateURL", raw, got, err)
		}
	}
}

func TestParseExternalURL(t *testing.T) {
	valid := []string{
		"https://example.test/track",
		"https://media.example.test:8443/watch?v=1",
		"  https://example.co.uk/track  ",
	}
	for _, raw := range valid {
		if _, err := ParseExternalURL(raw); err != nil {
			t.Fatalf("ParseExternalURL(%q) = %v", raw, err)
		}
	}

	invalid := []string{
		"",
		"http://example.test/track",
		"https://127.0.0.1/track",
		"https://[::1]/track",
		"https://localhost/track",
		"https://intranet/track",
		"https://printer.local/track",
		"https://user:pass@example.com/track",
		"https://example.test\\@example.com/track",
		"javascript:alert(1)",
		"https://example.test/track\x00",
	}
	for _, raw := range invalid {
		if got, err := ParseExternalURL(raw); err == nil {
			t.Fatalf("ParseExternalURL(%q) = %q, want an error", raw, got)
		}
	}
}

func TestParseTrackURLErrorsDoNotEchoInput(t *testing.T) {
	raw := "https://soundcloud.com.evil.tld/secret-artist/secret-track"
	_, err := ParseTrackURL(raw)
	if err == nil {
		t.Fatal("expected an error")
	}
	if strings.Contains(err.Error(), "secret") || strings.Contains(err.Error(), "evil") {
		t.Fatalf("error leaks the input: %q", err)
	}
}
