package httpapi

import (
	"encoding/json"
	"errors"
	"io"
	"mime"
	"net/http"

	rostalkv1 "github.com/v4dikos1/RosTalk/proto/gen/go/rostalk/v1"

	"github.com/v4dikos1/RosTalk/server/internal/musiccookies"
)

// musicCookiesView is what the settings screen may know: whether a file
// exists and where it came from. The contents never leave the server.
type musicCookiesView struct {
	Configured bool   `json:"configured"`
	Source     string `json:"source"`
}

func (s *Server) musicCookiesView() musicCookiesView {
	if s.musicCookies == nil {
		return musicCookiesView{Configured: false, Source: "none"}
	}
	return musicCookiesView{
		Configured: s.musicCookies.Configured(),
		Source:     s.musicCookies.Source(),
	}
}

func (s *Server) handleMusicCookiesGet(w http.ResponseWriter, r *http.Request) {
	if _, ok := s.musicCookiesAdministrator(w, r); !ok {
		return
	}
	w.Header().Set("Cache-Control", "no-store")
	writeGifJSON(w, s.musicCookiesView())
}

func (s *Server) handleMusicCookiesPut(w http.ResponseWriter, r *http.Request) {
	p, ok := s.musicCookiesAdministrator(w, r)
	if !ok {
		return
	}
	if s.musicCookies == nil {
		writeGifErrorJSON(w, http.StatusConflict, "music_cookies_unavailable",
			"the music gateway is not configured on this server")
		return
	}
	mediaType, _, err := mime.ParseMediaType(r.Header.Get("Content-Type"))
	if err != nil || mediaType != "application/json" {
		writeGifErrorJSON(w, http.StatusBadRequest, "invalid_request", "the body must be application/json")
		return
	}
	r.Body = http.MaxBytesReader(w, r.Body, musiccookies.MaxBytes+4096)
	var body struct {
		Cookies *string `json:"cookies"`
	}
	decoder := json.NewDecoder(r.Body)
	if err := decoder.Decode(&body); err != nil {
		writeGifErrorJSON(w, http.StatusBadRequest, "invalid_request", "the request body is not valid JSON")
		return
	}
	if err := decoder.Decode(&struct{}{}); !errors.Is(err, io.EOF) {
		writeGifErrorJSON(w, http.StatusBadRequest, "invalid_request", "the request body has trailing data")
		return
	}
	if body.Cookies == nil {
		writeGifErrorJSON(w, http.StatusBadRequest, "invalid_cookies", "the cookies field is required")
		return
	}
	switch err := s.musicCookies.Set([]byte(*body.Cookies)); {
	case errors.Is(err, musiccookies.ErrEmpty), errors.Is(err, musiccookies.ErrInvalid):
		writeGifErrorJSON(w, http.StatusBadRequest, "invalid_cookies",
			"upload a Netscape cookies.txt in Netscape format")
		return
	case errors.Is(err, musiccookies.ErrTooLarge):
		writeGifErrorJSON(w, http.StatusRequestEntityTooLarge, "cookies_too_large",
			"the cookie file is too large")
		return
	case err != nil:
		s.logger.Error("music cookies could not be stored", "error", err)
		writeGifErrorJSON(w, http.StatusInternalServerError, "internal", "could not store the cookie file")
		return
	}
	s.logger.Info("music cookies updated", "user_id", p.userID, "actor", p.actorName)
	s.auditAvatar(r.Context(), p, "music.cookies_set", 0, "source=file")
	w.Header().Set("Cache-Control", "no-store")
	writeGifJSON(w, s.musicCookiesView())
}

func (s *Server) handleMusicCookiesDelete(w http.ResponseWriter, r *http.Request) {
	p, ok := s.musicCookiesAdministrator(w, r)
	if !ok {
		return
	}
	if s.musicCookies == nil {
		writeGifErrorJSON(w, http.StatusConflict, "music_cookies_unavailable",
			"the music gateway is not configured on this server")
		return
	}
	hadCookies := s.musicCookies.Configured()
	if err := s.musicCookies.Clear(); err != nil {
		s.logger.Error("music cookies could not be cleared", "error", err)
		writeGifErrorJSON(w, http.StatusInternalServerError, "internal", "could not remove the cookie file")
		return
	}
	if hadCookies {
		s.logger.Info("music cookies cleared", "user_id", p.userID, "actor", p.actorName)
		s.auditAvatar(r.Context(), p, "music.cookies_clear", 0, "")
	}
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(http.StatusNoContent)
}

// musicCookiesAdministrator authenticates a settings caller and requires
// manage_server, the same rule as the GIF key (ADR 0020).
func (s *Server) musicCookiesAdministrator(w http.ResponseWriter, r *http.Request) (principal, bool) {
	p, authErr := s.authenticate(r)
	if authErr != nil {
		writeAPIError(w, authErr)
		return principal{}, false
	}
	if !s.plane.SubjectCan(p.subject, rostalkv1.Permission_PERMISSION_MANAGE_SERVER, 0) {
		writeGifErrorJSON(w, http.StatusForbidden, "permission_denied",
			"changing the music cookies requires manage_server")
		return principal{}, false
	}
	return p, true
}
