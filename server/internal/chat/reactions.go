package chat

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"time"

	rostalkv1 "github.com/v4dikos1/RosTalk/proto/gen/go/rostalk/v1"

	"github.com/v4dikos1/RosTalk/server/internal/store/db"
)

const (
	// MaxReactionKinds bounds how many different emoji one message may carry.
	MaxReactionKinds = 20
	// MaxReactionUserIDs bounds the user ids carried per reaction on the wire.
	// Reaction.count stays authoritative when more users chose the emoji.
	MaxReactionUserIDs = 100
	// reactionBurst and reactionInterval define the reaction limiter: a burst
	// of ten toggles, then one every 250 ms. Unlike typing, an excess reaction
	// is reported: the user asked for a change and must see that it did not
	// happen.
	reactionBurst    = 10
	reactionInterval = 250 * time.Millisecond
	// maxReactionEmojiBytes bounds one emoji sequence. The column CHECK counts
	// characters; the service checks UTF-8 bytes, the stricter limit.
	maxReactionEmojiBytes = 32
)

// ErrInvalidReaction means the value is not an emoji sequence.
var ErrInvalidReaction = errors.New("chat: the reaction is not an emoji")

// ErrTooManyReactions means the message already carries MaxReactionKinds
// different emoji; a new kind would make its reaction row unbounded.
var ErrTooManyReactions = errors.New("chat: the message already has 20 different reactions")

// Reaction is one emoji on a message with the users who chose it.
type Reaction struct {
	Emoji   string
	UserIDs []int64
}

// PublicUserIDs returns the ids that fit on the wire. The order is the order
// in which the users reacted; count is carried separately and stays exact.
func (r Reaction) PublicUserIDs() []uint64 {
	ids := r.UserIDs
	if len(ids) > MaxReactionUserIDs {
		ids = ids[:MaxReactionUserIDs]
	}
	out := make([]uint64, 0, len(ids))
	for _, id := range ids {
		if id > 0 {
			out = append(out, uint64(id))
		}
	}
	return out
}

// Proto converts a reaction to the wire form.
func (r Reaction) Proto() *rostalkv1.Reaction {
	return &rostalkv1.Reaction{
		Emoji:   r.Emoji,
		Count:   uint32(len(r.UserIDs)),
		UserIds: r.PublicUserIDs(),
	}
}

// React adds or removes the caller's reaction on a message.
//
// The caller must see the conversation and be allowed to send in it: a
// read-only channel has no reactions, and a direct message belongs to its two
// participants. Every refusal is ErrNotFound so a stranger cannot probe which
// messages exist.
//
// The operation is idempotent: adding an existing reaction or removing an
// absent one changes nothing and sends no event. reactMu serialises
// "write, read the full list, enqueue it", so every recipient sees the lists in
// the same order and never a partial one. The event carries the whole list, so
// a client simply replaces its copy.
func (s *Service) React(ctx context.Context, userID, messageID int64, emoji string, add bool) error {
	if !validReactionEmoji(emoji) {
		return ErrInvalidReaction
	}
	row, err := s.store.Queries().GetMessage(ctx, messageID)
	if err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return ErrNotFound
		}
		return fmt.Errorf("get message for a reaction: %w", err)
	}
	conversation, err := s.reactionConversation(ctx, userID, row)
	if err != nil {
		return err
	}
	if !s.allowReaction(userID) {
		return ErrRateLimited
	}

	s.reactMu.Lock()
	defer s.reactMu.Unlock()

	changed := false
	now := s.now().UnixMilli()
	err = s.store.InTx(ctx, func(q *db.Queries) error {
		if add {
			inserted, insertErr := q.InsertReaction(ctx, db.InsertReactionParams{
				MessageID: messageID,
				UserID:    userID,
				Emoji:     emoji,
				CreatedAt: now,
			})
			if insertErr != nil {
				return fmt.Errorf("insert reaction: %w", insertErr)
			}
			if inserted == 0 {
				return nil
			}
			kinds, countErr := q.CountReactionKinds(ctx, messageID)
			if countErr != nil {
				return fmt.Errorf("count reaction kinds: %w", countErr)
			}
			if kinds > MaxReactionKinds {
				// Roll back the insert: a new kind is what would exceed the
				// limit, and the caller sees a plain invalid request.
				return ErrTooManyReactions
			}
			changed = true
			return nil
		}
		removed, deleteErr := q.DeleteReaction(ctx, db.DeleteReactionParams{
			MessageID: messageID,
			UserID:    userID,
			Emoji:     emoji,
		})
		if deleteErr != nil {
			return fmt.Errorf("delete reaction: %w", deleteErr)
		}
		changed = removed > 0
		return nil
	})
	if err != nil {
		return err
	}
	if !changed {
		return nil
	}

	reactions, err := s.loadReactions(ctx, messageID)
	if err != nil {
		return err
	}
	protoReactions := make([]*rostalkv1.Reaction, 0, len(reactions))
	for _, reaction := range reactions {
		protoReactions = append(protoReactions, reaction.Proto())
	}
	channelID := uint64(0)
	if row.ChannelID.Valid {
		channelID = uint64(row.ChannelID.Int64)
	}
	recipientID := int64(0)
	if row.RecipientID.Valid {
		recipientID = row.RecipientID.Int64
	}
	event := &rostalkv1.Event{
		Payload: &rostalkv1.Event_ReactionsUpdated{ReactionsUpdated: &rostalkv1.ReactionsUpdated{
			MessageId:   uint64(row.ID),
			ChannelId:   channelID,
			SenderId:    uint64(row.SenderID),
			RecipientId: uint64(recipientID),
			Reactions:   protoReactions,
		}},
	}
	for _, recipient := range s.recipients(conversation, userID) {
		_ = s.hub.SendToUser(recipient, event)
	}
	return nil
}

// reactionConversation derives the conversation of a stored message for the
// viewer and checks the rights a reaction needs. Every failure is ErrNotFound:
// the existence of a message must not leak to somebody who cannot see it.
func (s *Service) reactionConversation(ctx context.Context, userID int64, row db.Message) (Conversation, error) {
	if row.ChannelID.Valid {
		conversation := Conversation{ChannelID: uint64(row.ChannelID.Int64)}
		if err := s.requireView(ctx, userID, conversation); err != nil {
			return Conversation{}, ErrNotFound
		}
		if err := s.requireSend(ctx, userID, conversation); err != nil {
			return Conversation{}, ErrNotFound
		}
		return conversation, nil
	}
	// A direct message belongs to its two participants only.
	if row.SenderID != userID &&
		(!row.RecipientID.Valid || row.RecipientID.Int64 != userID) {
		return Conversation{}, ErrNotFound
	}
	peer := row.SenderID
	if peer == userID {
		peer = row.RecipientID.Int64
	}
	conversation := Conversation{PeerID: peer}
	if err := s.requireSend(ctx, userID, conversation); err != nil {
		return Conversation{}, ErrNotFound
	}
	return conversation, nil
}

// loadReactions groups the rows of one message into ordered reactions. The
// query orders by the first use of each emoji and then by reaction time, so the
// grouping preserves both orders.
func (s *Service) loadReactions(ctx context.Context, messageID int64) ([]Reaction, error) {
	rows, err := s.store.Queries().ListMessageReactions(ctx, messageID)
	if err != nil {
		return nil, fmt.Errorf("list message reactions: %w", err)
	}
	out := make([]Reaction, 0, 4)
	position := make(map[string]int, 4)
	for _, row := range rows {
		index, ok := position[row.Emoji]
		if !ok {
			index = len(out)
			position[row.Emoji] = index
			out = append(out, Reaction{Emoji: row.Emoji})
		}
		out[index].UserIDs = append(out[index].UserIDs, row.UserID)
	}
	return out, nil
}

// allowReaction is the per-user reaction token bucket. Its buckets are separate
// from messages and typing so neither feature can silence another.
func (s *Service) allowReaction(userID int64) bool {
	now := s.now()
	s.limitMu.Lock()
	defer s.limitMu.Unlock()
	current, ok := s.reactionBuckets[userID]
	if !ok {
		current = &bucket{tokens: reactionBurst, last: now}
		s.reactionBuckets[userID] = current
	}
	elapsed := now.Sub(current.last)
	if elapsed > 0 {
		current.tokens += elapsed.Seconds() / reactionInterval.Seconds()
		if current.tokens > reactionBurst {
			current.tokens = reactionBurst
		}
	}
	current.last = now
	if current.tokens < 1 {
		return false
	}
	current.tokens -= 1
	if len(s.reactionBuckets) > 1024 {
		for id, entry := range s.reactionBuckets {
			if now.Sub(entry.last) > time.Minute {
				delete(s.reactionBuckets, id)
			}
		}
	}
	return true
}

// validReactionEmoji reports whether value is one emoji sequence and fits the
// 32-byte limit. The standard library has no Extended_Pictographic table, so
// this mirrors its ranges: pictographs, the symbols and Dingbats blocks, flags
// (a pair of regional indicators), keycaps and the joiners/modifiers they use.
// Anything with letters, markup or arbitrary text is rejected.
func validReactionEmoji(value string) bool {
	if value == "" || len(value) > maxReactionEmojiBytes {
		return false
	}
	pictographic := false
	regional := 0
	keycapBase := false
	keycap := false
	for _, r := range value {
		switch {
		case r == 0x200D || r == 0xFE0F:
			// Zero-width joiner and the emoji presentation selector.
		case r >= 0x1F3FB && r <= 0x1F3FF:
			// Skin-tone modifiers.
		case r >= 0x1F1E6 && r <= 0x1F1FF:
			// Regional indicators; a flag is a pair of them.
			regional++
		case r >= 0x1F000 && r <= 0x1FAFF:
			pictographic = true
		case r >= 0x2600 && r <= 0x27BF:
			// Miscellaneous symbols and Dingbats carry many emoji.
			pictographic = true
		case r >= 0x2190 && r <= 0x21FF, r >= 0x2300 && r <= 0x23FF,
			r >= 0x25A0 && r <= 0x25FF, r >= 0x2900 && r <= 0x297F,
			r >= 0x2B00 && r <= 0x2BFF:
			// Arrows, media controls, geometric shapes and the other blocks
			// whose emoji codepoints are Extended_Pictographic.
			pictographic = true
		case r == 0x00A9, r == 0x00AE, r == 0x2122, r == 0x2139,
			r == 0x3030, r == 0x303D, r == 0x3297, r == 0x3299:
			pictographic = true
		case r >= '0' && r <= '9', r == '#', r == '*':
			// Keycap bases; they only count with the enclosing mark below.
			keycapBase = true
		case r == 0x20E3:
			keycap = keycapBase
		default:
			return false
		}
	}
	return pictographic || keycap || regional == 2
}
