package music

import (
	"context"
	"encoding/json"
	"errors"
	"io/fs"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"sync"

	"github.com/v4dikos1/RosTalk/server/internal/secretfile"
)

const SearchCredentialsFile = "soundcloud-search.json"

var ErrInvalidCredentials = errors.New("invalid SoundCloud credentials")

type searchCredentials struct {
	ClientID     string `json:"clientId"`
	ClientSecret string `json:"clientSecret"`
}

func validCredential(value string) bool {
	if len(value) == 0 || len(value) > 256 {
		return false
	}
	for _, c := range value {
		if c < '!' || c > '~' {
			return false
		}
	}
	return true
}

func (c searchCredentials) valid() bool {
	return validCredential(c.ClientID) && !strings.Contains(c.ClientID, ":") && validCredential(c.ClientSecret)
}

// SearchSettings publishes a new searcher only after the credentials have been
// verified and saved. Existing requests can finish with the previous searcher.
type SearchSettings struct {
	path string

	mu       sync.RWMutex
	searcher *Searcher
	source   string
}

// OpenSearchSettings falls back to the environment if the file is absent or
// unreadable. It returns an editable settings service even on a load error.
func OpenSearchSettings(dataDir, envID, envSecret string) (*SearchSettings, error) {
	s := &SearchSettings{path: filepath.Join(dataDir, SearchCredentialsFile), source: "none"}
	if s.searcher = NewSearcher(envID, envSecret); s.searcher != nil {
		s.source = "environment"
	}
	data, err := os.ReadFile(s.path)
	if errors.Is(err, fs.ErrNotExist) {
		return s, nil
	}
	if err != nil {
		return s, err
	}
	if runtime.GOOS != "windows" {
		if err := os.Chmod(s.path, 0o600); err != nil {
			return s, err
		}
	}
	var credentials searchCredentials
	if json.Unmarshal(data, &credentials) != nil || !credentials.valid() {
		return s, ErrInvalidCredentials
	}
	s.searcher = NewSearcher(credentials.ClientID, credentials.ClientSecret)
	s.source = "saved"
	return s, nil
}

func (s *SearchSettings) Current() (*Searcher, string) {
	s.mu.RLock()
	defer s.mu.RUnlock()
	return s.searcher, s.source
}

func (s *SearchSettings) Set(ctx context.Context, id, secret string) error {
	credentials := searchCredentials{strings.TrimSpace(id), strings.TrimSpace(secret)}
	if !credentials.valid() {
		return ErrInvalidCredentials
	}
	next := NewSearcher(credentials.ClientID, credentials.ClientSecret)
	if _, err := next.accessToken(ctx); err != nil {
		return err
	}
	return s.save(credentials, next)
}

func (s *SearchSettings) save(credentials searchCredentials, next *Searcher) error {
	data, err := json.Marshal(credentials)
	if err != nil {
		return err
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if err := secretfile.WriteAtomic(s.path, data); err != nil {
		return err
	}
	s.searcher = next
	s.source = "saved"
	return nil
}
