package avatars

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"io"
)

// The server icon (stage P35) reuses the avatar pipeline: the same decoder,
// the same 256x256 re-encode, the same content-addressed directory and the
// same GET /api/v1/avatars/{hash} route. One file may be referenced by user
// rows and by the server icon at the same time, so the collector checks both.

// SetServerIcon decodes, crops and stores a new server icon. It returns the
// content hash and the hash the server used before, which the caller has to
// collect after the settings row stops pointing at it. It never touches the
// settings table: the plane owns that row and the broadcast that follows it.
//
// actorID is the caller's user id, or 0 for an API token. Tokens share one
// rate-limit bucket on purpose: a token acts as a role, not as a person.
func (s *Service) SetServerIcon(ctx context.Context, actorID int64, source io.Reader) (string, string, error) {
	if !s.allow(actorID) {
		return "", "", ErrRateLimited
	}
	select {
	case s.slots <- struct{}{}:
		defer func() { <-s.slots }()
	case <-ctx.Done():
		return "", "", ctx.Err()
	}

	processed, err := process(source)
	if err != nil {
		return "", "", err
	}
	hash := sha256.Sum256(processed)
	iconHash := hex.EncodeToString(hash[:])

	s.writeMu.Lock()
	defer s.writeMu.Unlock()

	settings, err := s.store.Settings(ctx)
	if err != nil {
		return "", "", err
	}
	if err := s.writeFile(iconHash, processed); err != nil {
		return "", "", err
	}
	return iconHash, settings.ServerIconHash, nil
}

// CollectUnreferenced deletes the file of a replaced hash once neither a user
// avatar nor the server icon references it anymore.
func (s *Service) CollectUnreferenced(ctx context.Context, avatarHash string) {
	s.writeMu.Lock()
	defer s.writeMu.Unlock()
	s.removeIfUnreferenced(ctx, avatarHash)
}
