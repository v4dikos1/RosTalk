package music

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net"
	"net/http"
	"net/url"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"time"
)

var (
	ErrSearchUnavailable = errors.New("SoundCloud search unavailable")
	ErrSearchLimited     = errors.New("SoundCloud search rate limited")
)

// errClientIDRejected is internal: Search refreshes the public client id once
// and turns a second rejection into ErrSearchUnavailable.
var errClientIDRejected = errors.New("SoundCloud rejected the public client id")

const (
	defaultSearchPageURL = "https://soundcloud.com/search"
	defaultSearchAPIURL  = "https://api-v2.soundcloud.com/search/tracks"

	searchResultLimit = 12
	searchClientIDTTL = time.Hour
	searchRetryAfter  = 15 * time.Second
	searchTimeout     = 10 * time.Second

	maxSearchPageBytes = 1 << 20
	maxSearchBundle    = 4 << 20
	maxSearchBundles   = 16
	maxSearchTasks     = 6

	searchUserAgent = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 " +
		"(KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36"
)

var (
	scriptSrcPattern = regexp.MustCompile(`(?i)<script[^>]*\bsrc\s*=\s*["']([^"']+)["']`)
	clientIDPattern  = regexp.MustCompile(`client_id\s*[:=]\s*["']?([A-Za-z0-9]{16,64})["']?`)
)

type SearchTrack struct {
	URL    string `json:"url"`
	Title  string `json:"title"`
	Author string `json:"author"`
}

// Searcher reads the public SoundCloud web catalogue. It keeps the public
// client id that the SoundCloud search page itself uses; no application
// credentials are stored.
type Searcher struct {
	http *http.Client
	now  func() time.Time

	// pageURL and apiURL are overridden by tests.
	pageURL string
	apiURL  string

	mu         sync.Mutex
	clientID   string
	validUntil time.Time
	retryAfter time.Time
}

func NewSearcher() *Searcher {
	return &Searcher{
		http: &http.Client{
			Timeout: 7 * time.Second,
			CheckRedirect: func(*http.Request, []*http.Request) error {
				return http.ErrUseLastResponse
			},
		},
		now:     time.Now,
		pageURL: defaultSearchPageURL,
		apiURL:  defaultSearchAPIURL,
	}
}

// Search runs one catalogue query. A rejected client id is refreshed and the
// query is retried once; there is no further loop.
func (s *Searcher) Search(ctx context.Context, query string) ([]SearchTrack, error) {
	ctx, cancel := context.WithTimeout(ctx, searchTimeout)
	defer cancel()

	clientID, err := s.clientIDFor(ctx, query)
	if err != nil {
		return nil, err
	}
	tracks, err := s.fetchTracks(ctx, clientID, query)
	if errors.Is(err, errClientIDRejected) {
		s.invalidateClientID(clientID)
		if clientID, err = s.clientIDFor(ctx, query); err != nil {
			return nil, err
		}
		tracks, err = s.fetchTracks(ctx, clientID, query)
	}
	if errors.Is(err, errClientIDRejected) {
		return nil, ErrSearchUnavailable
	}
	if err != nil {
		return nil, err
	}
	return tracks, nil
}

func (s *Searcher) clientIDFor(ctx context.Context, query string) (string, error) {
	s.mu.Lock()
	defer s.mu.Unlock()

	now := s.now()
	if s.clientID != "" && now.Before(s.validUntil) {
		return s.clientID, nil
	}
	if now.Before(s.retryAfter) {
		return "", ErrSearchUnavailable
	}
	clientID, err := s.discoverClientID(ctx, query)
	if err != nil {
		if ctx.Err() == nil {
			s.retryAfter = now.Add(searchRetryAfter)
		}
		return "", err
	}
	s.clientID = clientID
	s.validUntil = now.Add(searchClientIDTTL)
	s.retryAfter = time.Time{}
	return clientID, nil
}

func (s *Searcher) invalidateClientID(clientID string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.clientID == clientID {
		s.clientID = ""
		s.validUntil = time.Time{}
	}
}

// discoverClientID fetches the search page, reads its script URLs and scans the
// bundles for the public client_id the page uses for api-v2.
func (s *Searcher) discoverClientID(ctx context.Context, query string) (string, error) {
	page, err := url.Parse(s.pageURL)
	if err != nil {
		return "", ErrSearchUnavailable
	}
	values := page.Query()
	values.Set("q", query)
	page.RawQuery = values.Encode()

	body, err := s.get(ctx, page.String(), "text/html")
	if err != nil {
		return "", err
	}
	scripts := scriptSources(body, page)
	if len(scripts) == 0 {
		return "", ErrSearchUnavailable
	}

	ctx, cancel := context.WithCancel(ctx)
	defer cancel()
	found := make(chan string, 1)
	sem := make(chan struct{}, maxSearchTasks)
	var wg sync.WaitGroup
	for _, script := range scripts {
		wg.Add(1)
		go func(script string) {
			defer wg.Done()
			select {
			case sem <- struct{}{}:
				defer func() { <-sem }()
			case <-ctx.Done():
				return
			}
			bundle, err := s.get(ctx, script, "text/javascript")
			if err != nil {
				return
			}
			if clientID := findClientID(bundle); clientID != "" {
				select {
				case found <- clientID:
					cancel()
				default:
				}
			}
		}(script)
	}
	done := make(chan struct{})
	go func() {
		wg.Wait()
		close(done)
	}()

	select {
	case clientID := <-found:
		return clientID, nil
	case <-done:
		return "", ErrSearchUnavailable
	case <-ctx.Done():
		select {
		case clientID := <-found:
			return clientID, nil
		default:
			return "", ErrSearchUnavailable
		}
	}
}

func (s *Searcher) fetchTracks(ctx context.Context, clientID, query string) ([]SearchTrack, error) {
	params := url.Values{
		"q":          {query},
		"client_id":  {clientID},
		"limit":      {strconv.Itoa(searchResultLimit)},
		"app_locale": {"en"},
		"access":     {"playable"},
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, s.apiURL+"?"+params.Encode(), nil)
	if err != nil {
		return nil, ErrSearchUnavailable
	}
	req.Header.Set("User-Agent", searchUserAgent)
	req.Header.Set("Accept", "application/json")

	res, err := s.http.Do(req)
	if err != nil {
		return nil, ErrSearchUnavailable
	}
	defer func() { _ = res.Body.Close() }()
	body, err := io.ReadAll(io.LimitReader(res.Body, maxSearchPageBytes))
	if err != nil {
		return nil, ErrSearchUnavailable
	}
	switch {
	case res.StatusCode == http.StatusTooManyRequests:
		return nil, ErrSearchLimited
	case res.StatusCode == http.StatusUnauthorized || res.StatusCode == http.StatusForbidden:
		return nil, errClientIDRejected
	case res.StatusCode != http.StatusOK:
		if namesClientID(body) {
			return nil, errClientIDRejected
		}
		return nil, ErrSearchUnavailable
	}

	var page struct {
		Collection []struct {
			Permalink string `json:"permalink_url"`
			Title     string `json:"title"`
			User      struct {
				Name string `json:"username"`
			} `json:"user"`
		} `json:"collection"`
		Errors []struct {
			Message string `json:"error_message"`
		} `json:"errors"`
	}
	if json.Unmarshal(body, &page) != nil {
		if namesClientID(body) {
			return nil, errClientIDRejected
		}
		return nil, ErrSearchUnavailable
	}
	if len(page.Errors) > 0 {
		for _, item := range page.Errors {
			if namesClientID([]byte(item.Message)) {
				return nil, errClientIDRejected
			}
		}
		return nil, ErrSearchUnavailable
	}

	out := make([]SearchTrack, 0, searchResultLimit)
	seen := make(map[string]bool)
	for _, item := range page.Collection {
		link, err := ParseTrackURL(item.Permalink)
		if err != nil || item.Title == "" || seen[link] {
			continue
		}
		seen[link] = true
		out = append(out, SearchTrack{URL: link, Title: item.Title, Author: item.User.Name})
		if len(out) == searchResultLimit {
			break
		}
	}
	return out, nil
}

func (s *Searcher) get(ctx context.Context, target, accept string) ([]byte, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, target, nil)
	if err != nil {
		return nil, ErrSearchUnavailable
	}
	req.Header.Set("User-Agent", searchUserAgent)
	req.Header.Set("Accept", accept)
	res, err := s.http.Do(req)
	if err != nil {
		return nil, ErrSearchUnavailable
	}
	defer func() { _ = res.Body.Close() }()
	if res.StatusCode == http.StatusTooManyRequests {
		return nil, ErrSearchLimited
	}
	if res.StatusCode != http.StatusOK {
		return nil, ErrSearchUnavailable
	}
	limit := int64(maxSearchPageBytes)
	if accept != "text/html" {
		limit = maxSearchBundle
	}
	body, err := io.ReadAll(io.LimitReader(res.Body, limit))
	if err != nil {
		return nil, ErrSearchUnavailable
	}
	return body, nil
}

// scriptSources returns up to maxSearchBundles absolute https script URLs in
// page order, without duplicates. The page is untrusted input: only SoundCloud
// and sndcdn hosts are fetched, so a malformed or compromised page cannot turn
// the server into an SSRF proxy for loopback or internal addresses.
func scriptSources(page []byte, base *url.URL) []string {
	matches := scriptSrcPattern.FindAllSubmatch(page, maxSearchBundles)
	out := make([]string, 0, len(matches))
	seen := make(map[string]bool)
	for _, match := range matches {
		ref, err := url.Parse(string(match[1]))
		if err != nil {
			continue
		}
		source := base.ResolveReference(ref)
		if !soundCloudScriptURL(source) {
			continue
		}
		link := source.String()
		if seen[link] {
			continue
		}
		seen[link] = true
		out = append(out, link)
	}
	return out
}

func soundCloudScriptURL(source *url.URL) bool {
	if !strings.EqualFold(source.Scheme, "https") || source.User != nil || source.Host == "" {
		return false
	}
	host := strings.ToLower(source.Hostname())
	if host == "" || net.ParseIP(host) != nil {
		return false
	}
	switch {
	case host == "soundcloud.com":
		return true
	case strings.HasSuffix(host, ".soundcloud.com"):
		return true
	case strings.HasSuffix(host, ".sndcdn.com"):
		return true
	default:
		return false
	}
}

func findClientID(bundle []byte) string {
	match := clientIDPattern.FindSubmatch(bundle)
	if len(match) != 2 {
		return ""
	}
	return string(match[1])
}

func namesClientID(body []byte) bool {
	lower := strings.ToLower(string(body))
	return strings.Contains(lower, "client_id") || strings.Contains(lower, "client id")
}
