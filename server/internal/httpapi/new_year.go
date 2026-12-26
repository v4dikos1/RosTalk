package httpapi

import (
	"context"
	"database/sql"
	"encoding/json/v2"
	"errors"
	"io"
	"mime"
	"net/http"
	"regexp"
	"strconv"
	"strings"
	"time"

	rostalkv1 "github.com/v4dikos1/RosTalk/proto/gen/go/rostalk/v1"
	"github.com/v4dikos1/RosTalk/server/internal/newyear"
)

// The New Year event routes are served by one exact dispatcher instead of the
// ServeMux: a wrong verb, a query, a percent escape or a stray segment is a
// plain 404 here and never a redirect, a 405 or an implicit HEAD.
// Only the session of the caller selects the actor.

const (
	newYearBase = "/api/v1/events/new-year"

	// Request bodies are single small JSON objects.
	newYearSmallBody  = 256
	newYearLayoutBody = 512 << 10

	// A mutation burst of 8 refills one call per second, per user.
	newYearBurst    = 8
	newYearInterval = time.Second
)

type newYearRoute int

const (
	nySupport newYearRoute = iota
	nyMe
	nyEnroll
	nyClaim
	nyLegacyWater
	nySpin
	nyTrade
	nyLayout
	nyTree
)

var newYearPeerID = regexp.MustCompile(`^[1-9][0-9]{0,18}$`)

var newYearMessages = map[string]string{
	"trade_conflict":      "there is already an open offer or too many offers",
	"event_closed":        "the New Year event is not running",
	"not_enrolled":        "join the New Year event first",
	"day_changed":         "the event day has changed",
	"already_claimed":     "today's gift is already claimed",
	"insufficient_flakes": "not enough snowflakes",
	"layout_conflict":     "the tree layout changed elsewhere",
	"catalog_conflict":    "the ornament catalogue changed elsewhere",
	"not_owned":           "an ornament is not in the inventory",
	"invalid_request":     "the request is not valid",
	"invalid_layout":      "the tree layout is not valid",
}

// Handler returns the router. With the event enabled, its paths bypass the
// ServeMux so the escaped path is inspected before any cleaning.
func (s *Server) Handler() http.Handler {
	if s.newYear == nil {
		return s.mux
	}
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if p := r.URL.Path; p == newYearBase || strings.HasPrefix(p, newYearBase+"/") {
			if suffix := strings.TrimPrefix(r.URL.EscapedPath(), newYearBase); suffix == "/catalog" || strings.HasPrefix(suffix, "/catalog/images/") {
				s.serveNewYearCatalog(w, r, suffix)
				return
			}
			s.serveNewYear(w, r)
			return
		}
		s.mux.ServeHTTP(w, r)
	})
}

var newYearImageHash = regexp.MustCompile(`^[a-f0-9]{64}$`)

func (s *Server) serveNewYearCatalog(w http.ResponseWriter, r *http.Request, suffix string) {
	p, authErr := s.requireChatUser(r)
	if authErr != nil {
		writeAPIError(w, authErr)
		return
	}
	w.Header().Set("Cache-Control", "no-store")
	if r.URL.RawQuery != "" || r.URL.ForceQuery {
		writeError(w, http.StatusNotFound, "not_found", "the endpoint does not exist")
		return
	}
	switch {
	case suffix == "/catalog" && r.Method == http.MethodGet:
		items, err := s.newYear.ListCatalog(r.Context())
		s.writeNewYear(w, items, err)
	case suffix == "/catalog" && r.Method == http.MethodPut:
		if !s.plane.SubjectCan(p.subject, rostalkv1.Permission_PERMISSION_MANAGE_SERVER, 0) {
			writeError(w, http.StatusForbidden, "permission_denied", "editing the catalogue requires manage_server")
			return
		}
		if !s.newYearAllow(p.userID) {
			writeError(w, http.StatusTooManyRequests, "rate_limited", "too many New Year requests")
			return
		}
		var body struct {
			newyear.CatalogItem
			Image          []byte                   `json:"image"`
			PreserveWeight bool                     `json:"preserveWeight"`
			Chances        *[]newyear.CatalogChance `json:"chances"`
		}
		if !decodeNewYear(w, r, 3<<20, &body) {
			return
		}
		if body.Chances != nil {
			items, err := s.newYear.SaveCatalogChances(r.Context(), *body.Chances)
			s.writeNewYear(w, items, err)
			return
		}
		item, err := s.newYear.SaveCatalogItem(r.Context(), body.CatalogItem, body.Image, body.PreserveWeight)
		s.writeNewYear(w, item, err)
	case strings.HasPrefix(suffix, "/catalog/images/") && r.Method == http.MethodGet:
		hash := strings.TrimPrefix(suffix, "/catalog/images/")
		if !newYearImageHash.MatchString(hash) {
			writeError(w, http.StatusNotFound, "not_found", "the image does not exist")
			return
		}
		data, err := s.newYear.CatalogImage(r.Context(), hash)
		if errors.Is(err, sql.ErrNoRows) {
			writeError(w, http.StatusNotFound, "not_found", "the image does not exist")
			return
		}
		if err != nil {
			s.writeNewYear(w, nil, err)
			return
		}
		w.Header().Set("Content-Type", "image/png")
		w.Header().Set("X-Content-Type-Options", "nosniff")
		w.Header().Set("Cache-Control", "private, max-age=86400, immutable")
		_, _ = w.Write(data)
	default:
		writeError(w, http.StatusNotFound, "not_found", "the endpoint does not exist")
	}
}

func matchNewYear(r *http.Request) (newYearRoute, int64, bool) {
	if r.URL.RawQuery != "" || r.URL.ForceQuery {
		return 0, 0, false
	}
	path := r.URL.EscapedPath()
	if !strings.HasPrefix(path, newYearBase+"/") {
		return 0, 0, false
	}
	suffix := strings.TrimPrefix(path, newYearBase)
	switch {
	case suffix == "/support" && r.Method == http.MethodGet:
		return nySupport, 0, true
	case suffix == "/me" && r.Method == http.MethodGet:
		return nyMe, 0, true
	case suffix == "/me/enrollment" && r.Method == http.MethodPut:
		return nyEnroll, 0, true
	case suffix == "/me/claim" && r.Method == http.MethodPost:
		return nyClaim, 0, true
	case suffix == "/me/water" && r.Method == http.MethodPost:
		return nyLegacyWater, 0, true
	case suffix == "/me/spins" && r.Method == http.MethodPost:
		return nySpin, 0, true
	case suffix == "/me/trades" && r.Method == http.MethodPost:
		return nyTrade, 0, true
	case suffix == "/me/layout" && r.Method == http.MethodPut:
		return nyLayout, 0, true
	case strings.HasPrefix(suffix, "/trees/") && r.Method == http.MethodGet:
		raw := strings.TrimPrefix(suffix, "/trees/")
		if !newYearPeerID.MatchString(raw) {
			return 0, 0, false
		}
		id, err := strconv.ParseInt(raw, 10, 64)
		return nyTree, id, err == nil
	}
	return 0, 0, false
}

func (s *Server) serveNewYear(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	route, peer, ok := matchNewYear(r)
	if !ok {
		writeError(w, http.StatusNotFound, "not_found", "the endpoint does not exist")
		return
	}
	p, authErr := s.requireChatUser(r)
	if authErr != nil {
		writeAPIError(w, authErr)
		return
	}
	if r.Method == http.MethodGet && (r.ContentLength != 0 || len(r.TransferEncoding) != 0) {
		writeNewYearError(w, newyear.ErrInvalidRequest)
		return
	}
	ctx := r.Context()
	switch route {
	case nySupport:
		writeJSON(w, http.StatusOK, s.newYear.Support())
	case nyMe:
		state, err := s.newYear.Me(ctx, p.userID)
		s.writeNewYear(w, state, err)
	case nyTree:
		if !s.newYearCanSee(ctx, p.userID, peer) {
			writeError(w, http.StatusNotFound, "not_found", "the object does not exist")
			return
		}
		tree, err := s.newYear.Tree(ctx, peer)
		s.writeNewYear(w, tree, err)
	default:
		s.serveNewYearMutation(w, r, route, p.userID)
	}
}

func (s *Server) serveNewYearMutation(w http.ResponseWriter, r *http.Request, route newYearRoute, user int64) {
	if !s.newYearAllow(user) {
		w.Header().Set("Retry-After", "1")
		writeError(w, http.StatusTooManyRequests, "rate_limited", "too many New Year requests, retry in a second")
		return
	}
	ctx := r.Context()
	switch route {
	case nyEnroll:
		var body *struct{}
		if !decodeNewYear(w, r, newYearSmallBody, &body) {
			return
		}
		if body == nil {
			writeNewYearError(w, newyear.ErrInvalidRequest)
			return
		}
		state, err := s.newYear.Enroll(ctx, user)
		s.writeNewYear(w, state, err)
	case nyClaim, nyLegacyWater:
		var body *struct {
			Day *string `json:"day"`
		}
		if !decodeNewYear(w, r, newYearSmallBody, &body) {
			return
		}
		if body == nil || body.Day == nil {
			writeNewYearError(w, newyear.ErrInvalidRequest)
			return
		}
		if route == nyLegacyWater {
			state, err := s.newYear.LegacyWater(ctx, user, *body.Day)
			s.writeNewYear(w, state, err)
			return
		}
		claim, err := s.newYear.Claim(ctx, user, *body.Day)
		s.writeNewYear(w, claim, err)
	case nySpin:
		var body *struct {
			RequestID    *string `json:"requestId"`
			IncludeDecor bool    `json:"includeDecor"`
		}
		if !decodeNewYear(w, r, newYearSmallBody, &body) {
			return
		}
		if body == nil || body.RequestID == nil {
			writeNewYearError(w, newyear.ErrInvalidRequest)
			return
		}
		spin, err := s.newYear.Spin(ctx, user, *body.RequestID, body.IncludeDecor)
		s.writeNewYear(w, spin, err)
	case nyTrade:
		var body newyear.TradeRequest
		if !decodeNewYear(w, r, 512, &body) {
			return
		}
		if body.Action != "close" && !s.newYearCanSee(ctx, user, body.Peer) {
			writeError(w, http.StatusNotFound, "not_found", "the object does not exist")
			return
		}
		state, err := s.newYear.Trade(ctx, user, body)
		s.writeNewYear(w, state, err)
	case nyLayout:
		layout, ok := decodeNewYearLayout(w, r)
		if !ok {
			return
		}
		state, err := s.newYear.SaveLayout(ctx, user, layout)
		s.writeNewYear(w, state, err)
	}
}

type newYearPlacementBody struct {
	ItemID   *string `json:"itemId"`
	X        *int64  `json:"x"`
	Y        *int64  `json:"y"`
	Scale    *int64  `json:"scale"`
	Rotation *int64  `json:"rotation"`
}

func decodeNewYearLayout(w http.ResponseWriter, r *http.Request) (newyear.Layout, bool) {
	var body *struct {
		Version    *int64                  `json:"version"`
		Background *string                 `json:"background"`
		Placements *[]newYearPlacementBody `json:"placements"`
		Decor      *int64                  `json:"decor"`
	}
	if !decodeNewYear(w, r, newYearLayoutBody, &body) {
		return newyear.Layout{}, false
	}
	if body == nil || body.Version == nil || body.Background == nil || body.Placements == nil {
		writeNewYearError(w, newyear.ErrInvalidRequest)
		return newyear.Layout{}, false
	}
	layout := newyear.Layout{Version: *body.Version, Background: *body.Background, Placements: []newyear.Placement{}, Decor: body.Decor}
	for _, p := range *body.Placements {
		if p.ItemID == nil || p.X == nil || p.Y == nil || p.Scale == nil || p.Rotation == nil {
			writeNewYearError(w, newyear.ErrInvalidRequest)
			return newyear.Layout{}, false
		}
		layout.Placements = append(layout.Placements, newyear.Placement{
			ItemID: *p.ItemID, X: *p.X, Y: *p.Y, Scale: *p.Scale, Rotation: *p.Rotation,
		})
	}
	return layout, true
}

// decodeNewYear reads exactly one JSON object of at most limit bytes. It
// writes the rejection itself and reports false.
func decodeNewYear(w http.ResponseWriter, r *http.Request, limit int64, target any) bool {
	if mediaType, _, err := mime.ParseMediaType(r.Header.Get("Content-Type")); err != nil || mediaType != "application/json" {
		writeError(w, http.StatusUnsupportedMediaType, "unsupported_media_type", "the body must be application/json")
		return false
	}
	if r.ContentLength > limit {
		writeError(w, http.StatusRequestEntityTooLarge, "file_too_large", "the request body is too large")
		return false
	}
	body, err := io.ReadAll(http.MaxBytesReader(w, r.Body, limit))
	var tooLarge *http.MaxBytesError
	if errors.As(err, &tooLarge) {
		writeError(w, http.StatusRequestEntityTooLarge, "file_too_large", "the request body is too large")
		return false
	}
	if err == nil && json.Unmarshal(body, target, json.RejectUnknownMembers(true)) == nil {
		return true
	}
	writeNewYearError(w, newyear.ErrInvalidRequest)
	return false
}

func (s *Server) writeNewYear(w http.ResponseWriter, value any, err error) {
	if err == nil {
		writeJSON(w, http.StatusOK, value)
		return
	}
	var rule newyear.RuleError
	if errors.As(err, &rule) {
		writeNewYearError(w, rule)
		return
	}
	s.logger.Error("New Year request failed", "code", "internal")
	writeError(w, http.StatusInternalServerError, "internal", "the request could not be completed")
}

func writeNewYearError(w http.ResponseWriter, rule newyear.RuleError) {
	status := http.StatusConflict
	if rule == newyear.ErrInvalidRequest || rule == newyear.ErrInvalidLayout {
		status = http.StatusBadRequest
	}
	writeError(w, status, string(rule), newYearMessages[string(rule)])
}

func (s *Server) newYearCanSee(ctx context.Context, viewer, target int64) bool {
	if viewer == target {
		return true
	}
	return s.newYearVisible != nil && s.newYearVisible(ctx, viewer, target)
}

func (s *Server) newYearAllow(user int64) bool {
	now := s.now()
	s.newYearMu.Lock()
	defer s.newYearMu.Unlock()
	if s.newYearBuckets == nil {
		s.newYearBuckets = make(map[int64]*newYearBucket)
	}
	bucket, ok := s.newYearBuckets[user]
	if !ok {
		bucket = &newYearBucket{tokens: newYearBurst, last: now}
		s.newYearBuckets[user] = bucket
	}
	if elapsed := now.Sub(bucket.last); elapsed > 0 {
		bucket.tokens = min(newYearBurst, bucket.tokens+elapsed.Seconds()/newYearInterval.Seconds())
	}
	bucket.last = now
	if len(s.newYearBuckets) > 1024 {
		for id, entry := range s.newYearBuckets {
			// Past the refill time an entry equals a fresh one.
			if id != user && now.Sub(entry.last) > newYearBurst*newYearInterval {
				delete(s.newYearBuckets, id)
			}
		}
	}
	if bucket.tokens < 1 {
		return false
	}
	bucket.tokens--
	return true
}

type newYearBucket struct {
	tokens float64
	last   time.Time
}
