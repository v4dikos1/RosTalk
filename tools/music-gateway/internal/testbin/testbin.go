// Package testbin installs fake yt-dlp and ffmpeg executables for tests. The
// current test binary is linked (or copied) under those names; when invoked as
// one of them its TestMain calls RunIfHelper, so the fakes behave exactly like
// external processes without depending on a shell that Windows cannot exec.
package testbin

import (
	"encoding/json"
	"fmt"
	"io"
	"net"
	"net/url"
	"os"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/pion/rtp"
)

// Install puts yt-dlp and ffmpeg at the front of PATH for the test process and
// returns their directory.
func Install(t testing.TB, names ...string) string {
	t.Helper()
	exe, err := os.Executable()
	if err != nil {
		t.Fatalf("testbin: executable: %v", err)
	}
	dir := t.TempDir()
	for _, name := range names {
		target := filepath.Join(dir, name)
		if runtime.GOOS == "windows" {
			target += ".exe"
		}
		if err := os.Link(exe, target); err != nil {
			if err := copyFile(exe, target); err != nil {
				t.Fatalf("testbin: install %s: %v", name, err)
			}
		}
		if err := os.Chmod(target, 0o755); err != nil {
			t.Fatalf("testbin: chmod %s: %v", name, err)
		}
	}
	t.Setenv("PATH", dir+string(os.PathListSeparator)+os.Getenv("PATH"))
	return dir
}

func copyFile(from, to string) error {
	source, err := os.Open(from)
	if err != nil {
		return err
	}
	defer func() { _ = source.Close() }()
	target, err := os.OpenFile(to, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o755)
	if err != nil {
		return err
	}
	if _, err := io.Copy(target, source); err != nil {
		_ = target.Close()
		return err
	}
	return target.Close()
}

// RunIfHelper reports whether this process was started as a fake tool and, if
// so, runs it and exits.
func RunIfHelper() bool {
	name := strings.TrimSuffix(strings.ToLower(filepath.Base(os.Args[0])), ".exe")
	switch name {
	case "yt-dlp":
		os.Exit(runYTDLP())
	case "ffmpeg":
		os.Exit(runFFmpeg())
	default:
		return false
	}
	return true
}

func runYTDLP() int {
	args := os.Args[1:]
	if has(args, "--version") {
		fmt.Println("2026.01.01")
		return 0
	}
	recordMarker("FAKE_YTDLP_MARKER")
	recordCookies(args)

	if has(args, "-g") {
		if os.Getenv("FAKE_YTDLP_FAIL") != "" {
			fmt.Fprintln(os.Stderr, "ERROR: unable to extract the direct URL")
			return 1
		}
		if os.Getenv("FAKE_YTDLP_NO_DIRECT") != "" {
			return 0
		}
		direct := os.Getenv("FAKE_YTDLP_DIRECT")
		if direct == "" {
			direct = "https://r1---sn-test.googlevideo.com/videoplayback?test=1"
		}
		fmt.Println(direct)
		return 0
	}

	if os.Getenv("FAKE_YTDLP_BLOCK") != "" {
		fmt.Fprintln(os.Stderr, "ERROR: Sign in to confirm you're not a bot")
		return 1
	}
	if os.Getenv("FAKE_YTDLP_FAIL") != "" {
		fmt.Fprintln(os.Stderr, "ERROR: extractor failed")
		return 1
	}
	if os.Getenv("FAKE_YTDLP_BAD_JSON") != "" {
		fmt.Println("not-json")
		return 0
	}
	meta := os.Getenv("FAKE_YTDLP_META")
	if meta == "" {
		meta = `{"title":"Test Song","uploader":"Test Artist","duration":214.5}`
	}
	fmt.Println(meta)
	return 0
}

func runFFmpeg() int {
	args := os.Args[1:]
	recordArgs(args)

	for _, arg := range args {
		if !strings.HasPrefix(arg, "rtp://") {
			continue
		}
		u, err := url.Parse(arg)
		if err != nil {
			fmt.Fprintln(os.Stderr, "bad RTP URL")
			return 1
		}
		if err := sendPackets(u.Host); err != nil {
			fmt.Fprintln(os.Stderr, err)
			return 1
		}
		break
	}

	if code := os.Getenv("FAKE_FFMPEG_EXIT"); code != "" {
		value, _ := strconv.Atoi(code)
		if value != 0 {
			fmt.Fprintln(os.Stderr, "ffmpeg: simulated failure")
			return value
		}
	}
	return 0
}

func sendPackets(address string) error {
	conn, err := net.Dial("udp", address)
	if err != nil {
		return fmt.Errorf("cannot dial RTP target: %w", err)
	}
	defer func() { _ = conn.Close() }()

	count := 0
	if value := os.Getenv("FAKE_FFMPEG_PACKETS"); value != "" {
		count, _ = strconv.Atoi(value)
	}
	delay := time.Millisecond
	if value := os.Getenv("FAKE_FFMPEG_DELAY_MS"); value != "" {
		if ms, err := strconv.Atoi(value); err == nil {
			delay = time.Duration(ms) * time.Millisecond
		}
	}
	for i := 0; i < count; i++ {
		packet := rtp.Packet{
			Header: rtp.Header{
				Version:        2,
				PayloadType:    111,
				SequenceNumber: uint16(i),
				Timestamp:      uint32(i * 960),
				SSRC:           1234,
			},
			Payload: []byte{byte(i + 1), 0xf8},
		}
		data, err := packet.Marshal()
		if err != nil {
			return fmt.Errorf("marshal RTP packet: %w", err)
		}
		if _, err := conn.Write(data); err != nil {
			return fmt.Errorf("write RTP packet: %w", err)
		}
		if delay > 0 {
			time.Sleep(delay)
		}
	}
	return nil
}

func recordArgs(args []string) {
	path := os.Getenv("FAKE_FFMPEG_REPORT")
	if path == "" {
		return
	}
	data, _ := json.MarshalIndent(args, "", "  ")
	_ = os.WriteFile(path, data, 0o600)
}

func recordMarker(env string) {
	path := os.Getenv(env)
	if path == "" {
		return
	}
	file, err := os.OpenFile(path, os.O_WRONLY|os.O_CREATE|os.O_APPEND, 0o600)
	if err != nil {
		return
	}
	_, _ = fmt.Fprintf(file, "%s\n", filepath.Base(os.Args[0]))
	_ = file.Close()
}

type cookieReport struct {
	Path    string
	Content string
	Mode    uint32
	Dir     string
	DirMode uint32
}

func recordCookies(args []string) {
	reportPath := os.Getenv("FAKE_COOKIE_REPORT")
	if reportPath == "" {
		return
	}
	index := -1
	for i, arg := range args {
		if arg == "--cookies" && i+1 < len(args) {
			index = i + 1
			break
		}
	}
	if index < 0 {
		return
	}
	path := args[index]
	content, _ := os.ReadFile(path)
	fileInfo, _ := os.Stat(path)
	dirInfo, _ := os.Stat(filepath.Dir(path))
	report := cookieReport{
		Path:    path,
		Content: string(content),
		Dir:     filepath.Dir(path),
	}
	if fileInfo != nil {
		report.Mode = uint32(fileInfo.Mode().Perm())
	}
	if dirInfo != nil {
		report.DirMode = uint32(dirInfo.Mode().Perm())
	}
	data, _ := json.Marshal(report)
	_ = os.WriteFile(reportPath, data, 0o600)
}

func has(args []string, want string) bool {
	for _, arg := range args {
		if arg == want {
			return true
		}
	}
	return false
}
