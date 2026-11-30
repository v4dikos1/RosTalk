package integration

import (
	"bytes"
	"encoding/json"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/v4dikos1/RosTalk/server/internal/avatars"
)

// TestServerIconOverHTTPS covers the whole P35 icon path on a real server:
// upload by an administrator, the hash in ServerInfo and in the snapshot, read
// through the avatar route by another user, the permission check for sessions
// and API tokens, and the clear plus file collection.
func TestServerIconOverHTTPS(t *testing.T) {
	app := newTestApp(t, nil)
	admin := connectAdmin(t, app)
	member := connectAs(t, app, "Member", "icon-viewer")
	base := "https://" + app.Addr().String()
	client := apiClient(t)

	call := func(method, path, token string, body []byte) (int, http.Header, []byte) {
		t.Helper()
		var reader io.Reader
		if body != nil {
			reader = bytes.NewReader(body)
		}
		request, err := http.NewRequest(method, base+path, reader)
		if err != nil {
			t.Fatalf("new %s %s: %v", method, path, err)
		}
		if token != "" {
			request.Header.Set("Authorization", "Bearer "+token)
		}
		response, err := client.Do(request)
		if err != nil {
			t.Fatalf("%s %s: %v", method, path, err)
		}
		defer func() { _ = response.Body.Close() }()
		raw, err := io.ReadAll(response.Body)
		if err != nil {
			t.Fatalf("read %s %s: %v", method, path, err)
		}
		return response.StatusCode, response.Header, raw
	}

	iconFile := func(hash string) string {
		return filepath.Join(filepath.Dir(app.Store.Path()), "avatars", hash)
	}
	decodeHash := func(body []byte) string {
		t.Helper()
		var created struct {
			IconHash string `json:"iconHash"`
		}
		if err := json.Unmarshal(body, &created); err != nil {
			t.Fatalf("decode the icon reply: %v", err)
		}
		if !avatars.ValidHash(created.IconHash) {
			t.Fatalf("iconHash = %q, want a sha256 hex digest", created.IconHash)
		}
		return created.IconHash
	}

	// The administrator uploads the icon with its session token.
	status, _, body := call(http.MethodPut, "/api/v1/server/icon", admin.welcome.GetHttpToken(), testPNG(t))
	if status != http.StatusOK {
		t.Fatalf("upload status = %d: %s", status, body)
	}
	first := decodeHash(body)
	if got := app.Control.Settings().ServerIconHash; got != first {
		t.Fatalf("settings icon = %q, want %q", got, first)
	}

	// A client that connects after the upload sees the hash in ServerInfo.
	viewer := connectAs(t, app, "Member", "icon-viewer-2")
	if got := viewer.welcome.GetSnapshot().GetServer().GetIconHash(); got != first {
		t.Fatalf("snapshot icon = %q, want %q", got, first)
	}

	// Another user reads the bytes through the ordinary avatar route.
	status, headers, stored := call(http.MethodGet, "/api/v1/avatars/"+first, member.welcome.GetHttpToken(), nil)
	if status != http.StatusOK {
		t.Fatalf("read status = %d: %s", status, stored)
	}
	if contentType := headers.Get("Content-Type"); contentType != "image/png" && contentType != "image/jpeg" {
		t.Fatalf("content type = %q", contentType)
	}

	// A member may neither set nor clear the icon, with a session or a token.
	_, memberToken := createAPIToken(t, app, uint64(app.Roles.DefaultRoleID()), 0)
	for _, token := range []string{member.welcome.GetHttpToken(), memberToken} {
		status, _, body = call(http.MethodPut, "/api/v1/server/icon", token, testPNGRed(t))
		if status != http.StatusForbidden {
			t.Fatalf("member upload status = %d, want 403: %s", status, body)
		}
		status, _, _ = call(http.MethodDelete, "/api/v1/server/icon", token, nil)
		if status != http.StatusForbidden {
			t.Fatalf("member clear status = %d, want 403", status)
		}
	}

	// An API token with manage_server changes the icon; the token acts as the
	// admin role (ADR 0020), and the previous file is collected.
	_, adminToken := createAPIToken(t, app, uint64(app.Roles.AdminRoleID()), 0)
	status, _, body = call(http.MethodPut, "/api/v1/server/icon", adminToken, testPNGRed(t))
	if status != http.StatusOK {
		t.Fatalf("token upload status = %d: %s", status, body)
	}
	second := decodeHash(body)
	if second == first {
		t.Fatal("the second upload kept the first hash")
	}
	if _, err := os.Stat(iconFile(first)); !os.IsNotExist(err) {
		t.Fatalf("the replaced icon file survived: %v", err)
	}
	if _, err := os.Stat(iconFile(second)); err != nil {
		t.Fatalf("the current icon file is missing: %v", err)
	}

	// The token name reaches the audit log.
	status, _, body = call(http.MethodGet, "/api/v1/audit?action=server.icon&limit=10",
		admin.welcome.GetHttpToken(), nil)
	if status != http.StatusOK {
		t.Fatalf("audit status = %d: %s", status, body)
	}
	var audit struct {
		Entries []struct {
			ActorName string `json:"actorName"`
			Action    string `json:"action"`
			Details   string `json:"details"`
		} `json:"entries"`
	}
	if err := json.Unmarshal(body, &audit); err != nil {
		t.Fatalf("decode audit: %v", err)
	}
	tokenAudit := false
	for _, entry := range audit.Entries {
		if entry.Action == "server.icon_update" && strings.HasPrefix(entry.ActorName, "api:") &&
			entry.Details == "sha256="+second {
			tokenAudit = true
		}
	}
	if !tokenAudit {
		t.Fatalf("no api actor audit row for the token upload: %s", body)
	}

	// The token clears the icon; the file is collected and the hash is gone
	// from the settings, from the snapshot and from the read route.
	status, _, body = call(http.MethodDelete, "/api/v1/server/icon", adminToken, nil)
	if status != http.StatusNoContent {
		t.Fatalf("clear status = %d: %s", status, body)
	}
	if got := app.Control.Settings().ServerIconHash; got != "" {
		t.Fatalf("settings icon after the clear = %q, want empty", got)
	}
	if _, err := os.Stat(iconFile(second)); !os.IsNotExist(err) {
		t.Fatalf("the cleared icon file survived: %v", err)
	}
	status, _, _ = call(http.MethodGet, "/api/v1/avatars/"+second, member.welcome.GetHttpToken(), nil)
	if status != http.StatusNotFound {
		t.Fatalf("read after the clear = %d, want 404", status)
	}
	after := connectAs(t, app, "Member", "icon-viewer-3")
	if got := after.welcome.GetSnapshot().GetServer().GetIconHash(); got != "" {
		t.Fatalf("snapshot icon after the clear = %q, want empty", got)
	}
}
