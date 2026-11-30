package integration

import (
	"context"
	"testing"
	"time"

	rostalkv1 "github.com/v4dikos1/RosTalk/proto/gen/go/rostalk/v1"

	"github.com/v4dikos1/RosTalk/server/internal/control"
	"github.com/v4dikos1/RosTalk/server/internal/roles"
)

// frameStream reads a test session in order and keeps every frame it saw, so a
// test can wait for one event without losing the ones before it.
type frameStream struct {
	t       *testing.T
	session *testSession
	frames  []*rostalkv1.ServerFrame
}

func newFrameStream(t *testing.T, session *testSession) *frameStream {
	return &frameStream{t: t, session: session}
}

func (s *frameStream) next() *rostalkv1.ServerFrame {
	s.t.Helper()
	frame := waitFrame(s.t, s.session)
	s.frames = append(s.frames, frame)
	return frame
}

// waitEvent returns the first event matching, reading more frames until it
// arrives.
func (s *frameStream) waitEvent(match func(*rostalkv1.Event) bool) *rostalkv1.Event {
	s.t.Helper()
	deadline := time.Now().Add(5 * time.Second)
	for {
		for _, frame := range s.frames {
			if event := frame.GetEvent(); event != nil && match(event) {
				return event
			}
		}
		if time.Now().After(deadline) {
			s.t.Fatalf("no matching event after %d frames", len(s.frames))
		}
		s.next()
	}
}

// sendAdmin writes an administrative action and reads until its reply, keeping
// the events that arrive in between.
func (s *frameStream) sendAdmin(requestID uint64, action *rostalkv1.AdminAction) *rostalkv1.AdminResult {
	s.t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	if err := writeClientFrame(ctx, s.session.conn, &rostalkv1.ClientFrame{
		RequestId: requestID,
		Payload:   &rostalkv1.ClientFrame_AdminAction{AdminAction: action},
	}); err != nil {
		s.t.Fatalf("write AdminAction: %v", err)
	}
	for {
		frame := s.next()
		if frame.GetReplyTo() == requestID {
			return requireAdminOK(s.t, frame)
		}
	}
}

func memberUpdatedFor(event *rostalkv1.Event, userID uint64) (*rostalkv1.Member, bool) {
	payload, ok := event.GetPayload().(*rostalkv1.Event_MemberUpdated)
	if !ok || payload.MemberUpdated.GetMember().GetId() != userID {
		return nil, false
	}
	return payload.MemberUpdated.GetMember(), true
}

func memberRemovedFor(event *rostalkv1.Event, userID uint64) bool {
	payload, ok := event.GetPayload().(*rostalkv1.Event_MemberRemoved)
	return ok && payload.MemberRemoved.GetUserId() == userID
}

func userLeftFor(event *rostalkv1.Event, userID uint64) bool {
	payload, ok := event.GetPayload().(*rostalkv1.Event_UserLeft)
	return ok && payload.UserLeft.GetUserId() == userID
}

func memberInSnapshot(snapshot *rostalkv1.ServerSnapshot, userID uint64) *rostalkv1.Member {
	for _, member := range snapshot.GetMembers() {
		if member.GetId() == userID {
			return member
		}
	}
	return nil
}

func userInSnapshot(snapshot *rostalkv1.ServerSnapshot, userID uint64) bool {
	for _, user := range snapshot.GetUsers() {
		if user.GetId() == userID {
			return true
		}
	}
	return false
}

// TestRosterFollowsConnectBanAndUnban is the two-client scenario of stage P35:
// the administrator sees a member who is offline, the member connects and
// becomes online, a key ban removes the member from the directory, and an
// unban brings the entry back while the user is offline.
func TestRosterFollowsConnectBanAndUnban(t *testing.T) {
	app := newTestApp(t, nil)
	addr := app.Addr().String()

	// B logs in once and leaves, so the server knows the account.
	memberIdentity, err := newTestIdentity()
	if err != nil {
		t.Fatalf("newTestIdentity: %v", err)
	}
	memberToken := inviteForRole(t, app, roles.MemberName)
	ctx, cancel := connectContext(t)
	first, err := testConnect(ctx, addr, connectOptions{
		identity:    memberIdentity,
		nickname:    "member",
		invite:      memberToken,
		fingerprint: app.TLS.FingerprintHex,
	})
	cancel()
	if err != nil {
		t.Fatalf("connect the member: %v", err)
	}
	memberID := first.welcome.GetSelfUserId()
	first.close()
	waitFor(t, func() bool { return app.Hub.Count() == 0 }, "the member stayed online")

	// The handshake stored the transport address; an IP ban is matched on it.
	stored, err := app.Store.UserByPublicKey(context.Background(), memberIdentity.pub)
	if err != nil {
		t.Fatalf("UserByPublicKey: %v", err)
	}
	if stored.LastIp != "127.0.0.1" {
		t.Fatalf("stored last_ip = %q, want the loopback address the client connected from", stored.LastIp)
	}

	admin := connectAdmin(t, app)
	adminSnapshot := admin.welcome.GetSnapshot()
	offline := memberInSnapshot(adminSnapshot, memberID)
	if offline == nil {
		t.Fatal("the offline member is missing from the administrator's roster")
	}
	if offline.GetNickname() != "member" {
		t.Fatalf("offline member nickname = %q, want member", offline.GetNickname())
	}
	if offline.GetLastSeenAtUnixMs() == 0 {
		t.Fatal("the offline member carries no last-seen time")
	}
	if userInSnapshot(adminSnapshot, memberID) {
		t.Fatal("the offline member is listed as an online user")
	}

	// B reconnects: presence arrives, the member entry stays as it is.
	memberLogin := time.Now().UnixMilli()
	reconnectCtx, reconnectCancel := connectContext(t)
	member, err := testConnect(reconnectCtx, addr, connectOptions{
		identity:    memberIdentity,
		nickname:    "member",
		fingerprint: app.TLS.FingerprintHex,
	})
	reconnectCancel()
	if err != nil {
		t.Fatalf("reconnect the member: %v", err)
	}
	t.Cleanup(member.close)

	stream := newFrameStream(t, admin)
	stream.waitEvent(func(event *rostalkv1.Event) bool {
		payload, ok := event.GetPayload().(*rostalkv1.Event_UserJoined)
		return ok && payload.UserJoined.GetUser().GetId() == memberID
	})

	// The key ban removes the online member: presence leaves and the directory
	// entry goes with it, never as an update.
	stream.sendAdmin(20, &rostalkv1.AdminAction{
		Action: &rostalkv1.AdminAction_MemberBan{MemberBan: &rostalkv1.MemberBan{
			UserId: memberID,
			Reason: "roster test",
		}},
	})
	stream.waitEvent(func(event *rostalkv1.Event) bool { return userLeftFor(event, memberID) })
	stream.waitEvent(func(event *rostalkv1.Event) bool { return memberRemovedFor(event, memberID) })
	for _, frame := range stream.frames {
		if _, updated := memberUpdatedFor(frame.GetEvent(), memberID); updated {
			t.Fatal("a banned member was announced as an update")
		}
	}

	// The unban returns the entry while the user stays offline.
	stream.sendAdmin(21, &rostalkv1.AdminAction{
		Action: &rostalkv1.AdminAction_MemberUnban{MemberUnban: &rostalkv1.MemberUnban{UserId: memberID}},
	})
	event := stream.waitEvent(func(event *rostalkv1.Event) bool {
		_, ok := memberUpdatedFor(event, memberID)
		return ok
	})
	restored, _ := memberUpdatedFor(event, memberID)
	if restored.GetNickname() != "member" {
		t.Fatalf("restored member nickname = %q, want member", restored.GetNickname())
	}
	if restored.GetLastSeenAtUnixMs() < memberLogin {
		t.Fatalf("restored last seen = %d, want at least the last login %d",
			restored.GetLastSeenAtUnixMs(), memberLogin)
	}

	// A fresh viewer agrees with the events: the member is in the directory and
	// absent from the presence list.
	viewer := connectAs(t, app, roles.MemberName, "viewer")
	viewerSnapshot := viewer.welcome.GetSnapshot()
	if memberInSnapshot(viewerSnapshot, memberID) == nil {
		t.Fatal("the unbanned member is missing from a fresh snapshot")
	}
	if userInSnapshot(viewerSnapshot, memberID) {
		t.Fatal("the offline member is listed as online in a fresh snapshot")
	}
}

// TestIPBanKeepsConnectedAccountsUntilTheyDisconnect covers the owner decision
// that an IP ban hides every account whose last login came from that address.
// A connected account keeps its presence and directory rows until its own
// session ends; an offline account is removed at once, and the unban brings
// every matching account back (stage P35).
func TestIPBanKeepsConnectedAccountsUntilTheyDisconnect(t *testing.T) {
	app := newTestApp(t, nil)
	ctx := context.Background()
	admin := connectAdmin(t, app)

	// Two accounts whose last login came from the same address. A real shared
	// address cannot be produced from one test host, so the stored value is
	// written the way the handshake would have written it.
	const banned = "198.51.100.7"
	sessions := make(map[uint64]*testSession, 2)
	for _, nickname := range []string{"first", "second"} {
		identity, err := newTestIdentity()
		if err != nil {
			t.Fatalf("newTestIdentity: %v", err)
		}
		token := inviteForRole(t, app, roles.MemberName)
		connectCtx, cancel := connectContext(t)
		session, err := testConnect(connectCtx, app.Addr().String(), connectOptions{
			identity:    identity,
			nickname:    nickname,
			invite:      token,
			fingerprint: app.TLS.FingerprintHex,
		})
		cancel()
		if err != nil {
			t.Fatalf("connect %s: %v", nickname, err)
		}
		t.Cleanup(session.close)
		sessions[session.welcome.GetSelfUserId()] = session
		if _, err := app.Store.UpsertUser(ctx, identity.pub, nickname, time.Now(), banned); err != nil {
			t.Fatalf("record the shared address of %s: %v", nickname, err)
		}
	}
	var first, second uint64
	for id := range sessions {
		if first == 0 {
			first = id
			continue
		}
		second = id
	}

	// A third account logged in from somewhere else and is offline.
	elsewhere, err := app.Store.UpsertUser(ctx, bytesOf(0x51), "elsewhere", time.Now(), "198.51.100.8")
	if err != nil {
		t.Fatalf("UpsertUser elsewhere: %v", err)
	}

	if err := app.Control.CLIBan(ctx, control.BanParams{IP: banned, Reason: "roster ip test"}); err != nil {
		t.Fatalf("CLIBan: %v", err)
	}

	// A marker action: by the time its reply arrives, every removal the ban
	// caused has been queued before it, so scanning the frames is deterministic.
	stream := newFrameStream(t, admin)
	stream.sendAdmin(30, &rostalkv1.AdminAction{
		Action: &rostalkv1.AdminAction_MemberList{MemberList: &rostalkv1.MemberListQuery{
			IncludeOffline: true,
		}},
	})
	for _, frame := range stream.frames {
		for id := range sessions {
			if userLeftFor(frame.GetEvent(), id) {
				t.Fatalf("account %d was disconnected by an IP ban", id)
			}
			if memberRemovedFor(frame.GetEvent(), id) {
				t.Fatalf("connected account %d was removed from the directory", id)
			}
		}
	}
	if _, online := app.Hub.Presence(int64(second)); !online {
		t.Fatal("the second account is no longer connected")
	}

	// A client that logs in during the ban sees the same directory the event
	// stream keeps: both connected accounts are online members.
	duringBan := connectAs(t, app, roles.MemberName, "viewer-ban")
	snapshotDuring := duringBan.welcome.GetSnapshot()
	for id := range sessions {
		if memberInSnapshot(snapshotDuring, id) == nil {
			t.Fatalf("a reconnect snapshot hides the connected account %d", id)
		}
		if !userInSnapshot(snapshotDuring, id) {
			t.Fatalf("a reconnect snapshot lists account %d as offline", id)
		}
	}

	// The first account disconnects: its own departure is the removal.
	sessions[first].close()
	stream.waitEvent(func(event *rostalkv1.Event) bool { return userLeftFor(event, first) })
	stream.waitEvent(func(event *rostalkv1.Event) bool { return memberRemovedFor(event, first) })

	// With the session gone the address ban now hides that account: a fresh
	// snapshot and the event stream agree again.
	afterLeave := connectAs(t, app, roles.MemberName, "viewer-left")
	snapshotAfterLeave := afterLeave.welcome.GetSnapshot()
	if memberInSnapshot(snapshotAfterLeave, first) != nil {
		t.Fatal("a reconnect snapshot keeps the disconnected account hidden by the ban")
	}
	if memberInSnapshot(snapshotAfterLeave, second) == nil {
		t.Fatal("a reconnect snapshot lost the still connected account")
	}

	// The unban restores every matching account, including the offline one.
	if err := app.Control.CLIUnban(ctx, 0, "", banned); err != nil {
		t.Fatalf("CLIUnban: %v", err)
	}
	stream.waitEvent(func(event *rostalkv1.Event) bool {
		_, ok := memberUpdatedFor(event, first)
		return ok
	})

	// The unban restores every matching account, including the offline one.
	if err := app.Control.CLIUnban(ctx, 0, "", banned); err != nil {
		t.Fatalf("CLIUnban: %v", err)
	}
	stream.waitEvent(func(event *rostalkv1.Event) bool {
		_, ok := memberUpdatedFor(event, first)
		return ok
	})

	// A fresh viewer sees both accounts again: the disconnected one offline,
	// the other still online.
	viewer := connectAs(t, app, roles.MemberName, "viewer")
	snapshot := viewer.welcome.GetSnapshot()
	for id := range sessions {
		member := memberInSnapshot(snapshot, id)
		if member == nil {
			t.Fatalf("account %d did not return after the IP unban", id)
		}
		wantOnline := id == second
		if userInSnapshot(snapshot, id) != wantOnline {
			t.Fatalf("account %d online = %t, want %t", id, !wantOnline, wantOnline)
		}
	}
	if memberInSnapshot(snapshot, uint64(elsewhere.ID)) == nil {
		t.Fatal("the account on another address was hidden by the IP ban")
	}
}

// bytesOf builds a filler public key for a directly created user row.
func bytesOf(fill byte) []byte {
	key := make([]byte, 32)
	for i := range key {
		key[i] = fill
	}
	return key
}
