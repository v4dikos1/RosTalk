package state

import (
	"testing"

	rostalkv1 "github.com/v4dikos1/RosTalk/proto/gen/go/rostalk/v1"
)

// closedVisibility hides every channel from every viewer, so the hub's event
// filter has something to reject.
type closedVisibility struct{}

func (closedVisibility) CanView(int64, uint64) bool { return false }

// TestMemberEventsReachViewersOfHiddenChannels pins the roster rule of stage
// P35: the member directory is visible to every member, so its two events are
// not filtered by channel visibility, unlike user and channel events.
func TestMemberEventsReachViewersOfHiddenChannels(t *testing.T) {
	hub := NewHub(Config{Channels: fakeChannels{}, QueueSize: 1024, Visibility: closedVisibility{}})
	transport := newFakeTransport()
	session := newTestSession(t, 1, "alice", false, transport)
	if _, err := hub.Register(session); err != nil {
		t.Fatalf("register: %v", err)
	}
	mustWelcome(t, hub, session)
	waitFrames(t, transport, 1)

	hub.Broadcast(
		&rostalkv1.Event{Payload: &rostalkv1.Event_MemberUpdated{MemberUpdated: &rostalkv1.MemberUpdated{
			Member: &rostalkv1.Member{Id: 7, Nickname: "offline", LastSeenAtUnixMs: 42},
		}}},
		&rostalkv1.Event{Payload: &rostalkv1.Event_MemberRemoved{MemberRemoved: &rostalkv1.MemberRemoved{
			UserId: 7,
		}}},
	)

	frames := waitFrames(t, transport, 3)
	updated := frames[1].GetEvent().GetMemberUpdated()
	if updated == nil || updated.GetMember().GetId() != 7 || updated.GetMember().GetLastSeenAtUnixMs() != 42 {
		t.Fatalf("second frame = %v, want member_updated for 7", frames[1].GetEvent().GetPayload())
	}
	removed := frames[2].GetEvent().GetMemberRemoved()
	if removed == nil || removed.GetUserId() != 7 {
		t.Fatalf("third frame = %v, want member_removed for 7", frames[2].GetEvent().GetPayload())
	}
}
