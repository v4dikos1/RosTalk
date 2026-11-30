package gifs

import (
	"errors"
	"fmt"
	"io/fs"
	"log/slog"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
)

// KeyFileName is the key file in the server data directory. Backups copy the
// data directory and restore it with mode 0600.
const KeyFileName = "gif-api-key"

// EnvKeyName is the environment variable that overrides the key file.
const EnvKeyName = "ROSTALK_GIF_API_KEY"

// Source tells where the effective key comes from.
type Source string

const (
	SourceNone Source = "none"
	SourceFile Source = "file"
	SourceEnv  Source = "env"
)

// ErrManagedByEnv means ROSTALK_GIF_API_KEY is set and the file may not be
// written or removed.
var ErrManagedByEnv = errors.New("gifs: api key is managed by the environment")

// KeyStore owns the persisted key. The environment wins over the file; when
// it is set the file is neither read nor touched. One mutex serialises every
// load, write and delete, so concurrent rotations cannot interleave on disk.
type KeyStore struct {
	path   string
	env    string
	logger *slog.Logger
	mu     sync.Mutex
}

// NewKeyStore builds the store for dataDir. env is the value of
// ROSTALK_GIF_API_KEY read once at startup; an empty string means it is not
// set.
func NewKeyStore(dataDir, env string, logger *slog.Logger) *KeyStore {
	if logger == nil {
		logger = slog.Default()
	}
	return &KeyStore{
		path:   filepath.Join(dataDir, KeyFileName),
		env:    strings.TrimSpace(env),
		logger: logger,
	}
}

// Path is the key file path, exposed for diagnostics that may name the file
// but never its content.
func (s *KeyStore) Path() string {
	return s.path
}

// EnvManaged reports whether the environment variable is set, valid or not.
// A malformed value still owns the setting: the admin has to fix it there.
func (s *KeyStore) EnvManaged() bool {
	return s.env != ""
}

// Load returns the effective key and its source. An empty, truncated or
// malformed file is reported as a present source with an invalid key, which
// means "not configured" to the service. A real read error is returned.
func (s *KeyStore) Load() (Key, Source, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.env != "" {
		key, err := ParseKey(s.env)
		if err != nil {
			return Key{}, SourceEnv, nil
		}
		return key, SourceEnv, nil
	}

	data, err := os.ReadFile(s.path)
	if errors.Is(err, fs.ErrNotExist) {
		return Key{}, SourceNone, nil
	}
	if err != nil {
		return Key{}, SourceNone, fmt.Errorf("read gif api key: %w", err)
	}
	s.repairPermissions()
	key, err := ParseKey(string(data))
	if err != nil {
		return Key{}, SourceFile, nil
	}
	return key, SourceFile, nil
}

// Set validates and atomically replaces the key file. It refuses to write
// while the environment variable owns the setting.
func (s *KeyStore) Set(key Key) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.EnvManaged() {
		return ErrManagedByEnv
	}
	if !key.Valid() {
		return ErrInvalidKey
	}
	if err := writeFileAtomic(s.path, []byte(key.Reveal()), 0o600); err != nil {
		return fmt.Errorf("write gif api key: %w", err)
	}
	return nil
}

// Clear removes the key file. A missing file is not an error. It refuses to
// touch the file while the environment variable owns the setting.
func (s *KeyStore) Clear() error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.EnvManaged() {
		return ErrManagedByEnv
	}
	if err := os.Remove(s.path); err != nil && !errors.Is(err, fs.ErrNotExist) {
		return fmt.Errorf("remove gif api key: %w", err)
	}
	return nil
}

// repairPermissions tightens a world- or group-readable key file and reports
// only the path. POSIX modes do not exist on Windows.
func (s *KeyStore) repairPermissions() {
	if runtime.GOOS == "windows" {
		return
	}
	info, err := os.Stat(s.path)
	if err != nil {
		return
	}
	if info.Mode().Perm()&0o077 == 0 {
		return
	}
	if err := os.Chmod(s.path, 0o600); err != nil {
		s.logger.Warn("gif api key permissions could not be tightened", "path", s.path)
		return
	}
	s.logger.Warn("gif api key permissions tightened", "path", s.path)
}

// writeFileAtomic writes data to a unique temp file in the same directory and
// renames it over path. A fixed temp name would let two rotations truncate each
// other's file and leave a mixed key behind; os.CreateTemp gives each writer
// its own file and the rename is the atomic publish point. The temp name is
// hidden and carries a random suffix.
func writeFileAtomic(path string, data []byte, mode os.FileMode) error {
	dir := filepath.Dir(path)
	file, err := os.CreateTemp(dir, "."+filepath.Base(path)+".tmp-*")
	if err != nil {
		return err
	}
	tmp := file.Name()
	remove := func() {
		_ = file.Close()
		_ = os.Remove(tmp)
	}
	if err := file.Chmod(mode); err != nil {
		remove()
		return err
	}
	if _, err := file.Write(data); err != nil {
		remove()
		return err
	}
	if err := file.Sync(); err != nil {
		remove()
		return err
	}
	if err := file.Close(); err != nil {
		_ = os.Remove(tmp)
		return err
	}
	if err := os.Rename(tmp, path); err != nil {
		_ = os.Remove(tmp)
		return err
	}
	return nil
}
