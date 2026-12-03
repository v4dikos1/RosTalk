package music

import (
	"context"
	"errors"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
)

func TestSoundCloudSettingsVerifySaveAndReload(t *testing.T) {
	dir := t.TempDir()
	settings, err := OpenSearchSettings(dir, "env-id", "env-secret")
	if err != nil {
		t.Fatal(err)
	}
	old, source := settings.Current()
	if old == nil || source != "environment" {
		t.Fatal("expected environment fallback")
	}
	transport := http.DefaultTransport
	t.Cleanup(func() { http.DefaultTransport = transport })
	requests := 0
	http.DefaultTransport = roundTripFunc(func(r *http.Request) (*http.Response, error) {
		requests++
		id, secret, ok := r.BasicAuth()
		if !ok || id != "test-id" || r.URL.Host != "secure.soundcloud.com" {
			t.Fatal("expected application credentials at the SoundCloud token endpoint")
		}
		status, body := http.StatusUnauthorized, `{}`
		if secret == "valid-secret" {
			status, body = http.StatusOK, `{"access_token":"fake-token","expires_in":3600}`
		}
		return &http.Response{StatusCode: status, Body: io.NopCloser(strings.NewReader(body))}, nil
	})
	ctx := context.Background()
	if err := settings.Set(ctx, "test-id", "wrong-secret"); !errors.Is(err, ErrCredentialsRejected) {
		t.Fatalf("rejected attempt: %v", err)
	}
	if current, _ := settings.Current(); current != old {
		t.Fatal("rejected credentials replaced the active searcher")
	}
	path := filepath.Join(dir, SearchCredentialsFile)
	if _, err := os.Stat(path); !os.IsNotExist(err) {
		t.Fatal("rejected credentials wrote the settings file")
	}
	if err := settings.Set(ctx, "test-id", "valid-secret"); err != nil {
		t.Fatal(err)
	}
	if current, source := settings.Current(); current == nil || current == old || source != "saved" {
		t.Fatal("successful credentials did not activate search")
	} else if token, err := current.accessToken(ctx); err != nil || token != "fake-token" || requests != 2 {
		t.Fatal("activation did not reuse the verification token")
	}
	info, err := os.Stat(path)
	if err != nil {
		t.Fatal(err)
	}
	if runtime.GOOS != "windows" && info.Mode().Perm() != 0o600 {
		t.Fatal("saved credentials are not private")
	}
	reloaded, err := OpenSearchSettings(dir, "env-id", "env-secret")
	if err != nil {
		t.Fatal(err)
	}
	if current, source := reloaded.Current(); current == nil || current.id != "test-id" || source != "saved" {
		t.Fatal("restart did not load the saved credentials")
	}
}
