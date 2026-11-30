package gifs

import (
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"strings"
)

const (
	// MinKeyLength and MaxKeyLength are the accepted KLIPY key lengths after
	// trimming. The provider keys are short opaque strings; the upper bound
	// only stops a malformed value from being stored.
	MinKeyLength = 8
	MaxKeyLength = 512

	redacted = "[redacted]"
)

// ErrInvalidKey means the value is not a plausible API key. The value itself
// is never part of the error.
var ErrInvalidKey = errors.New("gifs: invalid api key")

// Key is the KLIPY API key. The value is unexported and every formatting,
// logging and serialisation path prints Redacted; only Reveal returns the
// secret, and it is called at the single place that builds a provider URL.
type Key struct {
	value string
}

// ParseKey trims raw and validates it as a KLIPY API key: 8..512 visible
// ASCII characters. Empty or malformed values are not configured, not an
// error the caller should show verbatim.
func ParseKey(raw string) (Key, error) {
	raw = strings.TrimSpace(raw)
	if len(raw) < MinKeyLength || len(raw) > MaxKeyLength {
		return Key{}, ErrInvalidKey
	}
	for index := 0; index < len(raw); index++ {
		if raw[index] < 0x21 || raw[index] > 0x7e {
			return Key{}, ErrInvalidKey
		}
	}
	return Key{value: raw}, nil
}

// Valid reports whether the key holds a parsed value.
func (k Key) Valid() bool {
	return k.value != ""
}

// Reveal returns the secret. Use it only to build a provider request.
func (k Key) Reveal() string {
	return k.value
}

// String implements fmt.Stringer.
func (k Key) String() string {
	return redacted
}

// GoString implements fmt.GoStringer, so %#v is redacted too.
func (k Key) GoString() string {
	return redacted
}

// Format implements fmt.Formatter for every verb, including %s and %#v.
func (k Key) Format(state fmt.State, _ rune) {
	_, _ = io.WriteString(state, redacted)
}

// LogValue implements slog.LogValuer.
func (k Key) LogValue() slog.Value {
	return slog.StringValue(redacted)
}

// MarshalJSON keeps the secret out of any accidentally serialised struct.
func (k Key) MarshalJSON() ([]byte, error) {
	return json.Marshal(redacted)
}

// MarshalText keeps the secret out of text serialisation and map keys.
func (k Key) MarshalText() ([]byte, error) {
	return []byte(redacted), nil
}
