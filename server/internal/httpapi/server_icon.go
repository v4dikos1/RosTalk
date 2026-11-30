package httpapi

import (
	"net/http"

	rostalkv1 "github.com/v4dikos1/RosTalk/proto/gen/go/rostalk/v1"

	"github.com/v4dikos1/RosTalk/server/internal/avatars"
)

// The server icon (stage P35) is one picture for the whole server. It reuses
// the avatar pipeline: the bytes are stored by content hash in the same
// directory and read through GET /api/v1/avatars/{hash}, so a client needs no
// new read route and can cache the picture forever.
//
// Both user sessions and API tokens may change it: a token acts as a role
// (ADR 0020), and the owner's decision for P35 is that the same manage_server
// check applies to both. The permission check happens here and is answered by
// control.Plane.SubjectCan, so httpapi still implements no permission rule.

func (s *Server) handleServerIconSet(w http.ResponseWriter, r *http.Request) {
	p, authErr := s.authenticate(r)
	if authErr != nil {
		writeAPIError(w, authErr)
		return
	}
	if !s.plane.SubjectCan(p.subject, rostalkv1.Permission_PERMISSION_MANAGE_SERVER, 0) {
		writeError(w, http.StatusForbidden, "permission_denied", "changing the server icon requires manage_server")
		return
	}
	r.Body = http.MaxBytesReader(w, r.Body, avatars.MaxBytes+1)
	hash, previous, err := s.avatars.SetServerIcon(r.Context(), p.userID, r.Body)
	if err != nil {
		writeAvatarError(w, err)
		return
	}
	if err := s.plane.SetServerIconHash(r.Context(), hash); err != nil {
		// The bytes are stored but nothing references them: drop the orphan so
		// an unsaved icon does not stay on disk.
		s.avatars.CollectUnreferenced(r.Context(), hash)
		writeAPIError(w, s.mapError(err))
		return
	}
	s.avatars.CollectUnreferenced(r.Context(), previous)
	s.auditAvatar(r.Context(), p, "server.icon_update", 0, "sha256="+hash)
	writeJSON(w, http.StatusOK, map[string]any{"iconHash": hash})
}

func (s *Server) handleServerIconClear(w http.ResponseWriter, r *http.Request) {
	p, authErr := s.authenticate(r)
	if authErr != nil {
		writeAPIError(w, authErr)
		return
	}
	if !s.plane.SubjectCan(p.subject, rostalkv1.Permission_PERMISSION_MANAGE_SERVER, 0) {
		writeError(w, http.StatusForbidden, "permission_denied", "clearing the server icon requires manage_server")
		return
	}
	previous := s.plane.Settings().ServerIconHash
	if err := s.plane.SetServerIconHash(r.Context(), ""); err != nil {
		writeAPIError(w, s.mapError(err))
		return
	}
	s.avatars.CollectUnreferenced(r.Context(), previous)
	details := ""
	if previous != "" {
		details = "sha256=" + previous
	}
	s.auditAvatar(r.Context(), p, "server.icon_clear", 0, details)
	w.WriteHeader(http.StatusNoContent)
}
