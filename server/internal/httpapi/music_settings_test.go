package httpapi

import (
	"net/http"
	"strings"
	"testing"

	"github.com/v4dikos1/RosTalk/server/internal/music"
)

func TestSoundCloudSettingsRequireManageServerAndReturnOnlySource(t *testing.T) {
	fixture := newGifFixture(t)
	settings, err := music.OpenSearchSettings(fixture.dataDir, "env-test-id", "env-test-secret")
	if err != nil {
		t.Fatal(err)
	}
	fixture.server.musicSearch = settings
	const path = "/api/v1/music/settings"
	for _, method := range []string{http.MethodGet, http.MethodPut} {
		response := fixture.call(t, gifCall{method: method, path: path, token: fixture.memberSession})
		if response.Code != http.StatusForbidden {
			t.Fatalf("member %s settings got %d", method, response.Code)
		}
	}
	response := fixture.call(t, gifCall{method: http.MethodGet, path: path, token: fixture.adminSession})
	if response.Code != http.StatusOK || strings.TrimSpace(response.Body.String()) != `{"source":"environment"}` ||
		response.Header().Get("Cache-Control") != "no-store" {
		t.Fatalf("unexpected settings response, status %d", response.Code)
	}
	response = fixture.call(t, gifCall{method: http.MethodPut, path: path, token: fixture.adminSession,
		body: []byte(`{"clientId":"test-id","clientSecret":"not valid"}`)})
	if response.Code != http.StatusBadRequest || errorCode(t, response) != "invalid_credentials" {
		t.Fatalf("invalid credentials response, status %d", response.Code)
	}
}
