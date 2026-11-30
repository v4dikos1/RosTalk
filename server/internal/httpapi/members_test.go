package httpapi

import (
	"net/http"
	"testing"
)

// TestUnbanWithMalformedAddressIsABadRequest pins the error mapping of stage
// P35: a stored address the server cannot read is a client mistake, not an
// internal failure.
func TestUnbanWithMalformedAddressIsABadRequest(t *testing.T) {
	fixture := newIconFixture(t)
	reply := fixture.call(t, iconCall{
		method: http.MethodDelete,
		path:   "/api/v1/bans/ip/not-an-address",
		token:  fixture.adminToken,
	})
	if reply.Code != http.StatusBadRequest {
		t.Fatalf("unban with a malformed address = %d, want 400: %s", reply.Code, reply.Body.String())
	}
	if code := errorCode(t, reply); code != "invalid_request" {
		t.Fatalf("unban with a malformed address: code = %q, want invalid_request", code)
	}
}
