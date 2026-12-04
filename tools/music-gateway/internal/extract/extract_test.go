package extract_test

import (
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"runtime"
	"testing"

	"github.com/v4dikos1/RosTalk/tools/music-gateway/internal/extract"
	"github.com/v4dikos1/RosTalk/tools/music-gateway/internal/gwerr"
	"github.com/v4dikos1/RosTalk/tools/music-gateway/internal/testbin"
)

func TestMain(m *testing.M) {
	if testbin.RunIfHelper() {
		return
	}
	os.Exit(m.Run())
}

type cookieReport struct {
	Path    string
	Content string
	Mode    uint32
	Dir     string
	DirMode uint32
}

func TestResolveReadsMetadataAndDeletesCookies(t *testing.T) {
	testbin.Install(t, "yt-dlp")
	reportPath := filepath.Join(t.TempDir(), "cookies.json")
	t.Setenv("FAKE_COOKIE_REPORT", reportPath)
	cookies := "# Netscape HTTP Cookie File\n.example.com\tTRUE\t/\tFALSE\t0\tSID\tSECRET\n"

	resolver := extract.New(extract.Options{})
	track, err := resolver.Resolve(context.Background(),
		"https://www.youtube.com/watch?v=abc", cookies)
	if err != nil {
		t.Fatalf("Resolve: %v", err)
	}
	if track.Title != "Test Song" || track.Author != "Test Artist" {
		t.Fatalf("track = %+v", track)
	}
	if track.DurationMS != 214500 {
		t.Fatalf("duration = %d, want 214500", track.DurationMS)
	}
	if track.Host != "www.youtube.com" {
		t.Fatalf("host = %q", track.Host)
	}
	if track.StreamURL == "" {
		t.Fatal("empty direct URL")
	}

	data, err := os.ReadFile(reportPath)
	if err != nil {
		t.Fatalf("cookie report: %v", err)
	}
	var report cookieReport
	if err := json.Unmarshal(data, &report); err != nil {
		t.Fatalf("cookie report JSON: %v", err)
	}
	if report.Content != cookies {
		t.Fatalf("yt-dlp saw cookie content %q", report.Content)
	}
	if _, err := os.Stat(report.Path); !os.IsNotExist(err) {
		t.Fatalf("cookie file still exists after Resolve: %v", err)
	}
	if _, err := os.Stat(report.Dir); !os.IsNotExist(err) {
		t.Fatalf("cookie directory still exists after Resolve: %v", err)
	}
	if runtime.GOOS != "windows" {
		if report.Mode != 0o600 {
			t.Fatalf("cookie mode = %o, want 600", report.Mode)
		}
		if report.DirMode != 0o700 {
			t.Fatalf("cookie dir mode = %o, want 700", report.DirMode)
		}
	}
}

func TestResolveWithoutCookiesPassesNoCookieFlag(t *testing.T) {
	testbin.Install(t, "yt-dlp")
	reportPath := filepath.Join(t.TempDir(), "cookies.json")
	t.Setenv("FAKE_COOKIE_REPORT", reportPath)

	resolver := extract.New(extract.Options{})
	if _, err := resolver.Resolve(context.Background(), "https://youtu.be/abc", ""); err != nil {
		t.Fatalf("Resolve: %v", err)
	}
	if _, err := os.Stat(reportPath); !os.IsNotExist(err) {
		t.Fatalf("yt-dlp received --cookies without cookies: %v", err)
	}
}

func TestUnsupportedInputNeverStartsYtDlp(t *testing.T) {
	testbin.Install(t, "yt-dlp")
	marker := filepath.Join(t.TempDir(), "called")
	t.Setenv("FAKE_YTDLP_MARKER", marker)

	resolver := extract.New(extract.Options{})
	_, err := resolver.Resolve(context.Background(), "https://evil.test/track", "")
	if err == nil {
		t.Fatal("unsupported host accepted")
	}
	if code := gwerr.Code(err); code != gwerr.Unsupported {
		t.Fatalf("code = %q, want %q", code, gwerr.Unsupported)
	}
	if _, err := os.Stat(marker); !os.IsNotExist(err) {
		t.Fatalf("yt-dlp ran for a rejected host: %v", err)
	}
}

func TestDirectHostIsChecked(t *testing.T) {
	testbin.Install(t, "yt-dlp")
	t.Setenv("FAKE_YTDLP_DIRECT", "https://evil.test/videoplayback")
	marker := filepath.Join(t.TempDir(), "called")
	t.Setenv("FAKE_YTDLP_MARKER", marker)

	resolver := extract.New(extract.Options{})
	_, err := resolver.Resolve(context.Background(), "https://www.youtube.com/watch?v=abc", "")
	if err == nil {
		t.Fatal("unsupported direct host accepted")
	}
	if code := gwerr.Code(err); code != gwerr.Unsupported {
		t.Fatalf("code = %q, want %q", code, gwerr.Unsupported)
	}
	if _, err := os.Stat(marker); err != nil {
		t.Fatalf("yt-dlp did not run before the direct check: %v", err)
	}
}

func TestExtractorFailuresUseStableCodes(t *testing.T) {
	testbin.Install(t, "yt-dlp")
	cases := []struct {
		name string
		env  string
		code string
	}{
		{name: "blocked", env: "FAKE_YTDLP_BLOCK", code: gwerr.Blocked},
		{name: "extract", env: "FAKE_YTDLP_FAIL", code: gwerr.Extract},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			t.Setenv(tc.env, "1")
			resolver := extract.New(extract.Options{})
			_, err := resolver.Resolve(context.Background(), "https://youtu.be/abc", "")
			if err == nil {
				t.Fatal("extractor failure accepted")
			}
			if code := gwerr.Code(err); code != tc.code {
				t.Fatalf("code = %q, want %q", code, tc.code)
			}
		})
	}
}

func TestInvalidMetadataAndMissingDirectURL(t *testing.T) {
	testbin.Install(t, "yt-dlp")
	t.Run("bad json", func(t *testing.T) {
		t.Setenv("FAKE_YTDLP_BAD_JSON", "1")
		resolver := extract.New(extract.Options{})
		_, err := resolver.Resolve(context.Background(), "https://youtu.be/abc", "")
		if gwerr.Code(err) != gwerr.Extract {
			t.Fatalf("code = %q, want %q", gwerr.Code(err), gwerr.Extract)
		}
	})
	t.Run("no direct URL", func(t *testing.T) {
		t.Setenv("FAKE_YTDLP_NO_DIRECT", "1")
		resolver := extract.New(extract.Options{})
		_, err := resolver.Resolve(context.Background(), "https://youtu.be/abc", "")
		if gwerr.Code(err) != gwerr.Extract {
			t.Fatalf("code = %q, want %q", gwerr.Code(err), gwerr.Extract)
		}
	})
}

func TestVersion(t *testing.T) {
	testbin.Install(t, "yt-dlp")
	resolver := extract.New(extract.Options{})
	version, err := resolver.Version(context.Background())
	if err != nil {
		t.Fatalf("Version: %v", err)
	}
	if version != "2026.01.01" {
		t.Fatalf("version = %q", version)
	}
}
