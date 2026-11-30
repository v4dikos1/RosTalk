package control

import (
	"context"
	"database/sql"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	rostalkv1 "github.com/v4dikos1/RosTalk/proto/gen/go/rostalk/v1"
)

// waitWelcome returns the ServerInfo of the Welcome snapshot the session loop
// delivers. The frame is written by the session writer, so it may lag start.
func waitWelcome(t *testing.T, transport *queueTransport) *rostalkv1.ServerInfo {
	t.Helper()
	deadline := time.Now().Add(2 * time.Second)
	for {
		for _, frame := range transport.sent() {
			if welcome := frame.GetWelcome(); welcome != nil {
				return welcome.GetSnapshot().GetServer()
			}
		}
		if time.Now().After(deadline) {
			t.Fatal("no Welcome frame")
		}
		time.Sleep(time.Millisecond)
	}
}

// waitServerUpdated waits until the transport has more than want events and
// returns the newest ServerInfo.
func waitServerUpdated(t *testing.T, transport *queueTransport, want int) *rostalkv1.ServerInfo {
	t.Helper()
	deadline := time.Now().Add(2 * time.Second)
	for {
		var updates []*rostalkv1.ServerInfo
		for _, frame := range transport.sent() {
			if updated := frame.GetEvent().GetServerUpdated(); updated != nil {
				updates = append(updates, updated.GetServer())
			}
		}
		if len(updates) > want {
			return updates[len(updates)-1]
		}
		if time.Now().After(deadline) {
			t.Fatalf("got %d ServerUpdated events, want more than %d", len(updates), want)
		}
		time.Sleep(time.Millisecond)
	}
}

func countServerUpdated(transport *queueTransport) int {
	count := 0
	for _, frame := range transport.sent() {
		if frame.GetEvent().GetServerUpdated() != nil {
			count++
		}
	}
	return count
}

// TestGifEnabledDefaultsOff guards the default of the new catalogue flag in
// both the settings row and the login snapshot (stage P37).
func TestGifEnabledDefaultsOff(t *testing.T) {
	fixture := newPlaneFixture(t)
	if fixture.plane.Settings().GifEnabled {
		t.Fatal("gif_enabled is on before the administrator enables it")
	}

	transport := newQueueTransport()
	fixture.start(t, transport, 1, false)
	if waitWelcome(t, transport).GetGifEnabled() {
		t.Fatal("the login snapshot enabled the catalogue without a key")
	}
}

// TestGifEnabledRequiresSwitchAndKey drives the effective flag through both
// inputs: the stored switch must be on and GIFConfigured must report a key.
// Every change announces ServerUpdated, and the login snapshot agrees with it.
func TestGifEnabledRequiresSwitchAndKey(t *testing.T) {
	var configured atomic.Bool
	fixture := newPlaneFixtureWith(t, func(cfg *Config) {
		cfg.GIFConfigured = configured.Load
	})
	ctx := context.Background()

	transport := newQueueTransport()
	fixture.start(t, transport, 1, false)
	if waitWelcome(t, transport).GetGifEnabled() {
		t.Fatal("the catalogue is on before anything is configured")
	}
	updates := countServerUpdated(transport)

	// The switch alone is stored but not announced as enabled: there is no key.
	if err := fixture.plane.SetGifEnabled(ctx, true); err != nil {
		t.Fatalf("SetGifEnabled(true): %v", err)
	}
	if !fixture.plane.Settings().GifEnabled {
		t.Fatal("SetGifEnabled(true) did not store the switch")
	}
	event := waitServerUpdated(t, transport, updates)
	if event.GetGifEnabled() {
		t.Fatal("ServerUpdated enabled the catalogue without a key")
	}
	updates++

	snapshotTransport := newQueueTransport()
	fixture.start(t, snapshotTransport, 2, false)
	if waitWelcome(t, snapshotTransport).GetGifEnabled() {
		t.Fatal("the login snapshot enabled the catalogue without a key")
	}

	// A key appears: the effective value changes without a settings write.
	stored := fixture.plane.Settings()
	configured.Store(true)
	fixture.plane.AnnounceServerInfo()
	event = waitServerUpdated(t, transport, updates)
	updates++
	if !event.GetGifEnabled() {
		t.Fatal("ServerUpdated did not enable the catalogue after the key appeared")
	}
	if fixture.plane.Settings() != stored {
		t.Fatal("AnnounceServerInfo wrote settings")
	}

	snapshotTransport = newQueueTransport()
	fixture.start(t, snapshotTransport, 2, false)
	if !waitWelcome(t, snapshotTransport).GetGifEnabled() {
		t.Fatal("the login snapshot disagrees with ServerUpdated")
	}

	// Disabling the switch turns the effective value off again.
	if err := fixture.plane.SetGifEnabled(ctx, false); err != nil {
		t.Fatalf("SetGifEnabled(false): %v", err)
	}
	event = waitServerUpdated(t, transport, updates)
	if event.GetGifEnabled() {
		t.Fatal("ServerUpdated kept the catalogue enabled after disabling the switch")
	}
}

// TestCLISetSettingRejectsGifAPIKey keeps the secret out of the settings table:
// the CLI whitelist does not know gif_api_key and must not write it (stage P37).
func TestCLISetSettingRejectsGifAPIKey(t *testing.T) {
	fixture := newPlaneFixture(t)
	ctx := context.Background()

	err := fixture.plane.CLISetSetting(ctx, "gif_api_key", "0123456789abcdef")
	if err == nil {
		t.Fatal("CLISetSetting accepted gif_api_key")
	}
	if !strings.Contains(err.Error(), "unknown setting") {
		t.Fatalf("error = %v, want an unknown setting error", err)
	}

	raw, err := sql.Open("sqlite", fixture.store.Path())
	if err != nil {
		t.Fatalf("open the database for inspection: %v", err)
	}
	t.Cleanup(func() { _ = raw.Close() })
	var count int
	if err := raw.QueryRowContext(ctx,
		`SELECT COUNT(*) FROM settings WHERE key = ?`, "gif_api_key").Scan(&count); err != nil {
		t.Fatalf("count gif_api_key rows: %v", err)
	}
	if count != 0 {
		t.Fatalf("settings has %d gif_api_key rows, want none", count)
	}
}
