package auth

import (
	"context"
	"net"
	"testing"
	"time"

	rostalkv1 "github.com/v4dikos1/RosTalk/proto/gen/go/rostalk/v1"

	"github.com/v4dikos1/RosTalk/server/internal/store"
)

// remoteAddrTransport is a scriptedTransport reached from a given address.
type remoteAddrTransport struct {
	scriptedTransport
	addr net.Addr
}

func (t *remoteAddrTransport) RemoteAddr() net.Addr { return t.addr }

func TestRemoteIPNormalizesTheTransportAddress(t *testing.T) {
	cases := []struct {
		addr net.Addr
		want string
	}{
		{&net.TCPAddr{IP: net.ParseIP("203.0.113.5"), Port: 1234}, "203.0.113.5"},
		{&net.TCPAddr{IP: net.ParseIP("::ffff:203.0.113.5"), Port: 1234}, "203.0.113.5"},
		{&net.TCPAddr{IP: net.ParseIP("2001:db8::1"), Port: 1234}, "2001:db8::1"},
		{&net.TCPAddr{IP: nil, Zone: ""}, ""},
	}
	for _, c := range cases {
		if got := remoteIP(c.addr); got != c.want {
			t.Errorf("remoteIP(%v) = %q, want %q", c.addr, got, c.want)
		}
	}
	if got := remoteIP(nil); got != "" {
		t.Errorf("remoteIP(nil) = %q, want empty", got)
	}
}

// TestBannedHandshakeKeepsTheStoredAddress pins the rule that a rejected login
// never touches the address an IP ban is matched against (stage P35): the ban
// check runs before the login upsert.
func TestBannedHandshakeKeepsTheStoredAddress(t *testing.T) {
	key := make([]byte, 32)
	for i := range key {
		key[i] = byte(i + 1)
	}
	var st *store.Store
	manager := newManager(t, func(mutated *store.Store) {
		st = mutated
		ctx := context.Background()
		user, err := mutated.UpsertUser(ctx, key, "banned", time.Unix(1_700_000_000, 0), "198.51.100.1")
		if err != nil {
			t.Fatalf("UpsertUser: %v", err)
		}
		if err := mutated.AddBan(ctx, store.BanOptions{PublicKey: user.PublicKey}); err != nil {
			t.Fatalf("AddBan: %v", err)
		}
	})

	tr := &remoteAddrTransport{
		scriptedTransport: scriptedTransport{
			hello: &rostalkv1.ClientFrame{
				RequestId: 1,
				Payload: &rostalkv1.ClientFrame_Hello{Hello: &rostalkv1.Hello{
					ProtocolVersion: ProtocolVersion,
					PublicKey:       key,
					Nickname:        "banned",
				}},
			},
			remaining: 1,
		},
		addr: &net.TCPAddr{IP: net.ParseIP("203.0.113.50"), Port: 1234},
	}
	if err := manager.Handle(context.Background(), tr); err != nil {
		t.Fatalf("Handle: %v", err)
	}
	if code := tr.failureCode(); code != rostalkv1.ErrorCode_ERROR_CODE_BANNED {
		t.Fatalf("handshake failure = %v, want BANNED", code)
	}

	user, err := st.UserByPublicKey(context.Background(), key)
	if err != nil {
		t.Fatalf("UserByPublicKey: %v", err)
	}
	if user.LastIp != "198.51.100.1" {
		t.Fatalf("last_ip = %q after a rejected handshake, want the stored address", user.LastIp)
	}
}
