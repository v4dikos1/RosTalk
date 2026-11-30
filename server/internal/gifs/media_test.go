package gifs

import (
	"testing"
	"time"
)

func TestMediaTableMintsAndResolvesIDs(t *testing.T) {
	table := newMediaTable(4, time.Hour, time.Now)
	target := mediaTarget{url: "https://static.klipy.com/one.gif", kind: mediaGIF}
	id, err := table.insert(target)
	if err != nil {
		t.Fatalf("insert: %v", err)
	}
	if !ValidMediaID(id) {
		t.Fatalf("id %q is not 32 lowercase hex characters", id)
	}
	again, err := table.insert(target)
	if err != nil {
		t.Fatalf("insert again: %v", err)
	}
	if again != id {
		t.Fatalf("same target minted %q and %q", id, again)
	}
	resolved, ok := table.resolve(id)
	if !ok || resolved != target {
		t.Fatalf("resolve = (%+v, %v)", resolved, ok)
	}
	if _, ok := table.resolve("00000000000000000000000000000000"); ok {
		t.Fatal("unknown id resolved")
	}
}

func TestMediaTableEvictsOldest(t *testing.T) {
	table := newMediaTable(2, time.Hour, time.Now)
	first, _ := table.insert(mediaTarget{url: "https://static.klipy.com/1.gif", kind: mediaGIF})
	second, _ := table.insert(mediaTarget{url: "https://static.klipy.com/2.gif", kind: mediaGIF})
	if _, ok := table.resolve(first); !ok {
		t.Fatal("first id did not resolve")
	}
	third, _ := table.insert(mediaTarget{url: "https://static.klipy.com/3.gif", kind: mediaGIF})
	if _, ok := table.resolve(second); ok {
		t.Fatal("least recently used id survived eviction")
	}
	if _, ok := table.resolve(first); !ok {
		t.Fatal("recently used id was evicted")
	}
	if _, ok := table.resolve(third); !ok {
		t.Fatal("new id does not resolve")
	}
}

func TestMediaTableExpiresIDs(t *testing.T) {
	now := time.Unix(1_700_000_000, 0)
	clock := func() time.Time { return now }
	table := newMediaTable(4, time.Minute, clock)
	id, _ := table.insert(mediaTarget{url: "https://static.klipy.com/one.gif", kind: mediaGIF})
	now = now.Add(30 * time.Second)
	if _, ok := table.resolve(id); !ok {
		t.Fatal("id expired before its TTL")
	}
	now = now.Add(31 * time.Second)
	if _, ok := table.resolve(id); ok {
		t.Fatal("id survived its TTL")
	}
}

func TestMediaTableClear(t *testing.T) {
	table := newMediaTable(4, time.Hour, time.Now)
	id, _ := table.insert(mediaTarget{url: "https://static.klipy.com/one.gif", kind: mediaGIF})
	table.clear()
	if _, ok := table.resolve(id); ok {
		t.Fatal("clear kept an id")
	}
}

func TestMediaSignature(t *testing.T) {
	webp := append([]byte("RIFF\x00\x00\x00\x00WEBP"), make([]byte, 8)...)
	tests := []struct {
		name    string
		data    []byte
		kind    mediaKind
		content string
		ok      bool
	}{
		{name: "gif87", data: []byte("GIF87a...."), kind: mediaGIF, content: "image/gif", ok: true},
		{name: "gif89", data: []byte("GIF89a...."), kind: mediaGIF, content: "image/gif", ok: true},
		{name: "gif89 preview", data: []byte("GIF89a...."), kind: mediaPreview, content: "image/gif", ok: true},
		{name: "webp preview", data: webp, kind: mediaPreview, content: "image/webp", ok: true},
		{name: "webp full gif", data: webp, kind: mediaGIF},
		{name: "html", data: []byte("<html>not a gif</html>"), kind: mediaPreview},
		{name: "short", data: []byte("GIF"), kind: mediaPreview},
		{name: "riff not webp", data: []byte("RIFF\x00\x00\x00\x00WAVE"), kind: mediaPreview},
	}
	for _, test := range tests {
		t.Run(test.name, func(t *testing.T) {
			contentType, ok := mediaSignature(test.data, test.kind)
			if ok != test.ok || contentType != test.content {
				t.Fatalf("mediaSignature = (%q, %v), want (%q, %v)", contentType, ok, test.content, test.ok)
			}
		})
	}
}

func TestValidMediaID(t *testing.T) {
	tests := map[string]bool{
		"0123456789abcdef0123456789abcdef": true,
		"0123456789ABCDEF0123456789abcdef": false,
		"0123456789abcdef0123456789abcde":  false,
		"0123456789abcdef0123456789abcdeg": false,
		"../../../etc/passwd":              false,
		"":                                 false,
	}
	for id, valid := range tests {
		if got := ValidMediaID(id); got != valid {
			t.Fatalf("ValidMediaID(%q) = %v, want %v", id, got, valid)
		}
	}
}
