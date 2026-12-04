package httpapi

import (
	"errors"
	"net/http"
	"strconv"
	"strings"
	"unicode/utf8"

	"github.com/v4dikos1/RosTalk/server/internal/music"
)

func (s *Server) handleMusicSearch(w http.ResponseWriter, r *http.Request) {
	p, authErr := s.requireChatUser(r)
	if authErr != nil {
		writeAPIError(w, authErr)
		return
	}
	var searcher *music.Searcher
	if s.musicSearch != nil {
		searcher, _ = s.musicSearch.Current()
	}
	if searcher == nil {
		writeError(w, http.StatusNotImplemented, "music_search_unconfigured", "SoundCloud search is unavailable on this server")
		return
	}
	query := strings.TrimSpace(r.URL.Query().Get("q"))
	if length := utf8.RuneCountInString(query); length < 2 || length > 100 {
		writeError(w, http.StatusBadRequest, "invalid_request", "the query must be between 2 and 100 characters")
		return
	}
	if allowed, _ := s.musicSearchUsers.allow(strconv.FormatInt(p.userID, 10)); !allowed {
		writeError(w, http.StatusTooManyRequests, "rate_limited", "too many SoundCloud searches")
		return
	}
	if allowed, _ := s.musicSearchTotal.allow("server"); !allowed {
		writeError(w, http.StatusTooManyRequests, "rate_limited", "too many SoundCloud searches")
		return
	}
	tracks, err := searcher.Search(r.Context(), query)
	switch {
	case errors.Is(err, music.ErrSearchLimited):
		writeError(w, http.StatusTooManyRequests, "rate_limited", "SoundCloud search rate limited")
	case err != nil:
		writeError(w, http.StatusBadGateway, "music_search_unavailable", "SoundCloud search unavailable")
	default:
		w.Header().Set("Cache-Control", "no-store")
		writeJSON(w, http.StatusOK, tracks)
	}
}

// handleMusicSettings reports how search is configured. Search now always uses
// the public SoundCloud web catalogue, so PUT is accepted for older clients but
// changes nothing and never reads credentials.
func (s *Server) handleMusicSettings(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	if _, ok := s.requireServerManager(w, r, "reading SoundCloud settings requires manage_server"); !ok {
		return
	}
	if s.musicSearch == nil {
		writeError(w, http.StatusNotImplemented, "music_settings_unavailable", "SoundCloud settings are unavailable")
		return
	}
	_, source := s.musicSearch.Current()
	if source == "" {
		source = music.SearchSourceWeb
	}
	writeJSON(w, http.StatusOK, map[string]string{"source": source})
}
