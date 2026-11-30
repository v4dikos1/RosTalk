package gifs

import (
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func fixture(t *testing.T, name string) []byte {
	t.Helper()
	data, err := os.ReadFile(filepath.Join("testdata", name))
	if err != nil {
		t.Fatalf("read fixture %s: %v", name, err)
	}
	return data
}

func TestParsePageNormal(t *testing.T) {
	page, err := parsePage(fixture(t, "search_normal.json"))
	if err != nil {
		t.Fatalf("parsePage: %v", err)
	}
	if page.next != "opaque-cursor-1" {
		t.Fatalf("next = %q", page.next)
	}
	if len(page.items) != 2 {
		t.Fatalf("items = %d, want 2", len(page.items))
	}
	first := page.items[0]
	if first.title != "A person waves hello" {
		t.Fatalf("title = %q", first.title)
	}
	for _, name := range []string{"gif", "mediumgif", "tinygif", "nanogif", "webp"} {
		if _, ok := first.formats[name]; !ok {
			t.Fatalf("format %q missing", name)
		}
	}
	if format := first.formats["gif"]; format.width != 498 || format.height != 280 {
		t.Fatalf("gif dims = %dx%d", format.width, format.height)
	}
}

func TestParsePageFeatured(t *testing.T) {
	page, err := parsePage(fixture(t, "featured_normal.json"))
	if err != nil {
		t.Fatalf("parsePage: %v", err)
	}
	if len(page.items) != 1 || page.next != "opaque-cursor-featured" {
		t.Fatalf("page = %+v", page)
	}
}

func TestParsePageEmpty(t *testing.T) {
	page, err := parsePage(fixture(t, "search_empty.json"))
	if err != nil {
		t.Fatalf("parsePage: %v", err)
	}
	if len(page.items) != 0 || page.next != "" {
		t.Fatalf("page = %+v", page)
	}
}

func TestParsePageBroken(t *testing.T) {
	if _, err := parsePage(fixture(t, "search_broken.json")); !errors.Is(err, Unavailable) {
		t.Fatalf("parsePage = %v, want Unavailable", err)
	}
	for _, raw := range []string{``, `null`, `[]`, `{"results":{}}`, `{"results":[}`} {
		if _, err := parsePage([]byte(raw)); !errors.Is(err, Unavailable) {
			t.Fatalf("parsePage(%q) = %v, want Unavailable", raw, err)
		}
	}
}

func TestParsePageSkipsUnusableItems(t *testing.T) {
	page, err := parsePage(fixture(t, "search_unexpected.json"))
	if err != nil {
		t.Fatalf("parsePage: %v", err)
	}
	if len(page.items) != 2 {
		t.Fatalf("items = %d, want the two usable ones", len(page.items))
	}
	if page.items[0].title != "A cat" || page.items[1].title != "" {
		t.Fatalf("titles = %q, %q", page.items[0].title, page.items[1].title)
	}
	if _, ok := page.items[1].formats["mediumgif"]; !ok {
		t.Fatal("mediumgif item was not kept")
	}
	if _, ok := page.items[1].formats["tinygif"]; ok {
		t.Fatal("item with a numeric tinygif URL kept that format")
	}
	if page.next != "" {
		t.Fatalf("next = %q, want empty", page.next)
	}
}

func TestParsePageSanitizesTitleAndCursor(t *testing.T) {
	long := strings.Repeat("a", MaxTitleLength+50)
	raw := `{"results":[{"id":"one","content_description":"cat\u0000\u0007 ` + long + `","media_formats":{"gif":{"url":"https://static.klipy.com/one.gif","dims":[10,20]}}}],"next":"` + strings.Repeat("n", MaxCursorLength+1) + `"}`
	page, err := parsePage([]byte(raw))
	if err != nil {
		t.Fatalf("parsePage: %v", err)
	}
	if page.next != "" {
		t.Fatal("oversized cursor was kept")
	}
	if len(page.items) != 1 {
		t.Fatalf("items = %d", len(page.items))
	}
	title := page.items[0].title
	if strings.ContainsAny(title, "\x00\x07") {
		t.Fatal("control characters survived")
	}
	if len([]rune(title)) > MaxTitleLength {
		t.Fatalf("title length = %d", len([]rune(title)))
	}
	if !strings.HasPrefix(title, "cat") {
		t.Fatalf("title = %q", title)
	}
}

func TestParsePageMissingResults(t *testing.T) {
	for _, raw := range []string{`{}`, `{"next":"x"}`, `{"results":null}`} {
		page, err := parsePage([]byte(raw))
		if raw == `{"results":null}` {
			if err != nil || len(page.items) != 0 {
				t.Fatalf("parsePage(%q) = (%+v, %v), want an empty page", raw, page, err)
			}
			continue
		}
		if !errors.Is(err, Unavailable) {
			t.Fatalf("parsePage(%q) = %v, want Unavailable", raw, err)
		}
	}
}
