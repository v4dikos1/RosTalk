package avatars

import (
	"bytes"
	"context"
	"errors"
	"os"
	"path/filepath"
	"testing"
	"time"
)

func TestServerIconSettingsRoundTrip(t *testing.T) {
	fixture := newFixture(t)
	ctx := context.Background()
	hash := "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef"

	settings, err := fixture.store.Settings(ctx)
	if err != nil {
		t.Fatalf("read settings: %v", err)
	}
	if settings.ServerIconHash != "" {
		t.Fatalf("icon hash of a fresh server = %q, want empty", settings.ServerIconHash)
	}
	if err := fixture.store.SetSetting(ctx, "server_icon_hash", hash); err != nil {
		t.Fatalf("set the icon hash: %v", err)
	}
	settings, err = fixture.store.Settings(ctx)
	if err != nil {
		t.Fatalf("read settings after the write: %v", err)
	}
	if settings.ServerIconHash != hash {
		t.Fatalf("icon hash = %q, want %q", settings.ServerIconHash, hash)
	}
	if err := fixture.store.SetSetting(ctx, "server_icon_hash", ""); err != nil {
		t.Fatalf("clear the icon hash: %v", err)
	}
	settings, err = fixture.store.Settings(ctx)
	if err != nil {
		t.Fatalf("read settings after the clear: %v", err)
	}
	if settings.ServerIconHash != "" {
		t.Fatalf("cleared icon hash = %q, want empty", settings.ServerIconHash)
	}
}

func TestServerIconStorageLeavesTheSettingsRowAlone(t *testing.T) {
	fixture := newFixture(t)
	ctx := context.Background()
	hash, previous, err := fixture.service.SetServerIcon(ctx, 0, bytes.NewReader(encodeRaster(t, "png", 32, 32, false)))
	if err != nil {
		t.Fatalf("SetServerIcon: %v", err)
	}
	if !ValidHash(hash) {
		t.Fatalf("icon hash %q is not a sha256 hex digest", hash)
	}
	if previous != "" {
		t.Fatalf("previous hash = %q, want empty", previous)
	}
	if _, err := os.Stat(filepath.Join(fixture.dir, hash)); err != nil {
		t.Fatalf("icon file: %v", err)
	}
	settings, err := fixture.store.Settings(ctx)
	if err != nil {
		t.Fatalf("read settings: %v", err)
	}
	if settings.ServerIconHash != "" {
		t.Fatal("the store step changed the settings row; the plane owns it")
	}
}

func TestCollectUnreferencedKeepsAnIconFile(t *testing.T) {
	fixture := newFixture(t)
	ctx := context.Background()

	iconHash, _, err := fixture.service.SetServerIcon(ctx, 0, bytes.NewReader(encodeRaster(t, "png", 48, 48, false)))
	if err != nil {
		t.Fatalf("SetServerIcon: %v", err)
	}
	if err := fixture.store.SetSetting(ctx, "server_icon_hash", iconHash); err != nil {
		t.Fatalf("point the settings row at the icon: %v", err)
	}
	fixture.service.CollectUnreferenced(ctx, iconHash)
	if _, err := os.Stat(filepath.Join(fixture.dir, iconHash)); err != nil {
		t.Fatalf("the collector removed a referenced icon: %v", err)
	}

	// A stale icon is removed once the settings row points elsewhere.
	stale, _, err := fixture.service.SetServerIcon(ctx, 0, bytes.NewReader(encodeRaster(t, "png", 64, 64, false)))
	if err != nil {
		t.Fatalf("second SetServerIcon: %v", err)
	}
	if err := fixture.store.SetSetting(ctx, "server_icon_hash", stale); err != nil {
		t.Fatalf("move the settings row to the second icon: %v", err)
	}
	fixture.service.CollectUnreferenced(ctx, iconHash)
	if _, err := os.Stat(filepath.Join(fixture.dir, iconHash)); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("a stale icon survived collection: %v", err)
	}
	if _, err := os.Stat(filepath.Join(fixture.dir, stale)); err != nil {
		t.Fatalf("the current icon was removed: %v", err)
	}
}

func TestUserAvatarChangeKeepsTheIconFile(t *testing.T) {
	fixture := newFixture(t)
	ctx := context.Background()
	alice := fixture.user(t, 6, "alice")

	shared := encodeRaster(t, "png", 72, 72, false)
	userHash, err := fixture.service.Set(ctx, alice, bytes.NewReader(shared))
	if err != nil {
		t.Fatalf("user Set: %v", err)
	}
	iconHash, _, err := fixture.service.SetServerIcon(ctx, 0, bytes.NewReader(shared))
	if err != nil {
		t.Fatalf("SetServerIcon: %v", err)
	}
	if userHash != iconHash {
		t.Fatalf("identical pictures have different hashes: %s and %s", userHash, iconHash)
	}
	if err := fixture.store.SetSetting(ctx, "server_icon_hash", iconHash); err != nil {
		t.Fatalf("point the settings row at the icon: %v", err)
	}

	// Replacing the user avatar must not delete the file the icon still uses.
	if _, err := fixture.service.Set(ctx, alice, bytes.NewReader(encodeRaster(t, "png", 96, 96, false))); err != nil {
		t.Fatalf("replace the avatar: %v", err)
	}
	if _, err := os.Stat(filepath.Join(fixture.dir, iconHash)); err != nil {
		t.Fatalf("an avatar change removed the icon file: %v", err)
	}

	// Clearing the icon then removes the file because no user references it.
	if err := fixture.store.SetSetting(ctx, "server_icon_hash", ""); err != nil {
		t.Fatalf("clear the settings row: %v", err)
	}
	fixture.service.CollectUnreferenced(ctx, iconHash)
	if _, err := os.Stat(filepath.Join(fixture.dir, iconHash)); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("the last reference did not remove the icon file: %v", err)
	}
}

func TestServerIconRateLimitIsPerActor(t *testing.T) {
	fixture := newFixture(t)
	ctx := context.Background()
	data := encodeRaster(t, "png", 24, 24, false)
	for index := 0; index < rateBurst; index++ {
		if _, _, err := fixture.service.SetServerIcon(ctx, 0, bytes.NewReader(data)); err != nil {
			t.Fatalf("icon change %d: %v", index, err)
		}
	}
	if _, _, err := fixture.service.SetServerIcon(ctx, 0, bytes.NewReader(data)); !errors.Is(err, ErrRateLimited) {
		t.Fatalf("sixth token change = %v, want ErrRateLimited", err)
	}
	// A session actor keeps its own bucket.
	if _, _, err := fixture.service.SetServerIcon(ctx, 7, bytes.NewReader(data)); err != nil {
		t.Fatalf("first change of a session actor: %v", err)
	}

	now := fixture.now.Add(2 * time.Hour)
	fixture.service.now = func() time.Time { return now }
	if _, _, err := fixture.service.SetServerIcon(ctx, 0, bytes.NewReader(data)); err != nil {
		t.Fatalf("change after the refill: %v", err)
	}
}
