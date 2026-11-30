package gifs

import (
	"bytes"
	"encoding/json"
	"fmt"
	"log/slog"
	"strings"
	"testing"
)

const testKeyValue = "test-secret-key-0001"

func testKey(t *testing.T) Key {
	t.Helper()
	key, err := ParseKey(testKeyValue)
	if err != nil {
		t.Fatalf("ParseKey: %v", err)
	}
	return key
}

func TestParseKey(t *testing.T) {
	tests := []struct {
		name  string
		raw   string
		valid bool
	}{
		{name: "valid", raw: testKeyValue, valid: true},
		{name: "trimmed", raw: "  " + testKeyValue + "\n", valid: true},
		{name: "minimum", raw: "12345678", valid: true},
		{name: "maximum", raw: strings.Repeat("a", MaxKeyLength), valid: true},
		{name: "too short", raw: "1234567"},
		{name: "too long", raw: strings.Repeat("a", MaxKeyLength+1)},
		{name: "space inside", raw: "1234 5678"},
		{name: "control", raw: "1234\x005678"},
		{name: "non ascii", raw: "1234ключ5678"},
		{name: "empty", raw: "   "},
	}
	for _, test := range tests {
		t.Run(test.name, func(t *testing.T) {
			key, err := ParseKey(test.raw)
			if test.valid {
				if err != nil {
					t.Fatalf("ParseKey(%q) = %v, want nil", test.raw, err)
				}
				if !key.Valid() || key.Reveal() != strings.TrimSpace(test.raw) {
					t.Fatalf("ParseKey(%q) did not keep the trimmed value", test.raw)
				}
				return
			}
			if err == nil {
				t.Fatalf("ParseKey(%q) = nil error, want ErrInvalidKey", test.raw)
			}
			if trimmed := strings.TrimSpace(test.raw); trimmed != "" && strings.Contains(err.Error(), trimmed) {
				t.Fatal("parse error contains the key value")
			}
		})
	}
}

func TestKeyNeverPrintsItsValue(t *testing.T) {
	key := testKey(t)
	formatted := []string{
		fmt.Sprintf("%v", key),
		fmt.Sprintf("%s", key),
		fmt.Sprintf("%#v", key),
		fmt.Sprintf("%q", key),
		fmt.Sprintf("%d", key),
		key.String(),
		key.GoString(),
	}
	for _, value := range formatted {
		if strings.Contains(value, testKeyValue) {
			t.Fatalf("formatting leaked the key: %q", value)
		}
		if value != redacted {
			t.Fatalf("formatting = %q, want %q", value, redacted)
		}
	}
	if got := key.LogValue().String(); got != redacted {
		t.Fatalf("LogValue = %q", got)
	}

	encoded, err := json.Marshal(key)
	if err != nil {
		t.Fatalf("Marshal: %v", err)
	}
	if string(encoded) != `"[redacted]"` {
		t.Fatalf("Marshal = %s", encoded)
	}
	text, err := key.MarshalText()
	if err != nil {
		t.Fatalf("MarshalText: %v", err)
	}
	if string(text) != redacted {
		t.Fatalf("MarshalText = %s", text)
	}
	encoded, err = json.Marshal(struct {
		Key Key `json:"key"`
	}{Key: key})
	if err != nil {
		t.Fatalf("Marshal struct: %v", err)
	}
	if bytes.Contains(encoded, []byte(testKeyValue)) {
		t.Fatalf("struct JSON leaked the key: %s", encoded)
	}

	var logs bytes.Buffer
	logger := slog.New(slog.NewTextHandler(&logs, &slog.HandlerOptions{Level: slog.LevelDebug}))
	logger.Debug("key attached", "key", key)
	logger.Info("key attached", slog.Any("key", key))
	if strings.Contains(logs.String(), testKeyValue) {
		t.Fatalf("slog leaked the key: %s", logs.String())
	}
	if !strings.Contains(logs.String(), redacted) {
		t.Fatalf("slog did not record the redacted marker: %s", logs.String())
	}
}
