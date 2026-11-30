package store

import (
	"context"
	"errors"
	"testing"
	"time"
)

// userKey returns a 32-byte key filled with one byte, so tests do not collide.
func userKey(fill byte) []byte {
	key := make([]byte, 32)
	for i := range key {
		key[i] = fill
	}
	return key
}

func TestUpsertUserStoresNormalizedLastIP(t *testing.T) {
	st := openTestStore(t)
	ctx := context.Background()
	now := time.Unix(1_700_000_000, 0)
	key := userKey(1)

	first, err := st.UpsertUser(ctx, key, "alice", now, "::ffff:203.0.113.5")
	if err != nil {
		t.Fatalf("UpsertUser: %v", err)
	}
	if first.LastIp != "203.0.113.5" {
		t.Fatalf("stored last_ip = %q, want the unwrapped IPv4 address", first.LastIp)
	}

	second, err := st.UpsertUser(ctx, key, "alice", now.Add(time.Minute), "2001:DB8:0:0::1")
	if err != nil {
		t.Fatalf("UpsertUser from a new address: %v", err)
	}
	if second.LastIp != "2001:db8::1" {
		t.Fatalf("stored last_ip = %q, want the canonical IPv6 form", second.LastIp)
	}

	// A login without a transport address (the bootstrap paths and older
	// callers) must not erase the value an IP ban is matched against.
	third, err := st.UpsertUser(ctx, key, "alice", now.Add(2*time.Minute))
	if err != nil {
		t.Fatalf("UpsertUser without an address: %v", err)
	}
	if third.LastIp != "2001:db8::1" {
		t.Fatalf("last_ip = %q after an addressless login, want it preserved", third.LastIp)
	}

	// An unreadable address is not stored either.
	fourth, err := st.UpsertUser(ctx, key, "alice", now.Add(3*time.Minute), "not-an-address")
	if err != nil {
		t.Fatalf("UpsertUser with garbage: %v", err)
	}
	if fourth.LastIp != "2001:db8::1" {
		t.Fatalf("last_ip = %q after an unreadable address, want it preserved", fourth.LastIp)
	}
}

func TestActiveBanSubjectsAndMemberPredicate(t *testing.T) {
	st := openTestStore(t)
	ctx := context.Background()
	now := time.Unix(1_700_000_000, 0)
	past := now.Add(-time.Minute)

	bannedKey := userKey(2)
	ipBannedKey := userKey(3)
	expiredKey := userKey(4)
	cleanKey := userKey(5)
	for _, user := range []struct {
		key []byte
		ip  string
	}{{bannedKey, "198.51.100.1"}, {ipBannedKey, "198.51.100.2"}, {expiredKey, "198.51.100.3"}, {cleanKey, "198.51.100.4"}} {
		if _, err := st.UpsertUser(ctx, user.key, "user", now, user.ip); err != nil {
			t.Fatalf("UpsertUser: %v", err)
		}
	}
	if err := st.AddBan(ctx, BanOptions{PublicKey: bannedKey}); err != nil {
		t.Fatalf("ban key: %v", err)
	}
	if err := st.AddBan(ctx, BanOptions{IP: "198.51.100.2"}); err != nil {
		t.Fatalf("ban address: %v", err)
	}
	if err := st.AddBan(ctx, BanOptions{PublicKey: expiredKey, ExpiresAt: &past}); err != nil {
		t.Fatalf("expired ban: %v", err)
	}

	subjects, err := st.ListActiveBanKeysAndIPs(ctx, now)
	if err != nil {
		t.Fatalf("ListActiveBanKeysAndIPs: %v", err)
	}
	if len(subjects.Keys) != 1 {
		t.Fatalf("active key bans = %d, want 1 (the expired one must be skipped)", len(subjects.Keys))
	}
	if len(subjects.IPs) != 1 || !subjects.IPs["198.51.100.2"] {
		t.Fatalf("active address bans = %v, want only 198.51.100.2", subjects.IPs)
	}

	for _, user := range []struct {
		key  []byte
		want bool
	}{{bannedKey, true}, {ipBannedKey, true}, {expiredKey, false}, {cleanKey, false}} {
		row, err := st.UserByPublicKey(ctx, user.key)
		if err != nil {
			t.Fatalf("UserByPublicKey: %v", err)
		}
		if got := subjects.Bans(row); got != user.want {
			t.Errorf("BanSubjects.Bans(user %d) = %t, want %t", row.ID, got, user.want)
		}
		banned, err := st.IsMemberBanned(ctx, row, now)
		if err != nil {
			t.Fatalf("IsMemberBanned: %v", err)
		}
		if banned != user.want {
			t.Errorf("IsMemberBanned(user %d) = %t, want %t", row.ID, banned, user.want)
		}
	}

	// The roster hides a key-banned user always and an address-banned one only
	// while offline, so the two reasons must stay distinguishable.
	keyRow, err := st.UserByPublicKey(ctx, bannedKey)
	if err != nil {
		t.Fatalf("UserByPublicKey: %v", err)
	}
	if !subjects.KeyBanned(keyRow) || subjects.AddressBanned(keyRow) {
		t.Fatalf("key-banned user: key=%t address=%t", subjects.KeyBanned(keyRow), subjects.AddressBanned(keyRow))
	}
	addressRow, err := st.UserByPublicKey(ctx, ipBannedKey)
	if err != nil {
		t.Fatalf("UserByPublicKey: %v", err)
	}
	if subjects.KeyBanned(addressRow) || !subjects.AddressBanned(addressRow) {
		t.Fatalf("address-banned user: key=%t address=%t",
			subjects.KeyBanned(addressRow), subjects.AddressBanned(addressRow))
	}
}

func TestEmptyLastIPNeverMatchesAnAddressBan(t *testing.T) {
	st := openTestStore(t)
	ctx := context.Background()
	now := time.Unix(1_700_000_000, 0)
	key := userKey(6)

	// A pre-migration row: the login never stored an address.
	user, err := st.UpsertUser(ctx, key, "legacy", now)
	if err != nil {
		t.Fatalf("UpsertUser: %v", err)
	}
	if user.LastIp != "" {
		t.Fatalf("last_ip = %q, want empty", user.LastIp)
	}
	if err := st.AddBan(ctx, BanOptions{IP: "203.0.113.1"}); err != nil {
		t.Fatalf("AddBan: %v", err)
	}
	banned, err := st.IsMemberBanned(ctx, user, now)
	if err != nil {
		t.Fatalf("IsMemberBanned: %v", err)
	}
	if banned {
		t.Fatal("a user without a stored address was matched by an address ban")
	}
}

func TestListUserIDsByLastIP(t *testing.T) {
	st := openTestStore(t)
	ctx := context.Background()
	now := time.Unix(1_700_000_000, 0)

	first, err := st.UpsertUser(ctx, userKey(7), "first", now, "::ffff:198.51.100.5")
	if err != nil {
		t.Fatalf("UpsertUser: %v", err)
	}
	second, err := st.UpsertUser(ctx, userKey(8), "second", now, "198.51.100.5")
	if err != nil {
		t.Fatalf("UpsertUser: %v", err)
	}
	other, err := st.UpsertUser(ctx, userKey(9), "other", now, "198.51.100.6")
	if err != nil {
		t.Fatalf("UpsertUser: %v", err)
	}

	ids, err := st.ListUserIDsByLastIP(ctx, "198.51.100.5")
	if err != nil {
		t.Fatalf("ListUserIDsByLastIP: %v", err)
	}
	want := map[int64]bool{first.ID: true, second.ID: true}
	if len(ids) != len(want) {
		t.Fatalf("users on the address = %v, want %d ids", ids, len(want))
	}
	for _, id := range ids {
		if !want[id] || id == other.ID {
			t.Fatalf("users on the address = %v, want just %d and %d", ids, first.ID, second.ID)
		}
	}

	// An address nobody stored, and an unreadable one, return no rows.
	for _, input := range []string{"203.0.113.99", "", "garbage"} {
		ids, err := st.ListUserIDsByLastIP(ctx, input)
		if err != nil {
			t.Fatalf("ListUserIDsByLastIP(%q): %v", input, err)
		}
		if len(ids) != 0 {
			t.Fatalf("ListUserIDsByLastIP(%q) = %v, want none", input, ids)
		}
	}
}

func TestBanAddressesAreNormalizedOnWriteAndRead(t *testing.T) {
	st := openTestStore(t)
	ctx := context.Background()
	now := time.Unix(1_700_000_000, 0)

	if err := st.AddBan(ctx, BanOptions{IP: "::ffff:198.51.100.77"}); err != nil {
		t.Fatalf("AddBan: %v", err)
	}
	if _, err := st.BanByIP(ctx, "198.51.100.77", now); err != nil {
		t.Fatalf("BanByIP in the plain IPv4 form: %v", err)
	}
	if _, err := st.BanByIP(ctx, "::ffff:198.51.100.77", now); err != nil {
		t.Fatalf("BanByIP in the mapped form: %v", err)
	}
	if err := st.RemoveBanByIP(ctx, "::ffff:198.51.100.77"); err != nil {
		t.Fatalf("RemoveBanByIP: %v", err)
	}
	if _, err := st.BanByIP(ctx, "198.51.100.77", now); !errors.Is(err, ErrNotFound) {
		t.Fatalf("ban after removal = %v, want ErrNotFound", err)
	}

	if err := st.AddBan(ctx, BanOptions{IP: "not-an-address"}); !errors.Is(err, ErrInvalidIP) {
		t.Fatalf("AddBan of a garbage address = %v, want ErrInvalidIP", err)
	}
	if err := st.RemoveBanByIP(ctx, ""); !errors.Is(err, ErrInvalidIP) {
		t.Fatalf("RemoveBanByIP of an empty address = %v, want ErrInvalidIP", err)
	}
	if _, err := st.BanByIP(ctx, "", now); !errors.Is(err, ErrNotFound) {
		t.Fatalf("BanByIP of an empty address = %v, want ErrNotFound", err)
	}
}
