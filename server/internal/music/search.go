package music

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/url"
	"strings"
	"sync"
	"time"
)

var (
	ErrSearchUnavailable   = errors.New("SoundCloud search unavailable")
	ErrSearchLimited       = errors.New("SoundCloud search rate limited")
	ErrCredentialsRejected = errors.New("SoundCloud rejected the credentials")
)

type SearchTrack struct {
	URL    string `json:"url"`
	Title  string `json:"title"`
	Author string `json:"author"`
}

type searchToken struct {
	Access  string `json:"access_token"`
	Refresh string `json:"refresh_token"`
	Seconds int64  `json:"expires_in"`
}

// Searcher keeps provider credentials and the shared token on the server.
type Searcher struct {
	id, secret string
	http       *http.Client
	mu         sync.Mutex
	token      searchToken
	validUntil time.Time
	retryAfter time.Time
}

func NewSearcher(id, secret string) *Searcher {
	if id == "" || secret == "" {
		return nil
	}
	return &Searcher{id: id, secret: secret, http: &http.Client{
		Timeout: 7 * time.Second,
		CheckRedirect: func(*http.Request, []*http.Request) error {
			return http.ErrUseLastResponse
		},
	}}
}

func (s *Searcher) Search(ctx context.Context, query string) ([]SearchTrack, error) {
	token, err := s.accessToken(ctx)
	if err != nil {
		return nil, err
	}
	params := url.Values{
		"q": {query}, "limit": {"12"}, "access": {"playable"}, "linked_partitioning": {"true"},
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, "https://api.soundcloud.com/tracks?"+params.Encode(), nil)
	if err != nil {
		return nil, ErrSearchUnavailable
	}
	req.Header.Set("Authorization", "OAuth "+token)
	var page struct {
		Collection []struct {
			Permalink string `json:"permalink_url"`
			Title     string `json:"title"`
			User      struct {
				Name string `json:"username"`
			} `json:"user"`
		} `json:"collection"`
	}
	status, err := s.decode(req, &page)
	if status == http.StatusUnauthorized {
		s.mu.Lock()
		if s.token.Access == token {
			s.validUntil = time.Time{}
		}
		s.mu.Unlock()
	}
	if err != nil {
		return nil, err
	}
	out := make([]SearchTrack, 0, 12)
	seen := make(map[string]bool)
	for _, item := range page.Collection {
		link, err := ParseTrackURL(item.Permalink)
		if err == nil && item.Title != "" && !seen[link] {
			seen[link] = true
			out = append(out, SearchTrack{URL: link, Title: item.Title, Author: item.User.Name})
			if len(out) == 12 {
				break
			}
		}
	}
	return out, nil
}

func (s *Searcher) accessToken(ctx context.Context) (string, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	now := time.Now()
	if now.Before(s.validUntil) {
		return s.token.Access, nil
	}
	if now.Before(s.retryAfter) {
		return "", ErrSearchUnavailable
	}
	form := url.Values{"grant_type": {"client_credentials"}}
	if s.token.Refresh != "" {
		form = url.Values{
			"grant_type": {"refresh_token"}, "refresh_token": {s.token.Refresh},
			"client_id": {s.id}, "client_secret": {s.secret},
		}
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, "https://secure.soundcloud.com/oauth/token", strings.NewReader(form.Encode()))
	if err != nil {
		return "", ErrSearchUnavailable
	}
	req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	if s.token.Refresh == "" {
		req.SetBasicAuth(s.id, s.secret)
	}
	var token searchToken
	status, err := s.decode(req, &token)
	if err != nil || token.Access == "" || token.Seconds <= 0 {
		rejected := s.token.Refresh == "" && (status == http.StatusBadRequest || status == http.StatusUnauthorized || status == http.StatusForbidden)
		if status == http.StatusBadRequest || status == http.StatusUnauthorized {
			s.token.Refresh = ""
		}
		if ctx.Err() == nil {
			s.retryAfter = now.Add(15 * time.Second)
		}
		if rejected {
			return "", ErrCredentialsRejected
		}
		if err != nil {
			return "", err
		}
		return "", ErrSearchUnavailable
	}
	s.token = token
	s.validUntil = now.Add(time.Duration(min(token.Seconds, 3600)) * time.Second)
	return token.Access, nil
}

func (s *Searcher) decode(req *http.Request, value any) (int, error) {
	req.Header.Set("Accept", "application/json")
	res, err := s.http.Do(req)
	if err != nil {
		return 0, ErrSearchUnavailable
	}
	defer func() { _ = res.Body.Close() }()
	if res.StatusCode == http.StatusTooManyRequests {
		return res.StatusCode, ErrSearchLimited
	}
	if res.StatusCode != http.StatusOK || json.NewDecoder(io.LimitReader(res.Body, 1<<20)).Decode(value) != nil {
		return res.StatusCode, ErrSearchUnavailable
	}
	return res.StatusCode, nil
}
