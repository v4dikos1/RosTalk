package music

import (
	"context"
	"crypto/tls"
	"errors"
	"net"
	"net/http"
	"net/http/httptest"
	"sync/atomic"
	"testing"
)

// newSearchFixture runs the production host names against a TLS test server.
// The dialer sends every allowed host to the fixture, so the test also proves
// that only allowlisted hosts are fetched.
func newSearchFixture(t *testing.T, handler http.HandlerFunc) *Searcher {
	t.Helper()
	server := httptest.NewTLSServer(handler)
	t.Cleanup(server.Close)
	transport := &http.Transport{
		TLSClientConfig: &tls.Config{InsecureSkipVerify: true},
		DialContext: func(ctx context.Context, network, _ string) (net.Conn, error) {
			return (&net.Dialer{}).DialContext(ctx, network, server.Listener.Addr().String())
		},
	}
	t.Cleanup(transport.CloseIdleConnections)
	searcher := NewSearcher()
	searcher.http.Transport = transport
	searcher.pageURL = "https://soundcloud.com/search"
	searcher.apiURL = "https://api-v2.soundcloud.com/tracks"
	return searcher
}

func TestSoundCloudSearchFetchesPublicClientIDAndCachesIt(t *testing.T) {
	var pageRequests, bundleRequests, apiRequests atomic.Int32
	searcher := newSearchFixture(t, func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/search":
			pageRequests.Add(1)
			if r.URL.Query().Get("q") != "rose & june" {
				t.Errorf("search page query = %q", r.URL.RawQuery)
			}
			_, _ = w.Write([]byte(`<html><script src="/assets/app.js"></script></html>`))
		case "/assets/app.js":
			bundleRequests.Add(1)
			if r.Header.Get("User-Agent") == "" {
				t.Error("bundle request has no browser user agent")
			}
			_, _ = w.Write([]byte(`window.__sc={client_id:"abcdefghijklmnopqrstuvwx12345678"};`))
		case "/tracks":
			apiRequests.Add(1)
			query := r.URL.Query()
			if query.Get("q") != "rose & june" || query.Get("client_id") != "abcdefghijklmnopqrstuvwx12345678" ||
				query.Get("limit") != "12" || query.Get("access") != "playable" || query.Get("app_locale") == "" {
				t.Errorf("invalid api-v2 request: %s", r.URL.RawQuery)
			}
			_, _ = w.Write([]byte(`{"collection":[` +
				`{"permalink_url":"https://soundcloud.com/artist/first","title":"First","user":{"username":"Artist"}},` +
				`{"permalink_url":"https://soundcloud.com/artist/second","title":"Second","user":{"username":"Other"}}]}`))
		default:
			t.Errorf("unexpected request: %s", r.URL.Path)
			w.WriteHeader(http.StatusNotFound)
		}
	})

	for range 2 {
		tracks, err := searcher.Search(context.Background(), "rose & june")
		if err != nil || len(tracks) != 2 || tracks[0].Author != "Artist" {
			t.Fatalf("search = %+v, %v", tracks, err)
		}
	}
	if pageRequests.Load() != 1 || bundleRequests.Load() != 1 || apiRequests.Load() != 2 {
		t.Fatalf("page requests = %d, bundle requests = %d, api requests = %d",
			pageRequests.Load(), bundleRequests.Load(), apiRequests.Load())
	}
}

func TestSoundCloudSearchRefreshesRejectedClientIDOnce(t *testing.T) {
	var pageRequests, apiRequests atomic.Int32
	searcher := newSearchFixture(t, func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/search":
			if pageRequests.Add(1) == 1 {
				_, _ = w.Write([]byte(`<html><script src="/assets/old.js"></script></html>`))
				return
			}
			_, _ = w.Write([]byte(`<html><script src="/assets/new.js"></script></html>`))
		case "/assets/old.js":
			_, _ = w.Write([]byte(`var config={client_id:"oldclientid1234567890"};`))
		case "/assets/new.js":
			_, _ = w.Write([]byte(`var config={client_id:"newclientid1234567890"};`))
		case "/tracks":
			if apiRequests.Add(1) == 1 {
				w.WriteHeader(http.StatusUnauthorized)
				_, _ = w.Write([]byte(`{"error":"unauthorized"}`))
				return
			}
			if r.URL.Query().Get("client_id") != "newclientid1234567890" {
				t.Errorf("retry client_id = %q", r.URL.Query().Get("client_id"))
			}
			_, _ = w.Write([]byte(`{"collection":[{"permalink_url":"https://soundcloud.com/artist/track","title":"Track","user":{"username":"Artist"}}]}`))
		default:
			t.Errorf("unexpected request: %s", r.URL.Path)
			w.WriteHeader(http.StatusNotFound)
		}
	})

	tracks, err := searcher.Search(context.Background(), "rose")
	if err != nil || len(tracks) != 1 {
		t.Fatalf("search = %+v, %v", tracks, err)
	}
	if pageRequests.Load() != 2 || apiRequests.Load() != 2 {
		t.Fatalf("page requests = %d, api requests = %d", pageRequests.Load(), apiRequests.Load())
	}
}

func TestSoundCloudSearchRefreshesClientIDNamedInResponse(t *testing.T) {
	var apiRequests atomic.Int32
	searcher := newSearchFixture(t, func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/search":
			_, _ = w.Write([]byte(`<html><script src="/assets/app.js"></script></html>`))
		case "/assets/app.js":
			_, _ = w.Write([]byte(`var config={client_id:"abcdefghijklmnopqrstuvwx12345678"};`))
		case "/tracks":
			if apiRequests.Add(1) == 1 {
				_, _ = w.Write([]byte(`{"errors":[{"error_message":"The client_id provided is invalid"}]}`))
				return
			}
			_, _ = w.Write([]byte(`{"collection":[{"permalink_url":"https://soundcloud.com/artist/track","title":"Track","user":{"username":"Artist"}}]}`))
		default:
			w.WriteHeader(http.StatusNotFound)
		}
	})

	if tracks, err := searcher.Search(context.Background(), "rose"); err != nil || len(tracks) != 1 {
		t.Fatalf("search = %+v, %v", tracks, err)
	}
	if apiRequests.Load() != 2 {
		t.Fatalf("api requests = %d", apiRequests.Load())
	}
}

func TestSoundCloudSearchWithoutClientIDIsUnavailable(t *testing.T) {
	var apiRequests atomic.Int32
	searcher := newSearchFixture(t, func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/search":
			_, _ = w.Write([]byte(`<html><script src="/assets/app.js"></script></html>`))
		case "/assets/app.js":
			_, _ = w.Write([]byte(`console.log("no identifier here")`))
		case "/tracks":
			apiRequests.Add(1)
			w.WriteHeader(http.StatusInternalServerError)
		default:
			w.WriteHeader(http.StatusNotFound)
		}
	})

	if _, err := searcher.Search(context.Background(), "rose"); !errors.Is(err, ErrSearchUnavailable) {
		t.Fatalf("search error = %v", err)
	}
	if apiRequests.Load() != 0 {
		t.Fatal("search called api-v2 without a client id")
	}
}

func TestSoundCloudSearchNeverFetchesForeignScriptURLs(t *testing.T) {
	var fetched atomic.Int32
	searcher := newSearchFixture(t, func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/search" {
			_, _ = w.Write([]byte(`<html>` +
				`<script src="https://127.0.0.1/secret.js"></script>` +
				`<script src="https://evil.example/bundle.js"></script>` +
				`<script src="http://soundcloud.com/insecure.js"></script>` +
				`<script src="https://soundcloud.com@127.0.0.1/userinfo.js"></script>` +
				`</html>`))
			return
		}
		fetched.Add(1)
		w.WriteHeader(http.StatusInternalServerError)
	})

	if _, err := searcher.Search(context.Background(), "rose"); !errors.Is(err, ErrSearchUnavailable) {
		t.Fatalf("search error = %v", err)
	}
	if fetched.Load() != 0 {
		t.Fatalf("fetched %d non-SoundCloud script URLs", fetched.Load())
	}
}

func TestSoundCloudSearchDropsPrivateAndForeignLinks(t *testing.T) {
	searcher := newSearchFixture(t, func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/search":
			_, _ = w.Write([]byte(`<html><script src="/assets/app.js"></script></html>`))
		case "/assets/app.js":
			_, _ = w.Write([]byte(`var config={client_id:"abcdefghijklmnopqrstuvwx12345678"};`))
		case "/tracks":
			_, _ = w.Write([]byte(`{"collection":[` +
				`{"permalink_url":"https://soundcloud.com/artist/track","title":"Public","user":{"username":"Artist"}},` +
				`{"permalink_url":"https://soundcloud.com/artist/track/s-secret123","title":"Private","user":{"username":"Artist"}},` +
				`{"permalink_url":"https://example.test/artist/track","title":"Wrong service","user":{"username":"Artist"}},` +
				`{"permalink_url":"https://soundcloud.com/artist/track?utm_source=search","title":"Duplicate","user":{"username":"Artist"}}]}`))
		default:
			w.WriteHeader(http.StatusNotFound)
		}
	})

	tracks, err := searcher.Search(context.Background(), "rose")
	if err != nil || len(tracks) != 1 || tracks[0].Title != "Public" {
		t.Fatalf("search = %+v, %v", tracks, err)
	}
}
