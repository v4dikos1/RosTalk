package httpapi

import (
	"net/http"
	"strings"
	"testing"
	"time"

	"github.com/v4dikos1/RosTalk/server/internal/music"
)

func TestSoundCloudSettingsReportPublicWebSource(t *testing.T) {
	fixture := newGifFixture(t)
	fixture.server.musicSearch = music.OpenSearchSettings()
	const path = "/api/v1/music/settings"
	for _, method := range []string{http.MethodGet, http.MethodPut} {
		response := fixture.call(t, gifCall{method: method, path: path, token: fixture.memberSession})
		if response.Code != http.StatusForbidden {
			t.Fatalf("member %s settings got %d", method, response.Code)
		}
	}
	response := fixture.call(t, gifCall{method: http.MethodGet, path: path, token: fixture.adminSession})
	if response.Code != http.StatusOK || strings.TrimSpace(response.Body.String()) != `{"source":"web"}` ||
		response.Header().Get("Cache-Control") != "no-store" {
		t.Fatalf("unexpected settings response, status %d", response.Code)
	}
	// PUT stays for older clients but no longer changes or stores credentials.
	response = fixture.call(t, gifCall{method: http.MethodPut, path: path, token: fixture.adminSession,
		body: []byte(`{"clientId":"test-id","clientSecret":"test-secret"}`)})
	if response.Code != http.StatusOK || strings.TrimSpace(response.Body.String()) != `{"source":"web"}` {
		t.Fatalf("unexpected PUT settings response, status %d", response.Code)
	}
}

func TestSoundCloudSearchKeepsRateLimit(t *testing.T) {
	fixture := newGifFixture(t)
	fixture.server.musicSearch = music.OpenSearchSettings()
	fixture.server.musicSearchUsers = newGifLimiter(0, time.Hour, fixture.server.now)

	response := fixture.call(t, gifCall{method: http.MethodGet, path: "/api/v1/music/search?q=rose", token: fixture.memberSession})
	if response.Code != http.StatusTooManyRequests || errorCode(t, response) != "rate_limited" {
		t.Fatalf("rate-limited search response, status %d", response.Code)
	}
}
