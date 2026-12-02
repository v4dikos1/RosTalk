package gifs

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

func TestClientPageRequest(t *testing.T) {
	record := &recorder{}
	var userAgent, cookie, referer string
	server := recordedServer(t, record, func(writer http.ResponseWriter, request *http.Request) {
		userAgent = request.Header.Get("User-Agent")
		cookie = request.Header.Get("Cookie")
		referer = request.Header.Get("Referer")
		serveJSON(writer)
		writeBody(t, writer, fixture(t, "search_normal.json"))
	})
	defer server.Close()
	provider := newTestClient(t, server, nil)
	body, err := provider.page(t.Context(), testKey(t), kindSearch, "cat", "cursor-1", LocaleRu, "customer-1")
	if err != nil {
		t.Fatalf("page: %v", err)
	}
	if userAgent != "RosTalk/test" {
		t.Fatalf("User-Agent = %q", userAgent)
	}
	if cookie != "" || referer != "" {
		t.Fatalf("request sent Cookie %q or Referer %q", cookie, referer)
	}
	if _, err := parsePage(body); err != nil {
		t.Fatalf("parsePage: %v", err)
	}
	query := record.lastQuery()
	expected := map[string]string{
		"key":           testKeyValue,
		"q":             "cat",
		"limit":         strconv.Itoa(PageSize),
		"locale":        "ru_RU",
		"contentfilter": ContentFilter,
		"pos":           "cursor-1",
		"customer_id":   "customer-1",
	}
	for name, value := range expected {
		if got := query.Get(name); got != value {
			t.Fatalf("query %s = %q, want %q", name, got, value)
		}
	}
	if got := query.Get("searchfilter"); got != "" {
		t.Fatalf("unexpected searchfilter = %q", got)
	}
	if record.paths[0] != "/v2/search" {
		t.Fatalf("path = %q", record.paths[0])
	}
}

func TestClientFeaturedRequest(t *testing.T) {
	record := &recorder{}
	server := recordedServer(t, record, func(writer http.ResponseWriter, request *http.Request) {
		serveJSON(writer)
		writeBody(t, writer, fixture(t, "featured_normal.json"))
	})
	defer server.Close()
	provider := newTestClient(t, server, nil)
	if _, err := provider.page(t.Context(), testKey(t), kindFeatured, "", "", LocaleEn, ""); err != nil {
		t.Fatalf("page: %v", err)
	}
	if record.paths[0] != "/v2/featured" {
		t.Fatalf("path = %q", record.paths[0])
	}
	query := record.lastQuery()
	if query.Get("q") != "" || query.Get("pos") != "" || query.Get("customer_id") != "" {
		t.Fatalf("featured sent optional parameters: %v", query)
	}
}

func TestClientRejectsBadBaseURLs(t *testing.T) {
	tests := map[string]bool{
		"http://api.klipy.com":                      false,
		"https://api.klipy.com":                     true,
		"https://static.klipy.com":                  true,
		"https://deep.static.klipy.com":             true,
		"https://klipy.com":                         false,
		"https://evilklipy.com":                     false,
		"https://klipy.com.evil.example":            false,
		"https://api.klipy.com:8443":                false,
		"https://api.klipy.com:443":                 true,
		"https://" + "user:pass" + "@api.klipy.com": false,
		"https://api.klipy.com/?x=1":                false,
	}
	for raw, ok := range tests {
		_, err := newClient(Config{BaseURL: raw, Logger: discardLogger()})
		if ok && err != nil {
			t.Fatalf("newClient(%q) = %v, want nil", raw, err)
		}
		if !ok && err == nil {
			t.Fatalf("newClient(%q) = nil, want a rejection", raw)
		}
	}
}

func TestClientStatusMapping(t *testing.T) {
	const path = "/v2/featured"
	tests := []struct {
		status int
		want   Error
	}{
		{status: http.StatusUnauthorized, want: KeyRejected},
		{status: http.StatusForbidden, want: KeyRejected},
		{status: http.StatusTooManyRequests, want: RateLimited},
		{status: http.StatusInternalServerError, want: Unavailable},
		{status: http.StatusNotFound, want: Unavailable},
	}
	for _, test := range tests {
		t.Run(strconv.Itoa(test.status), func(t *testing.T) {
			server := httptest.NewTLSServer(http.HandlerFunc(func(writer http.ResponseWriter, _ *http.Request) {
				writer.WriteHeader(test.status)
			}))
			defer server.Close()
			provider := newTestClient(t, server, nil)
			_, err := provider.page(t.Context(), testKey(t), kindFeatured, "", "", LocaleEn, "")
			if !errors.Is(err, test.want) {
				t.Fatalf("page = %v, want %v", err, test.want)
			}
			if strings.Contains(err.Error(), path) || strings.Contains(err.Error(), testKeyValue) {
				t.Fatal("error leaked the request")
			}
		})
	}
}

func TestClientRedirects(t *testing.T) {
	t.Run("two redirects are allowed", func(t *testing.T) {
		server := httptest.NewTLSServer(http.HandlerFunc(func(writer http.ResponseWriter, request *http.Request) {
			switch request.URL.Path {
			case "/v2/featured":
				http.Redirect(writer, request, "/hop1", http.StatusFound)
			case "/hop1":
				http.Redirect(writer, request, "/hop2", http.StatusFound)
			case "/hop2":
				serveJSON(writer)
				writeBody(t, writer, fixture(t, "featured_normal.json"))
			default:
				http.NotFound(writer, request)
			}
		}))
		defer server.Close()
		provider := newTestClient(t, server, nil)
		if _, err := provider.page(t.Context(), testKey(t), kindFeatured, "", "", LocaleEn, ""); err != nil {
			t.Fatalf("page: %v", err)
		}
	})

	t.Run("a third redirect is rejected", func(t *testing.T) {
		server := httptest.NewTLSServer(http.HandlerFunc(func(writer http.ResponseWriter, request *http.Request) {
			switch request.URL.Path {
			case "/v2/featured":
				http.Redirect(writer, request, "/hop1", http.StatusFound)
			case "/hop1":
				http.Redirect(writer, request, "/hop2", http.StatusFound)
			case "/hop2":
				http.Redirect(writer, request, "/hop3", http.StatusFound)
			default:
				serveJSON(writer)
				writeBody(t, writer, fixture(t, "featured_normal.json"))
			}
		}))
		defer server.Close()
		provider := newTestClient(t, server, nil)
		if _, err := provider.page(t.Context(), testKey(t), kindFeatured, "", "", LocaleEn, ""); !errors.Is(err, Unavailable) {
			t.Fatalf("page = %v, want Unavailable", err)
		}
	})

	t.Run("Referer is cleared on a redirect", func(t *testing.T) {
		var referer string
		server := httptest.NewTLSServer(http.HandlerFunc(func(writer http.ResponseWriter, request *http.Request) {
			if request.URL.Path == "/v2/featured" {
				http.Redirect(writer, request, "/hop", http.StatusFound)
				return
			}
			referer = request.Header.Get("Referer")
			serveJSON(writer)
			writeBody(t, writer, fixture(t, "featured_normal.json"))
		}))
		defer server.Close()
		provider := newTestClient(t, server, nil)
		if _, err := provider.page(t.Context(), testKey(t), kindFeatured, "", "", LocaleEn, ""); err != nil {
			t.Fatalf("page: %v", err)
		}
		if referer != "" {
			t.Fatalf("Referer = %q, want empty", referer)
		}
	})

	t.Run("a foreign host is rejected", func(t *testing.T) {
		server := httptest.NewTLSServer(http.HandlerFunc(func(writer http.ResponseWriter, request *http.Request) {
			http.Redirect(writer, request, "https://evil.example/steal", http.StatusFound)
		}))
		defer server.Close()
		provider := newTestClient(t, server, nil)
		if _, err := provider.page(t.Context(), testKey(t), kindFeatured, "", "", LocaleEn, ""); !errors.Is(err, Unavailable) {
			t.Fatalf("page = %v, want Unavailable", err)
		}
	})
}

func TestClientOversizedResponses(t *testing.T) {
	// An oversized page is a page failure, not a media size failure: the client
	// must not say "the GIF is too heavy to send" (P40 L5).
	t.Run("declared content length", func(t *testing.T) {
		server := httptest.NewTLSServer(http.HandlerFunc(func(writer http.ResponseWriter, _ *http.Request) {
			writer.Header().Set("Content-Length", strconv.FormatInt(MaxAPIBytes+1, 10))
			writer.WriteHeader(http.StatusOK)
		}))
		defer server.Close()
		provider := newTestClient(t, server, nil)
		if _, err := provider.page(t.Context(), testKey(t), kindFeatured, "", "", LocaleEn, ""); !errors.Is(err, Unavailable) {
			t.Fatalf("page = %v, want Unavailable", err)
		}
	})

	t.Run("read counter", func(t *testing.T) {
		server := httptest.NewTLSServer(http.HandlerFunc(func(writer http.ResponseWriter, _ *http.Request) {
			writer.WriteHeader(http.StatusOK)
			if flusher, ok := writer.(http.Flusher); ok {
				flusher.Flush()
			}
			_, _ = writer.Write(bytes.Repeat([]byte("a"), int(MaxAPIBytes)+1))
		}))
		defer server.Close()
		provider := newTestClient(t, server, nil)
		if _, err := provider.page(t.Context(), testKey(t), kindFeatured, "", "", LocaleEn, ""); !errors.Is(err, Unavailable) {
			t.Fatalf("page = %v, want Unavailable", err)
		}
	})
}

func TestClientTimeouts(t *testing.T) {
	short := func(cfg *Config) {
		cfg.Timeouts = Timeouts{
			Headers:   50 * time.Millisecond,
			APIBody:   50 * time.Millisecond,
			MediaBody: 50 * time.Millisecond,
		}
	}
	t.Run("headers", func(t *testing.T) {
		server := httptest.NewTLSServer(http.HandlerFunc(func(writer http.ResponseWriter, _ *http.Request) {
			time.Sleep(300 * time.Millisecond)
			serveJSON(writer)
			writeBody(t, writer, fixture(t, "featured_normal.json"))
		}))
		defer server.Close()
		provider := newTestClient(t, server, short)
		if _, err := provider.page(t.Context(), testKey(t), kindFeatured, "", "", LocaleEn, ""); !errors.Is(err, Timeout) {
			t.Fatalf("page = %v, want Timeout", err)
		}
	})

	t.Run("body", func(t *testing.T) {
		server := httptest.NewTLSServer(http.HandlerFunc(func(writer http.ResponseWriter, _ *http.Request) {
			serveJSON(writer)
			writer.WriteHeader(http.StatusOK)
			if flusher, ok := writer.(http.Flusher); ok {
				flusher.Flush()
			}
			time.Sleep(300 * time.Millisecond)
			writeBody(t, writer, fixture(t, "featured_normal.json"))
		}))
		defer server.Close()
		provider := newTestClient(t, server, short)
		if _, err := provider.page(t.Context(), testKey(t), kindFeatured, "", "", LocaleEn, ""); !errors.Is(err, Timeout) {
			t.Fatalf("page = %v, want Timeout", err)
		}
	})
}

func TestClientRejectsPrivateAddress(t *testing.T) {
	server := httptest.NewTLSServer(http.HandlerFunc(func(writer http.ResponseWriter, _ *http.Request) {
		serveJSON(writer)
		writeBody(t, writer, fixture(t, "featured_normal.json"))
	}))
	defer server.Close()
	provider := newTestClient(t, server, func(cfg *Config) {
		cfg.AllowPrivate = false
	})
	if _, err := provider.page(t.Context(), testKey(t), kindFeatured, "", "", LocaleEn, ""); !errors.Is(err, Network) {
		t.Fatalf("page = %v, want Network", err)
	}
}

func TestClientMediaSignatures(t *testing.T) {
	server := httptest.NewTLSServer(http.HandlerFunc(func(writer http.ResponseWriter, request *http.Request) {
		switch request.URL.Path {
		case "/gif.gif":
			writer.Header().Set("Content-Type", "text/html")
			writeBody(t, writer, gifBytes)
		case "/preview.webp":
			writeBody(t, writer, webpBytes)
		case "/webp-as-gif.webp":
			writeBody(t, writer, webpBytes)
		case "/not-a-gif.html":
			writeBody(t, writer, []byte("<html>nope</html>"))
		default:
			http.NotFound(writer, request)
		}
	}))
	defer server.Close()
	provider := newTestClient(t, server, nil)

	media, err := provider.media(t.Context(), mediaTarget{url: server.URL + "/gif.gif", kind: mediaGIF})
	if err != nil {
		t.Fatalf("gif: %v", err)
	}
	if media.ContentType != "image/gif" {
		t.Fatalf("content type = %q", media.ContentType)
	}
	media, err = provider.media(t.Context(), mediaTarget{url: server.URL + "/preview.webp", kind: mediaPreview})
	if err != nil || media.ContentType != "image/webp" {
		t.Fatalf("webp preview = (%+v, %v)", media, err)
	}
	if _, err := provider.media(t.Context(), mediaTarget{url: server.URL + "/webp-as-gif.webp", kind: mediaGIF}); !errors.Is(err, BadMedia) {
		t.Fatalf("webp as gif = %v, want BadMedia", err)
	}
	if _, err := provider.media(t.Context(), mediaTarget{url: server.URL + "/not-a-gif.html", kind: mediaPreview}); !errors.Is(err, BadMedia) {
		t.Fatalf("html = %v, want BadMedia", err)
	}
	if _, err := provider.media(t.Context(), mediaTarget{url: "https://evil.example/gif.gif", kind: mediaGIF}); !errors.Is(err, Unavailable) {
		t.Fatalf("foreign media = %v, want Unavailable", err)
	}
}

func TestClientRejectsInvalidMediaURLs(t *testing.T) {
	server := httptest.NewTLSServer(http.HandlerFunc(func(writer http.ResponseWriter, _ *http.Request) {
		writeBody(t, writer, gifBytes)
	}))
	defer server.Close()
	provider := newTestClient(t, server, nil)
	for _, raw := range []string{
		"http://static.klipy.com/one.gif",
		"https://klipy.com/one.gif",
		"https://evilklipy.com/one.gif",
		"https://" + "user:pass" + "@static.klipy.com/one.gif",
	} {
		if _, err := provider.media(t.Context(), mediaTarget{url: raw, kind: mediaGIF}); !errors.Is(err, Unavailable) {
			t.Fatalf("media(%q) = %v, want Unavailable", raw, err)
		}
	}
}

func TestClientCooldownAfterRateLimit(t *testing.T) {
	now := time.Unix(1_700_000_000, 0)
	var mu sync.Mutex
	requests := 0
	server := httptest.NewTLSServer(http.HandlerFunc(func(writer http.ResponseWriter, request *http.Request) {
		mu.Lock()
		requests++
		first := requests == 1
		mu.Unlock()
		if first {
			writer.Header().Set("Retry-After", "1")
			writer.WriteHeader(http.StatusTooManyRequests)
			return
		}
		serveJSON(writer)
		writeBody(t, writer, fixture(t, "featured_normal.json"))
	}))
	defer server.Close()
	provider := newTestClient(t, server, func(cfg *Config) {
		cfg.Now = func() time.Time { return now }
	})
	if _, err := provider.page(t.Context(), testKey(t), kindFeatured, "", "", LocaleEn, ""); !errors.Is(err, RateLimited) {
		t.Fatalf("first page = %v, want RateLimited", err)
	}
	now = now.Add(500 * time.Millisecond)
	if _, err := provider.page(t.Context(), testKey(t), kindFeatured, "", "", LocaleEn, ""); !errors.Is(err, RateLimited) {
		t.Fatalf("cooling page = %v, want RateLimited", err)
	}
	mu.Lock()
	got := requests
	mu.Unlock()
	if got != 1 {
		t.Fatalf("requests during cooldown = %d, want 1", got)
	}
	now = now.Add(time.Second)
	if _, err := provider.page(t.Context(), testKey(t), kindFeatured, "", "", LocaleEn, ""); err != nil {
		t.Fatalf("page after cooldown: %v", err)
	}
}

func TestClientCooldownIsCapped(t *testing.T) {
	now := time.Unix(1_700_000_000, 0)
	server := httptest.NewTLSServer(http.HandlerFunc(func(writer http.ResponseWriter, _ *http.Request) {
		writer.Header().Set("Retry-After", "99999")
		writer.WriteHeader(http.StatusTooManyRequests)
	}))
	defer server.Close()
	provider := newTestClient(t, server, func(cfg *Config) {
		cfg.Now = func() time.Time { return now }
	})
	if _, err := provider.page(t.Context(), testKey(t), kindFeatured, "", "", LocaleEn, ""); !errors.Is(err, RateLimited) {
		t.Fatalf("page = %v", err)
	}
	provider.mu.Lock()
	until := provider.cooldownUntil
	provider.mu.Unlock()
	if until.Sub(now) != MaxRetryAfter {
		t.Fatalf("cooldown = %v, want %v", until.Sub(now), MaxRetryAfter)
	}
}

// TestClientCapsConcurrentMediaDownloads saturates the media semaphore on an
// HTTP/2 mock. MaxConnsPerHost cannot bound in-flight requests once one h2
// connection multiplexes every stream, so the peak has to come from the
// semaphore: eight handlers may run, the rest queue.
func TestClientCapsConcurrentMediaDownloads(t *testing.T) {
	var current, peak, sawH2 atomic.Int32
	started := make(chan struct{}, 64)
	release := make(chan struct{})
	server := httptest.NewUnstartedServer(http.HandlerFunc(func(writer http.ResponseWriter, request *http.Request) {
		if request.ProtoMajor == 2 {
			sawH2.Store(1)
		}
		running := current.Add(1)
		for {
			observed := peak.Load()
			if running <= observed || peak.CompareAndSwap(observed, running) {
				break
			}
		}
		started <- struct{}{}
		<-release
		current.Add(-1)
		writer.Header().Set("Content-Type", "image/gif")
		_, _ = writer.Write(gifBytes)
	}))
	server.EnableHTTP2 = true
	server.StartTLS()
	defer server.Close()
	provider := newTestClient(t, server, nil)

	const requests = 40
	var wait sync.WaitGroup
	wait.Add(requests)
	errs := make(chan error, requests)
	for index := 0; index < requests; index++ {
		go func(index int) {
			defer wait.Done()
			target := mediaTarget{url: fmt.Sprintf("%s/media/%d.gif", server.URL, index), kind: mediaGIF}
			if _, err := provider.media(context.Background(), target); err != nil {
				errs <- err
			}
		}(index)
	}
	for range MaxConcurrentMedia {
		select {
		case <-started:
		case <-time.After(5 * time.Second):
			t.Fatal("fewer than eight media downloads started")
		}
	}
	select {
	case <-started:
		t.Fatal("more than eight media downloads ran at once")
	case <-time.After(250 * time.Millisecond):
	}
	if got := peak.Load(); got != MaxConcurrentMedia {
		t.Fatalf("peak concurrent downloads = %d, want %d", got, MaxConcurrentMedia)
	}
	if sawH2.Load() == 0 {
		t.Fatal("the mock did not negotiate HTTP/2; the cap was not exercised under multiplexing")
	}
	close(release)
	wait.Wait()
	close(errs)
	for err := range errs {
		t.Fatalf("media: %v", err)
	}
}
