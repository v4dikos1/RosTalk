// Package media decodes a track with ffmpeg and forwards its RTP Opus packets
// as audio frames. ffmpeg does the Opus encoding; the gateway has no cgo and no
// encoder of its own.
package media

import (
	"context"
	"fmt"
	"log/slog"
	"net"
	"os/exec"
	"strconv"
	"sync"
	"time"

	"github.com/v4dikos1/RosTalk/tools/music-gateway/internal/player"
	"github.com/v4dikos1/RosTalk/tools/music-gateway/internal/rtpstream"
)

const (
	payloadType = 111
	frameSize   = 20
	sampleRate  = 48000
)

// Options configures the ffmpeg player.
type Options struct {
	// Binary is the ffmpeg executable name or path. Default "ffmpeg".
	Binary string
	// Logger is optional.
	Logger *slog.Logger
}

// Audio is one ffmpeg process and the UDP socket that receives its RTP stream.
type Audio struct {
	binary string
	source player.Source
	log    *slog.Logger

	ctx    context.Context
	cancel context.CancelFunc
	conn   *net.UDPConn

	frames chan player.Frame
	done   chan error

	controlMu sync.Mutex
	mu        sync.Mutex
	proc      *process
	closed    bool
}

type process struct {
	cmd    *exec.Cmd
	cancel context.CancelFunc
	exited chan struct{}
}

// New binds a loopback UDP port and starts ffmpeg. start is where decoding
// begins (zero for the start of the track).
func New(ctx context.Context, source player.Source, start time.Duration, opts Options) (*Audio, error) {
	binary := opts.Binary
	if binary == "" {
		binary = "ffmpeg"
	}
	logger := opts.Logger
	if logger == nil {
		logger = slog.New(slog.DiscardHandler)
	}
	conn, err := net.ListenUDP("udp", &net.UDPAddr{IP: net.IPv4(127, 0, 0, 1), Port: 0})
	if err != nil {
		return nil, fmt.Errorf("music gateway: bind RTP socket: %w", err)
	}
	pctx, cancel := context.WithCancel(ctx)
	a := &Audio{
		binary: binary,
		source: source,
		log:    logger,
		ctx:    pctx,
		cancel: cancel,
		conn:   conn,
		frames: make(chan player.Frame, 64),
		done:   make(chan error, 1),
	}
	go a.watchContext()
	go a.readPackets()

	a.controlMu.Lock()
	err = a.startLocked(start)
	a.controlMu.Unlock()
	if err != nil {
		_ = conn.Close()
		cancel()
		return nil, err
	}
	return a, nil
}

// Frames implements player.Player.
func (a *Audio) Frames() <-chan player.Frame { return a.frames }

// Done implements player.Player.
func (a *Audio) Done() <-chan error { return a.done }

// Restart implements player.Player. It keeps the published track and the UDP
// socket, but starts a fresh ffmpeg at position.
func (a *Audio) Restart(position time.Duration) error {
	a.controlMu.Lock()
	defer a.controlMu.Unlock()

	a.mu.Lock()
	if a.closed {
		a.mu.Unlock()
		return fmt.Errorf("music gateway: restart a closed player")
	}
	old := a.proc
	a.proc = nil
	a.mu.Unlock()

	if old != nil {
		old.cancel()
		<-old.exited
	}
	return a.startLocked(position)
}

// Close implements player.Player.
func (a *Audio) Close() error {
	a.controlMu.Lock()
	defer a.controlMu.Unlock()

	a.mu.Lock()
	if a.closed {
		a.mu.Unlock()
		return nil
	}
	a.closed = true
	proc := a.proc
	a.proc = nil
	a.mu.Unlock()

	a.cancel()
	if proc != nil {
		proc.cancel()
		<-proc.exited
	}
	_ = a.conn.Close()
	return nil
}

func (a *Audio) watchContext() {
	<-a.ctx.Done()
	_ = a.conn.Close()
}

func (a *Audio) readPackets() {
	buf := make([]byte, 2048)
	for {
		n, _, err := a.conn.ReadFromUDP(buf)
		if err != nil {
			return
		}
		payload, err := rtpstream.Decode(buf[:n])
		if err != nil {
			continue
		}
		select {
		case a.frames <- player.Frame{Data: payload, Duration: rtpstream.FrameDuration}:
		case <-a.ctx.Done():
			return
		}
	}
}

// startLocked starts one ffmpeg. The caller holds controlMu.
func (a *Audio) startLocked(start time.Duration) error {
	port := a.conn.LocalAddr().(*net.UDPAddr).Port
	pctx, cancel := context.WithCancel(a.ctx)
	// CommandContext also kills the process when the player context ends.
	cmd := exec.CommandContext(pctx, a.binary, a.args(port, start)...)
	cmd.Stdout = nil
	cmd.Stderr = nil
	if err := cmd.Start(); err != nil {
		cancel()
		return fmt.Errorf("music gateway: start ffmpeg: %w", err)
	}
	proc := &process{cmd: cmd, cancel: cancel, exited: make(chan struct{})}
	a.mu.Lock()
	a.proc = proc
	a.mu.Unlock()
	go a.wait(proc)
	a.log.Debug("music gateway decoder started")
	return nil
}

func (a *Audio) wait(proc *process) {
	defer close(proc.exited)
	err := proc.cmd.Wait()
	proc.cancel()

	a.mu.Lock()
	current := a.proc == proc
	if current {
		a.proc = nil
	}
	closed := a.closed
	a.mu.Unlock()
	if !current || closed || a.ctx.Err() != nil {
		return
	}
	if err == nil {
		a.log.Debug("music gateway decoder reached the end")
		select {
		case a.done <- player.ErrEnded:
		default:
		}
		return
	}
	a.log.Warn("music gateway decoder failed", "code", "decode")
	select {
	case a.done <- err:
	default:
	}
}

func (a *Audio) args(port int, start time.Duration) []string {
	args := []string{
		"-nostdin", "-hide_banner", "-loglevel", "error",
		"-re",
		"-reconnect", "1",
		"-reconnect_streamed", "1",
		"-reconnect_delay_max", "5",
	}
	if start > 0 {
		args = append(args, "-ss", seconds(start))
	}
	if a.source.Tone {
		args = append(args,
			"-f", "lavfi",
			"-i", "sine=frequency=440:sample_rate=48000")
	} else {
		args = append(args, "-i", a.source.URL)
	}
	args = append(args,
		"-vn",
		"-ac", "2",
		"-ar", strconv.Itoa(sampleRate),
		"-c:a", "libopus",
		"-b:a", "192k",
		"-frame_duration", strconv.Itoa(frameSize),
		"-f", "rtp",
		"-payload_type", strconv.Itoa(payloadType),
		fmt.Sprintf("rtp://127.0.0.1:%d?pkt_size=1200", port),
	)
	return args
}

func seconds(d time.Duration) string {
	return strconv.FormatFloat(d.Seconds(), 'f', 3, 64)
}
