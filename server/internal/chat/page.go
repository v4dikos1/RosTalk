package chat

import (
	"context"
	"database/sql"
	"fmt"

	"github.com/v4dikos1/RosTalk/server/internal/store/db"
)

// historyPage enriches just the visible page, without re-reading each message.
// All associations are keyed by message id, never by result order.
func (s *Service) historyPage(ctx context.Context, rows []db.ListChannelMessagesBeforeRow) ([]Message, error) {
	page := make([]Message, len(rows))
	if len(rows) == 0 {
		return page, nil
	}
	byID := make(map[int64]*Message, len(rows))
	ids := make([]int64, len(rows))
	attachments := make([]sql.NullInt64, len(rows))
	var replies []int64
	for i, row := range rows {
		m := &page[len(rows)-1-i]
		*m = Message{ID: row.ID, SenderID: row.SenderID, SenderNickname: row.SenderNickname, Body: row.Body, CreatedAt: row.CreatedAt, ChannelID: uint64(row.ChannelID.Int64), RecipientID: row.RecipientID.Int64, EditedAt: row.EditedAt.Int64}
		if row.ReplyToMessageID.Valid {
			replies = append(replies, row.ReplyToMessageID.Int64)
			m.Reply = &ReplyPreview{MessageID: uint64(row.ReplyToMessageID.Int64)}
		}
		ids[i] = row.ID
		attachments[i] = sql.NullInt64{Int64: row.ID, Valid: true}
		byID[row.ID] = m
	}
	q := s.store.Queries()
	files, err := q.PageAttachments(ctx, attachments)
	if err != nil {
		return nil, fmt.Errorf("page attachments: %w", err)
	}
	for _, f := range files {
		m := byID[f.MessageID.Int64]
		m.Attachments = append(m.Attachments, attachmentFromRow(f))
	}
	mentions, err := q.PageMentions(ctx, ids)
	if err != nil {
		return nil, fmt.Errorf("page mentions: %w", err)
	}
	for _, r := range mentions {
		m := byID[r.MessageID]
		m.MentionIDs = append(m.MentionIDs, r.UserID)
	}
	reactions, err := q.PageReactions(ctx, ids)
	if err != nil {
		return nil, fmt.Errorf("page reactions: %w", err)
	}
	// Rows arrive in insertion order. First appearance fixes the emoji order.
	positions := make(map[string]int)
	var last int64
	for _, r := range reactions {
		if last != r.MessageID {
			clear(positions)
			last = r.MessageID
		}
		m := byID[r.MessageID]
		idx, found := positions[r.Emoji]
		if !found {
			idx = len(m.Reactions)
			positions[r.Emoji] = idx
			m.Reactions = append(m.Reactions, Reaction{Emoji: r.Emoji})
		}
		m.Reactions[idx].UserIDs = append(m.Reactions[idx].UserIDs, r.UserID)
	}
	if len(replies) > 0 {
		originals, err := q.PageReplies(ctx, replies)
		if err != nil {
			return nil, fmt.Errorf("page replies: %w", err)
		}
		lookup := make(map[uint64]db.PageRepliesRow, len(originals))
		for _, r := range originals {
			lookup[uint64(r.ID)] = r
		}
		for _, m := range page {
			if m.Reply != nil {
				r := lookup[m.Reply.MessageID]
				m.Reply.SenderNickname = r.Nickname
				m.Reply.Excerpt = r.Excerpt
			}
		}
	}
	return page, nil
}
