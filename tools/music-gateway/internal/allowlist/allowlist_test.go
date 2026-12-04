package allowlist

import (
	"testing"

	"github.com/v4dikos1/RosTalk/tools/music-gateway/internal/gwerr"
)

func TestInputAllowsOnlySourceHosts(t *testing.T) {
	good := []string{
		"https://youtube.com/watch?v=abc",
		"https://www.youtube.com/watch?v=abc",
		"https://music.youtube.com/watch?v=abc",
		"https://youtu.be/abc",
		"https://youtube.com./watch?v=abc",
	}
	for _, raw := range good {
		if _, err := Input(raw); err != nil {
			t.Errorf("Input(%q) = %v", raw, err)
		}
	}
}

func TestInputRejectsUnsafeLinks(t *testing.T) {
	bad := []string{
		"http://youtube.com/watch?v=abc",
		"ftp://youtube.com/watch?v=abc",
		"https://user:pass" + "@youtube.com/watch?v=abc",
		"https://127.0.0.1/watch",
		"https://[::1]/watch",
		"https://youtube.com.evil.test/watch",
		"https://youtu.be.evil.test/abc",
		"https://evil.test/watch",
		"https://localhost/watch",
		"",
	}
	for _, raw := range bad {
		_, err := Input(raw)
		if err == nil {
			t.Errorf("Input(%q) accepted", raw)
			continue
		}
		if code := gwerr.Code(err); code != gwerr.Unsupported {
			t.Errorf("Input(%q) code = %q, want %q", raw, code, gwerr.Unsupported)
		}
	}
}

func TestDirectAllowsOnlyVideoCDN(t *testing.T) {
	good := []string{
		"https://r1---sn-test.googlevideo.com/videoplayback?x=1",
		"https://manifest.googlevideo.com/api/manifest",
	}
	for _, raw := range good {
		if _, err := Direct(raw); err != nil {
			t.Errorf("Direct(%q) = %v", raw, err)
		}
	}
	bad := []string{
		"http://r1---sn-test.googlevideo.com/videoplayback",
		"https://youtube.com/videoplayback",
		"https://r1---sn-test.googlevideo.com.evil.test/videoplayback",
		"https://127.0.0.1/videoplayback",
		"https://user" + "@r1---sn-test.googlevideo.com/videoplayback",
	}
	for _, raw := range bad {
		_, err := Direct(raw)
		if err == nil {
			t.Errorf("Direct(%q) accepted", raw)
			continue
		}
		if code := gwerr.Code(err); code != gwerr.Unsupported {
			t.Errorf("Direct(%q) code = %q, want %q", raw, code, gwerr.Unsupported)
		}
	}
}
