package musiccookies

import (
	"errors"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
)

const sample = "# Netscape HTTP Cookie File\n" +
	".example.test\tTRUE\t/\tTRUE\t1893456000\tSID\tsecret\n"

func TestValidate(t *testing.T) {
	if err := Validate([]byte(sample)); err != nil {
		t.Fatalf("Validate(sample) = %v", err)
	}
	for name, data := range map[string][]byte{
		"empty":     {},
		"no header": []byte(".example.test\tTRUE\t/\tTRUE\t1893456000\tSID\tsecret\n"),
		"nul":       []byte("# Netscape HTTP Cookie File\n.example.test\tTRUE\t/\tTRUE\t1\tA\tb\x00\n"),
		"too large": []byte("# Netscape HTTP Cookie File\n.example.test\n" + strings.Repeat("x", MaxBytes)),
	} {
		if err := Validate(data); err == nil {
			t.Fatalf("%s: Validate accepted the input", name)
		}
	}
}

func TestStoreSetGetClear(t *testing.T) {
	path := filepath.Join(t.TempDir(), "music-cookies.txt")
	store, err := Open(path)
	if err != nil {
		t.Fatalf("Open: %v", err)
	}
	if store.Configured() || store.Source() != "none" {
		t.Fatalf("a new store is configured: %v %q", store.Configured(), store.Source())
	}
	if err := store.Set([]byte(sample)); err != nil {
		t.Fatalf("Set: %v", err)
	}
	if !store.Configured() || store.Source() != "file" {
		t.Fatalf("store after Set: %v %q", store.Configured(), store.Source())
	}
	if got := string(store.Get()); got != sample {
		t.Fatalf("Get = %q, want the sample", got)
	}
	info, err := os.Stat(path)
	if err != nil {
		t.Fatalf("Stat: %v", err)
	}
	if runtime.GOOS != "windows" && info.Mode().Perm()&0o077 != 0 {
		t.Fatalf("cookie file mode = %v, want no group/other bits", info.Mode().Perm())
	}

	reopened, err := Open(path)
	if err != nil {
		t.Fatalf("Open after Set: %v", err)
	}
	if string(reopened.Get()) != sample {
		t.Fatal("the file was not persisted")
	}

	if err := store.Clear(); err != nil {
		t.Fatalf("Clear: %v", err)
	}
	if store.Configured() {
		t.Fatal("the store is configured after Clear")
	}
	if _, err := os.Stat(path); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("the file still exists: %v", err)
	}
	if err := store.Clear(); err != nil {
		t.Fatalf("Clear on a missing file: %v", err)
	}
}

func TestSetRejectsInvalidAndKeepsTheOldFile(t *testing.T) {
	path := filepath.Join(t.TempDir(), "music-cookies.txt")
	store, err := Open(path)
	if err != nil {
		t.Fatalf("Open: %v", err)
	}
	if err := store.Set([]byte(sample)); err != nil {
		t.Fatalf("Set: %v", err)
	}
	if err := store.Set([]byte("not a cookie file")); err == nil {
		t.Fatal("Set accepted an invalid file")
	}
	if string(store.Get()) != sample {
		t.Fatal("a rejected upload replaced the stored cookies")
	}
}
