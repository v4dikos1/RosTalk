package netutil

import "testing"

func TestNormalizeIP(t *testing.T) {
	cases := map[string]string{
		"1.2.3.4":                "1.2.3.4",
		" 1.2.3.4 ":              "1.2.3.4",
		"::ffff:1.2.3.4":         "1.2.3.4",
		"::FFFF:1.2.3.4":         "1.2.3.4",
		"2001:DB8::1":            "2001:db8::1",
		"2001:0db8:0000::1":      "2001:db8::1",
		"fe80::1%eth0":           "fe80::1",
		"::1":                    "::1",
		"":                       "",
		"not an address":         "",
		"localhost":              "",
		"1.2.3.4:1234":           "",
		"203.0.113.7/24":         "",
		"0.0.0.0":                "0.0.0.0",
		"2a01:4f8:1c1c:6b3b::42": "2a01:4f8:1c1c:6b3b::42",
	}
	for input, want := range cases {
		if got := NormalizeIP(input); got != want {
			t.Errorf("NormalizeIP(%q) = %q, want %q", input, got, want)
		}
	}
}
