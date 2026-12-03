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

func (s *Server) handleMusicSettings(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	p, ok := s.requireServerManager(w, r, "changing SoundCloud settings requires manage_server")
	if !ok {
		return
	}
	if s.musicSearch == nil {
		writeError(w, http.StatusNotImplemented, "music_settings_unavailable", "SoundCloud settings are unavailable")
		return
	}
	if r.Method == http.MethodPut {
		var body struct {
			ClientID     string `json:"clientId"`
			ClientSecret string `json:"clientSecret"`
		}
		if !decodeSettingsBody(w, r, 2048, &body) {
			return
		}
		if allowed, _ := s.musicSettingsLimit.allow("server"); !allowed {
			writeError(w, http.StatusTooManyRequests, "rate_limited", "too many SoundCloud settings requests")
			return
		}
		err := s.musicSearch.Set(r.Context(), body.ClientID, body.ClientSecret)
		switch {
		case errors.Is(err, music.ErrInvalidCredentials):
			writeError(w, http.StatusBadRequest, "invalid_credentials", "a valid Client ID and Client Secret are required")
		case errors.Is(err, music.ErrCredentialsRejected):
			writeError(w, http.StatusBadRequest, "credentials_rejected", "SoundCloud rejected these credentials")
		case errors.Is(err, music.ErrSearchLimited):
			writeError(w, http.StatusTooManyRequests, "rate_limited", "SoundCloud rate limited credential checks")
		case errors.Is(err, music.ErrSearchUnavailable):
			writeError(w, http.StatusBadGateway, "music_search_unavailable", "SoundCloud could not be reached")
		case err != nil:
			writeError(w, http.StatusInternalServerError, "internal", "SoundCloud settings could not be saved")
		default:
			s.auditAvatar(r.Context(), p, "music.credentials_set", 0, "")
		}
		if err != nil {
			return
		}
	}
	_, source := s.musicSearch.Current()
	writeJSON(w, http.StatusOK, map[string]string{"source": source})
}
