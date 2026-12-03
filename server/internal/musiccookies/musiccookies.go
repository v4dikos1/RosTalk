// package musiccookies stores the operator's cookie file for the external music
// gateway.
//
// The file is an account credential: it is written with mode 0600, never
// returned by the HTTP API and never written to a log. Only the gateway gets
// the contents, over the loopback link, and only when it starts a track.
package musiccookies

import (
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"sync"
)

// MaxBytes bounds the uploaded cookie file. A signed-in browser export is a
// few kilobytes; half a megabyte leaves room for a large file without letting
// the API write arbitrary data.
const MaxBytes = 512 << 10

// Errors returned to the settings handler.
var (
	// ErrEmpty means the upload carries no bytes.
	ErrEmpty = errors.New("music cookies: the file is empty")
	// ErrTooLarge means the upload exceeds MaxBytes.
	ErrTooLarge = errors.New("music cookies: the file is too large")
	// ErrInvalid means the upload is not a Netscape cookie file.
	ErrInvalid = errors.New("music cookies: expected a Netscape cookies.txt")
)

// Store is the server-side cookie file. All methods are safe for concurrent
// use: the settings handler writes while the control plane reads for a play.
type Store struct {
	mu   sync.RWMutex
	path string
	data []byte
}

// Open loads an existing file. A missing file is the normal "not configured"
// state. An unreadable or invalid file is ignored rather than fatal: the server
// must still start and the administrator can upload a good file.
func Open(path string) (*Store, error) {
	store := &Store{path: path}
	data, err := os.ReadFile(path)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return store, nil
		}
		return store, fmt.Errorf("music cookies: read %s: %w", path, err)
	}
	if Validate(data) == nil {
		store.data = data
	}
	return store, nil
}

// Configured reports whether a usable cookie file is present.
func (s *Store) Configured() bool {
	s.mu.RLock()
	defer s.mu.RUnlock()
	return len(s.data) > 0
}

// Source is "file" when the store has cookies and "none" otherwise.
func (s *Store) Source() string {
	if s.Configured() {
		return "file"
	}
	return "none"
}

// Get returns a copy of the cookie file, or nil when it is not configured.
func (s *Store) Get() []byte {
	s.mu.RLock()
	defer s.mu.RUnlock()
	if len(s.data) == 0 {
		return nil
	}
	return append([]byte(nil), s.data...)
}

// Set validates and stores a cookie file atomically.
func (s *Store) Set(data []byte) error {
	if err := Validate(data); err != nil {
		return err
	}
	if err := writeAtomic(s.path, data); err != nil {
		return err
	}
	s.mu.Lock()
	s.data = append([]byte(nil), data...)
	s.mu.Unlock()
	return nil
}

// Clear removes the stored file. A missing file is not an error.
func (s *Store) Clear() error {
	if err := os.Remove(s.path); err != nil && !errors.Is(err, os.ErrNotExist) {
		return fmt.Errorf("music cookies: remove %s: %w", s.path, err)
	}
	s.mu.Lock()
	s.data = nil
	s.mu.Unlock()
	return nil
}

// Validate accepts a Netscape cookie file. The server deliberately does not
// know the provider: it checks the format and leaves the host to the gateway,
// so the same field serves any source that needs a signed-in session.
func Validate(data []byte) error {
	if len(data) == 0 {
		return ErrEmpty
	}
	if len(data) > MaxBytes {
		return ErrTooLarge
	}
	if strings.IndexByte(string(data), 0) >= 0 {
		return ErrInvalid
	}
	lower := strings.ToLower(string(data))
	if !strings.Contains(lower, "netscape http cookie file") &&
		!strings.Contains(lower, "http cookie file") {
		return ErrInvalid
	}
	return nil
}

// writeAtomic writes beside the target and renames, so a failed upload never
// leaves a truncated cookie file for the next play.
func writeAtomic(path string, data []byte) error {
	dir := filepath.Dir(path)
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return fmt.Errorf("music cookies: create %s: %w", dir, err)
	}
	temp, err := os.CreateTemp(dir, ".music-cookies-*")
	if err != nil {
		return fmt.Errorf("music cookies: create temp: %w", err)
	}
	name := temp.Name()
	defer func() { _ = os.Remove(name) }()
	if err := temp.Chmod(0o600); err != nil {
		_ = temp.Close()
		return fmt.Errorf("music cookies: chmod: %w", err)
	}
	if _, err := temp.Write(data); err != nil {
		_ = temp.Close()
		return fmt.Errorf("music cookies: write: %w", err)
	}
	if err := temp.Sync(); err != nil {
		_ = temp.Close()
		return fmt.Errorf("music cookies: sync: %w", err)
	}
	if err := temp.Close(); err != nil {
		return fmt.Errorf("music cookies: close: %w", err)
	}
	if err := os.Rename(name, path); err != nil {
		return fmt.Errorf("music cookies: rename: %w", err)
	}
	return nil
}
