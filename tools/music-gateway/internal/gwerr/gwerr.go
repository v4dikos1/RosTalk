// Package gwerr defines the stable error codes the gateway reports to the
// RosTalk server. The server logs only the code, so it must never contain a
// track URL, a cookie or another secret.
package gwerr

import "errors"

// Stable codes understood by the server and by the gateway log.
const (
	// Unsupported means the link or the direct media URL is not allowed.
	Unsupported = "unsupported"
	// Extract means the resolver could not read the track link.
	Extract = "extract"
	// Blocked means the provider refused the request (login, bot check, 403).
	Blocked = "blocked"
	// Decode means ffmpeg failed to open or decode the stream.
	Decode = "decode"
	// Publish means the room connection or the track publication failed.
	Publish = "publish"
	// Busy means the process already runs the maximum number of sessions.
	Busy = "busy"
	// Internal is the fallback for an unexpected failure.
	Internal = "internal"
)

// Error carries a stable code with an optional underlying cause. Error()
// includes the cause for local debugging, so callers must not log it verbatim
// when the cause may contain a URL or a credential.
type Error struct {
	Code string
	Err  error
}

func (e *Error) Error() string {
	if e == nil {
		return ""
	}
	if e.Err == nil {
		return e.Code
	}
	return e.Code + ": " + e.Err.Error()
}

func (e *Error) Unwrap() error { return e.Err }

// New wraps err with a stable code.
func New(code string, err error) error {
	if err == nil {
		return &Error{Code: code}
	}
	return &Error{Code: code, Err: err}
}

// Code returns the stable code of err, or Internal when err has none.
func Code(err error) string {
	if err == nil {
		return ""
	}
	var coded *Error
	if errors.As(err, &coded) && coded.Code != "" {
		return coded.Code
	}
	return Internal
}
