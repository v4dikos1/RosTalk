// Package protocol is the line-delimited JSON contract between the RosTalk
// server and the external music gateway, version 1. The server side lives in
// server/internal/music/gateway; both sides must stay additive: unknown fields
// are ignored by encoding/json.
package protocol

// Version is the contract version carried in hello and welcome.
const Version = 1

// Hello is the first line the gateway writes after connecting.
type Hello struct {
	Cmd     string `json:"cmd"`
	API     int    `json:"api"`
	Token   string `json:"token"`
	Name    string `json:"name,omitempty"`
	Version string `json:"version,omitempty"`
}

// Welcome is the server's answer to a valid hello.
type Welcome struct {
	Evt string `json:"evt"`
	API int    `json:"api,omitempty"`
}

// Command is one server-to-gateway action. Channel and Revision identify the
// session; every event echoes both so a replaced track cannot be confused with
// the current one.
type Command struct {
	Cmd        string `json:"cmd"`
	Channel    uint64 `json:"channel,omitempty"`
	Revision   uint64 `json:"revision,omitempty"`
	URL        string `json:"url,omitempty"`
	PositionMS uint64 `json:"position_ms,omitempty"`
	Room       string `json:"room,omitempty"`
	MediaURL   string `json:"media_url,omitempty"`
	Token      string `json:"token,omitempty"`
	Identity   string `json:"identity,omitempty"`
	Cookies    string `json:"cookies,omitempty"`
}

// Event is one gateway-to-server report.
type Event struct {
	Evt        string `json:"evt"`
	Channel    uint64 `json:"channel"`
	Revision   uint64 `json:"revision"`
	Title      string `json:"title,omitempty"`
	Author     string `json:"author,omitempty"`
	DurationMS uint64 `json:"duration_ms,omitempty"`
	PositionMS uint64 `json:"position_ms,omitempty"`
	Code       string `json:"code,omitempty"`
	Message    string `json:"message,omitempty"`
}
