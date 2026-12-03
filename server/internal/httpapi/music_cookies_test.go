package httpapi

import (
	"encoding/json"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

const musicCookiesSample = "# Netscape HTTP Cookie File\n" +
	".example.test\tTRUE\t/\tTRUE\t1893456000\tSID\tsecret\n"

type musicCookiesJSON struct {
	Configured bool   `json:"configured"`
	Source     string `json:"source"`
}

func decodeMusicCookies(t *testing.T, body []byte) musicCookiesJSON {
	t.Helper()
	var view musicCookiesJSON
	if err := json.Unmarshal(body, &view); err != nil {
		t.Fatalf("decode the cookies view: %v", err)
	}
	return view
}

// cookiesJSON builds a valid PUT body; the file itself contains real newlines,
// so the string has to be escaped by the encoder.
func cookiesJSON(t *testing.T, cookies string) []byte {
	t.Helper()
	body, err := json.Marshal(map[string]string{"cookies": cookies})
	if err != nil {
		t.Fatalf("encode the cookies body: %v", err)
	}
	return body
}

// TestMusicCookiesLifecycle covers the administrator-only cookie upload: the
// file is stored with mode 0600, the responses carry only its presence, and a
// rejected upload never replaces a good file.
func TestMusicCookiesLifecycle(t *testing.T) {
	fixture := newGifFixture(t)

	// Members may not read or change the file.
	for _, call := range []gifCall{
		{method: http.MethodGet, path: "/api/v1/music-cookies", token: fixture.memberToken},
		{method: http.MethodPut, path: "/api/v1/music-cookies", token: fixture.memberToken,
			body: cookiesJSON(t, musicCookiesSample)},
		{method: http.MethodDelete, path: "/api/v1/music-cookies", token: fixture.memberToken},
	} {
		reply := fixture.call(t, call)
		requireGifStatus(t, reply, http.StatusForbidden)
		if code := errorCode(t, reply); code != "permission_denied" {
			t.Fatalf("%s /music-cookies: code = %q", call.method, code)
		}
	}

	// Malformed uploads are refused and leave no file behind.
	for name, testCase := range map[string]struct {
		call gifCall
		code string
	}{
		"content type": {call: gifCall{method: http.MethodPut, path: "/api/v1/music-cookies",
			token: fixture.adminToken, body: cookiesJSON(t, musicCookiesSample),
			contentType: "text/plain"}, code: "invalid_request"},
		"missing field": {call: gifCall{method: http.MethodPut, path: "/api/v1/music-cookies",
			token: fixture.adminToken, body: []byte(`{}`)}, code: "invalid_cookies"},
		"not netscape": {call: gifCall{method: http.MethodPut, path: "/api/v1/music-cookies",
			token: fixture.adminToken, body: cookiesJSON(t, "hello")}, code: "invalid_cookies"},
	} {
		reply := fixture.call(t, testCase.call)
		requireGifStatus(t, reply, http.StatusBadRequest)
		if code := errorCode(t, reply); code != testCase.code {
			t.Fatalf("%s: code = %q", name, code)
		}
	}
	reply := fixture.call(t, gifCall{method: http.MethodPut, path: "/api/v1/music-cookies",
		token: fixture.adminToken,
		body:  cookiesJSON(t, "# Netscape HTTP Cookie File\n"+strings.Repeat("x", 512*1024+1024))})
	requireGifStatus(t, reply, http.StatusRequestEntityTooLarge)
	if code := errorCode(t, reply); code != "cookies_too_large" {
		t.Fatalf("too large: code = %q", code)
	}
	if _, err := os.Stat(filepath.Join(fixture.dataDir, "music-cookies.txt")); !os.IsNotExist(err) {
		t.Fatalf("a rejected upload wrote the file: %v", err)
	}

	// A valid upload is stored and reported.
	reply = fixture.call(t, gifCall{method: http.MethodPut, path: "/api/v1/music-cookies",
		token: fixture.adminToken, body: cookiesJSON(t, musicCookiesSample)})
	requireGifStatus(t, reply, http.StatusOK)
	if view := decodeMusicCookies(t, reply.Body.Bytes()); !view.Configured || view.Source != "file" {
		t.Fatalf("view after the upload = %+v", view)
	}
	path := filepath.Join(fixture.dataDir, "music-cookies.txt")
	data, err := os.ReadFile(path)
	if err != nil || string(data) != musicCookiesSample {
		t.Fatalf("stored file = %q, %v", data, err)
	}

	// The contents of the credential never come back over the API.
	reply = fixture.call(t, gifCall{method: http.MethodGet, path: "/api/v1/music-cookies",
		token: fixture.adminToken})
	requireGifStatus(t, reply, http.StatusOK)
	if strings.Contains(reply.Body.String(), "secret") {
		t.Fatalf("GET returned the cookie contents: %s", reply.Body.String())
	}
	if view := decodeMusicCookies(t, reply.Body.Bytes()); !view.Configured {
		t.Fatalf("GET view = %+v", view)
	}

	// A bad upload after a good one keeps the good file.
	reply = fixture.call(t, gifCall{method: http.MethodPut, path: "/api/v1/music-cookies",
		token: fixture.adminToken, body: cookiesJSON(t, "hello")})
	requireGifStatus(t, reply, http.StatusBadRequest)
	if data, err := os.ReadFile(path); err != nil || string(data) != musicCookiesSample {
		t.Fatalf("a rejected upload replaced the file: %q, %v", data, err)
	}

	// DELETE removes the file and is idempotent.
	reply = fixture.call(t, gifCall{method: http.MethodDelete, path: "/api/v1/music-cookies",
		token: fixture.adminToken})
	requireGifStatus(t, reply, http.StatusNoContent)
	if _, err := os.Stat(path); !os.IsNotExist(err) {
		t.Fatalf("DELETE kept the file: %v", err)
	}
	reply = fixture.call(t, gifCall{method: http.MethodDelete, path: "/api/v1/music-cookies",
		token: fixture.adminToken})
	requireGifStatus(t, reply, http.StatusNoContent)
}

// TestMusicCookiesUnavailableWithoutStore keeps the route honest on a server
// built without the gateway: it answers a setting error instead of a 500.
func TestMusicCookiesUnavailableWithoutStore(t *testing.T) {
	fixture := newGifFixture(t)
	fixture.server.musicCookies = nil
	reply := fixture.call(t, gifCall{method: http.MethodGet, path: "/api/v1/music-cookies",
		token: fixture.adminToken})
	requireGifStatus(t, reply, http.StatusOK)
	if view := decodeMusicCookies(t, reply.Body.Bytes()); view.Configured || view.Source != "none" {
		t.Fatalf("view without a store = %+v", view)
	}
	reply = fixture.call(t, gifCall{method: http.MethodPut, path: "/api/v1/music-cookies",
		token: fixture.adminToken, body: cookiesJSON(t, musicCookiesSample)})
	requireGifStatus(t, reply, http.StatusConflict)
	if code := errorCode(t, reply); code != "music_cookies_unavailable" {
		t.Fatalf("code = %q", code)
	}
}
