package httpapi

import (
	"bytes"
	"context"
	"encoding/json"
	"image"
	"image/color"
	"image/png"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"testing"
	"time"

	"github.com/v4dikos1/RosTalk/server/internal/avatars"
	"github.com/v4dikos1/RosTalk/server/internal/channels"
	"github.com/v4dikos1/RosTalk/server/internal/chat"
	"github.com/v4dikos1/RosTalk/server/internal/control"
	"github.com/v4dikos1/RosTalk/server/internal/media/mediafake"
	"github.com/v4dikos1/RosTalk/server/internal/roles"
	"github.com/v4dikos1/RosTalk/server/internal/sessionauth"
	"github.com/v4dikos1/RosTalk/server/internal/state"
	"github.com/v4dikos1/RosTalk/server/internal/store"
)

// iconFixture wires the HTTP API with real store, roles and avatar service, so
// the server icon tests exercise authorization, error mapping and audit rows
// the same way production does (stage P35).
type iconFixture struct {
	server        *Server
	store         *store.Store
	adminToken    string
	memberToken   string
	adminSession  string
	memberSession string
	adminID       int64
	memberID      int64
}

func newIconFixture(t *testing.T) *iconFixture {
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
	settings, err := st.Settings(ctx)
	if err != nil {
		t.Fatalf("read settings: %v", err)
	}
	plane, err := control.New(control.Config{
		Store:    st,
		Channels: channelService,
		Hub:      hub,
		Roles:    roleService,
		Settings: settings,
		Media:    mediafake.New(),
		Chat:     chatService,
	})
	if err != nil {
		t.Fatalf("new control plane: %v", err)
	}
	sessions := sessionauth.New(0)
	server, err := New(Config{
		Plane:    plane,
		Store:    st,
		Chat:     chatService,
		Avatars:  avatarService,
		Sessions: sessions,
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

	adminTokenID, adminPlain := newToken(t, st, "admin", roleService.AdminRoleID())
	_ = adminTokenID
	memberTokenID, memberPlain := newToken(t, st, "member", roleService.DefaultRoleID())
	_ = memberTokenID
	adminSession, _, err := sessions.Issue(admin.ID)
	if err != nil {
		t.Fatalf("issue the admin session: %v", err)
	}
	memberSession, _, err := sessions.Issue(member.ID)
	if err != nil {
		t.Fatalf("issue the member session: %v", err)
	}
	return &iconFixture{
		server:        server,
		store:         st,
		adminToken:    adminPlain,
		memberToken:   memberPlain,
		adminSession:  adminSession,
		memberSession: memberSession,
		adminID:       admin.ID,
		memberID:      member.ID,
	}
}

func newToken(t *testing.T, st *store.Store, name string, roleID int64) (int64, string) {
	t.Helper()
	token, plaintext, err := st.CreateAPIToken(context.Background(), store.APITokenOptions{
		Name:   name,
		RoleID: roleID,
	})
	if err != nil {
		t.Fatalf("create api token %s: %v", name, err)
	}
	return token.ID, plaintext
}

type iconCall struct {
	method string
	path   string
	token  string
	body   []byte
}

func (f *iconFixture) call(t *testing.T, call iconCall) *httptest.ResponseRecorder {
	t.Helper()
	var reader *bytes.Reader
	if call.body != nil {
		reader = bytes.NewReader(call.body)
	} else {
		reader = bytes.NewReader(nil)
	}
	request := httptest.NewRequest(call.method, call.path, reader)
	if call.token != "" {
		request.Header.Set("Authorization", "Bearer "+call.token)
	}
	reply := httptest.NewRecorder()
	f.server.Handler().ServeHTTP(reply, request)
	return reply
}

func (f *iconFixture) iconHash(t *testing.T) string {
	t.Helper()
	settings, err := f.store.Settings(context.Background())
	if err != nil {
		t.Fatalf("read settings: %v", err)
	}
	return settings.ServerIconHash
}

func errorCode(t *testing.T, reply *httptest.ResponseRecorder) string {
	t.Helper()
	var body struct {
		Error struct {
			Code string `json:"code"`
		} `json:"error"`
	}
	if err := json.Unmarshal(reply.Body.Bytes(), &body); err != nil {
		t.Fatalf("decode error reply %q: %v", reply.Body.String(), err)
	}
	return body.Error.Code
}

func testIconPNG(t *testing.T, shade uint8) []byte {
	t.Helper()
	img := image.NewRGBA(image.Rect(0, 0, 8, 8))
	for x := 0; x < 8; x++ {
		for y := 0; y < 8; y++ {
			img.Set(x, y, color.RGBA{R: shade, G: 40, B: 90, A: 255})
		}
	}
	var buffer bytes.Buffer
	if err := png.Encode(&buffer, img); err != nil {
		t.Fatalf("encode png: %v", err)
	}
	return buffer.Bytes()
}

func TestServerIconRequiresManageServer(t *testing.T) {
	fixture := newIconFixture(t)
	pngData := testIconPNG(t, 10)

	// No token at all is 401 on both routes.
	for _, method := range []string{http.MethodPut, http.MethodDelete} {
		reply := fixture.call(t, iconCall{method: method, path: "/api/v1/server/icon", body: pngData})
		if reply.Code != http.StatusUnauthorized {
			t.Fatalf("%s without a token = %d, want 401", method, reply.Code)
		}
		if code := errorCode(t, reply); code != "unauthenticated" {
			t.Fatalf("%s without a token: code = %q", method, code)
		}
		if reply.Header().Get("WWW-Authenticate") == "" {
			t.Fatalf("%s without a token has no WWW-Authenticate header", method)
		}
	}

	// A member token and a member session both lack manage_server.
	for _, token := range []string{fixture.memberToken, fixture.memberSession} {
		reply := fixture.call(t, iconCall{method: http.MethodPut, path: "/api/v1/server/icon", token: token, body: pngData})
		if reply.Code != http.StatusForbidden {
			t.Fatalf("member PUT = %d, want 403", reply.Code)
		}
		if code := errorCode(t, reply); code != "permission_denied" {
			t.Fatalf("member PUT: code = %q", code)
		}
		reply = fixture.call(t, iconCall{method: http.MethodDelete, path: "/api/v1/server/icon", token: token})
		if reply.Code != http.StatusForbidden {
			t.Fatalf("member DELETE = %d, want 403", reply.Code)
		}
	}
	if hash := fixture.iconHash(t); hash != "" {
		t.Fatalf("a denied upload changed the icon: %q", hash)
	}
}

func TestServerIconErrorMapping(t *testing.T) {
	fixture := newIconFixture(t)

	cases := []struct {
		name   string
		body   []byte
		status int
		code   string
	}{
		{
			name:   "oversized",
			body:   bytes.Repeat([]byte{0x89}, avatars.MaxBytes+1),
			status: http.StatusRequestEntityTooLarge,
			code:   "file_too_large",
		},
		{
			name:   "not an image",
			body:   []byte("<html><script>alert(1)</script></html>"),
			status: http.StatusUnsupportedMediaType,
			code:   "unsupported_type",
		},
		{
			name:   "truncated png",
			body:   testIconPNG(t, 20)[:40],
			status: http.StatusBadRequest,
			code:   "invalid_image",
		},
	}
	for _, testCase := range cases {
		t.Run(testCase.name, func(t *testing.T) {
			reply := fixture.call(t, iconCall{
				method: http.MethodPut,
				path:   "/api/v1/server/icon",
				token:  fixture.adminToken,
				body:   testCase.body,
			})
			if reply.Code != testCase.status {
				t.Fatalf("status = %d, want %d: %s", reply.Code, testCase.status, reply.Body.String())
			}
			if code := errorCode(t, reply); code != testCase.code {
				t.Fatalf("code = %q, want %q", code, testCase.code)
			}
			if hash := fixture.iconHash(t); hash != "" {
				t.Fatalf("a rejected upload changed the icon: %q", hash)
			}
		})
	}

	reply := fixture.call(t, iconCall{
		method: http.MethodPut,
		path:   "/api/v1/server/icon",
		token:  fixture.adminToken,
		body:   testIconPNG(t, 30),
	})
	if reply.Code != http.StatusOK {
		t.Fatalf("valid upload = %d: %s", reply.Code, reply.Body.String())
	}
	var created struct {
		IconHash string `json:"iconHash"`
	}
	if err := json.Unmarshal(reply.Body.Bytes(), &created); err != nil {
		t.Fatalf("decode upload: %v", err)
	}
	if !avatars.ValidHash(created.IconHash) {
		t.Fatalf("iconHash = %q, want a sha256 hex digest", created.IconHash)
	}
	if hash := fixture.iconHash(t); hash != created.IconHash {
		t.Fatalf("stored icon = %q, want %q", hash, created.IconHash)
	}
}

func TestServerIconAuditRows(t *testing.T) {
	fixture := newIconFixture(t)

	reply := fixture.call(t, iconCall{
		method: http.MethodPut,
		path:   "/api/v1/server/icon",
		token:  fixture.adminToken,
		body:   testIconPNG(t, 50),
	})
	if reply.Code != http.StatusOK {
		t.Fatalf("upload = %d: %s", reply.Code, reply.Body.String())
	}
	var created struct {
		IconHash string `json:"iconHash"`
	}
	if err := json.Unmarshal(reply.Body.Bytes(), &created); err != nil {
		t.Fatalf("decode upload: %v", err)
	}

	reply = fixture.call(t, iconCall{
		method: http.MethodDelete,
		path:   "/api/v1/server/icon",
		token:  fixture.adminSession,
	})
	if reply.Code != http.StatusNoContent {
		t.Fatalf("clear = %d: %s", reply.Code, reply.Body.String())
	}
	if hash := fixture.iconHash(t); hash != "" {
		t.Fatalf("clear left the icon at %q", hash)
	}

	reply = fixture.call(t, iconCall{
		method: http.MethodGet,
		path:   "/api/v1/audit?action=server.icon&limit=10",
		token:  fixture.adminToken,
	})
	if reply.Code != http.StatusOK {
		t.Fatalf("audit = %d: %s", reply.Code, reply.Body.String())
	}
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
	seen := map[string]bool{}
	for _, entry := range audit.Entries {
		seen[entry.Action] = true
		switch entry.Action {
		case "server.icon_update":
			if entry.ActorName != "api:admin" || entry.ActorID != 0 {
				t.Fatalf("token update actor = %q/%d, want api:admin/0", entry.ActorName, entry.ActorID)
			}
			if entry.Details != "sha256="+created.IconHash {
				t.Fatalf("update details = %q, want sha256=%s", entry.Details, created.IconHash)
			}
		case "server.icon_clear":
			if entry.ActorName != "session" || entry.ActorID != uint64(fixture.adminID) {
				t.Fatalf("session clear actor = %q/%d, want session/%d",
					entry.ActorName, entry.ActorID, fixture.adminID)
			}
			if entry.Details != "sha256="+created.IconHash {
				t.Fatalf("clear details = %q, want sha256=%s", entry.Details, created.IconHash)
			}
		}
	}
	if !seen["server.icon_update"] || !seen["server.icon_clear"] {
		t.Fatalf("audit actions = %v, want server.icon_update and server.icon_clear", seen)
	}
}

func TestServerIconReachesServerInfo(t *testing.T) {
	fixture := newIconFixture(t)
	reply := fixture.call(t, iconCall{
		method: http.MethodPut,
		path:   "/api/v1/server/icon",
		token:  fixture.adminToken,
		body:   testIconPNG(t, 70),
	})
	if reply.Code != http.StatusOK {
		t.Fatalf("upload = %d: %s", reply.Code, reply.Body.String())
	}
	var created struct {
		IconHash string `json:"iconHash"`
	}
	if err := json.Unmarshal(reply.Body.Bytes(), &created); err != nil {
		t.Fatalf("decode upload: %v", err)
	}

	// The plane's cached settings, which feed ServerInfo in the snapshot and in
	// ServerUpdated, carry the new hash without a restart.
	if got := fixture.server.plane.Settings().ServerIconHash; got != created.IconHash {
		t.Fatalf("plane settings icon = %q, want %q", got, created.IconHash)
	}
}
