// Package extract resolves a public track link into a title, an author and a
// direct media URL with yt-dlp. The URL allowlist runs before any process is
// started; cookies are written to a 0600 temporary file and removed when the
// resolver returns.
package extract

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"math"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"time"

	"github.com/v4dikos1/RosTalk/tools/music-gateway/internal/allowlist"
	"github.com/v4dikos1/RosTalk/tools/music-gateway/internal/gwerr"
)

// Track is one resolved playable item.
type Track struct {
	Title      string
	Author     string
	DurationMS uint64
	// StreamURL is the direct media URL handed to ffmpeg. It is never logged.
	StreamURL string
	// Host is the normalised input host, safe for logs.
	Host string
}

// Options configures a Resolver.
type Options struct {
	// Binary is the yt-dlp executable name or path. Default "yt-dlp".
	Binary string
	// Timeout bounds one extractor invocation. Default 90 seconds.
	Timeout time.Duration
	// Logger is optional.
	Logger *slog.Logger
}

// Resolver calls yt-dlp.
type Resolver struct {
	binary  string
	timeout time.Duration
	log     *slog.Logger
}

// New returns a resolver.
func New(opts Options) *Resolver {
	binary := opts.Binary
	if binary == "" {
		binary = "yt-dlp"
	}
	timeout := opts.Timeout
	if timeout <= 0 {
		timeout = 90 * time.Second
	}
	logger := opts.Logger
	if logger == nil {
		logger = slog.New(slog.DiscardHandler)
	}
	return &Resolver{binary: binary, timeout: timeout, log: logger}
}

// Resolve validates the link, reads the metadata, then asks for one direct
// media URL. cookies may be empty; otherwise it is a Netscape cookie file
// contents from the server's store.
func (r *Resolver) Resolve(ctx context.Context, rawURL, cookies string) (Track, error) {
	host, err := allowlist.Input(rawURL)
	if err != nil {
		return Track{}, err
	}

	cookiePath, cleanup, err := writeCookies(cookies)
	if err != nil {
		return Track{}, gwerr.New(gwerr.Internal, err)
	}
	defer cleanup()

	metaArgs := []string{"--dump-single-json", "--no-playlist", "-f", "bestaudio"}
	if cookiePath != "" {
		metaArgs = append(metaArgs, "--cookies", cookiePath)
	}
	metaArgs = append(metaArgs, rawURL)

	metaOut, err := r.run(ctx, metaArgs...)
	if err != nil {
		return Track{}, err
	}
	var meta struct {
		Title    string  `json:"title"`
		Uploader string  `json:"uploader"`
		Channel  string  `json:"channel"`
		Duration float64 `json:"duration"`
	}
	if err := json.Unmarshal(metaOut, &meta); err != nil {
		return Track{}, gwerr.New(gwerr.Extract, errors.New("invalid metadata JSON"))
	}
	author := meta.Uploader
	if author == "" {
		author = meta.Channel
	}
	durationMS := uint64(0)
	if meta.Duration > 0 && !math.IsInf(meta.Duration, 0) && !math.IsNaN(meta.Duration) {
		durationMS = uint64(math.Round(meta.Duration * 1000))
	}

	directArgs := []string{"-f", "bestaudio", "-g", "--no-playlist"}
	if cookiePath != "" {
		directArgs = append(directArgs, "--cookies", cookiePath)
	}
	directArgs = append(directArgs, rawURL)

	directOut, err := r.run(ctx, directArgs...)
	if err != nil {
		return Track{}, err
	}
	direct := firstLine(directOut)
	if direct == "" {
		return Track{}, gwerr.New(gwerr.Extract, errors.New("yt-dlp returned no direct URL"))
	}
	if _, err := allowlist.Direct(direct); err != nil {
		return Track{}, err
	}

	return Track{
		Title:      meta.Title,
		Author:     author,
		DurationMS: durationMS,
		StreamURL:  direct,
		Host:       host,
	}, nil
}

// Version returns the first line of yt-dlp --version for the startup log.
func (r *Resolver) Version(ctx context.Context) (string, error) {
	ctx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	out, err := r.run(ctx, "--version")
	if err != nil {
		return "", err
	}
	return firstLine(out), nil
}

func (r *Resolver) run(ctx context.Context, args ...string) ([]byte, error) {
	ctx, cancel := context.WithTimeout(ctx, r.timeout)
	defer cancel()
	cmd := exec.CommandContext(ctx, r.binary, args...)
	// The full command line contains the track URL and the cookie path, so it is
	// never logged. Only the stable code leaves this function.
	var stdout limitedBuffer
	var stderr limitedBuffer
	stdout.limit = 8 << 20
	stderr.limit = 64 << 10
	cmd.Stdout = &stdout
	cmd.Stderr = &stderr

	if err := cmd.Run(); err != nil {
		if ctx.Err() != nil {
			return nil, gwerr.New(gwerr.Extract, errors.New("yt-dlp timed out"))
		}
		if blocked(stderr.String()) {
			return nil, gwerr.New(gwerr.Blocked, errors.New("provider refused the request"))
		}
		return nil, gwerr.New(gwerr.Extract, fmt.Errorf("yt-dlp failed: %w", err))
	}
	return stdout.Bytes(), nil
}

func blocked(stderr string) bool {
	text := strings.ToLower(stderr)
	for _, marker := range []string{
		"sign in to confirm",
		"confirm you're not a bot",
		"confirm you’re not a bot",
		"bot check",
		"http error 403",
		"403 forbidden",
		"login required",
		"cookies are no longer valid",
	} {
		if strings.Contains(text, marker) {
			return true
		}
	}
	return false
}

func writeCookies(contents string) (path string, cleanup func(), err error) {
	if contents == "" {
		return "", func() {}, nil
	}
	dir, err := os.MkdirTemp("", "rostalk-music-gateway-*")
	if err != nil {
		return "", nil, err
	}
	cleanup = func() { _ = os.RemoveAll(dir) }
	if err := os.Chmod(dir, 0o700); err != nil {
		cleanup()
		return "", nil, err
	}
	path = filepath.Join(dir, "cookies.txt")
	file, err := os.OpenFile(path, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o600)
	if err != nil {
		cleanup()
		return "", nil, err
	}
	if _, err := file.WriteString(contents); err != nil {
		_ = file.Close()
		cleanup()
		return "", nil, err
	}
	if err := file.Close(); err != nil {
		cleanup()
		return "", nil, err
	}
	return path, cleanup, nil
}

func firstLine(data []byte) string {
	for _, line := range bytes.Split(data, []byte{'\n'}) {
		if value := strings.TrimSpace(string(line)); value != "" {
			return value
		}
	}
	return ""
}

// limitedBuffer keeps a bounded amount of output; a broken extractor must not
// be able to exhaust memory.
type limitedBuffer struct {
	limit int
	buf   bytes.Buffer
}

func (b *limitedBuffer) Write(p []byte) (int, error) {
	if b.limit <= 0 {
		return len(p), nil
	}
	remaining := b.limit - b.buf.Len()
	if remaining <= 0 {
		return len(p), nil
	}
	if len(p) > remaining {
		_, _ = b.buf.Write(p[:remaining])
		return len(p), nil
	}
	_, _ = b.buf.Write(p)
	return len(p), nil
}

func (b *limitedBuffer) Bytes() []byte { return b.buf.Bytes() }
func (b *limitedBuffer) String() string {
	return b.buf.String()
}

var _ io.Writer = (*limitedBuffer)(nil)
