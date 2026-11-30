package netutil

import (
	"net/netip"
	"strings"
)

// NormalizeIP turns a textual address into one canonical form: no IPv6 zone,
// IPv4-mapped IPv6 unwrapped to IPv4, lowercase hex and compressed IPv6.
//
// The server stores the address it authenticated a session from and compares it
// with IP bans, so both sides must agree on the text form. Unparseable input
// becomes "" (never stored, never matched): a ban or a stored address the
// server cannot read must not be guessed at.
func NormalizeIP(value string) string {
	addr, err := netip.ParseAddr(strings.TrimSpace(value))
	if err != nil {
		return ""
	}
	return addr.WithZone("").Unmap().String()
}
