package gifs

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"strings"
	"testing"
	"time"
)

func TestProviderFailuresNeverLeakKey(t *testing.T) {
	var logs bytes.Buffer
	logger := slog.New(slog.NewTextHandler(&logs, &slog.HandlerOptions{Level: slog.LevelDebug}))
	key := testKey(t)

	cases := []struct {
		name       string
		status     int
		body       string
		redirect   string
		sleep      time.Duration
		closeFirst bool
		timeouts   bool
		want       Error
	}{
		{name: "network", closeFirst: true, want: Network},
		{name: "timeout", sleep: 300 * time.Millisecond, timeouts: true, want: Timeout},
		{name: "unauthorized", status: http.StatusUnauthorized, want: KeyRejected},
		{name: "forbidden", status: http.StatusForbidden, want: KeyRejected},
		{name: "rate limited", status: http.StatusTooManyRequests, want: RateLimited},
		{name: "server error", status: http.StatusInternalServerError, want: Unavailable},
		{name: "broken json", body: `{"results": [`, want: Unavailable},
		{name: "missing results", body: `{"next":"x"}`, want: Unavailable},
		{name: "redirect", redirect: "https://evil.example/steal", want: Unavailable},
	}

	for _, test := range cases {
		t.Run(test.name, func(t *testing.T) {
			var base string
			server := recordedServer(t, &recorder{}, func(writer http.ResponseWriter, request *http.Request) {
				if test.sleep > 0 {
					time.Sleep(test.sleep)
				}
				if test.redirect != "" {
					http.Redirect(writer, request, test.redirect, http.StatusFound)
					return
				}
				if test.status != 0 {
					writer.WriteHeader(test.status)
					return
				}
				if test.body != "" {
					serveJSON(writer)
					writeBody(t, writer, []byte(test.body))
					return
				}
				serveJSON(writer)
				writeBody(t, writer, []byte(providerPageJSON(base, "")))
			})
			base = server.URL
			cfg := testConfig(t, server, func(cfg *Config) {
				cfg.Logger = logger
				if test.timeouts {
					cfg.Timeouts = Timeouts{
						Headers:   30 * time.Millisecond,
						APIBody:   30 * time.Millisecond,
						MediaBody: 30 * time.Millisecond,
					}
				}
			})
			service, err := New(cfg)
			if err != nil {
				t.Fatalf("New: %v", err)
			}
			if test.closeFirst {
				server.Close()
			} else {
				defer server.Close()
			}
			_, err = service.Search(t.Context(), "cat", "", LocaleEn, "customer")
			if !errors.Is(err, test.want) {
				t.Fatalf("Search = %v, want %v", err, test.want)
			}
			assertNoKey(t, "error", err, key)
		})
	}

	assertNoKey(t, "logs", logs.String(), key)
	if logs.Len() == 0 {
		t.Fatal("no failure was logged; the log leak check proved nothing")
	}
}

func TestMediaFailuresNeverLeakKey(t *testing.T) {
	var logs bytes.Buffer
	logger := slog.New(slog.NewTextHandler(&logs, &slog.HandlerOptions{Level: slog.LevelDebug}))
	key := testKey(t)
	var base string
	server := recordedServer(t, &recorder{}, func(writer http.ResponseWriter, request *http.Request) {
		switch request.URL.Path {
		case "/v2/search":
			serveJSON(writer)
			writeBody(t, writer, []byte(providerPageJSON(base, "")))
		case "/media/one.gif":
			writer.WriteHeader(http.StatusInternalServerError)
		case "/media/one-tiny.gif":
			writeBody(t, writer, []byte("<html>not an image</html>"))
		default:
			http.NotFound(writer, request)
		}
	})
	base = server.URL
	defer server.Close()
	cfg := testConfig(t, server, func(cfg *Config) {
		cfg.Logger = logger
	})
	service, err := New(cfg)
	if err != nil {
		t.Fatalf("New: %v", err)
	}
	page, err := service.Search(t.Context(), "cat", "", LocaleEn, "")
	if err != nil {
		t.Fatalf("Search: %v", err)
	}
	if _, err := service.Media(t.Context(), page.Items[0].ID); !errors.Is(err, Unavailable) {
		t.Fatalf("Media = %v, want Unavailable", err)
	}
	if _, err := service.Media(t.Context(), page.Items[0].PreviewID); !errors.Is(err, BadMedia) {
		t.Fatalf("preview Media = %v, want BadMedia", err)
	}
	assertNoKey(t, "logs", logs.String(), key)
}

func TestErrorsAndFormattedKeysDoNotCarrySecrets(t *testing.T) {
	key := testKey(t)
	for _, err := range []error{
		NotConfigured, KeyRejected, RateLimited, Network, Timeout, Unavailable, BadMedia, TooLarge,
		reasonError{err: Unavailable, reason: reasonStatus4xx},
		reasonError{err: Unavailable, reason: reasonStatus5xx},
		reasonError{err: RateLimited, reason: reasonRateLimited},
		reasonError{err: RateLimited, reason: reasonCooldown},
		ErrInvalidKey, ErrInvalidRequest, ErrUnknownMedia, ErrManagedByEnv,
	} {
		assertNoKey(t, "error", err, key)
		assertNoRequestDetail(t, "error", err, key)
	}
	// A context cancellation stops the flight group without embedding any
	// request detail in the returned error.
	group := newFlightGroup()
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	if _, err := group.do(ctx, "key", func(context.Context) (any, error) {
		return nil, nil
	}); err != nil {
		assertNoKey(t, "flight error", err, key)
	}
}

func assertNoKey(t *testing.T, label string, value any, key Key) {
	t.Helper()
	text := fmt.Sprintf("%v", value)
	if strings.Contains(text, key.Reveal()) {
		t.Fatalf("%s leaked the key: %s", label, text)
	}
	if formatted := fmt.Sprintf("%+v", value); strings.Contains(formatted, key.Reveal()) {
		t.Fatalf("%s leaked the key with %%+v", label)
	}
	if formatted := fmt.Sprintf("%#v", value); strings.Contains(formatted, key.Reveal()) {
		t.Fatalf("%s leaked the key with %%#v", label)
	}
}

func TestFailuresNeverCarryURLsQueriesOrKeys(t *testing.T) {
	var logs bytes.Buffer
	logger := slog.New(slog.NewTextHandler(&logs, &slog.HandlerOptions{Level: slog.LevelDebug}))
	key := testKey(t)
	big := make([]byte, MaxGIFBytes+1)
	copy(big, "GIF89a")
	var base string
	server := recordedServer(t, &recorder{}, func(writer http.ResponseWriter, request *http.Request) {
		switch request.URL.Path {
		case "/v2/search":
			serveJSON(writer)
			writeBody(t, writer, []byte(fmt.Sprintf(
				`{"results":[{"id":"one","media_formats":{"gif":{"url":%q}}}]}`,
				base+"/media/one.gif?pt=provider-secret",
			)))
		case "/media/one.gif":
			writeBody(t, writer, big)
		default:
			http.NotFound(writer, request)
		}
	})
	base = server.URL
	defer server.Close()
	service := newTestService(t, server, func(cfg *Config) {
		cfg.Logger = logger
	})

	page, err := service.Search(t.Context(), "cat", "", LocaleEn, "")
	if err != nil {
		t.Fatalf("Search: %v", err)
	}
	if _, err := service.Media(t.Context(), page.Items[0].ID); !errors.Is(err, TooLarge) {
		t.Fatalf("Media = %v, want TooLarge", err)
	}
	failures := service.Failures()
	if failures[reasonTooLarge] != 1 {
		t.Fatalf("failures[too_large] = %d, want 1: %v", failures[reasonTooLarge], failures)
	}
	assertNoRequestDetail(t, "failures", failures, key)
	assertNoRequestDetail(t, "logs", logs.String(), key)
	if logs.Len() == 0 {
		t.Fatal("no failure was logged; the log leak check proved nothing")
	}
}

// assertNoRequestDetail checks the closed error and counter vocabulary for the
// provider request itself: no scheme, no query marker and no key.
func assertNoRequestDetail(t *testing.T, label string, value any, key Key) {
	t.Helper()
	text := fmt.Sprintf("%v|%+v|%#v", value, value, value)
	for _, fragment := range []string{"https://", "?pt=", "provider-secret", key.Reveal()} {
		if fragment == "" {
			continue
		}
		if strings.Contains(text, fragment) {
			t.Fatalf("%s leaked %q: %s", label, fragment, text)
		}
	}
}
