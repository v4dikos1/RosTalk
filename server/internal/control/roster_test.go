package control

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"testing"
	"time"

	rostalkv1 "github.com/v4dikos1/RosTalk/proto/gen/go/rostalk/v1"
	"google.golang.org/protobuf/proto"

	"github.com/v4dikos1/RosTalk/server/internal/perms"
	"github.com/v4dikos1/RosTalk/server/internal/roles"
	"github.com/v4dikos1/RosTalk/server/internal/state"
	"github.com/v4dikos1/RosTalk/server/internal/store"
	"github.com/v4dikos1/RosTalk/server/internal/store/db"
)

// memberRecord is a user row created before a test, the way a previous login
// would have left it.
type memberRecord struct {
	ID  int64
	Key []byte
}

// createMember inserts a user with its last login time and address, and gives
// it the Member role so the roster carries at least one role id.
func (f *planeFixture) createMember(t *testing.T, nickname string, lastSeen time.Time, ip string) memberRecord {
	t.Helper()
	key := sha256.Sum256([]byte(nickname))
	ctx := context.Background()
	if _, err := f.store.UpsertUser(ctx, key[:], nickname, lastSeen, ip); err != nil {
		t.Fatalf("UpsertUser %s: %v", nickname, err)
	}
	user, err := f.store.UserByPublicKey(ctx, key[:])
	if err != nil {
		t.Fatalf("UserByPublicKey %s: %v", nickname, err)
	}
	member, ok := f.roles.RoleByName(roles.MemberName)
	if !ok {
		t.Fatal("the Member role is missing")
	}
	if err := f.roles.Assign(ctx, roles.System, user.ID, member.ID); err != nil {
		t.Fatalf("assign Member to %d: %v", user.ID, err)
	}
	return memberRecord{ID: user.ID, Key: key[:]}
}

// snapshotMembers builds the roster the way the hub does on Welcome.
func snapshotMembers(t *testing.T, f *planeFixture, session *state.Session) []*rostalkv1.Member {
	t.Helper()
	snapshot := f.plane.Snapshot(session, f.hub.SnapshotUsers(),
		f.plane.PrepareSnapshot(context.Background(), session))
	return snapshot.GetMembers()
}

func memberIDs(members []*rostalkv1.Member) []uint64 {
	ids := make([]uint64, 0, len(members))
	for _, member := range members {
		ids = append(ids, member.GetId())
	}
	return ids
}

func findMember(members []*rostalkv1.Member, id uint64) *rostalkv1.Member {
	for _, member := range members {
		if member.GetId() == id {
			return member
		}
	}
	return nil
}

// countMemberEvent counts roster events of one kind for one user.
func countMemberEvent(frames []*rostalkv1.ServerFrame, kind string, userID uint64) int {
	count := 0
	for _, frame := range frames {
		switch payload := frame.GetEvent().GetPayload().(type) {
		case *rostalkv1.Event_MemberUpdated:
			if kind == "updated" && payload.MemberUpdated.GetMember().GetId() == userID {
				count++
			}
		case *rostalkv1.Event_MemberRemoved:
			if kind == "removed" && payload.MemberRemoved.GetUserId() == userID {
				count++
			}
		}
	}
	return count
}

// countUserLeft counts UserLeft events for one user.
func countUserLeft(frames []*rostalkv1.ServerFrame, userID uint64) int {
	count := 0
	for _, frame := range frames {
		if payload, ok := frame.GetEvent().GetPayload().(*rostalkv1.Event_UserLeft); ok &&
			payload.UserLeft.GetUserId() == userID {
			count++
		}
	}
	return count
}

// countUserUpdated counts UserUpdated events for one user; a viewer outside the
// user's channel must not receive any.
func countUserUpdated(frames []*rostalkv1.ServerFrame, userID uint64) int {
	count := 0
	for _, frame := range frames {
		if payload, ok := frame.GetEvent().GetPayload().(*rostalkv1.Event_UserUpdated); ok &&
			payload.UserUpdated.GetUser().GetId() == userID {
			count++
		}
	}
	return count
}

// lastMemberUpdated returns the newest roster entry announced for a user.
func lastMemberUpdated(frames []*rostalkv1.ServerFrame, userID uint64) *rostalkv1.Member {
	var found *rostalkv1.Member
	for _, frame := range frames {
		if payload, ok := frame.GetEvent().GetPayload().(*rostalkv1.Event_MemberUpdated); ok &&
			payload.MemberUpdated.GetMember().GetId() == userID {
			found = payload.MemberUpdated.GetMember()
		}
	}
	return found
}

func hasRoleID(member *rostalkv1.Member, roleID int64) bool {
	for _, id := range member.GetRoleIds() {
		if id == uint64(roleID) {
			return true
		}
	}
	return false
}

func TestSnapshotListsEveryNonBannedMemberNewestFirst(t *testing.T) {
	fixture := newPlaneFixture(t)
	// Users 1 and 2 exist since 1_700_000_000 (fixture); a third logged in later.
	later := fixture.createMember(t, "later", time.Unix(1_700_100_000, 0), "")

	transport := newQueueTransport()
	self := fixture.start(t, transport, 1, false)
	members := snapshotMembers(t, fixture, self)

	got := memberIDs(members)
	want := []uint64{uint64(later.ID), 1, 2}
	if len(got) != len(want) {
		t.Fatalf("members = %v, want %v", got, want)
	}
	for i := range want {
		if got[i] != want[i] {
			t.Fatalf("members = %v, want %v (last seen descending)", got, want)
		}
	}
	memberRole, ok := fixture.roles.RoleByName(roles.MemberName)
	if !ok {
		t.Fatal("the Member role is missing")
	}
	first := findMember(members, 1)
	if !hasRoleID(first, memberRole.ID) {
		t.Fatalf("member 1 carries roles %v, want the Member role", first.GetRoleIds())
	}
	if !hasRoleID(findMember(members, uint64(later.ID)), memberRole.ID) {
		t.Fatal("the later member carries no role")
	}
	if got := first.GetNickname(); got != "user1" {
		t.Fatalf("member 1 nickname = %q, want user1", got)
	}
	if got, want := first.GetLastSeenAtUnixMs(), time.Unix(1_700_000_000, 0).UnixMilli(); got != want {
		t.Fatalf("member 1 last seen = %d, want the stored login time %d", got, want)
	}
}

func TestSnapshotHidesBannedMembersAndKeepsExpiredBans(t *testing.T) {
	fixture := newPlaneFixture(t)
	ctx := context.Background()
	now := time.Now()
	banned := fixture.createMember(t, "banned", now, "")
	ipBanned := fixture.createMember(t, "ip-banned", now, "198.51.100.9")
	expiredKey := fixture.createMember(t, "expired-key", now, "")
	expiredIP := fixture.createMember(t, "expired-ip", now, "203.0.113.6")
	noAddress := fixture.createMember(t, "no-address", now, "")

	past := now.Add(-time.Hour)
	if err := fixture.store.AddBan(ctx, store.BanOptions{PublicKey: banned.Key}); err != nil {
		t.Fatalf("ban key: %v", err)
	}
	if err := fixture.store.AddBan(ctx, store.BanOptions{IP: "198.51.100.9"}); err != nil {
		t.Fatalf("ban address: %v", err)
	}
	if err := fixture.store.AddBan(ctx, store.BanOptions{PublicKey: expiredKey.Key, ExpiresAt: &past}); err != nil {
		t.Fatalf("expired key ban: %v", err)
	}
	if err := fixture.store.AddBan(ctx, store.BanOptions{IP: "203.0.113.6", ExpiresAt: &past}); err != nil {
		t.Fatalf("expired address ban: %v", err)
	}
	// A ban on an address nobody stored must never match the empty column.
	if err := fixture.store.AddBan(ctx, store.BanOptions{IP: "203.0.113.7"}); err != nil {
		t.Fatalf("ban unused address: %v", err)
	}

	transport := newQueueTransport()
	self := fixture.start(t, transport, 1, false)
	members := snapshotMembers(t, fixture, self)

	if findMember(members, uint64(banned.ID)) != nil {
		t.Fatal("a key-banned member is still in the roster")
	}
	if findMember(members, uint64(ipBanned.ID)) != nil {
		t.Fatal("an IP-banned member is still in the roster")
	}
	if findMember(members, uint64(expiredKey.ID)) == nil {
		t.Fatal("an expired key ban hid the member")
	}
	if findMember(members, uint64(expiredIP.ID)) == nil {
		t.Fatal("an expired address ban hid the member")
	}
	if findMember(members, uint64(noAddress.ID)) == nil {
		t.Fatal("an empty last_ip was matched by an address ban")
	}
}

func TestDisconnectWritesLastSeenAndAnnouncesTheMember(t *testing.T) {
	fixture := newPlaneFixture(t)
	observerTransport := newQueueTransport()
	fixture.start(t, observerTransport, 2, true)
	leaverTransport := newQueueTransport()
	fixture.start(t, leaverTransport, 1, false)

	before := time.Now().UnixMilli()
	if err := leaverTransport.Close(); err != nil {
		t.Fatalf("close the leaver: %v", err)
	}

	frames := waitForFrames(t, observerTransport, func(frames []*rostalkv1.ServerFrame) bool {
		return countMemberEvent(frames, "updated", 1) >= 1
	})
	member := lastMemberUpdated(frames, 1)
	if member == nil {
		t.Fatal("no member_updated for the leaver")
	}
	if member.GetLastSeenAtUnixMs() < before {
		t.Fatalf("announced last seen = %d, want at least %d", member.GetLastSeenAtUnixMs(), before)
	}
	if countMemberEvent(frames, "removed", 1) != 0 {
		t.Fatal("a member who merely disconnected was removed from the directory")
	}

	user, err := fixture.store.UserByID(context.Background(), 1)
	if err != nil {
		t.Fatalf("UserByID: %v", err)
	}
	if user.LastSeenAt < before {
		t.Fatalf("stored last seen = %d, want at least %d", user.LastSeenAt, before)
	}
}

func TestBanOfAnOnlineMemberEmitsUserLeftAndMemberRemovedOnly(t *testing.T) {
	fixture := newPlaneFixture(t)
	observerTransport := newQueueTransport()
	observer := fixture.start(t, observerTransport, 2, true)
	memberTransport := newQueueTransport()
	fixture.start(t, memberTransport, 1, false)

	admin := actor{subject: fixture.roles.Subject(2), userID: 2, name: "user2"}
	if _, err := fixture.plane.adminBan(context.Background(), admin, &rostalkv1.MemberBan{UserId: 1}); err != nil {
		t.Fatalf("ban: %v", err)
	}

	frames := waitForFrames(t, observerTransport, func(frames []*rostalkv1.ServerFrame) bool {
		return countUserLeft(frames, 1) >= 1 && countMemberEvent(frames, "removed", 1) >= 1
	})
	if got := countMemberEvent(frames, "removed", 1); got != 1 {
		t.Fatalf("member_removed for the banned user = %d, want exactly 1", got)
	}
	if countMemberEvent(frames, "updated", 1) != 0 {
		t.Fatal("a banned member was announced as updated")
	}

	if members := snapshotMembers(t, fixture, observer); findMember(members, 1) != nil {
		t.Fatal("the banned member is still in the roster")
	}
}

func TestBanAndUnbanOfAnOfflineMemberAnnounceTheRoster(t *testing.T) {
	fixture := newPlaneFixture(t)
	ctx := context.Background()
	observerTransport := newQueueTransport()
	observer := fixture.start(t, observerTransport, 2, true)
	admin := actor{subject: fixture.roles.Subject(2), userID: 2, name: "user2"}

	if _, err := fixture.plane.adminBan(ctx, admin, &rostalkv1.MemberBan{UserId: 1}); err != nil {
		t.Fatalf("ban: %v", err)
	}
	frames := waitForFrames(t, observerTransport, func(frames []*rostalkv1.ServerFrame) bool {
		return countMemberEvent(frames, "removed", 1) == 1
	})
	if countUserLeft(frames, 1) != 0 {
		t.Fatal("an offline member produced a presence event")
	}
	if members := snapshotMembers(t, fixture, observer); findMember(members, 1) != nil {
		t.Fatal("the offline banned member is still in the roster")
	}

	if _, err := fixture.plane.adminUnban(ctx, admin, &rostalkv1.MemberUnban{UserId: 1}); err != nil {
		t.Fatalf("unban: %v", err)
	}
	frames = waitForFrames(t, observerTransport, func(frames []*rostalkv1.ServerFrame) bool {
		return countMemberEvent(frames, "updated", 1) == 1
	})
	member := lastMemberUpdated(frames, 1)
	if member.GetNickname() != "user1" {
		t.Fatalf("unbanned member nickname = %q, want user1", member.GetNickname())
	}
	if members := snapshotMembers(t, fixture, observer); findMember(members, 1) == nil {
		t.Fatal("the unbanned member did not return to the roster")
	}
}

func TestOfflineRoleAssignAnnouncesTheMember(t *testing.T) {
	fixture := newPlaneFixture(t)
	observerTransport := newQueueTransport()
	fixture.start(t, observerTransport, 2, true)
	admin := actor{subject: fixture.roles.Subject(2), userID: 2, name: "user2"}
	moderator, ok := fixture.roles.RoleByName(roles.ModeratorName)
	if !ok {
		t.Fatal("the Moderator role is missing")
	}

	if _, err := fixture.plane.adminRoleAssign(context.Background(), admin,
		&rostalkv1.RoleAssign{UserId: 1, RoleId: uint64(moderator.ID)}, true); err != nil {
		t.Fatalf("assign: %v", err)
	}
	frames := waitForFrames(t, observerTransport, func(frames []*rostalkv1.ServerFrame) bool {
		return countMemberEvent(frames, "updated", 1) >= 1
	})
	member := lastMemberUpdated(frames, 1)
	if !hasRoleID(member, moderator.ID) {
		t.Fatalf("announced roles = %v, want the Moderator role %d", member.GetRoleIds(), moderator.ID)
	}
}

func TestReconnectDoesNotTouchLastSeenOrAnnounceTheMember(t *testing.T) {
	fixture := newPlaneFixture(t)
	observerTransport := newQueueTransport()
	fixture.start(t, observerTransport, 2, true)
	first := newQueueTransport()
	fixture.start(t, first, 1, false)
	second := newQueueTransport()
	fixture.start(t, second, 1, false)

	// The replaced session finishes after the new one took over: it must not
	// write a last-seen time or announce a departure.
	if err := first.Close(); err != nil {
		t.Fatalf("close the replaced session: %v", err)
	}
	time.Sleep(100 * time.Millisecond)

	user, err := fixture.store.UserByID(context.Background(), 1)
	if err != nil {
		t.Fatalf("UserByID: %v", err)
	}
	if want := time.Unix(1_700_000_000, 0).UnixMilli(); user.LastSeenAt != want {
		t.Fatalf("last seen = %d after a reconnect, want the login time %d", user.LastSeenAt, want)
	}
	if got := countMemberEvent(observerTransport.sent(), "updated", 1); got != 0 {
		t.Fatalf("reconnect announced %d member_updated events, want none", got)
	}
}

func TestIPBanHidesEveryAccountOnThatAddress(t *testing.T) {
	fixture := newPlaneFixture(t)
	ctx := context.Background()
	// The admin and one member are online; two accounts share the banned
	// address, a third logged in from elsewhere.
	adminTransport := newQueueTransport()
	adminSession := fixture.startWithIP(t, adminTransport, 2, true, "203.0.113.20")
	targetTransport := newQueueTransport()
	fixture.startWithIP(t, targetTransport, 1, false, "198.51.100.10")
	sibling := fixture.createMember(t, "sibling", time.Now(), "198.51.100.10")
	elsewhere := fixture.createMember(t, "elsewhere", time.Now(), "198.51.100.11")

	actor := actor{subject: fixture.roles.Subject(2), userID: 2, name: "user2"}
	if _, err := fixture.plane.adminBan(ctx, actor, &rostalkv1.MemberBan{
		UserId: 1,
		ByIp:   true,
		ByKey:  proto.Bool(false),
	}); err != nil {
		t.Fatalf("ip ban: %v", err)
	}

	frames := waitForFrames(t, adminTransport, func(frames []*rostalkv1.ServerFrame) bool {
		return countUserLeft(frames, 1) >= 1 &&
			countMemberEvent(frames, "removed", 1) >= 1 &&
			countMemberEvent(frames, "removed", uint64(sibling.ID)) >= 1
	})
	if got := countMemberEvent(frames, "removed", 1); got != 1 {
		t.Fatalf("member_removed for the banned target = %d, want exactly 1", got)
	}
	if countMemberEvent(frames, "removed", uint64(elsewhere.ID)) != 0 {
		t.Fatal("an account on another address was hidden")
	}
	members := snapshotMembers(t, fixture, adminSession)
	if findMember(members, 1) != nil || findMember(members, uint64(sibling.ID)) != nil {
		t.Fatalf("banned addresses are still in the roster: %v", memberIDs(members))
	}
	if findMember(members, uint64(elsewhere.ID)) == nil {
		t.Fatal("the account on another address left the roster")
	}

	if _, err := fixture.plane.adminUnban(ctx, actor, &rostalkv1.MemberUnban{Ip: "198.51.100.10"}); err != nil {
		t.Fatalf("ip unban: %v", err)
	}
	waitForFrames(t, adminTransport, func(frames []*rostalkv1.ServerFrame) bool {
		return countMemberEvent(frames, "updated", 1) >= 1 &&
			countMemberEvent(frames, "updated", uint64(sibling.ID)) >= 1
	})
	members = snapshotMembers(t, fixture, adminSession)
	if findMember(members, 1) == nil || findMember(members, uint64(sibling.ID)) == nil {
		t.Fatalf("the unbanned accounts did not return: %v", memberIDs(members))
	}
}

func TestMemberMovesOutOfAnOldIPBanAndExpiredBansHideNobody(t *testing.T) {
	fixture := newPlaneFixture(t)
	ctx := context.Background()
	now := time.Now()
	moved := fixture.createMember(t, "moved", now, "198.51.100.30")
	past := now.Add(-time.Hour)

	// An expired ban on the stored address hides nobody.
	if err := fixture.store.AddBan(ctx, store.BanOptions{IP: "198.51.100.30", ExpiresAt: &past}); err != nil {
		t.Fatalf("expired ban: %v", err)
	}
	transport := newQueueTransport()
	self := fixture.start(t, transport, 1, false)
	if findMember(snapshotMembers(t, fixture, self), uint64(moved.ID)) == nil {
		t.Fatal("an expired address ban hid the member")
	}

	// A live ban does hide the account, and the next login from a new address
	// no longer matches it.
	if err := fixture.store.AddBan(ctx, store.BanOptions{IP: "198.51.100.30"}); err != nil {
		t.Fatalf("ban: %v", err)
	}
	if findMember(snapshotMembers(t, fixture, self), uint64(moved.ID)) != nil {
		t.Fatal("a live address ban did not hide the member")
	}
	if _, err := fixture.store.UpsertUser(ctx, moved.Key, "moved", now.Add(time.Minute), "198.51.100.31"); err != nil {
		t.Fatalf("login from a new address: %v", err)
	}
	if findMember(snapshotMembers(t, fixture, self), uint64(moved.ID)) == nil {
		t.Fatal("the member is still matched by the ban on the old address")
	}
}

// TestProfileChangesOfAMemberInAHiddenChannelReachTheDirectory covers the
// directory row of an online member sitting in a channel the viewer cannot see:
// the presence event is filtered, the member event is not (stage P35).
func TestProfileChangesOfAMemberInAHiddenChannelReachTheDirectory(t *testing.T) {
	fixture := newPlaneFixture(t)
	ctx := context.Background()

	hidden := createFixtureChannel(t, fixture, "Секретная")
	memberRole, ok := fixture.roles.RoleByName(roles.MemberName)
	if !ok {
		t.Fatal("the Member role is missing")
	}
	// The viewer is a plain member: an administrator bypasses every channel
	// override, so it could never be locked out of the hidden channel.
	if _, err := fixture.roles.SetOverride(ctx, roles.System, hidden.ID, memberRole.ID,
		0, perms.Mask(rostalkv1.Permission_PERMISSION_VIEW_CHANNEL)); err != nil {
		t.Fatalf("SetOverride: %v", err)
	}

	viewerTransport := newQueueTransport()
	viewer := fixture.start(t, viewerTransport, 1, false)
	targetTransport := newQueueTransport()
	fixture.start(t, targetTransport, 2, true)
	if _, err := fixture.hub.Move(2, uint64(hidden.ID), 0); err != nil {
		t.Fatalf("move into the hidden channel: %v", err)
	}
	if fixture.roles.CanView(1, uint64(hidden.ID)) {
		t.Fatal("the fixture did not hide the channel from the viewer")
	}

	// The target renames itself. The viewer gets no user_updated for it, but the
	// directory row arrives anyway.
	targetTransport.push(&rostalkv1.ClientFrame{
		RequestId: 40,
		Payload: &rostalkv1.ClientFrame_SetNickname{SetNickname: &rostalkv1.SetNickname{
			Nickname: "renamed",
		}},
	})
	waitReply(t, targetTransport, 40)
	frames := waitForFrames(t, viewerTransport, func(frames []*rostalkv1.ServerFrame) bool {
		member := lastMemberUpdated(frames, 2)
		return member != nil && member.GetNickname() == "renamed"
	})
	if countUserUpdated(frames, 2) != 0 {
		t.Fatal("a profile update of a user in a hidden channel reached the viewer as user_updated")
	}

	// The avatar service reaches the same hub call.
	avatar := "abcd"
	if _, err := fixture.hub.SetAvatarHash(2, avatar); err != nil {
		t.Fatalf("SetAvatarHash: %v", err)
	}
	frames = waitForFrames(t, viewerTransport, func(frames []*rostalkv1.ServerFrame) bool {
		member := lastMemberUpdated(frames, 2)
		return member != nil && member.GetAvatarHash() == avatar
	})
	if countUserUpdated(frames, 2) != 0 {
		t.Fatal("an avatar update of a user in a hidden channel reached the viewer as user_updated")
	}

	// A role change of an online member goes through the same hub call.
	moderator, ok := fixture.roles.RoleByName(roles.ModeratorName)
	if !ok {
		t.Fatal("the Moderator role is missing")
	}
	admin := actor{subject: fixture.roles.Subject(2), userID: 2, name: "user2"}
	if _, err := fixture.plane.adminRoleAssign(ctx, admin,
		&rostalkv1.RoleAssign{UserId: 2, RoleId: uint64(moderator.ID)}, true); err != nil {
		t.Fatalf("assign: %v", err)
	}
	frames = waitForFrames(t, viewerTransport, func(frames []*rostalkv1.ServerFrame) bool {
		member := lastMemberUpdated(frames, 2)
		return member != nil && hasRoleID(member, moderator.ID)
	})
	if countUserUpdated(frames, 2) != 0 {
		t.Fatal("a role update of a user in a hidden channel reached the viewer as user_updated")
	}

	// A fresh snapshot agrees with the announced row.
	snapshot := findMember(snapshotMembers(t, fixture, viewer), 2)
	if snapshot == nil {
		t.Fatal("the member is missing from the snapshot")
	}
	if snapshot.GetNickname() != "renamed" || !hasRoleID(snapshot, moderator.ID) {
		t.Fatalf("snapshot row = %v, want the renamed member with the Moderator role", snapshot)
	}
}

// TestIPBanKeepsConnectedSiblingsUntilTheyDisconnect pins the rule that an IP
// ban hides offline accounts at once and connected ones only when their own
// session ends. Otherwise the server would fabricate presence loss for a
// sibling that is still connected (stage P35).
func TestIPBanKeepsConnectedSiblingsUntilTheyDisconnect(t *testing.T) {
	fixture := newPlaneFixture(t)
	ctx := context.Background()
	adminTransport := newQueueTransport()
	adminSession := fixture.startWithIP(t, adminTransport, 2, true, "203.0.113.20")
	targetTransport := newQueueTransport()
	fixture.startWithIP(t, targetTransport, 1, false, "198.51.100.10")
	sibling := fixture.createMember(t, "sibling", time.Now(), "198.51.100.10")
	siblingTransport := newQueueTransport()
	fixture.startWithIP(t, siblingTransport, sibling.ID, false, "198.51.100.10")
	elsewhere := fixture.createMember(t, "elsewhere", time.Now(), "198.51.100.11")

	admin := actor{subject: fixture.roles.Subject(2), userID: 2, name: "user2"}
	if _, err := fixture.plane.adminBan(ctx, admin, &rostalkv1.MemberBan{
		UserId: 1,
		ByIp:   true,
		ByKey:  proto.Bool(false),
	}); err != nil {
		t.Fatalf("ip ban: %v", err)
	}

	// The kicked target leaves presence and directory exactly once.
	frames := waitForFrames(t, adminTransport, func(frames []*rostalkv1.ServerFrame) bool {
		return countUserLeft(frames, 1) >= 1 && countMemberEvent(frames, "removed", 1) >= 1
	})
	if got := countMemberEvent(frames, "removed", 1); got != 1 {
		t.Fatalf("member_removed for the banned target = %d, want exactly 1", got)
	}
	// The connected sibling keeps both rows.
	if countUserLeft(frames, uint64(sibling.ID)) != 0 {
		t.Fatal("a connected sibling lost its presence")
	}
	if countMemberEvent(frames, "removed", uint64(sibling.ID)) != 0 {
		t.Fatal("a connected sibling was removed from the directory")
	}
	if _, online := fixture.hub.Presence(sibling.ID); !online {
		t.Fatal("a connected sibling was disconnected by an IP ban")
	}
	if countMemberEvent(frames, "removed", uint64(elsewhere.ID)) != 0 {
		t.Fatal("an account on another address was removed")
	}

	// A fresh snapshot agrees with the event stream: the kicked target is gone
	// (offline and banned), the connected sibling stays, the other address is
	// untouched.
	members := snapshotMembers(t, fixture, adminSession)
	if findMember(members, 1) != nil {
		t.Fatalf("the offline banned target is in a fresh snapshot: %v", memberIDs(members))
	}
	if findMember(members, uint64(sibling.ID)) == nil {
		t.Fatalf("the connected sibling is missing from a fresh snapshot: %v", memberIDs(members))
	}
	if findMember(members, uint64(elsewhere.ID)) == nil {
		t.Fatal("the account on another address left the snapshot")
	}

	// The sibling's own disconnect announces the ban.
	if err := siblingTransport.Close(); err != nil {
		t.Fatalf("close the sibling: %v", err)
	}
	waitForFrames(t, adminTransport, func(frames []*rostalkv1.ServerFrame) bool {
		return countUserLeft(frames, uint64(sibling.ID)) >= 1 &&
			countMemberEvent(frames, "removed", uint64(sibling.ID)) >= 1
	})

	// The unban returns every matching account, the offline ones as rows.
	if _, err := fixture.plane.adminUnban(ctx, admin, &rostalkv1.MemberUnban{Ip: "198.51.100.10"}); err != nil {
		t.Fatalf("ip unban: %v", err)
	}
	waitForFrames(t, adminTransport, func(frames []*rostalkv1.ServerFrame) bool {
		return countMemberEvent(frames, "updated", 1) >= 1 &&
			countMemberEvent(frames, "updated", uint64(sibling.ID)) >= 1
	})
	members = snapshotMembers(t, fixture, adminSession)
	if findMember(members, 1) == nil || findMember(members, uint64(sibling.ID)) == nil {
		t.Fatalf("the unbanned accounts did not return: %v", memberIDs(members))
	}
}

// TestLegacyNonCanonicalBanHidesTheMemberInSnapshotAndEvents pins the single
// roster predicate: a ban row written before normalization hides the member in
// the snapshot and in announceMember alike (stage P35).
func TestLegacyNonCanonicalBanHidesTheMemberInSnapshotAndEvents(t *testing.T) {
	fixture := newPlaneFixture(t)
	ctx := context.Background()
	legacy := fixture.createMember(t, "legacy-ban", time.Now(), "198.51.100.42")
	// A row stored as it was typed, not in the canonical form the server now
	// writes: the mapped IPv4 text is not what users.last_ip holds.
	if err := fixture.store.Queries().CreateBan(ctx, db.CreateBanParams{
		Ip:        sql.NullString{String: "::FFFF:198.51.100.42", Valid: true},
		Reason:    "legacy",
		CreatedAt: time.Now().UnixMilli(),
	}); err != nil {
		t.Fatalf("insert a legacy ban: %v", err)
	}

	transport := newQueueTransport()
	self := fixture.start(t, transport, 1, false)
	if findMember(snapshotMembers(t, fixture, self), uint64(legacy.ID)) != nil {
		t.Fatal("the snapshot keeps a member hidden by a legacy ban")
	}
	user, err := fixture.store.UserByID(ctx, legacy.ID)
	if err != nil {
		t.Fatalf("UserByID: %v", err)
	}
	banned, err := fixture.store.IsMemberBanned(ctx, user, time.Now())
	if err != nil {
		t.Fatalf("IsMemberBanned: %v", err)
	}
	if !banned {
		t.Fatal("the per-user predicate disagrees with the snapshot for a legacy ban row")
	}
}

// TestReconnectSnapshotKeepsTheConnectedSiblingOfAnIPBan pins the agreement
// between the snapshot and the event stream: a client that connects while an
// address ban is active sees the sibling that is still connected, the same way
// the live clients do (stage P35).
func TestReconnectSnapshotKeepsTheConnectedSiblingOfAnIPBan(t *testing.T) {
	fixture := newPlaneFixture(t)
	ctx := context.Background()
	adminTransport := newQueueTransport()
	adminSession := fixture.startWithIP(t, adminTransport, 2, true, "203.0.113.20")
	targetTransport := newQueueTransport()
	fixture.startWithIP(t, targetTransport, 1, false, "198.51.100.10")
	sibling := fixture.createMember(t, "sibling", time.Now(), "198.51.100.10")
	siblingTransport := newQueueTransport()
	fixture.startWithIP(t, siblingTransport, sibling.ID, false, "198.51.100.10")

	admin := actor{subject: fixture.roles.Subject(2), userID: 2, name: "user2"}
	if _, err := fixture.plane.adminBan(ctx, admin, &rostalkv1.MemberBan{
		UserId: 1,
		ByIp:   true,
		ByKey:  proto.Bool(false),
	}); err != nil {
		t.Fatalf("ip ban: %v", err)
	}
	waitForFrames(t, adminTransport, func(frames []*rostalkv1.ServerFrame) bool {
		return countUserLeft(frames, 1) >= 1 && countMemberEvent(frames, "removed", 1) >= 1
	})

	// A client that logs in during the ban gets both rows for the connected
	// sibling, exactly like the admin's live view.
	late := fixture.createMember(t, "late-viewer", time.Now(), "203.0.113.99")
	lateTransport := newQueueTransport()
	lateSession := fixture.startWithIP(t, lateTransport, late.ID, false, "203.0.113.99")
	for name, members := range map[string][]*rostalkv1.Member{
		"the reconnecting client": snapshotMembers(t, fixture, lateSession),
		"the live client":         snapshotMembers(t, fixture, adminSession),
	} {
		if findMember(members, uint64(sibling.ID)) == nil {
			t.Fatalf("%s lost the connected sibling: %v", name, memberIDs(members))
		}
		if findMember(members, 1) != nil {
			t.Fatalf("%s lists the offline banned target: %v", name, memberIDs(members))
		}
	}
	// The reconnect snapshot carries the sibling in the presence list as well;
	// the kicked target is gone from both lists.
	reconnect := fixture.plane.Snapshot(lateSession, fixture.hub.SnapshotUsers(),
		fixture.plane.PrepareSnapshot(context.Background(), lateSession))
	online := false
	for _, user := range reconnect.GetUsers() {
		if user.GetId() == uint64(sibling.ID) {
			online = true
		}
		if user.GetId() == 1 {
			t.Fatal("the kicked target is still online in a reconnect snapshot")
		}
	}
	if !online {
		t.Fatal("the connected sibling is not online in a reconnect snapshot")
	}
}
