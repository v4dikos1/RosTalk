package httpapi

import (
	"encoding/json"
	"strings"
	"testing"

	"github.com/v4dikos1/RosTalk/server/internal/chat"
)

// TestMessageJSONIncludesReactions guards the HTTP shape of stage P39: history
// and the JSON Lines export carry reactions with an authoritative count and the
// (possibly truncated) user ids.
func TestMessageJSONIncludesReactions(t *testing.T) {
	message := chat.Message{
		ID:        42,
		ChannelID: 7,
		SenderID:  3,
		Body:      "hello",
		Reactions: []chat.Reaction{
			{Emoji: "👍", UserIDs: []int64{4, 5}},
			{Emoji: "🔥", UserIDs: []int64{6}},
		},
	}
	payload := messageToJSON(message)
	if len(payload.Reactions) != 2 {
		t.Fatalf("reactions = %d, want 2", len(payload.Reactions))
	}
	if payload.Reactions[0].Emoji != "👍" || payload.Reactions[0].Count != 2 ||
		len(payload.Reactions[0].UserIDs) != 2 || payload.Reactions[0].UserIDs[1] != 5 {
		t.Fatalf("first reaction = %+v", payload.Reactions[0])
	}

	body, err := json.Marshal(payload)
	if err != nil {
		t.Fatalf("marshal: %v", err)
	}
	var decoded struct {
		Reactions []struct {
			Emoji   string   `json:"emoji"`
			Count   uint32   `json:"count"`
			UserIDs []uint64 `json:"userIds"`
		} `json:"reactions"`
	}
	if err := json.Unmarshal(body, &decoded); err != nil {
		t.Fatalf("unmarshal: %v", err)
	}
	if len(decoded.Reactions) != 2 || decoded.Reactions[0].Emoji != "👍" ||
		decoded.Reactions[0].Count != 2 || len(decoded.Reactions[0].UserIDs) != 2 {
		t.Fatalf("JSON reactions = %+v", decoded.Reactions)
	}
}

// TestMessageJSONOmitsEmptyReactions keeps the JSON Lines export of a message
// without reactions byte-for-byte compatible with the previous release.
func TestMessageJSONOmitsEmptyReactions(t *testing.T) {
	body, err := json.Marshal(messageToJSON(chat.Message{ID: 1}))
	if err != nil {
		t.Fatalf("marshal: %v", err)
	}
	if strings.Contains(string(body), `"reactions"`) {
		t.Fatalf("empty reactions are not omitted: %s", body)
	}
}

// TestMessageJSONTruncatesReactionUsers checks the 100-id wire limit: count
// stays exact while the id list is shorter.
func TestMessageJSONTruncatesReactionUsers(t *testing.T) {
	ids := make([]int64, chat.MaxReactionUserIDs+1)
	for index := range ids {
		ids[index] = int64(index + 1)
	}
	payload := messageToJSON(chat.Message{
		Reactions: []chat.Reaction{{Emoji: "👍", UserIDs: ids}},
	})
	reaction := payload.Reactions[0]
	if reaction.Count != chat.MaxReactionUserIDs+1 {
		t.Fatalf("count = %d, want %d", reaction.Count, chat.MaxReactionUserIDs+1)
	}
	if len(reaction.UserIDs) != chat.MaxReactionUserIDs {
		t.Fatalf("userIds = %d, want %d", len(reaction.UserIDs), chat.MaxReactionUserIDs)
	}
}
