package gifs

import (
	"context"
	"errors"
	"fmt"
	"maps"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

func providerPageJSON(base, next string) string {
	return fmt.Sprintf(
		`{"results":[{"id":"one","content_description":"One","media_formats":{"gif":{"url":%q,"dims":[100,80]},"tinygif":{"url":%q,"dims":[50,40]}}}],"next":%q,"locale":"en_US"}`,
		base+"/media/one.gif", base+"/media/one-tiny.gif", next,
	)
}

func defaultProvider(t *testing.T, record *recorder, next string) *httptest.Server {
	t.Helper()
	var base string
	server := recordedServer(t, record, func(writer http.ResponseWriter, request *http.Request) {
		switch request.URL.Path {
		case "/v2/search", "/v2/featured":
			serveJSON(writer)
			writeBody(t, writer, []byte(providerPageJSON(base, next)))
		case "/media/one.gif":
			writeBody(t, writer, gifBytes)
		case "/media/one-tiny.gif":
			writeBody(t, writer, webpBytes)
		default:
			http.NotFound(writer, request)
		}
	})
	base = server.URL
	return server
}

func TestServiceSearchAndMedia(t *testing.T) {
	record := &recorder{}
	server := defaultProvider(t, record, "next-1")
	defer server.Close()
	service := newTestService(t, server, nil)

	page, err := service.Search(t.Context(), " cat ", "", LocaleEn, "customer-1")
	if err != nil {
		t.Fatalf("Search: %v", err)
	}
	if len(page.Items) != 1 {
		t.Fatalf("items = %d", len(page.Items))
	}
	if page.Next == nil || *page.Next != "next-1" {
		t.Fatalf("next = %v", page.Next)
	}
	item := page.Items[0]
	if !ValidMediaID(item.ID) || !ValidMediaID(item.PreviewID) {
		t.Fatalf("ids = %q, %q", item.ID, item.PreviewID)
	}
	if item.Width != 50 || item.Height != 40 || item.Title != "One" {
		t.Fatalf("item = %+v", item)
	}

	media, err := service.Media(t.Context(), item.ID)
	if err != nil {
		t.Fatalf("Media: %v", err)
	}
	if media.ContentType != "image/gif" || len(media.Bytes) == 0 {
		t.Fatalf("media = (%q, %d bytes)", media.ContentType, len(media.Bytes))
	}
	preview, err := service.Media(t.Context(), item.PreviewID)
	if err != nil {
		t.Fatalf("preview Media: %v", err)
	}
	if preview.ContentType != "image/webp" {
		t.Fatalf("preview content type = %q", preview.ContentType)
	}
}

func TestServiceNotConfigured(t *testing.T) {
	record := &recorder{}
	server := defaultProvider(t, record, "")
	defer server.Close()
	service := newTestService(t, server, func(cfg *Config) {
		cfg.EnvKey = ""
	})
	if service.Configured() {
		t.Fatal("Configured = true without a key")
	}
	if service.Health() != HealthUnknown {
		t.Fatalf("health = %q", service.Health())
	}
	if _, err := service.Search(t.Context(), "cat", "", LocaleEn, ""); !errors.Is(err, NotConfigured) {
		t.Fatalf("Search = %v, want NotConfigured", err)
	}
	if _, err := service.Media(t.Context(), strings.Repeat("a", 32)); !errors.Is(err, NotConfigured) {
		t.Fatalf("Media = %v, want NotConfigured", err)
	}
	if record.count("/v2/search") != 0 {
		t.Fatal("a provider request was made without a key")
	}
}

func TestServicePageCache(t *testing.T) {
	record := &recorder{}
	server := defaultProvider(t, record, "")
	defer server.Close()
	service := newTestService(t, server, nil)
	for range 2 {
		if _, err := service.Search(t.Context(), "cat", "", LocaleEn, "customer"); err != nil {
			t.Fatalf("Search: %v", err)
		}
	}
	if got := record.count("/v2/search"); got != 1 {
		t.Fatalf("provider requests = %d, want 1", got)
	}
	if _, err := service.Search(t.Context(), "cat", "", LocaleRu, "customer"); err != nil {
		t.Fatalf("Search ru: %v", err)
	}
	if got := record.count("/v2/search"); got != 2 {
		t.Fatalf("locale did not split the cache: %d requests", got)
	}
	if _, err := service.Search(t.Context(), "dog", "", LocaleEn, "customer"); err != nil {
		t.Fatalf("Search dog: %v", err)
	}
	if got := record.count("/v2/search"); got != 3 {
		t.Fatalf("query did not split the cache: %d requests", got)
	}
	// The cache is shared across users: the customer id only personalises the
	// provider request, it is not part of the page identity (ADR 0044).
	if _, err := service.Search(t.Context(), "dog", "", LocaleEn, "other-customer"); err != nil {
		t.Fatalf("Search for another customer: %v", err)
	}
	if got := record.count("/v2/search"); got != 3 {
		t.Fatalf("customer id split the shared cache: %d requests", got)
	}
}

func TestPageCacheKeyIdentity(t *testing.T) {
	key := testKey(t)
	base := pageCacheKey(kindSearch, key, "cat", "cursor", LocaleEn)
	if same := pageCacheKey(kindSearch, key, "cat", "cursor", LocaleEn); same != base {
		t.Fatal("cache key is not stable")
	}
	otherKey, err := ParseKey("another-secret-key")
	if err != nil {
		t.Fatalf("ParseKey: %v", err)
	}
	differences := []string{
		pageCacheKey(kindFeatured, key, "cat", "cursor", LocaleEn),
		pageCacheKey(kindSearch, otherKey, "cat", "cursor", LocaleEn),
		pageCacheKey(kindSearch, key, "dog", "cursor", LocaleEn),
		pageCacheKey(kindSearch, key, "cat", "other", LocaleEn),
		pageCacheKey(kindSearch, key, "cat", "cursor", LocaleRu),
	}
	for _, candidate := range differences {
		if candidate == base {
			t.Fatal("cache key did not change with its inputs")
		}
	}
	if strings.Contains(base, key.Reveal()) {
		t.Fatal("cache key contains the raw provider key")
	}
}

func TestServiceZeroTTLDisablesCaches(t *testing.T) {
	record := &recorder{}
	server := defaultProvider(t, record, "")
	defer server.Close()
	service := newTestService(t, server, func(cfg *Config) {
		cfg.PageTTL = 0
		cfg.MediaTTL = 0
	})
	var id string
	for range 2 {
		page, err := service.Search(t.Context(), "cat", "", LocaleEn, "")
		if err != nil {
			t.Fatalf("Search: %v", err)
		}
		id = page.Items[0].ID
	}
	if got := record.count("/v2/search"); got != 2 {
		t.Fatalf("page requests = %d, want 2", got)
	}
	for range 2 {
		if _, err := service.Media(t.Context(), id); err != nil {
			t.Fatalf("Media: %v", err)
		}
	}
	if got := record.count("/media/one.gif"); got != 2 {
		t.Fatalf("media requests = %d, want 2", got)
	}
}

func TestServiceSingleflight(t *testing.T) {
	record := &recorder{}
	var base string
	server := recordedServer(t, record, func(writer http.ResponseWriter, request *http.Request) {
		switch request.URL.Path {
		case "/v2/search":
			time.Sleep(30 * time.Millisecond)
			serveJSON(writer)
			writeBody(t, writer, []byte(providerPageJSON(base, "")))
		case "/media/one.gif":
			time.Sleep(30 * time.Millisecond)
			writeBody(t, writer, gifBytes)
		default:
			http.NotFound(writer, request)
		}
	})
	base = server.URL
	defer server.Close()
	service := newTestService(t, server, func(cfg *Config) {
		cfg.PageTTL = 0
	})
	page, err := service.Search(t.Context(), "cat", "", LocaleEn, "")
	if err != nil {
		t.Fatalf("Search: %v", err)
	}
	id := page.Items[0].ID

	var gateCalls atomic.Int32
	service.SetProviderGate(func() bool {
		gateCalls.Add(1)
		return true
	})

	const callers = 10
	var wait sync.WaitGroup
	wait.Add(callers)
	for range callers {
		go func() {
			defer wait.Done()
			if _, err := service.Search(context.Background(), "dog", "", LocaleEn, ""); err != nil {
				t.Errorf("Search: %v", err)
			}
		}()
	}
	wait.Wait()
	if got := record.count("/v2/search"); got != 2 {
		t.Fatalf("page requests = %d, want 2 (seed + one collapsed)", got)
	}
	// The gate is consulted once for the collapsed miss, not once per caller.
	if got := gateCalls.Load(); got != 1 {
		t.Fatalf("provider gate calls = %d, want 1", got)
	}
	wait.Add(callers)
	for range callers {
		go func() {
			defer wait.Done()
			if _, err := service.Media(context.Background(), id); err != nil {
				t.Errorf("Media: %v", err)
			}
		}()
	}
	wait.Wait()
	if got := record.count("/media/one.gif"); got != 1 {
		t.Fatalf("media requests = %d, want 1", got)
	}
}

func TestServiceProviderGateChargesMissesOnly(t *testing.T) {
	record := &recorder{}
	server := defaultProvider(t, record, "")
	defer server.Close()
	service := newTestService(t, server, nil)
	var calls int
	service.SetProviderGate(func() bool {
		calls++
		return true
	})
	for range 2 {
		if _, err := service.Search(t.Context(), "cat", "", LocaleEn, ""); err != nil {
			t.Fatalf("Search: %v", err)
		}
	}
	if calls != 1 {
		t.Fatalf("provider gate calls = %d, want 1 (one miss, one cache hit)", calls)
	}
	if got := record.count("/v2/search"); got != 1 {
		t.Fatalf("provider requests = %d, want 1", got)
	}
	if _, err := service.Search(t.Context(), "dog", "", LocaleEn, ""); err != nil {
		t.Fatalf("Search dog: %v", err)
	}
	if calls != 2 {
		t.Fatalf("provider gate calls = %d, want 2 after a new miss", calls)
	}
}

func TestServiceProviderGateDeniesWithoutRequest(t *testing.T) {
	record := &recorder{}
	server := defaultProvider(t, record, "")
	defer server.Close()
	service := newTestService(t, server, nil)
	service.SetProviderGate(func() bool { return false })
	if _, err := service.Search(t.Context(), "cat", "", LocaleEn, ""); !errors.Is(err, RateLimited) {
		t.Fatalf("Search = %v, want RateLimited", err)
	}
	if got := record.count("/v2/search"); got != 0 {
		t.Fatalf("a denied gate still reached the provider: %d requests", got)
	}
}

func TestServiceConcurrentKeyRotation(t *testing.T) {
	record := &recorder{}
	server := defaultProvider(t, record, "")
	defer server.Close()
	service := newTestService(t, server, func(cfg *Config) { cfg.EnvKey = "" })
	keys := make([]Key, 8)
	for index := range keys {
		raw := fmt.Sprintf("service-rotation-key-%02d-%s", index, strings.Repeat("y", index))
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
			if err := service.SetKey(context.Background(), key); err != nil {
				errs <- err
			}
		}(key)
	}
	wait.Wait()
	close(errs)
	for err := range errs {
		t.Fatalf("concurrent SetKey: %v", err)
	}
	current, ok := service.currentKey()
	if !ok {
		t.Fatal("the service has no key after concurrent rotations")
	}
	data, err := os.ReadFile(service.store.Path())
	if err != nil {
		t.Fatalf("read the key file: %v", err)
	}
	if string(data) != current.Reveal() {
		t.Fatal("the in-memory key and the file diverged after concurrent rotations")
	}
	if source := service.Source(); source != SourceFile {
		t.Fatalf("source = %q, want file", source)
	}
}

func TestPreviewFallsBackToTheGIFLimit(t *testing.T) {
	record := &recorder{}
	var base string
	big := make([]byte, MaxPreviewBytes+2048)
	copy(big, "GIF89a")
	server := recordedServer(t, record, func(writer http.ResponseWriter, request *http.Request) {
		switch request.URL.Path {
		case "/v2/search":
			serveJSON(writer)
			writeBody(t, writer, []byte(fmt.Sprintf(
				`{"results":[{"id":"one","media_formats":{"gif":{"url":%q,"dims":[100,80]}}}]}`,
				base+"/media/big.gif",
			)))
		case "/media/big.gif":
			writeBody(t, writer, big)
		default:
			http.NotFound(writer, request)
		}
	})
	base = server.URL
	defer server.Close()
	service := newTestService(t, server, nil)

	page, err := service.Search(t.Context(), "cat", "", LocaleEn, "")
	if err != nil {
		t.Fatalf("Search: %v", err)
	}
	if len(page.Items) != 1 {
		t.Fatalf("items = %d", len(page.Items))
	}
	item := page.Items[0]
	// Without a small preview format the full GIF doubles as the preview, so
	// both ids address the same mediaGIF target and share the 8 MiB limit.
	if item.PreviewID != item.ID {
		t.Fatalf("fallback preview minted a separate id: %q vs %q", item.PreviewID, item.ID)
	}
	media, err := service.Media(t.Context(), item.PreviewID)
	if err != nil {
		t.Fatalf("preview fallback used the 1 MiB preview limit: %v", err)
	}
	if media.ContentType != "image/gif" || len(media.Bytes) != len(big) {
		t.Fatalf("media = (%q, %d bytes), want the full GIF", media.ContentType, len(media.Bytes))
	}
	if _, err := service.Media(t.Context(), item.ID); err != nil {
		t.Fatalf("full media: %v", err)
	}
	if got := record.count("/media/big.gif"); got != 1 {
		t.Fatalf("the fallback fetched the same URL %d times, want 1 (shared cache)", got)
	}
}

func TestServiceMediaHonorsProviderCooldown(t *testing.T) {
	record := &recorder{}
	var base string
	var paused atomic.Bool
	server := recordedServer(t, record, func(writer http.ResponseWriter, request *http.Request) {
		switch request.URL.Path {
		case "/v2/search", "/v2/featured":
			if paused.Load() {
				writer.Header().Set("Retry-After", "1")
				writer.WriteHeader(http.StatusTooManyRequests)
				return
			}
			serveJSON(writer)
			writeBody(t, writer, []byte(providerPageJSON(base, "")))
		case "/media/one.gif":
			writeBody(t, writer, gifBytes)
		case "/media/one-tiny.gif":
			writeBody(t, writer, webpBytes)
		default:
			http.NotFound(writer, request)
		}
	})
	base = server.URL
	defer server.Close()
	now := time.Unix(1_700_000_000, 0)
	service := newTestService(t, server, func(cfg *Config) {
		cfg.Now = func() time.Time { return now }
	})

	page, err := service.Search(t.Context(), "cat", "", LocaleEn, "")
	if err != nil {
		t.Fatalf("Search: %v", err)
	}
	item := page.Items[0]

	// A provider 429 starts the shared cooldown.
	paused.Store(true)
	if _, err := service.Search(t.Context(), "dog", "", LocaleEn, ""); !errors.Is(err, RateLimited) {
		t.Fatalf("search during the trigger = %v, want RateLimited", err)
	}
	mediaBefore := record.count("/media/one.gif")
	previewBefore := record.count("/media/one-tiny.gif")

	// Uncached media must not touch the provider during the cooldown.
	if _, err := service.Media(t.Context(), item.ID); !errors.Is(err, RateLimited) {
		t.Fatalf("media during cooldown = %v, want RateLimited", err)
	}
	if _, err := service.Media(t.Context(), item.PreviewID); !errors.Is(err, RateLimited) {
		t.Fatalf("preview during cooldown = %v, want RateLimited", err)
	}
	if got := record.count("/media/one.gif"); got != mediaBefore {
		t.Fatalf("media requests during cooldown = %d, want %d", got, mediaBefore)
	}
	if got := record.count("/media/one-tiny.gif"); got != previewBefore {
		t.Fatalf("preview requests during cooldown = %d, want %d", got, previewBefore)
	}

	// Once Retry-After has passed, the fetch proceeds and is cached.
	now = now.Add(2 * time.Second)
	media, err := service.Media(t.Context(), item.ID)
	if err != nil {
		t.Fatalf("media after cooldown: %v", err)
	}
	if media.ContentType != "image/gif" {
		t.Fatalf("media content type = %q", media.ContentType)
	}
	if got := record.count("/media/one.gif"); got != mediaBefore+1 {
		t.Fatalf("media requests after cooldown = %d, want %d", got, mediaBefore+1)
	}

	// A new 429 pauses uncached media again, but the cached bytes still serve.
	if _, err := service.Search(t.Context(), "bird", "", LocaleEn, ""); !errors.Is(err, RateLimited) {
		t.Fatalf("second cooldown trigger = %v, want RateLimited", err)
	}
	if _, err := service.Media(t.Context(), item.ID); err != nil {
		t.Fatalf("cached media during cooldown: %v", err)
	}
	if _, err := service.Media(t.Context(), item.PreviewID); !errors.Is(err, RateLimited) {
		t.Fatalf("uncached preview during cooldown = %v, want RateLimited", err)
	}
	if got := record.count("/media/one.gif"); got != mediaBefore+1 {
		t.Fatalf("cached media reached the provider: %d requests", got)
	}
	now = now.Add(2 * time.Second)
	if _, err := service.Media(t.Context(), item.PreviewID); err != nil {
		t.Fatalf("preview after cooldown: %v", err)
	}
}

func TestServiceSkipsUntrustedMediaURLs(t *testing.T) {
	record := &recorder{}
	var base string
	server := recordedServer(t, record, func(writer http.ResponseWriter, _ *http.Request) {
		serveJSON(writer)
		writeBody(t, writer, []byte(fmt.Sprintf(
			`{"results":[{"id":"good","media_formats":{"gif":{"url":%q}}},{"id":"evil","media_formats":{"gif":{"url":"https://evil.example/x.gif"}}}],"next":""}`,
			base+"/media/good.gif",
		)))
	})
	base = server.URL
	defer server.Close()
	service := newTestService(t, server, nil)
	page, err := service.Search(t.Context(), "cat", "", LocaleEn, "")
	if err != nil {
		t.Fatalf("Search: %v", err)
	}
	if len(page.Items) != 1 {
		t.Fatalf("items = %d, want only the trusted one", len(page.Items))
	}
}

func TestServicePrefersMediumGIF(t *testing.T) {
	const foreign = "https://evil.example"
	cases := []struct {
		name      string
		medium    string
		full      string
		want      string
		forbidden string
	}{
		{
			name:      "both formats use mediumgif",
			medium:    "{base}/media/medium.gif",
			full:      "{base}/media/full.gif",
			want:      "/media/medium.gif",
			forbidden: "/media/full.gif",
		},
		{
			name:      "only gif falls back to gif",
			full:      "{base}/media/full.gif",
			want:      "/media/full.gif",
			forbidden: "/media/medium.gif",
		},
		{
			name:      "only mediumgif is enough",
			medium:    "{base}/media/medium.gif",
			want:      "/media/medium.gif",
			forbidden: "/media/full.gif",
		},
		{name: "neither format is skipped"},
		{
			name:   "foreign mediumgif keeps the valid gif",
			medium: foreign + "/medium.gif",
			full:   "{base}/media/full.gif",
			want:   "/media/full.gif",
		},
		{
			name:      "foreign gif keeps the valid mediumgif",
			medium:    "{base}/media/medium.gif",
			full:      foreign + "/full.gif",
			want:      "/media/medium.gif",
			forbidden: "/media/full.gif",
		},
		{
			name:   "both formats on a foreign host are skipped",
			medium: foreign + "/medium.gif",
			full:   foreign + "/full.gif",
		},
	}
	for _, test := range cases {
		t.Run(test.name, func(t *testing.T) {
			record := &recorder{}
			var base, formats string
			server := recordedServer(t, record, func(writer http.ResponseWriter, request *http.Request) {
				if request.URL.Path == "/v2/search" || request.URL.Path == "/v2/featured" {
					serveJSON(writer)
					writeBody(t, writer, []byte(fmt.Sprintf(
						`{"results":[{"id":"one","content_description":"One","media_formats":{%s}}]}`,
						formats,
					)))
					return
				}
				writeBody(t, writer, gifBytes)
			})
			base = server.URL
			defer server.Close()
			formats = providerFormats(test.medium, test.full, base)
			service := newTestService(t, server, nil)

			page, err := service.Search(t.Context(), "cat", "", LocaleEn, "")
			if err != nil {
				t.Fatalf("Search: %v", err)
			}
			if test.want == "" {
				if len(page.Items) != 0 {
					t.Fatalf("items = %d, want the item skipped", len(page.Items))
				}
				if got := len(record.paths); got != 1 {
					t.Fatalf("requests = %d, want only the page request", got)
				}
				return
			}
			if len(page.Items) != 1 {
				t.Fatalf("items = %d, want 1", len(page.Items))
			}
			item := page.Items[0]
			// No small format in these fixtures, so the shared file doubles as
			// the preview and both ids address the same target.
			if item.PreviewID != item.ID {
				t.Fatalf("preview id %q does not fall back to the shared file %q", item.PreviewID, item.ID)
			}
			media, err := service.Media(t.Context(), item.ID)
			if err != nil {
				t.Fatalf("Media: %v", err)
			}
			if media.ContentType != "image/gif" {
				t.Fatalf("content type = %q", media.ContentType)
			}
			if got := record.count(test.want); got != 1 {
				t.Fatalf("requests to %s = %d, want 1", test.want, got)
			}
			if test.forbidden != "" {
				if got := record.count(test.forbidden); got != 0 {
					t.Fatalf("requests to %s = %d, want 0", test.forbidden, got)
				}
			}
		})
	}
}

// providerFormats renders media_formats for the preference test. An empty
// template omits the format; {base} is replaced with the test server URL.
func providerFormats(medium, full, base string) string {
	resolve := func(template string) string {
		return strings.ReplaceAll(template, "{base}", base)
	}
	parts := make([]string, 0, 2)
	if medium != "" {
		parts = append(parts, fmt.Sprintf(`"mediumgif":{"url":%q,"dims":[40,30]}`, resolve(medium)))
	}
	if full != "" {
		parts = append(parts, fmt.Sprintf(`"gif":{"url":%q,"dims":[100,80]}`, resolve(full)))
	}
	return strings.Join(parts, ",")
}

func TestMediaCacheKeyFollowsTarget(t *testing.T) {
	target := mediaTarget{url: "https://static.klipy.com/one.gif", kind: mediaGIF}
	key := mediaCacheKey(target)
	if same := mediaCacheKey(target); same != key {
		t.Fatal("cache key is not stable")
	}
	differences := []mediaTarget{
		{url: "https://static.klipy.com/two.gif", kind: mediaGIF},
		{url: "https://static.klipy.com/one.gif", kind: mediaPreview},
	}
	for _, candidate := range differences {
		if mediaCacheKey(candidate) == key {
			t.Fatalf("cache key did not change for %+v", candidate)
		}
	}
}

func TestServiceUnknownAndExpiredMedia(t *testing.T) {
	record := &recorder{}
	server := defaultProvider(t, record, "")
	defer server.Close()
	service := newTestService(t, server, nil)
	if _, err := service.Media(t.Context(), strings.Repeat("a", 32)); !errors.Is(err, ErrUnknownMedia) {
		t.Fatalf("Media unknown = %v, want ErrUnknownMedia", err)
	}
	page, err := service.Search(t.Context(), "cat", "", LocaleEn, "")
	if err != nil {
		t.Fatalf("Search: %v", err)
	}
	if _, err := service.Media(t.Context(), page.Items[0].ID); err != nil {
		t.Fatalf("Media: %v", err)
	}
	service.table.clear()
	if _, err := service.Media(t.Context(), page.Items[0].ID); !errors.Is(err, ErrUnknownMedia) {
		t.Fatalf("Media after clear = %v, want ErrUnknownMedia", err)
	}
}

func TestServiceQueryValidation(t *testing.T) {
	record := &recorder{}
	server := defaultProvider(t, record, "")
	defer server.Close()
	service := newTestService(t, server, nil)
	cases := []struct{ query, cursor string }{
		{query: ""},
		{query: "a"},
		{query: strings.Repeat("a", MaxQueryLength+1)},
		{query: "cat", cursor: strings.Repeat("c", MaxCursorLength+1)},
	}
	for _, test := range cases {
		if _, err := service.Search(t.Context(), test.query, test.cursor, LocaleEn, ""); !errors.Is(err, ErrInvalidRequest) {
			t.Fatalf("Search(%q, %q) = %v, want ErrInvalidRequest", test.query, test.cursor, err)
		}
	}
	if record.count("/v2/search") != 0 {
		t.Fatal("an invalid query reached the provider")
	}
	if _, err := service.Trending(t.Context(), strings.Repeat("c", MaxCursorLength+1), LocaleEn, ""); !errors.Is(err, ErrInvalidRequest) {
		t.Fatalf("Trending = %v, want ErrInvalidRequest", err)
	}
}

func TestServiceKeyLifecycle(t *testing.T) {
	record := &recorder{}
	rejected, err := ParseKey("bad-key-value-01")
	if err != nil {
		t.Fatalf("ParseKey: %v", err)
	}
	var base string
	server := recordedServer(t, record, func(writer http.ResponseWriter, request *http.Request) {
		if request.URL.Query().Get("key") == rejected.Reveal() {
			writer.WriteHeader(http.StatusUnauthorized)
			return
		}
		serveJSON(writer)
		writeBody(t, writer, []byte(providerPageJSON(base, "")))
	})
	base = server.URL
	defer server.Close()
	cfg := testConfig(t, server, func(cfg *Config) {
		cfg.EnvKey = ""
	})
	service, err := New(cfg)
	if err != nil {
		t.Fatalf("New: %v", err)
	}
	if service.Configured() || service.Source() != SourceNone {
		t.Fatal("service is configured without a key")
	}
	if _, err := service.Search(t.Context(), "cat", "", LocaleEn, ""); !errors.Is(err, NotConfigured) {
		t.Fatalf("Search = %v, want NotConfigured", err)
	}

	if err := service.SetKey(t.Context(), rejected); !errors.Is(err, KeyRejected) {
		t.Fatalf("SetKey rejected = %v, want KeyRejected", err)
	}
	if service.Configured() {
		t.Fatal("a rejected key was stored")
	}
	if _, err := os.Stat(filepath.Join(cfg.DataDir, KeyFileName)); !os.IsNotExist(err) {
		t.Fatal("a rejected key left a file")
	}
	if service.Health() != HealthKeyRejected {
		t.Fatalf("health = %q", service.Health())
	}

	accepted := testKey(t)
	if err := service.SetKey(t.Context(), accepted); err != nil {
		t.Fatalf("SetKey: %v", err)
	}
	if !service.Configured() || service.Source() != SourceFile {
		t.Fatalf("configured = %v, source = %q", service.Configured(), service.Source())
	}
	if _, err := os.Stat(filepath.Join(cfg.DataDir, KeyFileName)); err != nil {
		t.Fatalf("key file missing: %v", err)
	}
	page, err := service.Search(t.Context(), "cat", "", LocaleEn, "")
	if err != nil {
		t.Fatalf("Search: %v", err)
	}
	id := page.Items[0].ID

	if err := service.ClearKey(); err != nil {
		t.Fatalf("ClearKey: %v", err)
	}
	if service.Configured() || service.Source() != SourceNone {
		t.Fatal("ClearKey kept the key")
	}
	if _, err := os.Stat(filepath.Join(cfg.DataDir, KeyFileName)); !os.IsNotExist(err) {
		t.Fatal("ClearKey left the file")
	}
	if err := service.SetKey(t.Context(), accepted); err != nil {
		t.Fatalf("SetKey after clear: %v", err)
	}
	if _, err := service.Media(t.Context(), id); !errors.Is(err, ErrUnknownMedia) {
		t.Fatalf("old media id = %v, want ErrUnknownMedia", err)
	}
}

func TestServiceKeyManagedByEnvironment(t *testing.T) {
	record := &recorder{}
	server := defaultProvider(t, record, "")
	defer server.Close()
	service := newTestService(t, server, nil)
	if !service.Configured() {
		t.Fatal("environment key is not configured")
	}
	if err := service.SetKey(t.Context(), testKey(t)); !errors.Is(err, ErrManagedByEnv) {
		t.Fatalf("SetKey = %v, want ErrManagedByEnv", err)
	}
	if err := service.ClearKey(); !errors.Is(err, ErrManagedByEnv) {
		t.Fatalf("ClearKey = %v, want ErrManagedByEnv", err)
	}
	if got := record.count("/v2/featured"); got != 0 {
		t.Fatalf("environment attempt reached the provider %d times", got)
	}
}

func TestServiceCheck(t *testing.T) {
	record := &recorder{}
	server := defaultProvider(t, record, "")
	defer server.Close()
	service := newTestService(t, server, nil)
	if err := service.Check(t.Context()); err != nil {
		t.Fatalf("Check: %v", err)
	}
	if got := record.count("/v2/featured"); got != 1 {
		t.Fatalf("featured requests = %d, want 1", got)
	}
	if service.Health() != HealthOK {
		t.Fatalf("health = %q", service.Health())
	}

	empty := newTestService(t, server, func(cfg *Config) { cfg.EnvKey = "" })
	if err := empty.Check(t.Context()); !errors.Is(err, NotConfigured) {
		t.Fatalf("Check without key = %v", err)
	}
}

func TestServiceHealth(t *testing.T) {
	var status atomic.Int32
	status.Store(http.StatusOK)
	server := httptest.NewTLSServer(http.HandlerFunc(func(writer http.ResponseWriter, _ *http.Request) {
		if code := int(status.Load()); code != http.StatusOK {
			writer.WriteHeader(code)
			return
		}
		serveJSON(writer)
		writeBody(t, writer, []byte(providerPageJSON("https://static.klipy.com", "")))
	}))
	defer server.Close()
	service := newTestService(t, server, nil)
	if err := service.Check(t.Context()); err != nil {
		t.Fatalf("Check: %v", err)
	}
	if service.Health() != HealthOK {
		t.Fatalf("health = %q", service.Health())
	}
	status.Store(http.StatusUnauthorized)
	if err := service.Check(t.Context()); !errors.Is(err, KeyRejected) {
		t.Fatalf("Check = %v", err)
	}
	if service.Health() != HealthKeyRejected {
		t.Fatalf("health = %q", service.Health())
	}
	status.Store(http.StatusInternalServerError)
	if err := service.Check(t.Context()); !errors.Is(err, Unavailable) {
		t.Fatalf("Check = %v", err)
	}
	if service.Health() != HealthUnavailable {
		t.Fatalf("health = %q", service.Health())
	}
}

func TestServiceCustomerID(t *testing.T) {
	record := &recorder{}
	server := defaultProvider(t, record, "")
	defer server.Close()
	service := newTestService(t, server, nil)
	first := service.CustomerID("user-one")
	if first != service.CustomerID("user-one") {
		t.Fatal("customer id is not stable")
	}
	if first == service.CustomerID("user-two") {
		t.Fatal("different users share a customer id")
	}
	if len(first) != 32 || !ValidMediaID(first) {
		t.Fatalf("customer id = %q", first)
	}
	if strings.Contains(first, "user-one") {
		t.Fatal("customer id contains the user id")
	}
	other := newTestService(t, server, nil)
	if other.CustomerID("user-one") != first {
		t.Fatal("customer id changed across service instances with the same secret")
	}
	random := newTestService(t, server, func(cfg *Config) {
		cfg.CustomerSecret = []byte("another-secret")
	})
	if random.CustomerID("user-one") == first {
		t.Fatal("customer id does not depend on the secret")
	}
}

func TestServiceErrUnknownMediaForMalformedID(t *testing.T) {
	record := &recorder{}
	server := defaultProvider(t, record, "")
	defer server.Close()
	service := newTestService(t, server, nil)
	for _, id := range []string{"", "../x", strings.Repeat("A", 32)} {
		if _, err := service.Media(t.Context(), id); !errors.Is(err, ErrUnknownMedia) {
			t.Fatalf("Media(%q) = %v, want ErrUnknownMedia", id, err)
		}
	}
}

func TestServiceMediaTooLarge(t *testing.T) {
	bigGIF := make([]byte, MaxGIFBytes+1)
	copy(bigGIF, "GIF89a")
	bigPreview := make([]byte, MaxPreviewBytes+1)
	copy(bigPreview, "GIF89a")
	cases := []struct {
		name     string
		declared bool
		limit    int64
		body     []byte
		preview  bool
	}{
		{name: "full gif by content length", declared: true, limit: MaxGIFBytes},
		{name: "full gif by body", body: bigGIF},
		{name: "preview by content length", declared: true, limit: MaxPreviewBytes, preview: true},
		{name: "preview by body", body: bigPreview, preview: true},
	}
	for _, test := range cases {
		t.Run(test.name, func(t *testing.T) {
			record := &recorder{}
			var base string
			server := recordedServer(t, record, func(writer http.ResponseWriter, request *http.Request) {
				switch request.URL.Path {
				case "/v2/search":
					serveJSON(writer)
					writeBody(t, writer, []byte(fmt.Sprintf(
						`{"results":[{"id":"big","media_formats":{"gif":{"url":%q,"dims":[100,80]},"tinygif":{"url":%q,"dims":[50,40]}}}]}`,
						base+"/media/big.gif?pt=provider-secret", base+"/media/big-tiny.gif?pt=provider-secret",
					)))
				case "/media/big.gif", "/media/big-tiny.gif":
					oversized := (request.URL.Path == "/media/big-tiny.gif") == test.preview
					if !oversized {
						writeBody(t, writer, gifBytes)
						return
					}
					if test.declared {
						writer.Header().Set("Content-Length", strconv.FormatInt(test.limit+1, 10))
						writer.WriteHeader(http.StatusOK)
						return
					}
					writeBody(t, writer, test.body)
				default:
					http.NotFound(writer, request)
				}
			})
			base = server.URL
			defer server.Close()
			service := newTestService(t, server, nil)

			page, err := service.Search(t.Context(), "cat", "", LocaleEn, "")
			if err != nil {
				t.Fatalf("Search: %v", err)
			}
			if len(page.Items) != 1 {
				t.Fatalf("items = %d", len(page.Items))
			}
			id := page.Items[0].ID
			if test.preview {
				id = page.Items[0].PreviewID
			}
			if _, err := service.Media(t.Context(), id); !errors.Is(err, TooLarge) {
				t.Fatalf("Media = %v, want TooLarge", err)
			}
			if got := service.Failures()[reasonTooLarge]; got != 1 {
				t.Fatalf("failures[too_large] = %d, want 1: %v", got, service.Failures())
			}
		})
	}
}

func TestServiceMediaFailureReasons(t *testing.T) {
	shortTimeouts := func(cfg *Config) {
		cfg.Timeouts = Timeouts{
			Headers:   50 * time.Millisecond,
			APIBody:   50 * time.Millisecond,
			MediaBody: 50 * time.Millisecond,
		}
	}
	cases := []struct {
		name        string
		media       http.HandlerFunc
		mutate      func(*Config)
		closeServer bool
		want        error
		reason      string
	}{
		{
			name:   "bad signature",
			media:  func(writer http.ResponseWriter, _ *http.Request) { writeBody(t, writer, []byte("<html>nope</html>")) },
			want:   BadMedia,
			reason: reasonBadSignature,
		},
		{
			name:   "status 4xx",
			media:  func(writer http.ResponseWriter, _ *http.Request) { writer.WriteHeader(http.StatusNotFound) },
			want:   Unavailable,
			reason: reasonStatus4xx,
		},
		{
			name:   "status 5xx",
			media:  func(writer http.ResponseWriter, _ *http.Request) { writer.WriteHeader(http.StatusInternalServerError) },
			want:   Unavailable,
			reason: reasonStatus5xx,
		},
		{
			name: "timeout",
			media: func(writer http.ResponseWriter, _ *http.Request) {
				time.Sleep(200 * time.Millisecond)
				writeBody(t, writer, gifBytes)
			},
			mutate: shortTimeouts,
			want:   Timeout,
			reason: reasonTimeout,
		},
		{
			name:        "network",
			media:       func(http.ResponseWriter, *http.Request) {},
			closeServer: true,
			want:        Network,
			reason:      reasonNetwork,
		},
	}
	for _, test := range cases {
		t.Run(test.name, func(t *testing.T) {
			record := &recorder{}
			var base string
			server := recordedServer(t, record, func(writer http.ResponseWriter, request *http.Request) {
				if request.URL.Path == "/v2/search" {
					serveJSON(writer)
					writeBody(t, writer, []byte(fmt.Sprintf(
						`{"results":[{"id":"one","media_formats":{"gif":{"url":%q}}}]}`,
						base+"/media/one.gif?pt=provider-secret",
					)))
					return
				}
				test.media(writer, request)
			})
			base = server.URL
			t.Cleanup(server.Close)
			service := newTestService(t, server, test.mutate)
			page, err := service.Search(t.Context(), "cat", "", LocaleEn, "")
			if err != nil {
				t.Fatalf("Search: %v", err)
			}
			if test.closeServer {
				server.Close()
			}
			if _, err := service.Media(t.Context(), page.Items[0].ID); !errors.Is(err, test.want) {
				t.Fatalf("Media = %v, want %v", err, test.want)
			}
			if got := service.Failures()[test.reason]; got != 1 {
				t.Fatalf("failures[%s] = %d, want 1: %v", test.reason, got, service.Failures())
			}
		})
	}
}

func TestServiceMediaRateLimitThenCooldown(t *testing.T) {
	record := &recorder{}
	var base string
	server := recordedServer(t, record, func(writer http.ResponseWriter, request *http.Request) {
		switch request.URL.Path {
		case "/v2/search":
			serveJSON(writer)
			writeBody(t, writer, []byte(fmt.Sprintf(
				`{"results":[{"id":"one","media_formats":{"gif":{"url":%q}}},{"id":"two","media_formats":{"gif":{"url":%q}}}]}`,
				base+"/media/one.gif", base+"/media/two.gif",
			)))
		case "/media/two.gif":
			writer.Header().Set("Retry-After", "30")
			writer.WriteHeader(http.StatusTooManyRequests)
		case "/media/one.gif":
			writeBody(t, writer, gifBytes)
		default:
			http.NotFound(writer, request)
		}
	})
	base = server.URL
	defer server.Close()
	service := newTestService(t, server, nil)
	page, err := service.Search(t.Context(), "cat", "", LocaleEn, "")
	if err != nil || len(page.Items) != 2 {
		t.Fatalf("Search = (%d items, %v)", len(page.Items), err)
	}
	// The provider answers 429: that is the rate_limited counter.
	if _, err := service.Media(t.Context(), page.Items[1].ID); !errors.Is(err, RateLimited) {
		t.Fatalf("media during the trigger = %v, want RateLimited", err)
	}
	if got := service.Failures()[reasonRateLimited]; got != 1 {
		t.Fatalf("failures[rate_limited] = %d, want 1", got)
	}
	// Uncached media during the cooldown is rejected before the provider.
	if _, err := service.Media(t.Context(), page.Items[0].ID); !errors.Is(err, RateLimited) {
		t.Fatalf("media during cooldown = %v, want RateLimited", err)
	}
	if got := service.Failures()[reasonCooldown]; got != 1 {
		t.Fatalf("failures[cooldown] = %d, want 1: %v", got, service.Failures())
	}
	if got := record.count("/media/one.gif"); got != 0 {
		t.Fatalf("media requests during cooldown = %d, want 0", got)
	}
}

func TestServiceMediaUnknownIDCounter(t *testing.T) {
	record := &recorder{}
	server := defaultProvider(t, record, "")
	defer server.Close()
	service := newTestService(t, server, nil)
	if _, err := service.Media(t.Context(), strings.Repeat("b", 32)); !errors.Is(err, ErrUnknownMedia) {
		t.Fatalf("Media = %v, want ErrUnknownMedia", err)
	}
	if got := service.Failures()[reasonIDUnknown]; got != 1 {
		t.Fatalf("failures[id_unknown] = %d, want 1", got)
	}
}

func TestServicePageSkipCounters(t *testing.T) {
	record := &recorder{}
	var base string
	server := recordedServer(t, record, func(writer http.ResponseWriter, request *http.Request) {
		if request.URL.Path != "/v2/search" {
			http.NotFound(writer, request)
			return
		}
		serveJSON(writer)
		writeBody(t, writer, []byte(fmt.Sprintf(`{"results":[
			{"id":"","media_formats":{"gif":{"url":%q}}},
			{"id":"long","media_formats":{"gif":{"url":%q}}},
			{"id":"nogif","media_formats":{"webp":{"url":%q}}},
			{"id":"foreign","media_formats":{"gif":{"url":"https://evil.example/four.gif?pt=provider-secret"}}},
			{"id":"scheme","media_formats":{"gif":{"url":"http://evil.example/five.gif"}}},
			{"id":"preview","media_formats":{"mediumgif":{"url":%q},"tinygif":{"url":"https://evil.example/six-tiny.gif"}}},
			{"id":"good","media_formats":{"gif":{"url":%q}}}
		]}`,
			base+"/media/no-id.gif",
			base+"/media/"+strings.Repeat("a", MaxMediaURLLength),
			base+"/media/three.webp",
			base+"/media/six.gif",
			base+"/media/seven.gif",
		)))
	})
	base = server.URL
	defer server.Close()
	service := newTestService(t, server, nil)

	page, err := service.Search(t.Context(), "cat", "", LocaleEn, "")
	if err != nil {
		t.Fatalf("Search: %v", err)
	}
	if len(page.Items) != 1 {
		t.Fatalf("items = %d, want only the valid result", len(page.Items))
	}
	want := map[string]int64{
		reasonIDInvalid: 1,
		reasonURLLong:   1,
		reasonNoGIF:     2,
		reasonHost:      2,
		reasonBadURL:    1,
	}
	failures := service.Failures()
	for reason, count := range want {
		if failures[reason] != count {
			t.Fatalf("failures[%s] = %d, want %d: %v", reason, failures[reason], count, failures)
		}
	}
	for _, reason := range []string{reasonIDUnknown, reasonTooLarge, reasonBadSignature, reasonStatus4xx, reasonStatus5xx, reasonTimeout, reasonNetwork, reasonRateLimited, reasonCooldown} {
		if failures[reason] != 0 {
			t.Fatalf("media counter %s moved on a page read: %v", reason, failures)
		}
	}
	// A cached page read must not inflate the counters.
	if _, err := service.Search(t.Context(), "cat", "", LocaleEn, ""); err != nil {
		t.Fatalf("cached Search: %v", err)
	}
	if after := service.Failures(); !maps.Equal(after, failures) {
		t.Fatalf("counters changed on a cached read: %v -> %v", failures, after)
	}
	assertNoRequestDetail(t, "failures", failures, testKey(t))
}
