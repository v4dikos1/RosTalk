package httpapi

import (
	"bytes"
	"context"
	"crypto/sha256"
	"crypto/x509"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/v4dikos1/RosTalk/server/internal/avatars"
	"github.com/v4dikos1/RosTalk/server/internal/channels"
	"github.com/v4dikos1/RosTalk/server/internal/chat"
	"github.com/v4dikos1/RosTalk/server/internal/control"
	"github.com/v4dikos1/RosTalk/server/internal/gifs"
	"github.com/v4dikos1/RosTalk/server/internal/media/mediafake"
	"github.com/v4dikos1/RosTalk/server/internal/musiccookies"
	"github.com/v4dikos1/RosTalk/server/internal/roles"
	"github.com/v4dikos1/RosTalk/server/internal/sessionauth"
	"github.com/v4dikos1/RosTalk/server/internal/state"
	"github.com/v4dikos1/RosTalk/server/internal/store"
)

const gifTestKey = "test-klipy-key-0123456789"

var (
	gifBytes  = []byte("GIF89a\x01\x00\x01\x00\x00\x00\x00;")
	webpBytes = []byte("RIFF\x04\x00\x00\x00WEBP")
)

// syncBuffer collects log output from concurrent handlers.
type syncBuffer struct {
	mu  sync.Mutex
	buf bytes.Buffer
}

func (b *syncBuffer) Write(data []byte) (int, error) {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.buf.Write(data)
}

func (b *syncBuffer) String() string {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.buf.String()
}

// gifProvider is a mock KLIPY endpoint. It serves the Tenor-compatible page
// shape the gifs package parses and two media objects.
type gifProvider struct {
	server *httptest.Server

	mu           sync.Mutex
	pageCalls    int
	mediaCalls   int
	pageStatus   int
	mediaStatus  int
	retryAfter   string
	oversizeGIF  bool
	oversizeTiny bool
	oversizePage bool
	lastPage     url.Values
}

func newGifProvider(t *testing.T) *gifProvider {
	t.Helper()
	provider := &gifProvider{}
	provider.server = httptest.NewTLSServer(http.HandlerFunc(provider.handle))
	t.Cleanup(provider.server.Close)
	return provider
}

func (p *gifProvider) handle(w http.ResponseWriter, r *http.Request) {
	switch r.URL.Path {
	case "/v2/search", "/v2/featured":
		p.mu.Lock()
		p.pageCalls++
		p.lastPage = r.URL.Query()
		status := p.pageStatus
		retryAfter := p.retryAfter
		oversize := p.oversizePage
		p.mu.Unlock()
		if retryAfter != "" {
			w.Header().Set("Retry-After", retryAfter)
		}
		if status != 0 {
			w.WriteHeader(status)
			return
		}
		if oversize {
			// Declared only: the client rejects the page before reading it.
			w.Header().Set("Content-Length", strconv.FormatInt(gifs.MaxAPIBytes+1, 10))
			w.WriteHeader(http.StatusOK)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write(p.pageJSON(r.Host))
	case "/media/one.gif":
		p.mu.Lock()
		p.mediaCalls++
		status := p.mediaStatus
		oversize := p.oversizeGIF
		p.mu.Unlock()
		if status != 0 {
			w.WriteHeader(status)
			return
		}
		if oversize {
			// Declared only: the client rejects it before reading the body.
			w.Header().Set("Content-Length", strconv.FormatInt(gifs.MaxGIFBytes+1, 10))
			w.WriteHeader(http.StatusOK)
			return
		}
		_, _ = w.Write(gifBytes)
	case "/media/one-tiny.gif":
		p.mu.Lock()
		p.mediaCalls++
		status := p.mediaStatus
		oversize := p.oversizeTiny
		p.mu.Unlock()
		if status != 0 {
			w.WriteHeader(status)
			return
		}
		if oversize {
			w.Header().Set("Content-Length", strconv.FormatInt(gifs.MaxPreviewBytes+1, 10))
			w.WriteHeader(http.StatusOK)
			return
		}
		_, _ = w.Write(webpBytes)
	default:
		http.NotFound(w, r)
	}
}

func (p *gifProvider) pageJSON(host string) []byte {
	// The provider query marker proves that no route, log or counter can carry
	// the request itself: the media URLs are accepted, but nothing echoes them.
	return []byte(`{"results":[{"id":"1","title":"One","media_formats":{` +
		`"gif":{"url":"https://` + host + `/media/one.gif?pt=provider-secret","dims":[50,40]},` +
		`"tinygif":{"url":"https://` + host + `/media/one-tiny.gif?pt=provider-secret","dims":[50,40]}}}]}`)
}

func (p *gifProvider) counts() (pages, media int) {
	p.mu.Lock()
	defer p.mu.Unlock()
	return p.pageCalls, p.mediaCalls
}

func (p *gifProvider) setPageStatus(status int, retryAfter string) {
	p.mu.Lock()
	defer p.mu.Unlock()
	p.pageStatus = status
	p.retryAfter = retryAfter
}

func (p *gifProvider) setOversize(gif, tiny bool) {
	p.mu.Lock()
	defer p.mu.Unlock()
	p.oversizeGIF = gif
	p.oversizeTiny = tiny
}

func (p *gifProvider) setOversizePage(oversize bool) {
	p.mu.Lock()
	defer p.mu.Unlock()
	p.oversizePage = oversize
}

func (p *gifProvider) setMediaStatus(status int) {
	p.mu.Lock()
	defer p.mu.Unlock()
	p.mediaStatus = status
}

func (p *gifProvider) lastQuery() url.Values {
	p.mu.Lock()
	defer p.mu.Unlock()
	return p.lastPage
}

type gifFixtureOptions struct {
	envKey     string
	withoutKey bool
	enabled    bool
	pageTTL    time.Duration
	mediaTTL   time.Duration
}

func defaultGifOptions() gifFixtureOptions {
	return gifFixtureOptions{
		enabled:  true,
		pageTTL:  gifs.DefaultPageTTL,
		mediaTTL: gifs.DefaultMediaTTL,
	}
}

type gifFixture struct {
	server        *Server
	store         *store.Store
	roles         *roles.Service
	sessions      *sessionauth.Registry
	service       *gifs.Service
	provider      *gifProvider
	musicCookies  *musiccookies.Store
	dataDir       string
	logs          *syncBuffer
	adminID       int64
	memberID      int64
	guestID       int64
	adminToken    string
	memberToken   string
	adminSession  string
	memberSession string
	guestSession  string
}

func newGifFixture(t *testing.T) *gifFixture {
	t.Helper()
	return newGifFixtureWith(t, defaultGifOptions())
}

func newGifFixtureWith(t *testing.T, opts gifFixtureOptions) *gifFixture {
	t.Helper()
	ctx := context.Background()
	dir := t.TempDir()
	st, err := store.Open(filepath.Join(dir, "rostalk.db"))
	if err != nil {
		t.Fatalf("open store: %v", err)
	}
	t.Cleanup(func() { _ = st.Close() })

	channelService, err := channels.Open(ctx, channels.Config{Store: st})
	if err != nil {
		t.Fatalf("open channels: %v", err)
	}
	roleService, err := roles.Open(ctx, roles.Config{Store: st})
	if err != nil {
		t.Fatalf("open roles: %v", err)
	}
	hub := state.NewHub(state.Config{Channels: channelService, Visibility: roleService})
	avatarService, err := avatars.New(avatars.Config{
		Store: st,
		Hub:   hub,
		Dir:   filepath.Join(dir, "avatars"),
	})
	if err != nil {
		t.Fatalf("new avatars: %v", err)
	}
	chatService, err := chat.New(chat.Config{
		Store:    st,
		Roles:    roleService,
		Hub:      hub,
		FilesDir: filepath.Join(dir, "files"),
		Settings: func() store.Settings { return store.Settings{} },
	})
	if err != nil {
		t.Fatalf("new chat: %v", err)
	}

	provider := newGifProvider(t)
	if !opts.withoutKey && opts.envKey == "" {
		if err := os.WriteFile(filepath.Join(dir, gifs.KeyFileName), []byte(gifTestKey), 0o600); err != nil {
			t.Fatalf("write the key file: %v", err)
		}
	}
	if opts.enabled {
		if err := st.SetSetting(ctx, "gif_enabled", "true"); err != nil {
			t.Fatalf("enable the catalogue: %v", err)
		}
	}
	settings, err := st.Settings(ctx)
	if err != nil {
		t.Fatalf("read settings: %v", err)
	}

	logs := &syncBuffer{}
	logger := slog.New(slog.NewTextHandler(logs, &slog.HandlerOptions{Level: slog.LevelDebug}))
	pool := x509.NewCertPool()
	pool.AddCert(provider.server.Certificate())
	service, err := gifs.New(gifs.Config{
		DataDir:              dir,
		EnvKey:               opts.envKey,
		Version:              "test",
		CustomerSecret:       []byte("test-customer-secret"),
		BaseURL:              provider.server.URL,
		AllowedHosts:         []string{"127.0.0.1"},
		RootCAs:              pool,
		AllowPrivate:         true,
		AllowNonStandardPort: true,
		Logger:               logger,
		PageTTL:              opts.pageTTL,
		MediaTTL:             opts.mediaTTL,
	})
	if err != nil {
		t.Fatalf("new gifs service: %v", err)
	}

	plane, err := control.New(control.Config{
		Store:         st,
		Channels:      channelService,
		Hub:           hub,
		Roles:         roleService,
		Settings:      settings,
		Media:         mediafake.New(),
		Chat:          chatService,
		Logger:        logger,
		GIFConfigured: service.Configured,
	})
	if err != nil {
		t.Fatalf("new control plane: %v", err)
	}
	sessions := sessionauth.New(0)
	musicCookies, err := musiccookies.Open(filepath.Join(dir, "music-cookies.txt"))
	if err != nil {
		t.Fatalf("open the music cookie store: %v", err)
	}

	server, err := New(Config{
		Plane:        plane,
		Store:        st,
		Chat:         chatService,
		Avatars:      avatarService,
		Sessions:     sessions,
		Logger:       logger,
		GIFs:         service,
		MusicCookies: musicCookies,
	})
	if err != nil {
		t.Fatalf("new httpapi: %v", err)
	}

	admin, err := st.UpsertUser(ctx, bytes.Repeat([]byte{1}, 32), "admin", time.Now())
	if err != nil {
		t.Fatalf("create admin: %v", err)
	}
	if err := roleService.Assign(ctx, roles.System, admin.ID, roleService.AdminRoleID()); err != nil {
		t.Fatalf("grant the admin role: %v", err)
	}
	member, err := st.UpsertUser(ctx, bytes.Repeat([]byte{2}, 32), "member", time.Now())
	if err != nil {
		t.Fatalf("create member: %v", err)
	}
	if err := roleService.Assign(ctx, roles.System, member.ID, roleService.DefaultRoleID()); err != nil {
		t.Fatalf("grant the member role: %v", err)
	}
	// The guest holds no role, so it has no attach_files.
	guest, err := st.UpsertUser(ctx, bytes.Repeat([]byte{3}, 32), "guest", time.Now())
	if err != nil {
		t.Fatalf("create guest: %v", err)
	}

	_, adminToken := newToken(t, st, "admin", roleService.AdminRoleID())
	_, memberToken := newToken(t, st, "member", roleService.DefaultRoleID())
	adminSession, _, err := sessions.Issue(admin.ID)
	if err != nil {
		t.Fatalf("issue the admin session: %v", err)
	}
	memberSession, _, err := sessions.Issue(member.ID)
	if err != nil {
		t.Fatalf("issue the member session: %v", err)
	}
	guestSession, _, err := sessions.Issue(guest.ID)
	if err != nil {
		t.Fatalf("issue the guest session: %v", err)
	}
	return &gifFixture{
		server:        server,
		store:         st,
		roles:         roleService,
		sessions:      sessions,
		service:       service,
		provider:      provider,
		musicCookies:  musicCookies,
		dataDir:       dir,
		logs:          logs,
		adminID:       admin.ID,
		memberID:      member.ID,
		guestID:       guest.ID,
		adminToken:    adminToken,
		memberToken:   memberToken,
		adminSession:  adminSession,
		memberSession: memberSession,
		guestSession:  guestSession,
	}
}

// addMember creates a Member user and returns its session token, so a test can
// spread a server-wide budget over several users.
func (f *gifFixture) addMember(t *testing.T, name string) string {
	t.Helper()
	ctx := context.Background()
	public := sha256.Sum256([]byte(name))
	user, err := f.store.UpsertUser(ctx, public[:], name, time.Now())
	if err != nil {
		t.Fatalf("create %s: %v", name, err)
	}
	if err := f.roles.Assign(ctx, roles.System, user.ID, f.roles.DefaultRoleID()); err != nil {
		t.Fatalf("grant the member role to %s: %v", name, err)
	}
	session, _, err := f.sessions.Issue(user.ID)
	if err != nil {
		t.Fatalf("issue the session of %s: %v", name, err)
	}
	return session
}

type gifCall struct {
	method      string
	path        string
	token       string
	body        []byte
	contentType string
}

func (f *gifFixture) call(t *testing.T, call gifCall) *httptest.ResponseRecorder {
	t.Helper()
	var reader io.Reader = bytes.NewReader(nil)
	if call.body != nil {
		reader = bytes.NewReader(call.body)
	}
	request := httptest.NewRequest(call.method, call.path, reader)
	if call.token != "" {
		request.Header.Set("Authorization", "Bearer "+call.token)
	}
	if call.body != nil {
		switch call.contentType {
		case "-":
		case "":
			request.Header.Set("Content-Type", "application/json")
		default:
			request.Header.Set("Content-Type", call.contentType)
		}
	}
	reply := httptest.NewRecorder()
	f.server.Handler().ServeHTTP(reply, request)
	return reply
}

func (f *gifFixture) settings(t *testing.T) gifSettingsJSON {
	t.Helper()
	reply := f.call(t, gifCall{method: http.MethodGet, path: "/api/v1/gifs/settings", token: f.adminToken})
	if reply.Code != http.StatusOK {
		t.Fatalf("settings = %d: %s", reply.Code, reply.Body.String())
	}
	var out gifSettingsJSON
	if err := json.Unmarshal(reply.Body.Bytes(), &out); err != nil {
		t.Fatalf("decode settings: %v", err)
	}
	return out
}

func requireGifStatus(t *testing.T, reply *httptest.ResponseRecorder, status int) {
	t.Helper()
	if reply.Code != status {
		t.Fatalf("status = %d, want %d: %s", reply.Code, status, reply.Body.String())
	}
}

func TestGifCatalogueRequiresUserAndPermission(t *testing.T) {
	fixture := newGifFixture(t)
	paths := []string{"/api/v1/gifs/trending", "/api/v1/gifs/search?q=cat", "/api/v1/gifs/media/" + strings.Repeat("a", 32)}

	// No token and a bogus token are 401 on every catalogue route.
	for _, path := range paths {
		reply := fixture.call(t, gifCall{method: http.MethodGet, path: path})
		requireGifStatus(t, reply, http.StatusUnauthorized)
		if code := errorCode(t, reply); code != "unauthenticated" {
			t.Fatalf("%s without a token: code = %q", path, code)
		}
		reply = fixture.call(t, gifCall{method: http.MethodGet, path: path, token: "not-a-token"})
		requireGifStatus(t, reply, http.StatusUnauthorized)
	}

	// An API token acts as a role and may not browse or fetch media.
	for _, path := range paths {
		reply := fixture.call(t, gifCall{method: http.MethodGet, path: path, token: fixture.memberToken})
		requireGifStatus(t, reply, http.StatusForbidden)
		if code := errorCode(t, reply); code != "permission_denied" {
			t.Fatalf("%s with a token: code = %q", path, code)
		}
	}

	// A user without attach_files is refused as well.
	for _, path := range paths {
		reply := fixture.call(t, gifCall{method: http.MethodGet, path: path, token: fixture.guestSession})
		requireGifStatus(t, reply, http.StatusForbidden)
	}

	// The member with attach_files can browse.
	reply := fixture.call(t, gifCall{method: http.MethodGet, path: "/api/v1/gifs/trending", token: fixture.memberSession})
	requireGifStatus(t, reply, http.StatusOK)
	var page struct {
		Items []struct {
			ID        string `json:"id"`
			PreviewID string `json:"previewId"`
			Width     int    `json:"width"`
			Height    int    `json:"height"`
			Title     string `json:"title"`
		} `json:"items"`
		Next *string `json:"next"`
	}
	if err := json.Unmarshal(reply.Body.Bytes(), &page); err != nil {
		t.Fatalf("decode page: %v", err)
	}
	if len(page.Items) != 1 || !gifs.ValidMediaID(page.Items[0].ID) || !gifs.ValidMediaID(page.Items[0].PreviewID) {
		t.Fatalf("items = %+v", page.Items)
	}
	if page.Items[0].Width != 50 || page.Items[0].Height != 40 || page.Items[0].Title != "One" {
		t.Fatalf("item = %+v", page.Items[0])
	}

	// Settings and the key require manage_server for sessions and tokens.
	adminPaths := []gifCall{
		{method: http.MethodGet, path: "/api/v1/gifs/settings"},
		{method: http.MethodPut, path: "/api/v1/gifs/settings", body: []byte(`{"enabled":true}`)},
		{method: http.MethodPut, path: "/api/v1/gifs/key", body: []byte(`{"key":"` + gifTestKey + `"}`)},
		{method: http.MethodDelete, path: "/api/v1/gifs/key"},
	}
	for _, call := range adminPaths {
		for _, token := range []string{fixture.memberSession, fixture.memberToken, fixture.guestSession} {
			call.token = token
			reply := fixture.call(t, call)
			requireGifStatus(t, reply, http.StatusForbidden)
			if code := errorCode(t, reply); code != "permission_denied" {
				t.Fatalf("%s %s: code = %q", call.method, call.path, code)
			}
		}
	}
	// The administrator session and the administrator token pass.
	for _, token := range []string{fixture.adminSession, fixture.adminToken} {
		reply := fixture.call(t, gifCall{method: http.MethodGet, path: "/api/v1/gifs/settings", token: token})
		requireGifStatus(t, reply, http.StatusOK)
	}

	// A revoked session (kick or ban calls RevokeUser) is 401 next time.
	fixture.sessions.RevokeUser(fixture.memberID)
	reply = fixture.call(t, gifCall{method: http.MethodGet, path: "/api/v1/gifs/trending", token: fixture.memberSession})
	requireGifStatus(t, reply, http.StatusUnauthorized)
}

func TestGifDisabledOrUnconfigured(t *testing.T) {
	t.Run("no key", func(t *testing.T) {
		opts := defaultGifOptions()
		opts.withoutKey = true
		fixture := newGifFixtureWith(t, opts)
		reply := fixture.call(t, gifCall{method: http.MethodGet, path: "/api/v1/gifs/trending", token: fixture.memberSession})
		requireGifStatus(t, reply, http.StatusConflict)
		if code := errorCode(t, reply); code != "gif_not_configured" {
			t.Fatalf("code = %q", code)
		}
		settings := fixture.settings(t)
		if !settings.Enabled || settings.Configured || settings.Source != "none" {
			t.Fatalf("settings = %+v", settings)
		}
		if pages, _ := fixture.provider.counts(); pages != 0 {
			t.Fatalf("a provider request was made without a key: %d", pages)
		}
	})

	t.Run("switch off", func(t *testing.T) {
		opts := defaultGifOptions()
		opts.enabled = false
		fixture := newGifFixtureWith(t, opts)
		reply := fixture.call(t, gifCall{method: http.MethodGet, path: "/api/v1/gifs/search?q=cat", token: fixture.memberSession})
		requireGifStatus(t, reply, http.StatusConflict)
		if code := errorCode(t, reply); code != "gif_not_configured" {
			t.Fatalf("code = %q", code)
		}
		settings := fixture.settings(t)
		if settings.Enabled || !settings.Configured || settings.Source != "file" {
			t.Fatalf("settings = %+v", settings)
		}
	})

	t.Run("environment owns the key", func(t *testing.T) {
		opts := defaultGifOptions()
		opts.envKey = gifTestKey
		fixture := newGifFixtureWith(t, opts)
		settings := fixture.settings(t)
		if settings.Source != "env" || !settings.Configured {
			t.Fatalf("settings = %+v", settings)
		}
		reply := fixture.call(t, gifCall{method: http.MethodPut, path: "/api/v1/gifs/key",
			token: fixture.adminToken, body: []byte(`{"key":"` + gifTestKey + `"}`)})
		requireGifStatus(t, reply, http.StatusConflict)
		if code := errorCode(t, reply); code != "key_managed_by_environment" {
			t.Fatalf("PUT key code = %q", code)
		}
		reply = fixture.call(t, gifCall{method: http.MethodDelete, path: "/api/v1/gifs/key", token: fixture.adminToken})
		requireGifStatus(t, reply, http.StatusConflict)
		if code := errorCode(t, reply); code != "key_managed_by_environment" {
			t.Fatalf("DELETE key code = %q", code)
		}
		// The switch keeps working with an environment key.
		reply = fixture.call(t, gifCall{method: http.MethodPut, path: "/api/v1/gifs/settings",
			token: fixture.adminToken, body: []byte(`{"enabled":false}`)})
		requireGifStatus(t, reply, http.StatusOK)
	})
}

func TestGifKeyLifecycle(t *testing.T) {
	opts := defaultGifOptions()
	opts.withoutKey = true
	fixture := newGifFixtureWith(t, opts)

	// Malformed keys are rejected before KLIPY is contacted.
	for _, bad := range []string{"short", "        ", "key with space", "ключ-0123456789", strings.Repeat("a", 513)} {
		body, _ := json.Marshal(map[string]string{"key": bad})
		reply := fixture.call(t, gifCall{method: http.MethodPut, path: "/api/v1/gifs/key", token: fixture.adminToken, body: body})
		requireGifStatus(t, reply, http.StatusBadRequest)
		if code := errorCode(t, reply); code != "invalid_key" {
			t.Fatalf("bad key %q: code = %q", bad, code)
		}
	}
	if pages, _ := fixture.provider.counts(); pages != 0 {
		t.Fatalf("a malformed key reached KLIPY: %d requests", pages)
	}

	// A key KLIPY rejects is not stored.
	fixture.provider.setPageStatus(http.StatusUnauthorized, "")
	reply := fixture.call(t, gifCall{method: http.MethodPut, path: "/api/v1/gifs/key",
		token: fixture.adminToken, body: []byte(`{"key":"` + gifTestKey + `"}`)})
	requireGifStatus(t, reply, http.StatusBadRequest)
	if code := errorCode(t, reply); code != "key_rejected" {
		t.Fatalf("rejected key code = %q", code)
	}
	if _, err := os.Stat(filepath.Join(fixture.dataDir, gifs.KeyFileName)); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("a rejected key was stored: %v", err)
	}

	// A valid key is checked, stored and works immediately.
	fixture.provider.setPageStatus(0, "")
	reply = fixture.call(t, gifCall{method: http.MethodPut, path: "/api/v1/gifs/key",
		token: fixture.adminToken, body: []byte(`{"key":"` + gifTestKey + `"}`)})
	requireGifStatus(t, reply, http.StatusOK)
	var saved gifSettingsJSON
	if err := json.Unmarshal(reply.Body.Bytes(), &saved); err != nil {
		t.Fatalf("decode the key reply: %v", err)
	}
	if !saved.Configured || saved.Source != "file" || !saved.Enabled {
		t.Fatalf("settings after saving the key = %+v", saved)
	}
	data, err := os.ReadFile(filepath.Join(fixture.dataDir, gifs.KeyFileName))
	if err != nil || string(data) != gifTestKey {
		t.Fatalf("key file = %q, %v", data, err)
	}
	reply = fixture.call(t, gifCall{method: http.MethodGet, path: "/api/v1/gifs/trending", token: fixture.memberSession})
	requireGifStatus(t, reply, http.StatusOK)

	// DELETE removes the file and the catalogue answers 409 again.
	reply = fixture.call(t, gifCall{method: http.MethodDelete, path: "/api/v1/gifs/key", token: fixture.adminSession})
	requireGifStatus(t, reply, http.StatusNoContent)
	if _, err := os.Stat(filepath.Join(fixture.dataDir, gifs.KeyFileName)); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("DELETE kept the key file: %v", err)
	}
	if settings := fixture.settings(t); settings.Configured || settings.Source != "none" {
		t.Fatalf("settings after DELETE = %+v", settings)
	}
	reply = fixture.call(t, gifCall{method: http.MethodGet, path: "/api/v1/gifs/trending", token: fixture.memberSession})
	requireGifStatus(t, reply, http.StatusConflict)

	// DELETE without a key is idempotent.
	reply = fixture.call(t, gifCall{method: http.MethodDelete, path: "/api/v1/gifs/key", token: fixture.adminToken})
	requireGifStatus(t, reply, http.StatusNoContent)
}

func TestGifRequestValidation(t *testing.T) {
	fixture := newGifFixture(t)

	badSearches := []string{
		"/api/v1/gifs/search",
		"/api/v1/gifs/search?q=",
		"/api/v1/gifs/search?q=%20a%20",
		"/api/v1/gifs/search?q=" + strings.Repeat("a", 101),
		"/api/v1/gifs/search?q=cat&cursor=" + strings.Repeat("c", 2049),
		"/api/v1/gifs/trending?cursor=" + strings.Repeat("c", 2049),
	}
	for _, path := range badSearches {
		reply := fixture.call(t, gifCall{method: http.MethodGet, path: path, token: fixture.memberSession})
		requireGifStatus(t, reply, http.StatusBadRequest)
		if code := errorCode(t, reply); code != "invalid_request" {
			t.Fatalf("%s: code = %q", path, code)
		}
	}

	// A 100-character query and a 2048-character cursor are accepted, and
	// unknown parameters are ignored rather than forwarded.
	reply := fixture.call(t, gifCall{method: http.MethodGet, token: fixture.memberSession,
		path: "/api/v1/gifs/search?q=" + strings.Repeat("a", 100) + "&cursor=" + strings.Repeat("c", 2048) +
			"&url=https://evil.example/x&host=evil.example"})
	requireGifStatus(t, reply, http.StatusOK)
	for _, name := range []string{"url", "host"} {
		if value := fixture.provider.lastQuery().Get(name); value != "" {
			t.Fatalf("%s reached the provider: %q", name, value)
		}
	}

	// An unknown locale falls back to English.
	reply = fixture.call(t, gifCall{method: http.MethodGet, path: "/api/v1/gifs/search?q=cat&locale=de", token: fixture.memberSession})
	requireGifStatus(t, reply, http.StatusOK)
	if locale := fixture.provider.lastQuery().Get("locale"); locale != "en_US" {
		t.Fatalf("locale = %q, want en_US", locale)
	}

	// Settings and key bodies are strict JSON of at most 1 KiB.
	badBodies := []gifCall{
		{method: http.MethodPut, path: "/api/v1/gifs/settings", body: []byte(`{"enabled":`)},
		{method: http.MethodPut, path: "/api/v1/gifs/settings", body: []byte(`{}`)},
		{method: http.MethodPut, path: "/api/v1/gifs/settings", body: []byte(`{"enabled":true,"extra":1}`)},
		{method: http.MethodPut, path: "/api/v1/gifs/settings", body: []byte(`{"enabled":true}{"enabled":false}`)},
		{method: http.MethodPut, path: "/api/v1/gifs/settings", body: []byte(`{"enabled":true,"pad":"` + strings.Repeat("a", 1024) + `"}`)},
		{method: http.MethodPut, path: "/api/v1/gifs/settings", body: []byte(`{"enabled":true}`), contentType: "text/plain"},
		{method: http.MethodPut, path: "/api/v1/gifs/settings", body: []byte(`{"enabled":true}`), contentType: "-"},
		{method: http.MethodPut, path: "/api/v1/gifs/key", body: []byte(`{"key":"` + gifTestKey + `","extra":1}`)},
		{method: http.MethodPut, path: "/api/v1/gifs/key", body: []byte(`{}`)},
	}
	for _, call := range badBodies {
		call.token = fixture.adminToken
		reply := fixture.call(t, call)
		requireGifStatus(t, reply, http.StatusBadRequest)
		code := errorCode(t, reply)
		if code != "invalid_request" && code != "invalid_key" {
			t.Fatalf("%s %s: code = %q", call.method, call.path, code)
		}
	}
}

func TestGifUserRateLimits(t *testing.T) {
	t.Run("search and trending share one bucket", func(t *testing.T) {
		fixture := newGifFixture(t)
		for i := range gifPageBurst {
			reply := fixture.call(t, gifCall{method: http.MethodGet, token: fixture.memberSession,
				path: fmt.Sprintf("/api/v1/gifs/search?q=cat%d", i)})
			requireGifStatus(t, reply, http.StatusOK)
		}
		reply := fixture.call(t, gifCall{method: http.MethodGet, path: "/api/v1/gifs/trending", token: fixture.memberSession})
		requireGifStatus(t, reply, http.StatusTooManyRequests)
		if code := errorCode(t, reply); code != "rate_limited" {
			t.Fatalf("code = %q", code)
		}
		if reply.Header().Get("Retry-After") == "" {
			t.Fatal("429 has no Retry-After header")
		}
		// Another user has an independent bucket.
		reply = fixture.call(t, gifCall{method: http.MethodGet, path: "/api/v1/gifs/trending", token: fixture.guestSession})
		requireGifStatus(t, reply, http.StatusForbidden) // guest still lacks attach_files
		other := fixture.addMember(t, "other-searcher")
		reply = fixture.call(t, gifCall{method: http.MethodGet, path: "/api/v1/gifs/trending", token: other})
		requireGifStatus(t, reply, http.StatusOK)
	})

	t.Run("media", func(t *testing.T) {
		fixture := newGifFixture(t)
		// Freeze the refill so the production burst is observed deterministically;
		// TestGifLimiterDefaults covers the refill itself.
		fixture.server.gifMediaLimit = newGifLimiter(gifMediaBurst, time.Hour, fixture.server.now)
		reply := fixture.call(t, gifCall{method: http.MethodGet, path: "/api/v1/gifs/trending", token: fixture.memberSession})
		requireGifStatus(t, reply, http.StatusOK)
		var page struct {
			Items []struct {
				ID string `json:"id"`
			} `json:"items"`
		}
		if err := json.Unmarshal(reply.Body.Bytes(), &page); err != nil || len(page.Items) != 1 {
			t.Fatalf("decode page: %v", err)
		}
		path := "/api/v1/gifs/media/" + page.Items[0].ID
		for range gifMediaBurst {
			reply := fixture.call(t, gifCall{method: http.MethodGet, path: path, token: fixture.memberSession})
			requireGifStatus(t, reply, http.StatusOK)
		}
		reply = fixture.call(t, gifCall{method: http.MethodGet, path: path, token: fixture.memberSession})
		requireGifStatus(t, reply, http.StatusTooManyRequests)
		if reply.Header().Get("Retry-After") == "" {
			t.Fatal("429 has no Retry-After header")
		}
		// The search bucket was not touched by the media requests.
		reply = fixture.call(t, gifCall{method: http.MethodGet, path: "/api/v1/gifs/trending", token: fixture.memberSession})
		requireGifStatus(t, reply, http.StatusOK)
	})
}

func TestGifActorRateLimit(t *testing.T) {
	fixture := newGifFixture(t)
	for i := range gifActorBurst {
		body, _ := json.Marshal(map[string]bool{"enabled": i%2 == 0})
		reply := fixture.call(t, gifCall{method: http.MethodPut, path: "/api/v1/gifs/settings", token: fixture.adminToken, body: body})
		requireGifStatus(t, reply, http.StatusOK)
	}
	reply := fixture.call(t, gifCall{method: http.MethodPut, path: "/api/v1/gifs/settings",
		token: fixture.adminToken, body: []byte(`{"enabled":true}`)})
	requireGifStatus(t, reply, http.StatusTooManyRequests)
	if reply.Header().Get("Retry-After") == "" {
		t.Fatal("429 has no Retry-After header")
	}
	// The session and the token are separate actors.
	reply = fixture.call(t, gifCall{method: http.MethodPut, path: "/api/v1/gifs/settings",
		token: fixture.adminSession, body: []byte(`{"enabled":true}`)})
	requireGifStatus(t, reply, http.StatusOK)

	// The key route uses the same per-actor bucket.
	fixture = newGifFixture(t)
	for range gifActorBurst {
		reply := fixture.call(t, gifCall{method: http.MethodPut, path: "/api/v1/gifs/key",
			token: fixture.adminToken, body: []byte(`{"key":"` + gifTestKey + `"}`)})
		requireGifStatus(t, reply, http.StatusOK)
	}
	reply = fixture.call(t, gifCall{method: http.MethodPut, path: "/api/v1/gifs/key",
		token: fixture.adminToken, body: []byte(`{"key":"` + gifTestKey + `"}`)})
	requireGifStatus(t, reply, http.StatusTooManyRequests)
}

func TestGifServerBudgetChargedOnMissesOnly(t *testing.T) {
	fixture := newGifFixture(t)
	// A fixed clock keeps the two-token budget exact: no refill during the test.
	fixed := time.Unix(1_700_000_000, 0)
	fixture.server.gifProviderLimit = newGifLimiter(2, time.Hour, func() time.Time { return fixed })
	tokens := func() float64 {
		fixture.server.gifProviderLimit.mu.Lock()
		defer fixture.server.gifProviderLimit.mu.Unlock()
		if bucket, ok := fixture.server.gifProviderLimit.buckets["provider"]; ok {
			return bucket.tokens
		}
		return fixture.server.gifProviderLimit.burst
	}

	// The first search is a miss and spends one token.
	reply := fixture.call(t, gifCall{method: http.MethodGet, path: "/api/v1/gifs/search?q=cat", token: fixture.memberSession})
	requireGifStatus(t, reply, http.StatusOK)
	if got := tokens(); got != 1 {
		t.Fatalf("tokens after the first miss = %v, want 1", got)
	}
	// Cached hits must not spend the budget and must not reach the provider.
	pagesBefore, _ := fixture.provider.counts()
	for range 5 {
		reply := fixture.call(t, gifCall{method: http.MethodGet, path: "/api/v1/gifs/search?q=cat", token: fixture.memberSession})
		requireGifStatus(t, reply, http.StatusOK)
	}
	if got := tokens(); got != 1 {
		t.Fatalf("cached hits spent the server budget: %v", got)
	}
	if pages, _ := fixture.provider.counts(); pages != pagesBefore {
		t.Fatalf("cached hits reached the provider: %d -> %d", pagesBefore, pages)
	}

	// The next upstream miss still fits and spends the last token.
	reply = fixture.call(t, gifCall{method: http.MethodGet, path: "/api/v1/gifs/search?q=dog", token: fixture.memberSession})
	requireGifStatus(t, reply, http.StatusOK)
	if got := tokens(); got != 0 {
		t.Fatalf("tokens after the second miss = %v, want 0", got)
	}

	// A miss with an empty budget is 429 and never reaches the provider.
	pagesBefore, _ = fixture.provider.counts()
	reply = fixture.call(t, gifCall{method: http.MethodGet, path: "/api/v1/gifs/search?q=bird", token: fixture.memberSession})
	requireGifStatus(t, reply, http.StatusTooManyRequests)
	if code := errorCode(t, reply); code != "rate_limited" {
		t.Fatalf("code = %q", code)
	}
	if reply.Header().Get("Retry-After") == "" {
		t.Fatal("429 has no Retry-After header")
	}
	if pages, _ := fixture.provider.counts(); pages != pagesBefore {
		t.Fatalf("a denied miss reached the provider: %d -> %d", pagesBefore, pages)
	}
	// The cached page is still served while the budget is empty.
	reply = fixture.call(t, gifCall{method: http.MethodGet, path: "/api/v1/gifs/search?q=cat", token: fixture.memberSession})
	requireGifStatus(t, reply, http.StatusOK)
}

func TestGifServerRateLimitAndProviderCooldown(t *testing.T) {
	t.Run("server budget", func(t *testing.T) {
		fixture := newGifFixture(t)
		// Freeze the refill so the 30-request budget is observed deterministically.
		fixture.server.gifProviderLimit = newGifLimiter(gifProviderBurst, time.Hour, fixture.server.now)
		sessions := []string{fixture.memberSession}
		for i := range 3 {
			sessions = append(sessions, fixture.addMember(t, fmt.Sprintf("server-user-%d", i)))
		}
		// Three users, ten requests each: the per-user bucket is not the limit,
		// the server's 30-request budget is.
		requests := 0
		for index := 0; index < 3; index++ {
			for i := range gifPageBurst {
				path := fmt.Sprintf("/api/v1/gifs/search?q=u%dq%d", index, i)
				reply := fixture.call(t, gifCall{method: http.MethodGet, path: path, token: sessions[index]})
				requireGifStatus(t, reply, http.StatusOK)
				requests++
			}
		}
		if requests != gifProviderBurst {
			t.Fatalf("sent %d requests, want %d", requests, gifProviderBurst)
		}
		reply := fixture.call(t, gifCall{method: http.MethodGet, path: "/api/v1/gifs/search?q=overflow", token: sessions[3]})
		requireGifStatus(t, reply, http.StatusTooManyRequests)
		if code := errorCode(t, reply); code != "rate_limited" {
			t.Fatalf("code = %q", code)
		}
		if reply.Header().Get("Retry-After") == "" {
			t.Fatal("429 has no Retry-After header")
		}
	})

	t.Run("provider cooldown", func(t *testing.T) {
		fixture := newGifFixture(t)
		// Mint the ids first so the cooldown can be observed on the media path
		// as well as on the page path.
		reply := fixture.call(t, gifCall{method: http.MethodGet, path: "/api/v1/gifs/trending", token: fixture.memberSession})
		requireGifStatus(t, reply, http.StatusOK)
		var page struct {
			Items []struct {
				ID        string `json:"id"`
				PreviewID string `json:"previewId"`
			} `json:"items"`
		}
		if err := json.Unmarshal(reply.Body.Bytes(), &page); err != nil || len(page.Items) != 1 {
			t.Fatalf("decode page: %v", err)
		}

		fixture.provider.setMediaStatus(http.StatusTooManyRequests)
		reply = fixture.call(t, gifCall{method: http.MethodGet, path: "/api/v1/gifs/media/" + page.Items[0].ID, token: fixture.memberSession})
		requireGifStatus(t, reply, http.StatusTooManyRequests)
		if code := errorCode(t, reply); code != "rate_limited" {
			t.Fatalf("code = %q", code)
		}
		header := reply.Header().Get("Retry-After")
		if header == "" {
			t.Fatal("429 has no Retry-After header")
		}
		// The WebView cannot read Retry-After, so the seconds are in the body
		// and must agree with the header.
		var body struct {
			Error struct {
				Code       string `json:"code"`
				RetryAfter int    `json:"retry_after"`
			} `json:"error"`
		}
		if err := json.Unmarshal(reply.Body.Bytes(), &body); err != nil {
			t.Fatalf("decode 429 body: %v", err)
		}
		if body.Error.Code != "rate_limited" || strconv.Itoa(body.Error.RetryAfter) != header {
			t.Fatalf("429 body = %s, header = %q", reply.Body.String(), header)
		}
		if got := fixture.settings(t).Failures["rate_limited"]; got != 1 {
			t.Fatalf("failures[rate_limited] = %d, want 1", got)
		}

		// The service cools down: the other uncached target does not reach
		// KLIPY and is counted as cooldown, not as a second rate_limited.
		reply = fixture.call(t, gifCall{method: http.MethodGet, path: "/api/v1/gifs/media/" + page.Items[0].PreviewID, token: fixture.memberSession})
		requireGifStatus(t, reply, http.StatusTooManyRequests)
		if got := fixture.settings(t).Failures["cooldown"]; got != 1 {
			t.Fatalf("failures[cooldown] = %d, want 1", got)
		}
		if pages, media := fixture.provider.counts(); pages != 1 || media != 1 {
			t.Fatalf("provider requests during the cooldown = %d pages, %d media; want 1 and 1", pages, media)
		}
	})
}

func TestGifMediaResponse(t *testing.T) {
	fixture := newGifFixture(t)
	reply := fixture.call(t, gifCall{method: http.MethodGet, path: "/api/v1/gifs/trending", token: fixture.memberSession})
	requireGifStatus(t, reply, http.StatusOK)
	var page struct {
		Items []struct {
			ID        string `json:"id"`
			PreviewID string `json:"previewId"`
		} `json:"items"`
	}
	if err := json.Unmarshal(reply.Body.Bytes(), &page); err != nil || len(page.Items) != 1 {
		t.Fatalf("decode page: %v", err)
	}
	item := page.Items[0]

	reply = fixture.call(t, gifCall{method: http.MethodGet, path: "/api/v1/gifs/media/" + item.ID, token: fixture.memberSession})
	requireGifStatus(t, reply, http.StatusOK)
	if got := reply.Header().Get("Content-Type"); got != "image/gif" {
		t.Fatalf("Content-Type = %q", got)
	}
	if got := reply.Header().Get("X-Content-Type-Options"); got != "nosniff" {
		t.Fatalf("X-Content-Type-Options = %q", got)
	}
	if got := reply.Header().Get("Content-Disposition"); got != "inline" {
		t.Fatalf("Content-Disposition = %q", got)
	}
	if got := reply.Header().Get("Content-Security-Policy"); got != "default-src 'none'; sandbox" {
		t.Fatalf("Content-Security-Policy = %q", got)
	}
	if got := reply.Header().Get("Cache-Control"); got != "private, max-age=600" {
		t.Fatalf("Cache-Control = %q", got)
	}
	if !bytes.Equal(reply.Body.Bytes(), gifBytes) {
		t.Fatalf("body = %q", reply.Body.Bytes())
	}

	reply = fixture.call(t, gifCall{method: http.MethodGet, path: "/api/v1/gifs/media/" + item.PreviewID, token: fixture.memberSession})
	requireGifStatus(t, reply, http.StatusOK)
	if got := reply.Header().Get("Content-Type"); got != "image/webp" {
		t.Fatalf("preview Content-Type = %q", got)
	}

	// Unknown, malformed and arbitrary-URL requests are 404 and never reach
	// the provider.
	before, _ := fixture.provider.counts()
	for _, path := range []string{
		"/api/v1/gifs/media/" + strings.Repeat("b", 32),
		"/api/v1/gifs/media/not-an-id",
		"/api/v1/gifs/media/" + strings.Repeat("b", 32) + "?url=https://evil.example/x",
	} {
		reply := fixture.call(t, gifCall{method: http.MethodGet, path: path, token: fixture.memberSession})
		requireGifStatus(t, reply, http.StatusNotFound)
		if code := errorCode(t, reply); code != "not_found" {
			t.Fatalf("%s: code = %q", path, code)
		}
	}
	after, _ := fixture.provider.counts()
	if after != before {
		t.Fatalf("unknown media ids reached the provider: %d -> %d", before, after)
	}

	// Only GET is routed; the method fallback answers 404 like the rest of
	// /api/v1 (the catch-all route owns unknown method/path pairs).
	reply = fixture.call(t, gifCall{method: http.MethodPost, path: "/api/v1/gifs/media/" + item.ID, token: fixture.memberSession})
	requireGifStatus(t, reply, http.StatusNotFound)

	// A zero media TTL disables client caching.
	opts := defaultGifOptions()
	opts.mediaTTL = 0
	noCache := newGifFixtureWith(t, opts)
	reply = noCache.call(t, gifCall{method: http.MethodGet, path: "/api/v1/gifs/trending", token: noCache.memberSession})
	requireGifStatus(t, reply, http.StatusOK)
	if err := json.Unmarshal(reply.Body.Bytes(), &page); err != nil || len(page.Items) != 1 {
		t.Fatalf("decode no-cache page: %v", err)
	}
	reply = noCache.call(t, gifCall{method: http.MethodGet, path: "/api/v1/gifs/media/" + page.Items[0].ID, token: noCache.memberSession})
	requireGifStatus(t, reply, http.StatusOK)
	if got := reply.Header().Get("Cache-Control"); got != "private, max-age=0" {
		t.Fatalf("Cache-Control with MediaTTL=0 = %q", got)
	}

	// The advertised lifetime comes from the service TTL, not a second constant.
	shortOpts := defaultGifOptions()
	shortOpts.mediaTTL = 2 * time.Minute
	short := newGifFixtureWith(t, shortOpts)
	reply = short.call(t, gifCall{method: http.MethodGet, path: "/api/v1/gifs/trending", token: short.memberSession})
	requireGifStatus(t, reply, http.StatusOK)
	if err := json.Unmarshal(reply.Body.Bytes(), &page); err != nil || len(page.Items) != 1 {
		t.Fatalf("decode short-ttl page: %v", err)
	}
	reply = short.call(t, gifCall{method: http.MethodGet, path: "/api/v1/gifs/media/" + page.Items[0].ID, token: short.memberSession})
	requireGifStatus(t, reply, http.StatusOK)
	if got := reply.Header().Get("Cache-Control"); got != "private, max-age=120" {
		t.Fatalf("Cache-Control with MediaTTL=2m = %q", got)
	}
}

func TestGifKeyNeverLeaks(t *testing.T) {
	opts := defaultGifOptions()
	opts.withoutKey = true
	fixture := newGifFixtureWith(t, opts)
	digest := sha256.Sum256([]byte(gifTestKey))
	keyHash := hex.EncodeToString(digest[:])

	check := func(where string, data []byte) {
		t.Helper()
		text := string(data)
		if strings.Contains(text, gifTestKey) {
			t.Fatalf("the key leaked into %s: %s", where, text)
		}
		if strings.Contains(text, keyHash) {
			t.Fatalf("a key hash leaked into %s: %s", where, text)
		}
		if strings.Contains(text, "https://") || strings.Contains(text, "?pt=") {
			t.Fatalf("a provider URL leaked into %s: %s", where, text)
		}
	}
	do := func(call gifCall, want int) *httptest.ResponseRecorder {
		t.Helper()
		if call.token == "" {
			call.token = fixture.adminToken
		}
		reply := fixture.call(t, call)
		requireGifStatus(t, reply, want)
		check(call.method+" "+call.path, reply.Body.Bytes())
		for name, values := range reply.Header() {
			check(call.path+" header "+name, []byte(strings.Join(values, ",")))
		}
		return reply
	}

	do(gifCall{method: http.MethodPut, path: "/api/v1/gifs/key", body: []byte(`{"key":"` + gifTestKey + `"}`)}, http.StatusOK)
	do(gifCall{method: http.MethodGet, path: "/api/v1/gifs/settings"}, http.StatusOK)
	do(gifCall{method: http.MethodPut, path: "/api/v1/gifs/settings", body: []byte(`{"enabled":true}`)}, http.StatusOK)
	do(gifCall{method: http.MethodGet, path: "/api/v1/gifs/trending", token: fixture.memberSession}, http.StatusOK)
	do(gifCall{method: http.MethodGet, path: "/api/v1/gifs/search?q=cat", token: fixture.memberSession}, http.StatusOK)

	// A malformed key is not echoed.
	reply := fixture.call(t, gifCall{method: http.MethodPut, path: "/api/v1/gifs/key",
		token: fixture.adminToken, body: []byte(`{"key":"` + strings.Repeat("z", 600) + `"}`)})
	requireGifStatus(t, reply, http.StatusBadRequest)
	check("invalid key reply", reply.Body.Bytes())

	// A key KLIPY rejects is not echoed either.
	fixture.provider.setPageStatus(http.StatusUnauthorized, "")
	reply = fixture.call(t, gifCall{method: http.MethodPut, path: "/api/v1/gifs/key",
		token: fixture.adminToken, body: []byte(`{"key":"rejected-key-0123456789"}`)})
	requireGifStatus(t, reply, http.StatusBadRequest)
	check("rejected key reply", reply.Body.Bytes())

	do(gifCall{method: http.MethodDelete, path: "/api/v1/gifs/key"}, http.StatusNoContent)

	// The audit log names the actions and never the key or its hash.
	reply = do(gifCall{method: http.MethodGet, path: "/api/v1/audit?action=gif.&limit=20"}, http.StatusOK)
	var audit struct {
		Entries []struct {
			Action    string `json:"action"`
			ActorName string `json:"actorName"`
			Details   string `json:"details"`
		} `json:"entries"`
	}
	if err := json.Unmarshal(reply.Body.Bytes(), &audit); err != nil {
		t.Fatalf("decode audit: %v", err)
	}
	seen := map[string]string{}
	for _, entry := range audit.Entries {
		seen[entry.Action] = entry.Details
		if entry.ActorName != "api:admin" {
			t.Fatalf("audit actor = %q", entry.ActorName)
		}
	}
	if details, ok := seen["gif.key_set"]; !ok || details != "source=file" {
		t.Fatalf("gif.key_set details = %q", details)
	}
	if details, ok := seen["gif.key_clear"]; !ok || details != "" {
		t.Fatalf("gif.key_clear details = %q", details)
	}

	// Logs at every level never carry the key.
	check("log output", []byte(fixture.logs.String()))
}

func TestGifAuditActions(t *testing.T) {
	fixture := newGifFixture(t)
	steps := []struct {
		call   gifCall
		action string
	}{
		{gifCall{method: http.MethodPut, path: "/api/v1/gifs/key", body: []byte(`{"key":"` + gifTestKey + `"}`)}, "gif.key_set"},
		{gifCall{method: http.MethodPut, path: "/api/v1/gifs/settings", body: []byte(`{"enabled":false}`)}, "gif.disable"},
		{gifCall{method: http.MethodPut, path: "/api/v1/gifs/settings", body: []byte(`{"enabled":true}`)}, "gif.enable"},
		{gifCall{method: http.MethodDelete, path: "/api/v1/gifs/key"}, "gif.key_clear"},
	}
	for _, step := range steps {
		step.call.token = fixture.adminSession
		reply := fixture.call(t, step.call)
		if reply.Code < 200 || reply.Code > 299 {
			t.Fatalf("%s = %d: %s", step.call.path, reply.Code, reply.Body.String())
		}
	}

	reply := fixture.call(t, gifCall{method: http.MethodGet, path: "/api/v1/audit?action=gif.&limit=20", token: fixture.adminToken})
	requireGifStatus(t, reply, http.StatusOK)
	var audit struct {
		Entries []struct {
			ActorID   uint64 `json:"actorId"`
			ActorName string `json:"actorName"`
			Action    string `json:"action"`
			Details   string `json:"details"`
		} `json:"entries"`
	}
	if err := json.Unmarshal(reply.Body.Bytes(), &audit); err != nil {
		t.Fatalf("decode audit: %v", err)
	}
	details := map[string]string{}
	for _, entry := range audit.Entries {
		details[entry.Action] = entry.Details
		if entry.ActorName != "session" || entry.ActorID != uint64(fixture.adminID) {
			t.Fatalf("session audit actor = %q/%d", entry.ActorName, entry.ActorID)
		}
	}
	if details["gif.key_set"] != "source=file" || details["gif.key_clear"] != "" ||
		details["gif.enable"] != "" || details["gif.disable"] != "" {
		t.Fatalf("audit details = %v", details)
	}
	for _, action := range []string{"gif.key_set", "gif.key_clear", "gif.enable", "gif.disable"} {
		if _, ok := details[action]; !ok {
			t.Fatalf("audit is missing %s: %v", action, details)
		}
	}
}

func TestGifAuditSkipsNoOps(t *testing.T) {
	fixture := newGifFixture(t) // enabled with a stored key
	counts := func() map[string]int {
		reply := fixture.call(t, gifCall{method: http.MethodGet, path: "/api/v1/audit?action=gif.&limit=50", token: fixture.adminToken})
		requireGifStatus(t, reply, http.StatusOK)
		var audit struct {
			Entries []struct {
				Action string `json:"action"`
			} `json:"entries"`
		}
		if err := json.Unmarshal(reply.Body.Bytes(), &audit); err != nil {
			t.Fatalf("decode audit: %v", err)
		}
		out := map[string]int{}
		for _, entry := range audit.Entries {
			out[entry.Action]++
		}
		return out
	}
	putSettings := func(enabled bool) {
		t.Helper()
		body, _ := json.Marshal(map[string]bool{"enabled": enabled})
		reply := fixture.call(t, gifCall{method: http.MethodPut, path: "/api/v1/gifs/settings", token: fixture.adminSession, body: body})
		requireGifStatus(t, reply, http.StatusOK)
	}
	deleteKey := func() {
		t.Helper()
		reply := fixture.call(t, gifCall{method: http.MethodDelete, path: "/api/v1/gifs/key", token: fixture.adminSession})
		requireGifStatus(t, reply, http.StatusNoContent)
	}

	// Enabling an already-enabled catalogue is not a change.
	putSettings(true)
	if got := counts()["gif.enable"]; got != 0 {
		t.Fatalf("a no-op enable wrote %d gif.enable rows", got)
	}
	putSettings(false)
	if got := counts()["gif.disable"]; got != 1 {
		t.Fatalf("the first disable wrote %d gif.disable rows, want 1", got)
	}
	putSettings(false)
	if got := counts()["gif.disable"]; got != 1 {
		t.Fatalf("a no-op disable wrote %d gif.disable rows, want 1", got)
	}

	// Deleting an existing key is a change; deleting again is not.
	deleteKey()
	if got := counts()["gif.key_clear"]; got != 1 {
		t.Fatalf("the first key delete wrote %d gif.key_clear rows, want 1", got)
	}
	deleteKey()
	if got := counts()["gif.key_clear"]; got != 1 {
		t.Fatalf("a key delete without a key wrote %d gif.key_clear rows, want 1", got)
	}
}

func TestGifSettingsResponseShape(t *testing.T) {
	fixture := newGifFixture(t)
	reply := fixture.call(t, gifCall{method: http.MethodGet, path: "/api/v1/gifs/settings", token: fixture.adminToken})
	requireGifStatus(t, reply, http.StatusOK)
	var raw map[string]any
	if err := json.Unmarshal(reply.Body.Bytes(), &raw); err != nil {
		t.Fatalf("decode settings: %v", err)
	}
	if len(raw) != 5 {
		t.Fatalf("settings fields = %v", raw)
	}
	for _, field := range []string{"enabled", "configured", "source", "health", "failures"} {
		if _, ok := raw[field]; !ok {
			t.Fatalf("settings is missing %q: %v", field, raw)
		}
	}
	if raw["source"] != "file" || raw["health"] != "unknown" {
		t.Fatalf("settings = %v", raw)
	}
	// The counter map is the closed reason set, all zeros before any request.
	failures, ok := raw["failures"].(map[string]any)
	if !ok {
		t.Fatalf("failures = %v", raw["failures"])
	}
	for _, reason := range []string{
		"no_gif", "bad_url", "host", "url_long", "id_invalid",
		"id_unknown", "too_large", "bad_signature", "status_4xx", "status_5xx",
		"timeout", "network", "rate_limited", "cooldown",
	} {
		if value, ok := failures[reason]; !ok || value != float64(0) {
			t.Fatalf("failures[%q] = %v", reason, failures[reason])
		}
	}
	if reply.Header().Get("Cache-Control") != "no-store" {
		t.Fatalf("Cache-Control = %q", reply.Header().Get("Cache-Control"))
	}
}

func TestGifOversizedPageIsUnavailable(t *testing.T) {
	// The 512 KiB page limit is a page failure: the client must not tell the
	// user that the GIF they picked is too heavy to send (P40 L5).
	fixture := newGifFixture(t)
	fixture.provider.setOversizePage(true)

	reply := fixture.call(t, gifCall{method: http.MethodGet, path: "/api/v1/gifs/trending", token: fixture.memberSession})
	requireGifStatus(t, reply, http.StatusBadGateway)
	if code := errorCode(t, reply); code != "gif_unavailable" {
		t.Fatalf("code = %q: %s", code, reply.Body.String())
	}
	if got := fixture.settings(t).Failures["too_large"]; got != 0 {
		t.Fatalf("failures[too_large] = %d, want 0: a page is not a media size", got)
	}
}

func TestGifTooLargeResponses(t *testing.T) {
	cases := []struct {
		name    string
		gif     bool
		preview bool
	}{
		{name: "full gif", gif: true},
		{name: "preview", preview: true},
	}
	for _, test := range cases {
		t.Run(test.name, func(t *testing.T) {
			fixture := newGifFixture(t)
			fixture.provider.setOversize(test.gif, test.preview)

			reply := fixture.call(t, gifCall{method: http.MethodGet, path: "/api/v1/gifs/trending", token: fixture.memberSession})
			requireGifStatus(t, reply, http.StatusOK)
			var page struct {
				Items []struct {
					ID        string `json:"id"`
					PreviewID string `json:"previewId"`
				} `json:"items"`
			}
			if err := json.Unmarshal(reply.Body.Bytes(), &page); err != nil || len(page.Items) != 1 {
				t.Fatalf("decode page: %v", err)
			}
			id := page.Items[0].ID
			if test.preview {
				id = page.Items[0].PreviewID
			}
			reply = fixture.call(t, gifCall{method: http.MethodGet, path: "/api/v1/gifs/media/" + id, token: fixture.memberSession})
			requireGifStatus(t, reply, http.StatusBadGateway)
			if code := errorCode(t, reply); code != "gif_too_large" {
				t.Fatalf("code = %q: %s", code, reply.Body.String())
			}
			if got := fixture.settings(t).Failures["too_large"]; got != 1 {
				t.Fatalf("failures[too_large] = %d, want 1", got)
			}
		})
	}
}

func TestGifFailuresOnlyForAdmins(t *testing.T) {
	fixture := newGifFixture(t)
	// A member never sees the administrator view, so it never sees counters.
	reply := fixture.call(t, gifCall{method: http.MethodGet, path: "/api/v1/gifs/settings", token: fixture.memberSession})
	requireGifStatus(t, reply, http.StatusForbidden)
	if strings.Contains(reply.Body.String(), "failures") {
		t.Fatalf("a member saw the counters: %s", reply.Body.String())
	}

	// One unknown id and one provider failure move two counters and write one
	// log line.
	reply = fixture.call(t, gifCall{method: http.MethodGet, path: "/api/v1/gifs/media/" + strings.Repeat("b", 32), token: fixture.memberSession})
	requireGifStatus(t, reply, http.StatusNotFound)
	reply = fixture.call(t, gifCall{method: http.MethodGet, path: "/api/v1/gifs/trending", token: fixture.memberSession})
	requireGifStatus(t, reply, http.StatusOK)
	var page struct {
		Items []struct {
			ID string `json:"id"`
		} `json:"items"`
	}
	if err := json.Unmarshal(reply.Body.Bytes(), &page); err != nil || len(page.Items) != 1 {
		t.Fatalf("decode page: %v", err)
	}
	fixture.provider.setMediaStatus(http.StatusBadGateway)
	reply = fixture.call(t, gifCall{method: http.MethodGet, path: "/api/v1/gifs/media/" + page.Items[0].ID, token: fixture.memberSession})
	requireGifStatus(t, reply, http.StatusBadGateway)

	settings := fixture.settings(t)
	if settings.Failures["id_unknown"] != 1 || settings.Failures["status_5xx"] != 1 {
		t.Fatalf("failures = %v", settings.Failures)
	}
	reply = fixture.call(t, gifCall{method: http.MethodGet, path: "/api/v1/gifs/settings", token: fixture.adminToken})
	requireGifStatus(t, reply, http.StatusOK)
	body := reply.Body.String()
	if !strings.Contains(body, `"failures"`) {
		t.Fatalf("settings has no failures: %s", body)
	}
	for _, fragment := range []string{"https://", "?pt=", "provider-secret", gifTestKey} {
		if strings.Contains(body, fragment) {
			t.Fatalf("settings leaked %q: %s", fragment, body)
		}
		if strings.Contains(fixture.logs.String(), fragment) {
			t.Fatalf("logs leaked %q", fragment)
		}
	}
	if !strings.Contains(fixture.logs.String(), "phase=media") || !strings.Contains(fixture.logs.String(), "reason=status_5xx") {
		t.Fatalf("the media failure was not logged with phase and reason: %s", fixture.logs.String())
	}
}
