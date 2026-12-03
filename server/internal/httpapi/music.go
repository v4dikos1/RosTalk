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
	if s.musicSearch == nil {
		writeError(w, http.StatusNotImplemented, "music_search_unconfigured", "SoundCloud search is not configured")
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
	tracks, err := s.musicSearch.Search(r.Context(), query)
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
