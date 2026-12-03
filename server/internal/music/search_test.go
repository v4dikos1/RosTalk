package music

import (
	"context"
	"io"
	"net/http"
	"strings"
	"testing"
)

type roundTripFunc func(*http.Request) (*http.Response, error)

func (fn roundTripFunc) RoundTrip(req *http.Request) (*http.Response, error) {
	return fn(req)
}

func TestSoundCloudSearchReusesTokenAndFiltersLinks(t *testing.T) {
	searcher := NewSearcher("test-client", "test-secret")
	tokenRequests := 0
	searchRequests := 0
	searcher.http.Transport = roundTripFunc(func(req *http.Request) (*http.Response, error) {
		var payload string
		switch req.URL.Host {
		case "secure.soundcloud.com":
			tokenRequests++
			id, secret, ok := req.BasicAuth()
			if !ok || id != "test-client" || secret != "test-secret" || req.Method != http.MethodPost {
				t.Fatal("token request does not authenticate the application")
			}
			payload = `{"access_token":"fake-token","expires_in":3600}`
		case "api.soundcloud.com":
			searchRequests++
			if req.URL.Query().Get("q") != "rose & june" || req.URL.Query().Get("access") != "playable" ||
				req.Header.Get("Authorization") != "OAuth fake-token" {
				t.Fatal("invalid search request")
			}
			payload = `{"collection":[{"permalink_url":"https://soundcloud.com/artist/track","title":"A track","user":{"username":"Artist"}},{"permalink_url":"https://example.test/artist/track","title":"Wrong service"}]}`
		default:
			t.Fatalf("unexpected provider: %s", req.URL.Host)
		}
		return &http.Response{StatusCode: http.StatusOK, Body: io.NopCloser(strings.NewReader(payload))}, nil
	})
	for range 2 {
		tracks, err := searcher.Search(context.Background(), "rose & june")
		if err != nil || len(tracks) != 1 || tracks[0].Author != "Artist" {
			t.Fatalf("search = %+v, %v", tracks, err)
		}
	}
	if tokenRequests != 1 || searchRequests != 2 {
		t.Fatalf("token requests = %d, search requests = %d", tokenRequests, searchRequests)
	}
}
