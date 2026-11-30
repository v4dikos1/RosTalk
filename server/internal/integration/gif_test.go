package integration

import (
	"bytes"
	"crypto/x509"
	"encoding/json"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/v4dikos1/RosTalk/server/internal/gifs"
	"github.com/v4dikos1/RosTalk/server/internal/server"
)

const integrationGifKey = "integration-klipy-key-0123456789"

// lockedBuffer collects slog output written from server goroutines.
type lockedBuffer struct {
	mu  sync.Mutex
	buf bytes.Buffer
}

func (b *lockedBuffer) Write(data []byte) (int, error) {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.buf.Write(data)
}

func (b *lockedBuffer) String() string {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.buf.String()
}

// gifMockProvider is a local KLIPY stand-in on TLS, so the real server can use
// its production catalogue code without a live key.
type gifMockProvider struct {
	server *httptest.Server
	pool   *x509.CertPool

	mu       sync.Mutex
	pages    int
	lastPage url.Values
}

func newGifMockProvider(t *testing.T) *gifMockProvider {
	t.Helper()
	provider := &gifMockProvider{}
	provider.server = httptest.NewTLSServer(http.HandlerFunc(provider.handle))
	provider.pool = x509.NewCertPool()
	provider.pool.AddCert(provider.server.Certificate())
	t.Cleanup(provider.server.Close)
	return provider
}

func (p *gifMockProvider) handle(w http.ResponseWriter, r *http.Request) {
	switch r.URL.Path {
	case "/v2/search", "/v2/featured":
		p.mu.Lock()
		p.pages++
		p.lastPage = r.URL.Query()
		p.mu.Unlock()
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"results":[{"id":"1","title":"One","media_formats":{` +
			`"gif":{"url":"https://` + r.Host + `/media/one.gif","dims":[50,40]},` +
			`"tinygif":{"url":"https://` + r.Host + `/media/one-tiny.gif","dims":[50,40]}}}]}`))
	case "/media/one.gif":
		_, _ = w.Write([]byte("GIF89a\x01\x00\x01\x00\x00\x00\x00;"))
	case "/media/one-tiny.gif":
		_, _ = w.Write([]byte("RIFF\x04\x00\x00\x00WEBP"))
	default:
		http.NotFound(w, r)
	}
}

func (p *gifMockProvider) pageCalls() int {
	p.mu.Lock()
	defer p.mu.Unlock()
	return p.pages
}

func (p *gifMockProvider) lastQuery() url.Values {
	p.mu.Lock()
	defer p.mu.Unlock()
	return p.lastPage
}

func withGifProvider(provider *gifMockProvider) func(*server.Config) {
	return func(cfg *server.Config) {
		cfg.GIFBaseURL = provider.server.URL
		cfg.GIFAllowedHosts = []string{"127.0.0.1"}
		cfg.GIFRootCAs = provider.pool
		cfg.GIFAllowPrivate = true
		cfg.GIFAllowNonStandardPort = true
	}
}

// waitGifEnabled consumes frames until ServerUpdated carries the wanted
// effective flag, so the test observes the hub broadcast rather than a poll.
func waitGifEnabled(t *testing.T, session *testSession, want bool) {
	t.Helper()
	deadline := time.Now().Add(5 * time.Second)
	for time.Now().Before(deadline) {
		frame := waitFrame(t, session)
		if updated := frame.GetEvent().GetServerUpdated(); updated != nil {
			if updated.GetServer().GetGifEnabled() == want {
				return
			}
		}
	}
	t.Fatalf("no ServerUpdated with gif_enabled=%v", want)
}

type rawReply struct {
	status  int
	headers http.Header
	body    []byte
}

func rawAPICall(t *testing.T, client *http.Client, base, method, path, token string, body []byte) rawReply {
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
	if body != nil {
		request.Header.Set("Content-Type", "application/json")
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
	return rawReply{status: response.StatusCode, headers: response.Header, body: raw}
}

func decodeGifCode(t *testing.T, body []byte) string {
	t.Helper()
	var decoded struct {
		Error struct {
			Code string `json:"code"`
		} `json:"error"`
	}
	if err := json.Unmarshal(body, &decoded); err != nil {
		t.Fatalf("decode error reply %q: %v", body, err)
	}
	return decoded.Error.Code
}

// TestGifCatalogueOverHTTPS covers the whole P37 path on a real gateway: the
// disabled start, key and switch changes reaching connected clients, the shared
// page cache across users, media delivery, kick and ban revocation, and the key
// staying out of every reply and the audit log.
func TestGifCatalogueOverHTTPS(t *testing.T) {
	provider := newGifMockProvider(t)
	app := newTestAppWithConfig(t, nil, withGifProvider(provider))
	admin := connectAdmin(t, app)
	member := connectAs(t, app, "Member", "gif-member")
	base := "https://" + app.Addr().String()
	client := apiClient(t)
	adminHTTP := admin.welcome.GetHttpToken()
	memberHTTP := member.welcome.GetHttpToken()
	_, memberToken := createAPIToken(t, app, uint64(app.Roles.DefaultRoleID()), 0)

	// The catalogue starts disabled and without a key.
	reply := rawAPICall(t, client, base, http.MethodGet, "/api/v1/gifs/trending", "", nil)
	if reply.status != http.StatusUnauthorized {
		t.Fatalf("no token = %d, want 401: %s", reply.status, reply.body)
	}
	reply = rawAPICall(t, client, base, http.MethodGet, "/api/v1/gifs/trending", memberHTTP, nil)
	if reply.status != http.StatusConflict || decodeGifCode(t, reply.body) != "gif_not_configured" {
		t.Fatalf("disabled trending = %d %s", reply.status, reply.body)
	}
	reply = rawAPICall(t, client, base, http.MethodGet, "/api/v1/gifs/settings", memberHTTP, nil)
	if reply.status != http.StatusForbidden {
		t.Fatalf("member settings = %d, want 403", reply.status)
	}
	reply = rawAPICall(t, client, base, http.MethodGet, "/api/v1/gifs/trending", memberToken, nil)
	if reply.status != http.StatusForbidden {
		t.Fatalf("api token trending = %d, want 403", reply.status)
	}
	reply = rawAPICall(t, client, base, http.MethodGet, "/api/v1/gifs/settings", adminHTTP, nil)
	if reply.status != http.StatusOK {
		t.Fatalf("admin settings = %d: %s", reply.status, reply.body)
	}
	var settings gifSettingsReply
	if err := json.Unmarshal(reply.body, &settings); err != nil {
		t.Fatalf("decode settings: %v", err)
	}
	if settings.Enabled || settings.Configured || settings.Source != "none" {
		t.Fatalf("initial settings = %+v", settings)
	}

	// The administrator saves the key and then enables the catalogue.
	keyBody, _ := json.Marshal(map[string]string{"key": integrationGifKey})
	reply = rawAPICall(t, client, base, http.MethodPut, "/api/v1/gifs/key", adminHTTP, keyBody)
	if reply.status != http.StatusOK {
		t.Fatalf("PUT key = %d: %s", reply.status, reply.body)
	}
	if bytes.Contains(reply.body, []byte(integrationGifKey)) {
		t.Fatal("the PUT key reply contains the key")
	}
	keyFile := filepath.Join(filepath.Dir(app.Store.Path()), gifs.KeyFileName)
	if data, err := os.ReadFile(keyFile); err != nil || string(data) != integrationGifKey {
		t.Fatalf("key file = %q, %v", data, err)
	}
	reply = rawAPICall(t, client, base, http.MethodPut, "/api/v1/gifs/settings", adminHTTP, []byte(`{"enabled":true}`))
	if reply.status != http.StatusOK {
		t.Fatalf("enable = %d: %s", reply.status, reply.body)
	}
	// The connected member learns about the switch without reconnecting.
	waitGifEnabled(t, member, true)
	// A new connection sees the same value in its snapshot.
	viewer := connectAs(t, app, "Member", "gif-viewer")
	if !viewer.welcome.GetSnapshot().GetServer().GetGifEnabled() {
		t.Fatal("the new snapshot has gif_enabled=false")
	}

	// The member browses and fetches media.
	reply = rawAPICall(t, client, base, http.MethodGet, "/api/v1/gifs/trending", memberHTTP, nil)
	if reply.status != http.StatusOK {
		t.Fatalf("trending = %d: %s", reply.status, reply.body)
	}
	var page struct {
		Items []struct {
			ID        string `json:"id"`
			PreviewID string `json:"previewId"`
		} `json:"items"`
	}
	if err := json.Unmarshal(reply.body, &page); err != nil || len(page.Items) != 1 {
		t.Fatalf("decode page: %v", err)
	}
	item := page.Items[0]
	media := rawAPICall(t, client, base, http.MethodGet, "/api/v1/gifs/media/"+item.ID, memberHTTP, nil)
	if media.status != http.StatusOK {
		t.Fatalf("media = %d: %s", media.status, media.body)
	}
	if got := media.headers.Get("Content-Type"); got != "image/gif" {
		t.Fatalf("media Content-Type = %q", got)
	}
	if got := media.headers.Get("X-Content-Type-Options"); got != "nosniff" {
		t.Fatalf("media X-Content-Type-Options = %q", got)
	}
	if got := media.headers.Get("Content-Disposition"); got != "inline" {
		t.Fatalf("media Content-Disposition = %q", got)
	}
	if got := media.headers.Get("Content-Security-Policy"); got != "default-src 'none'; sandbox" {
		t.Fatalf("media CSP = %q", got)
	}
	if got := media.headers.Get("Cache-Control"); got != "private, max-age=600" {
		t.Fatalf("media Cache-Control = %q", got)
	}
	preview := rawAPICall(t, client, base, http.MethodGet, "/api/v1/gifs/media/"+item.PreviewID, memberHTTP, nil)
	if preview.status != http.StatusOK || preview.headers.Get("Content-Type") != "image/webp" {
		t.Fatalf("preview = %d %q", preview.status, preview.headers.Get("Content-Type"))
	}
	reply = rawAPICall(t, client, base, http.MethodGet, "/api/v1/gifs/media/"+strings.Repeat("a", 32), memberHTTP, nil)
	if reply.status != http.StatusNotFound {
		t.Fatalf("unknown media = %d, want 404", reply.status)
	}

	// Two users ask the same query: the shared page cache makes one request.
	before := provider.pageCalls()
	for _, token := range []string{memberHTTP, viewer.welcome.GetHttpToken()} {
		reply = rawAPICall(t, client, base, http.MethodGet, "/api/v1/gifs/search?q=cat", token, nil)
		if reply.status != http.StatusOK {
			t.Fatalf("search = %d: %s", reply.status, reply.body)
		}
	}
	if after := provider.pageCalls(); after-before != 1 {
		t.Fatalf("two users made %d provider requests, want 1", after-before)
	}
	// An unknown locale falls back to English.
	reply = rawAPICall(t, client, base, http.MethodGet, "/api/v1/gifs/search?q=dog&locale=de", memberHTTP, nil)
	if reply.status != http.StatusOK {
		t.Fatalf("locale search = %d: %s", reply.status, reply.body)
	}
	if locale := provider.lastQuery().Get("locale"); locale != "en_US" {
		t.Fatalf("locale = %q, want en_US", locale)
	}

	// Kick and ban revoke the session, so the next catalogue request is 401.
	memberID := member.welcome.GetSelfUserId()
	reply = rawAPICall(t, client, base, http.MethodPost,
		fmt.Sprintf("/api/v1/members/%d/kick", memberID), adminHTTP, []byte(`{"reason":"test"}`))
	if reply.status != http.StatusNoContent {
		t.Fatalf("kick = %d: %s", reply.status, reply.body)
	}
	reply = rawAPICall(t, client, base, http.MethodGet, "/api/v1/gifs/trending", memberHTTP, nil)
	if reply.status != http.StatusUnauthorized {
		t.Fatalf("after kick = %d, want 401", reply.status)
	}
	banned := connectAs(t, app, "Member", "gif-banned")
	reply = rawAPICall(t, client, base, http.MethodPost,
		fmt.Sprintf("/api/v1/members/%d/ban", banned.welcome.GetSelfUserId()), adminHTTP, []byte(`{"reason":"test"}`))
	if reply.status != http.StatusNoContent {
		t.Fatalf("ban = %d: %s", reply.status, reply.body)
	}
	reply = rawAPICall(t, client, base, http.MethodGet, "/api/v1/gifs/trending", banned.welcome.GetHttpToken(), nil)
	if reply.status != http.StatusUnauthorized {
		t.Fatalf("after ban = %d, want 401", reply.status)
	}

	// Deleting the key hides the button again for every connected client.
	reply = rawAPICall(t, client, base, http.MethodDelete, "/api/v1/gifs/key", adminHTTP, nil)
	if reply.status != http.StatusNoContent {
		t.Fatalf("DELETE key = %d: %s", reply.status, reply.body)
	}
	if _, err := os.Stat(keyFile); !os.IsNotExist(err) {
		t.Fatalf("DELETE kept the key file: %v", err)
	}
	waitGifEnabled(t, viewer, false)
	reply = rawAPICall(t, client, base, http.MethodGet, "/api/v1/gifs/trending", viewer.welcome.GetHttpToken(), nil)
	if reply.status != http.StatusConflict {
		t.Fatalf("trending after DELETE = %d, want 409", reply.status)
	}

	// The audit names the changes and never the key.
	reply = rawAPICall(t, client, base, http.MethodGet, "/api/v1/audit?action=gif.&limit=20", adminHTTP, nil)
	if reply.status != http.StatusOK {
		t.Fatalf("audit = %d: %s", reply.status, reply.body)
	}
	if bytes.Contains(reply.body, []byte(integrationGifKey)) {
		t.Fatal("the audit log contains the key")
	}
	var audit struct {
		Entries []struct {
			Action  string `json:"action"`
			Details string `json:"details"`
		} `json:"entries"`
	}
	if err := json.Unmarshal(reply.body, &audit); err != nil {
		t.Fatalf("decode audit: %v", err)
	}
	actions := map[string]string{}
	for _, entry := range audit.Entries {
		actions[entry.Action] = entry.Details
	}
	for _, action := range []string{"gif.key_set", "gif.enable", "gif.key_clear"} {
		if _, ok := actions[action]; !ok {
			t.Fatalf("audit is missing %s: %s", action, reply.body)
		}
	}
	if actions["gif.key_set"] != "source=file" {
		t.Fatalf("gif.key_set details = %q", actions["gif.key_set"])
	}
}

type gifSettingsReply struct {
	Enabled    bool   `json:"enabled"`
	Configured bool   `json:"configured"`
	Source     string `json:"source"`
	Health     string `json:"health"`
}

// TestGifKeyStaysOutOfStartupLog starts a real server with the environment key
// and checks the startup log, the settings reply and the file system.
func TestGifKeyStaysOutOfStartupLog(t *testing.T) {
	const secret = "env-klipy-secret-0123456789"
	logs := &lockedBuffer{}
	app := newTestAppWithConfig(t, nil, func(cfg *server.Config) {
		cfg.GIFAPIKey = secret
		cfg.Logger = slog.New(slog.NewTextHandler(logs, &slog.HandlerOptions{Level: slog.LevelDebug}))
	})
	if !app.GIFs.Configured() {
		t.Fatal("the environment key was not loaded")
	}
	if strings.Contains(logs.String(), secret) {
		t.Fatalf("the startup log contains the key:\n%s", logs.String())
	}
	if !strings.Contains(logs.String(), "starting rostalk-server") {
		t.Fatalf("the startup log line is missing:\n%s", logs.String())
	}

	admin := connectAdmin(t, app)
	reply := rawAPICall(t, apiClient(t), "https://"+app.Addr().String(),
		http.MethodGet, "/api/v1/gifs/settings", admin.welcome.GetHttpToken(), nil)
	if reply.status != http.StatusOK {
		t.Fatalf("settings = %d: %s", reply.status, reply.body)
	}
	if bytes.Contains(reply.body, []byte(secret)) {
		t.Fatal("the settings reply contains the environment key")
	}
	var settings gifSettingsReply
	if err := json.Unmarshal(reply.body, &settings); err != nil {
		t.Fatalf("decode settings: %v", err)
	}
	if !settings.Configured || settings.Source != "env" {
		t.Fatalf("settings = %+v", settings)
	}
	if _, err := os.Stat(filepath.Join(filepath.Dir(app.Store.Path()), gifs.KeyFileName)); !os.IsNotExist(err) {
		t.Fatalf("the environment key was written to a file: %v", err)
	}
}
