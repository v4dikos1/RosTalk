package httpapi

import (
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"mime"
	"net/http"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	rostalkv1 "github.com/v4dikos1/RosTalk/proto/gen/go/rostalk/v1"

	"github.com/v4dikos1/RosTalk/server/internal/gifs"
)

// The GIF catalogue (stage P37) is one KLIPY key for the whole server. Members
// browse and fetch media with a user session; only manage_server may see or
// change the key and the switch. The key never appears in a response, an
// error, an audit row or a log line: the gifs package redacts it and this layer
// only ever handles gifs.Key.
const gifBodyLimit = 1024

// gifProviderRetryAfter is the Retry-After sent when KLIPY rate limits the
// server. The service keeps the provider cooldown internally; the header only
// tells the client how long to wait before asking again.
const gifProviderRetryAfter = 60 * time.Second

type gifSettingsJSON struct {
	Enabled    bool             `json:"enabled"`
	Configured bool             `json:"configured"`
	Source     string           `json:"source"`
	Health     string           `json:"health"`
	Failures   map[string]int64 `json:"failures"`
}

// gifSettings is the administrator view: the stored switch, whether a usable
// key exists, where it comes from, the last provider state and the failure
// counters since start. No key, no URL, no query.
func (s *Server) gifSettings() gifSettingsJSON {
	out := gifSettingsJSON{
		Enabled:  s.plane.Settings().GifEnabled,
		Source:   string(gifs.SourceNone),
		Health:   string(gifs.HealthUnknown),
		Failures: gifs.ZeroFailures(),
	}
	if s.gifs == nil {
		return out
	}
	out.Configured = s.gifs.Configured()
	out.Source = string(s.gifs.Source())
	out.Health = string(s.gifs.Health())
	out.Failures = s.gifs.Failures()
	return out
}

// gifEffective reports whether clients should see the catalogue button: the
// administrator's switch and a usable key must both be present.
func (s *Server) gifEffective() bool {
	return s.gifs != nil && s.plane.Settings().GifEnabled && s.gifs.Configured()
}

// gifCatalogueUser authenticates a catalogue caller and applies the same rule
// as chat: an API token acts as a role and may not browse, and the user needs
// attach_files because a GIF becomes an attachment.
func (s *Server) gifCatalogueUser(w http.ResponseWriter, r *http.Request) (principal, bool) {
	p, authErr := s.requireChatUser(r)
	if authErr != nil {
		writeAPIError(w, authErr)
		return principal{}, false
	}
	if !s.plane.SubjectCan(p.subject, rostalkv1.Permission_PERMISSION_ATTACH_FILES, 0) {
		writeGifErrorJSON(w, http.StatusForbidden, "permission_denied", "browsing the GIF catalogue requires attach_files")
		return principal{}, false
	}
	return p, true
}

func (s *Server) handleGifTrending(w http.ResponseWriter, r *http.Request) {
	p, ok := s.gifCatalogueUser(w, r)
	if !ok {
		return
	}
	if !s.gifEffective() {
		writeGifErrorJSON(w, http.StatusConflict, "gif_not_configured", "the GIF catalogue is disabled or has no API key")
		return
	}
	cursor := r.URL.Query().Get("cursor")
	if utf8.RuneCountInString(cursor) > gifs.MaxCursorLength {
		writeGifErrorJSON(w, http.StatusBadRequest, "invalid_request", "the cursor is too long")
		return
	}
	if ok, wait := s.gifPageLimit.allow(strconv.FormatInt(p.userID, 10)); !ok {
		writeGifRateLimited(w, wait)
		return
	}
	locale := gifs.ParseLocale(r.URL.Query().Get("locale"))
	page, err := s.gifs.Trending(r.Context(), cursor, locale, s.gifCustomerID(p))
	if err != nil {
		s.writeGifError(w, err, true)
		return
	}
	writeGifJSON(w, page)
}

func (s *Server) handleGifSearch(w http.ResponseWriter, r *http.Request) {
	p, ok := s.gifCatalogueUser(w, r)
	if !ok {
		return
	}
	if !s.gifEffective() {
		writeGifErrorJSON(w, http.StatusConflict, "gif_not_configured", "the GIF catalogue is disabled or has no API key")
		return
	}
	query := r.URL.Query()
	q := query.Get("q")
	length := utf8.RuneCountInString(strings.TrimSpace(q))
	if length < gifs.MinQueryLength || length > gifs.MaxQueryLength {
		writeGifErrorJSON(w, http.StatusBadRequest, "invalid_request", "the query must be between 2 and 100 characters")
		return
	}
	cursor := query.Get("cursor")
	if utf8.RuneCountInString(cursor) > gifs.MaxCursorLength {
		writeGifErrorJSON(w, http.StatusBadRequest, "invalid_request", "the cursor is too long")
		return
	}
	if ok, wait := s.gifPageLimit.allow(strconv.FormatInt(p.userID, 10)); !ok {
		writeGifRateLimited(w, wait)
		return
	}
	locale := gifs.ParseLocale(query.Get("locale"))
	page, err := s.gifs.Search(r.Context(), q, cursor, locale, s.gifCustomerID(p))
	if err != nil {
		s.writeGifError(w, err, true)
		return
	}
	writeGifJSON(w, page)
}

func (s *Server) handleGifMedia(w http.ResponseWriter, r *http.Request) {
	p, ok := s.gifCatalogueUser(w, r)
	if !ok {
		return
	}
	if !s.gifEffective() {
		writeGifErrorJSON(w, http.StatusConflict, "gif_not_configured", "the GIF catalogue is disabled or has no API key")
		return
	}
	if ok, wait := s.gifMediaLimit.allow(strconv.FormatInt(p.userID, 10)); !ok {
		writeGifRateLimited(w, wait)
		return
	}
	media, err := s.gifs.Media(r.Context(), r.PathValue("id"))
	if err != nil {
		s.writeGifError(w, err, true)
		return
	}
	maxAge := int64(0)
	if ttl := s.gifs.MediaTTL(); ttl > 0 {
		maxAge = int64(ttl / time.Second)
	}
	w.Header().Set("Content-Type", media.ContentType)
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.Header().Set("Content-Disposition", "inline")
	w.Header().Set("Content-Security-Policy", "default-src 'none'; sandbox")
	w.Header().Set("Cache-Control", fmt.Sprintf("private, max-age=%d", maxAge))
	w.WriteHeader(http.StatusOK)
	_, _ = w.Write(media.Bytes)
}

func (s *Server) handleGifSettingsGet(w http.ResponseWriter, r *http.Request) {
	if _, ok := s.gifAdministrator(w, r); !ok {
		return
	}
	writeGifJSON(w, s.gifSettings())
}

func (s *Server) handleGifSettingsPut(w http.ResponseWriter, r *http.Request) {
	p, ok := s.gifAdministrator(w, r)
	if !ok {
		return
	}
	var body struct {
		Enabled *bool `json:"enabled"`
	}
	if !decodeSettingsBody(w, r, gifBodyLimit, &body) {
		return
	}
	if body.Enabled == nil {
		writeGifErrorJSON(w, http.StatusBadRequest, "invalid_request", "enabled is required")
		return
	}
	if ok, wait := s.gifActorLimit.allow(gifActorKey(p)); !ok {
		writeGifRateLimited(w, wait)
		return
	}
	wasEnabled := s.plane.Settings().GifEnabled
	if err := s.plane.SetGifEnabled(r.Context(), *body.Enabled); err != nil {
		writeAPIError(w, s.mapError(err))
		return
	}
	if wasEnabled != *body.Enabled {
		if *body.Enabled {
			s.auditGif(r, p, "gif.enable", "")
		} else {
			s.auditGif(r, p, "gif.disable", "")
		}
	}
	writeGifJSON(w, s.gifSettings())
}

func (s *Server) handleGifKeyPut(w http.ResponseWriter, r *http.Request) {
	p, ok := s.gifAdministrator(w, r)
	if !ok {
		return
	}
	if s.gifs == nil {
		writeGifErrorJSON(w, http.StatusConflict, "gif_not_configured", "the GIF catalogue is not available")
		return
	}
	var body struct {
		Key *string `json:"key"`
	}
	if !decodeSettingsBody(w, r, gifBodyLimit, &body) {
		return
	}
	if body.Key == nil {
		writeGifErrorJSON(w, http.StatusBadRequest, "invalid_key", "a key is required")
		return
	}
	key, err := gifs.ParseKey(*body.Key)
	if err != nil {
		writeGifErrorJSON(w, http.StatusBadRequest, "invalid_key", "the key must be 8 to 512 visible ASCII characters")
		return
	}
	if ok, wait := s.gifActorLimit.allow(gifActorKey(p)); !ok {
		writeGifRateLimited(w, wait)
		return
	}
	before := s.gifEffective()
	if err := s.gifs.SetKey(r.Context(), key); err != nil {
		s.writeGifError(w, err, false)
		return
	}
	if before != s.gifEffective() {
		s.plane.AnnounceServerInfo()
	}
	s.auditGif(r, p, "gif.key_set", "source=file")
	writeGifJSON(w, s.gifSettings())
}

func (s *Server) handleGifKeyDelete(w http.ResponseWriter, r *http.Request) {
	p, ok := s.gifAdministrator(w, r)
	if !ok {
		return
	}
	if s.gifs == nil {
		writeGifErrorJSON(w, http.StatusConflict, "gif_not_configured", "the GIF catalogue is not available")
		return
	}
	if ok, wait := s.gifActorLimit.allow(gifActorKey(p)); !ok {
		writeGifRateLimited(w, wait)
		return
	}
	hadKey := s.gifs.Configured()
	before := s.gifEffective()
	if err := s.gifs.ClearKey(); err != nil {
		s.writeGifError(w, err, false)
		return
	}
	if before != s.gifEffective() {
		s.plane.AnnounceServerInfo()
	}
	if hadKey {
		s.auditGif(r, p, "gif.key_clear", "")
	}
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(http.StatusNoContent)
}

// gifAdministrator authenticates a settings caller and requires manage_server.
// Sessions and API tokens are judged by the same rule (ADR 0020).
func (s *Server) gifAdministrator(w http.ResponseWriter, r *http.Request) (principal, bool) {
	return s.requireServerManager(w, r, "changing the GIF catalogue requires manage_server")
}

func (s *Server) requireServerManager(w http.ResponseWriter, r *http.Request, message string) (principal, bool) {
	p, authErr := s.authenticate(r)
	if authErr != nil {
		writeAPIError(w, authErr)
		return principal{}, false
	}
	if !s.plane.SubjectCan(p.subject, rostalkv1.Permission_PERMISSION_MANAGE_SERVER, 0) {
		w.Header().Set("Cache-Control", "no-store")
		writeError(w, http.StatusForbidden, "permission_denied", message)
		return principal{}, false
	}
	return p, true
}

func (s *Server) gifCustomerID(p principal) string {
	return s.gifs.CustomerID(strconv.FormatInt(p.userID, 10))
}

// gifActorKey separates the administrator buckets of a session and a token, so
// one actor cannot spend another actor's budget.
func gifActorKey(p principal) string {
	if p.token.ID != 0 {
		return "api:" + strconv.FormatInt(p.token.ID, 10)
	}
	return "session:" + strconv.FormatInt(p.userID, 10)
}

func (s *Server) auditGif(r *http.Request, p principal, action, details string) {
	s.auditAvatar(r.Context(), p, action, 0, details)
}

// writeGifError maps the closed gifs error set to the HTTP contract. A member
// never sees key_rejected: the administrator has to fix the key, and telling a
// member would not help (it is reported as gif_unavailable).
func (s *Server) writeGifError(w http.ResponseWriter, err error, participant bool) {
	switch {
	case errors.Is(err, gifs.ErrInvalidRequest):
		writeGifErrorJSON(w, http.StatusBadRequest, "invalid_request", "the request is not valid")
	case errors.Is(err, gifs.ErrUnknownMedia):
		writeGifErrorJSON(w, http.StatusNotFound, "not_found", "the media does not exist")
	case errors.Is(err, gifs.ErrInvalidKey):
		writeGifErrorJSON(w, http.StatusBadRequest, "invalid_key", "the key must be 8 to 512 visible ASCII characters")
	case errors.Is(err, gifs.ErrManagedByEnv):
		writeGifErrorJSON(w, http.StatusConflict, "key_managed_by_environment", "the key is managed by ROSTALK_GIF_API_KEY")
	case errors.Is(err, gifs.NotConfigured):
		writeGifErrorJSON(w, http.StatusConflict, "gif_not_configured", "the GIF catalogue is disabled or has no API key")
	case errors.Is(err, gifs.KeyRejected):
		if participant {
			writeGifErrorJSON(w, http.StatusBadGateway, "gif_unavailable", "the GIF catalogue is unavailable")
			return
		}
		writeGifErrorJSON(w, http.StatusBadRequest, "key_rejected", "KLIPY rejected the key")
	case errors.Is(err, gifs.RateLimited):
		writeGifRateLimited(w, gifProviderRetryAfter)
	case errors.Is(err, gifs.Timeout):
		writeGifErrorJSON(w, http.StatusGatewayTimeout, "gif_timeout", "the GIF catalogue did not answer in time")
	case errors.Is(err, gifs.BadMedia):
		writeGifErrorJSON(w, http.StatusBadGateway, "gif_bad_media", "the GIF catalogue returned invalid media")
	case errors.Is(err, gifs.TooLarge):
		writeGifErrorJSON(w, http.StatusBadGateway, "gif_too_large", "the GIF is larger than the server accepts")
	case errors.Is(err, gifs.Network), errors.Is(err, gifs.Unavailable):
		writeGifErrorJSON(w, http.StatusBadGateway, "gif_unavailable", "the GIF catalogue is unavailable")
	default:
		s.logger.Error("gif request failed", "error", err)
		writeGifErrorJSON(w, http.StatusInternalServerError, "internal", "the request could not be completed")
	}
}

func writeGifRateLimited(w http.ResponseWriter, wait time.Duration) {
	seconds := retryAfterSeconds(wait)
	w.Header().Set("Retry-After", strconv.Itoa(seconds))
	w.Header().Set("Cache-Control", "no-store")
	// The desktop WebView cannot read Retry-After (the core proxy does not
	// expose it), so the integer seconds travel in the JSON body as well.
	writeJSON(w, http.StatusTooManyRequests, map[string]any{
		"error": map[string]any{
			"code":        "rate_limited",
			"message":     "too many GIF catalogue requests",
			"retry_after": seconds,
		},
	})
}

func writeGifJSON(w http.ResponseWriter, value any) {
	w.Header().Set("Cache-Control", "no-store")
	writeJSON(w, http.StatusOK, value)
}

func writeGifErrorJSON(w http.ResponseWriter, status int, code, message string) {
	w.Header().Set("Cache-Control", "no-store")
	writeError(w, status, code, message)
}

// decodeGifBody reads a strict JSON object of at most 1 KiB with an explicit
// application/json content type. Unknown fields and trailing data are rejected.
func decodeSettingsBody(w http.ResponseWriter, r *http.Request, limit int64, target any) bool {
	w.Header().Set("Cache-Control", "no-store")
	if mediaType, _, err := mime.ParseMediaType(r.Header.Get("Content-Type")); err != nil || mediaType != "application/json" {
		writeError(w, http.StatusBadRequest, "invalid_request", "the body must be application/json")
		return false
	}
	r.Body = http.MaxBytesReader(w, r.Body, limit)
	decoder := json.NewDecoder(r.Body)
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(target); err != nil {
		writeError(w, http.StatusBadRequest, "invalid_request", "the request body is not valid JSON")
		return false
	}
	if err := decoder.Decode(&struct{}{}); !errors.Is(err, io.EOF) {
		writeError(w, http.StatusBadRequest, "invalid_request", "the request body must contain one object")
		return false
	}
	return true
}
