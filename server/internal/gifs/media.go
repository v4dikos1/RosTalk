package gifs

import (
	"bytes"
	"crypto/rand"
	"encoding/hex"
	"sync"
	"time"
)

// mediaKind distinguishes a preview from the full GIF. WebP is accepted for
// previews only.
type mediaKind int

const (
	mediaPreview mediaKind = iota + 1
	mediaGIF
)

func (k mediaKind) String() string {
	if k == mediaPreview {
		return "preview"
	}
	return "gif"
}

func (k mediaKind) maxBytes() int64 {
	if k == mediaPreview {
		return MaxPreviewBytes
	}
	return MaxGIFBytes
}

type mediaTarget struct {
	url  string
	kind mediaKind
}

type mediaEntry struct {
	target   mediaTarget
	inserted time.Time
}

// mediaTable maps opaque ids to provider URLs. A client can only ever request
// an id this table minted; there is no way to pass an arbitrary URL through.
type mediaTable struct {
	mu       sync.Mutex
	entries  map[string]mediaEntry
	byTarget map[string]string
	order    []string
	capacity int
	ttl      time.Duration
	now      func() time.Time
}

func newMediaTable(capacity int, ttl time.Duration, now func() time.Time) *mediaTable {
	if capacity <= 0 {
		capacity = DefaultMediaTableEntries
	}
	if now == nil {
		now = time.Now
	}
	return &mediaTable{
		entries:  make(map[string]mediaEntry, capacity),
		byTarget: make(map[string]string, capacity),
		capacity: capacity,
		ttl:      ttl,
		now:      now,
	}
}

// insert mints a 16-byte random id. The same target reuses its live id so a
// cached page does not churn the table.
func (t *mediaTable) insert(target mediaTarget) (string, error) {
	key := target.kind.String() + "\x00" + target.url
	t.mu.Lock()
	defer t.mu.Unlock()
	if id, ok := t.byTarget[key]; ok {
		if entry, live := t.entries[id]; live && !t.expired(entry) {
			t.touch(id)
			return id, nil
		}
		t.remove(id)
		delete(t.byTarget, key)
	}
	for len(t.entries) >= t.capacity {
		if !t.evictOldest() {
			break
		}
	}
	var raw [16]byte
	if _, err := rand.Read(raw[:]); err != nil {
		return "", Unavailable
	}
	id := hex.EncodeToString(raw[:])
	t.entries[id] = mediaEntry{target: target, inserted: t.now()}
	t.byTarget[key] = id
	t.order = append(t.order, id)
	return id, nil
}

func (t *mediaTable) resolve(id string) (mediaTarget, bool) {
	t.mu.Lock()
	defer t.mu.Unlock()
	entry, ok := t.entries[id]
	if !ok {
		return mediaTarget{}, false
	}
	if t.expired(entry) {
		t.remove(id)
		return mediaTarget{}, false
	}
	t.touch(id)
	return entry.target, true
}

func (t *mediaTable) clear() {
	t.mu.Lock()
	defer t.mu.Unlock()
	t.entries = make(map[string]mediaEntry, t.capacity)
	t.byTarget = make(map[string]string, t.capacity)
	t.order = t.order[:0]
}

func (t *mediaTable) expired(entry mediaEntry) bool {
	return t.ttl > 0 && t.now().Sub(entry.inserted) > t.ttl
}

func (t *mediaTable) touch(id string) {
	for index, existing := range t.order {
		if existing == id {
			t.order = append(t.order[:index], t.order[index+1:]...)
			break
		}
	}
	t.order = append(t.order, id)
}

func (t *mediaTable) evictOldest() bool {
	if len(t.order) == 0 {
		return false
	}
	t.remove(t.order[0])
	return true
}

func (t *mediaTable) remove(id string) {
	entry, ok := t.entries[id]
	if !ok {
		return
	}
	delete(t.entries, id)
	delete(t.byTarget, entry.target.kind.String()+"\x00"+entry.target.url)
	for index, existing := range t.order {
		if existing == id {
			t.order = append(t.order[:index], t.order[index+1:]...)
			break
		}
	}
}

// mediaSignature returns the content type derived from the bytes. The
// provider's Content-Type header is never trusted.
func mediaSignature(data []byte, kind mediaKind) (string, bool) {
	if bytes.HasPrefix(data, []byte("GIF87a")) || bytes.HasPrefix(data, []byte("GIF89a")) {
		return "image/gif", true
	}
	if kind == mediaPreview && len(data) >= 12 &&
		string(data[0:4]) == "RIFF" && string(data[8:12]) == "WEBP" {
		return "image/webp", true
	}
	return "", false
}

// ValidMediaID reports the shape of an id minted by mediaTable.
func ValidMediaID(id string) bool {
	if len(id) != 32 {
		return false
	}
	for index := 0; index < len(id); index++ {
		character := id[index]
		if (character < '0' || character > '9') && (character < 'a' || character > 'f') {
			return false
		}
	}
	return true
}
