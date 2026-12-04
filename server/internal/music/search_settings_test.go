package music

import (
	"os"
	"path/filepath"
	"testing"
)

func TestSoundCloudSettingsUsePublicWebCatalogue(t *testing.T) {
	dir := t.TempDir()
	legacy := filepath.Join(dir, SearchCredentialsFile)
	if err := os.WriteFile(legacy, []byte(`{"clientId":"old-id","clientSecret":"old-secret"}`), 0o600); err != nil {
		t.Fatal(err)
	}

	settings := OpenSearchSettings()
	searcher, source := settings.Current()
	if searcher == nil {
		t.Fatal("search has no searcher")
	}
	if source != SearchSourceWeb {
		t.Fatalf("source = %q, want %q", source, SearchSourceWeb)
	}

	// The retired credentials file is left untouched for backup compatibility.
	data, err := os.ReadFile(legacy)
	if err != nil || string(data) != `{"clientId":"old-id","clientSecret":"old-secret"}` {
		t.Fatal("the legacy credentials file was changed")
	}
}
