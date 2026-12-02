package chat

import (
	"context"
	"time"

	rostalkv1 "github.com/v4dikos1/RosTalk/proto/gen/go/rostalk/v1"
)

const (
	// typingBurst and typingInterval define the typing limiter: a short burst
	// for "started" and "stopped" flips, then one frame per second. Excess
	// frames are dropped without an error, because a typing indicator is
	// advisory and its receiver already has an expiry timer.
	typingBurst    = 3
	typingInterval = time.Second
	// typingExpiresInMs is how long a receiver keeps the indicator after the
	// last frame. The client owns the timer; the server stores nothing.
	typingExpiresInMs = 6000
)

// Typing tells a conversation that the caller is typing or stopped.
//
// Nothing is stored and nothing is replayed: the event goes to the online
// participants of the conversation except the author. A direct conversation
// therefore reaches only the peer, and a channel reaches everyone who may see
// it. The caller needs the same rights as for sending a message, so a read-only
// channel has no typing indicators. Excess frames (burst 3, one per second)
// return nil without a broadcast; the client is not told.
func (s *Service) Typing(ctx context.Context, userID int64, conv Conversation, typing bool) error {
	if err := s.requireSend(ctx, userID, conv); err != nil {
		return err
	}
	if !s.allowTyping(userID) {
		return nil
	}
	update := &rostalkv1.TypingUpdated{
		UserId:      uint64(userID),
		ChannelId:   conv.ChannelID,
		Typing:      typing,
		ExpiresInMs: typingExpiresInMs,
	}
	if conv.IsDM() {
		// The peer sees the author as the other participant of the direct
		// conversation; the event never carries the receiver as the peer.
		update.PeerUserId = uint64(userID)
	}
	event := &rostalkv1.Event{
		Payload: &rostalkv1.Event_TypingUpdated{TypingUpdated: update},
	}
	for _, recipient := range s.recipients(conv, userID) {
		if recipient == userID {
			continue
		}
		_ = s.hub.SendToUser(recipient, event)
	}
	return nil
}

// allowTyping is the per-user typing token bucket. Its buckets are separate
// from the message limiter: typing must not spend the send budget, and a chatty
// typist must not be silenced by a message burst.
func (s *Service) allowTyping(userID int64) bool {
	now := s.now()
	s.limitMu.Lock()
	defer s.limitMu.Unlock()
	current, ok := s.typingBuckets[userID]
	if !ok {
		current = &bucket{tokens: typingBurst, last: now}
		s.typingBuckets[userID] = current
	}
	elapsed := now.Sub(current.last)
	if elapsed > 0 {
		current.tokens += elapsed.Seconds() / typingInterval.Seconds()
		if current.tokens > typingBurst {
			current.tokens = typingBurst
		}
	}
	current.last = now
	if current.tokens < 1 {
		return false
	}
	current.tokens -= 1
	// Keep the map bounded like the send limiter does.
	if len(s.typingBuckets) > 1024 {
		for id, entry := range s.typingBuckets {
			if now.Sub(entry.last) > time.Minute {
				delete(s.typingBuckets, id)
			}
		}
	}
	return true
}
