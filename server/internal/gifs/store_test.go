package gifs

import (
	"bytes"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"testing"
)

func discardLogger() *slog.Logger {
	return slog.New(slog.NewTextHandler(io.Discard, nil))
}

func TestKeyStoreFileRoundTrip(t *testing.T) {
	dir := t.TempDir()
	store := NewKeyStore(dir, "", discardLogger())
	key := testKey(t)

	if err := store.Set(key); err != nil {
		t.Fatalf("Set: %v", err)
	}
	data, err := os.ReadFile(filepath.Join(dir, KeyFileName))
	if err != nil {
		t.Fatalf("read key file: %v", err)
	}
	if string(data) != testKeyValue {
		t.Fatal("key file does not hold the key")
	}
	if runtime.GOOS != "windows" {
		info, err := os.Stat(filepath.Join(dir, KeyFileName))
		if err != nil {
			t.Fatalf("stat key file: %v", err)
		}
		if permission := info.Mode().Perm(); permission != 0o600 {
			t.Fatalf("key file mode = %o, want 0600", permission)
		}
	}

	loaded, source, err := store.Load()
	if err != nil {
		t.Fatalf("Load: %v", err)
	}
	if source != SourceFile || loaded.Reveal() != testKeyValue {
		t.Fatalf("Load = (%q, %q)", loaded.Reveal(), source)
	}

	replacement, err := ParseKey("replacement-key-02")
	if err != nil {
		t.Fatalf("ParseKey: %v", err)
	}
	if err := store.Set(replacement); err != nil {
		t.Fatalf("Set replacement: %v", err)
	}
	loaded, _, err = store.Load()
	if err != nil {
		t.Fatalf("Load replacement: %v", err)
	}
	if loaded.Reveal() != "replacement-key-02" {
		t.Fatal("replacement key was not read back")
	}
	if _, err := os.Stat(filepath.Join(dir, KeyFileName+".tmp")); !errors.Is(err, os.ErrNotExist) {
		t.Fatal("atomic write left a temp file")
	}
}

func TestKeyStoreEnvWinsOverFile(t *testing.T) {
	dir := t.TempDir()
	fileStore := NewKeyStore(dir, "", discardLogger())
	fileKey, err := ParseKey("file-key-000001")
	if err != nil {
		t.Fatalf("ParseKey: %v", err)
	}
	if err := fileStore.Set(fileKey); err != nil {
		t.Fatalf("Set: %v", err)
	}

	envStore := NewKeyStore(dir, "environment-key-0001", discardLogger())
	loaded, source, err := envStore.Load()
	if err != nil {
		t.Fatalf("Load: %v", err)
	}
	if source != SourceEnv || loaded.Reveal() != "environment-key-0001" {
		t.Fatalf("Load = (%q, %q), want the environment key", loaded.Reveal(), source)
	}
	if !envStore.EnvManaged() {
		t.Fatal("EnvManaged = false")
	}
	if err := envStore.Set(testKey(t)); !errors.Is(err, ErrManagedByEnv) {
		t.Fatalf("Set = %v, want ErrManagedByEnv", err)
	}
	if err := envStore.Clear(); !errors.Is(err, ErrManagedByEnv) {
		t.Fatalf("Clear = %v, want ErrManagedByEnv", err)
	}
	if _, err := os.Stat(filepath.Join(dir, KeyFileName)); err != nil {
		t.Fatal("environment store removed the file")
	}
}

func TestKeyStoreMalformedValuesAreNotConfigured(t *testing.T) {
	tests := []struct {
		name    string
		content string
		env     string
		source  Source
	}{
		{name: "empty file", content: "", source: SourceFile},
		{name: "spaces", content: "   \n\t", source: SourceFile},
		{name: "too long", content: strings.Repeat("x", 600), source: SourceFile},
		{name: "control", content: "key-with\nnewline", source: SourceFile},
		{name: "bad env", env: "short", source: SourceEnv},
		{name: "empty env is file", content: testKeyValue, env: "", source: SourceFile},
	}
	for _, test := range tests {
		t.Run(test.name, func(t *testing.T) {
			dir := t.TempDir()
			if test.env == "" {
				if err := os.WriteFile(filepath.Join(dir, KeyFileName), []byte(test.content), 0o600); err != nil {
					t.Fatalf("write fixture: %v", err)
				}
			}
			store := NewKeyStore(dir, test.env, discardLogger())
			key, source, err := store.Load()
			if err != nil {
				t.Fatalf("Load: %v", err)
			}
			if source != test.source {
				t.Fatalf("source = %q, want %q", source, test.source)
			}
			if key.Valid() && test.source != SourceFile {
				t.Fatal("malformed value was accepted")
			}
			if test.name == "empty env is file" && key.Reveal() != testKeyValue {
				t.Fatal("valid file was not loaded")
			}
			if test.content != "" && strings.Contains(errString(err), test.content) {
				t.Fatal("store error contains the value")
			}
		})
	}
}

func errString(err error) string {
	if err == nil {
		return ""
	}
	return err.Error()
}

func TestKeyStoreMissingFile(t *testing.T) {
	store := NewKeyStore(t.TempDir(), "", discardLogger())
	key, source, err := store.Load()
	if err != nil {
		t.Fatalf("Load: %v", err)
	}
	if source != SourceNone || key.Valid() {
		t.Fatalf("Load = (%q, %q), want not configured", key.Reveal(), source)
	}
}

func TestKeyStoreClear(t *testing.T) {
	dir := t.TempDir()
	store := NewKeyStore(dir, "", discardLogger())
	if err := store.Set(testKey(t)); err != nil {
		t.Fatalf("Set: %v", err)
	}
	if err := store.Clear(); err != nil {
		t.Fatalf("Clear: %v", err)
	}
	if _, err := os.Stat(filepath.Join(dir, KeyFileName)); !errors.Is(err, os.ErrNotExist) {
		t.Fatal("Clear left the key file")
	}
	if err := store.Clear(); err != nil {
		t.Fatalf("Clear missing file: %v", err)
	}
}

func TestKeyStoreRepairsWeakPermissions(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("POSIX file modes are not available on Windows")
	}
	dir := t.TempDir()
	path := filepath.Join(dir, KeyFileName)
	if err := os.WriteFile(path, []byte(testKeyValue), 0o644); err != nil {
		t.Fatalf("write fixture: %v", err)
	}
	var logs bytes.Buffer
	store := NewKeyStore(dir, "", slog.New(slog.NewTextHandler(&logs, nil)))
	key, source, err := store.Load()
	if err != nil {
		t.Fatalf("Load: %v", err)
	}
	if source != SourceFile || key.Reveal() != testKeyValue {
		t.Fatal("valid key was not loaded")
	}
	info, err := os.Stat(path)
	if err != nil {
		t.Fatalf("stat: %v", err)
	}
	if permission := info.Mode().Perm(); permission != 0o600 {
		t.Fatalf("mode = %o, want 0600", permission)
	}
	if strings.Contains(logs.String(), testKeyValue) {
		t.Fatal("permission warning leaked the key")
	}
	if !strings.Contains(logs.String(), path) {
		t.Fatal("permission warning does not name the path")
	}
}

// TestKeyStoreConcurrentRotation writes many keys at once. Unique temp files
// plus one store mutex mean the final file is exactly one whole key, never a
// prefix of one and a tail of another, and no temp file is left behind.
func TestKeyStoreConcurrentRotation(t *testing.T) {
	dir := t.TempDir()
	store := NewKeyStore(dir, "", discardLogger())
	keys := make([]Key, 32)
	for index := range keys {
		raw := fmt.Sprintf("rotation-key-%02d-%s", index, strings.Repeat("x", index))
		key, err := ParseKey(raw)
		if err != nil {
			t.Fatalf("ParseKey(%q): %v", raw, err)
		}
		keys[index] = key
	}
	var wait sync.WaitGroup
	errs := make(chan error, len(keys))
	for _, key := range keys {
		wait.Add(1)
		go func(key Key) {
			defer wait.Done()
			if err := store.Set(key); err != nil {
				errs <- err
			}
		}(key)
	}
	wait.Wait()
	close(errs)
	for err := range errs {
		t.Fatalf("concurrent Set: %v", err)
	}

	loaded, source, err := store.Load()
	if err != nil {
		t.Fatalf("Load: %v", err)
	}
	if source != SourceFile || !loaded.Valid() {
		t.Fatalf("Load = (%q, %q), want a whole stored key", loaded.Reveal(), source)
	}
	data, err := os.ReadFile(filepath.Join(dir, KeyFileName))
	if err != nil {
		t.Fatalf("read key file: %v", err)
	}
	if string(data) != loaded.Reveal() {
		t.Fatal("the file and the loaded key disagree after concurrent rotations")
	}
	leftovers, err := filepath.Glob(filepath.Join(dir, "."+KeyFileName+".tmp-*"))
	if err != nil {
		t.Fatalf("glob temp files: %v", err)
	}
	if len(leftovers) != 0 {
		t.Fatalf("rotation left temp files: %v", leftovers)
	}
}

// TestKeyStoreReadDuringWrite keeps rotating the file while a reader reloads
// it. Serialised Set and Load calls must always observe one complete key, never
// the empty or half-written state of an in-progress write.
func TestKeyStoreReadDuringWrite(t *testing.T) {
	store := NewKeyStore(t.TempDir(), "", discardLogger())
	first, err := ParseKey("reader-writer-aaaa")
	if err != nil {
		t.Fatalf("ParseKey: %v", err)
	}
	second, err := ParseKey("reader-writer-bbbbbbbb")
	if err != nil {
		t.Fatalf("ParseKey: %v", err)
	}
	if err := store.Set(first); err != nil {
		t.Fatalf("Set: %v", err)
	}

	stop := make(chan struct{})
	var wait sync.WaitGroup
	wait.Add(1)
	go func() {
		defer wait.Done()
		for index := 0; ; index++ {
			select {
			case <-stop:
				return
			default:
			}
			key := first
			if index%2 == 1 {
				key = second
			}
			if err := store.Set(key); err != nil {
				t.Errorf("Set during read: %v", err)
				return
			}
		}
	}()
	for range 300 {
		key, source, err := store.Load()
		if err != nil {
			t.Fatalf("Load during write: %v", err)
		}
		if source != SourceFile || !key.Valid() {
			t.Fatalf("Load during write = (%q, %q), want a whole key", key.Reveal(), source)
		}
		if key.Reveal() != first.Reveal() && key.Reveal() != second.Reveal() {
			t.Fatalf("Load returned an unexpected key %q", key.Reveal())
		}
	}
	close(stop)
	wait.Wait()
}
