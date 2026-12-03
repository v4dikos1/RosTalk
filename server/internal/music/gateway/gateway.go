// Package gateway owns the local link between the RosTalk server and an
// optional external music gateway.
//
// The gateway is a separate process (in practice a small helper container next
// to the server) that resolves a track link, decodes it and publishes one Opus
// track into the channel's LiveKit room as the participant "music". The server
// never downloads or decodes media itself: it only hands the gateway a
// room-bound LiveKit token and the link, and follows the position and end
// events the gateway reports.
//
// The link is a single loopback TCP connection with a shared token in the
// first message. That keeps the public server free of any provider-specific
// logic: everything about a particular source lives in the gateway, which is
// distributed separately.
package gateway

import (
	"bufio"
	"crypto/subtle"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"net"
	"strings"
	"sync"
	"time"
)

// ProtocolVersion is the version of the line-delimited JSON contract. A
// gateway that speaks a newer major version is refused; fields are additive.
const ProtocolVersion = 1

// Errors returned to the control plane.
var (
	// ErrDisabled means no gateway address or token is configured.
	ErrDisabled = errors.New("music gateway is not configured")
	// ErrUnavailable means the gateway is configured but not connected.
	ErrUnavailable = errors.New("music gateway is not connected")
)

// Timeouts of the link. They are variables so tests can shorten them.
var (
	// helloTimeout bounds the wait for the first authenticated message.
	helloTimeout = 5 * time.Second
	// writeTimeout bounds one command write.
	writeTimeout = 5 * time.Second
	// DefaultStallTimeout is how long a playing session may stay silent before
	// the link reports it as failed. The gateway reports a position once a
	// second, so this is generous.
	DefaultStallTimeout = 25 * time.Second
)

// Handler receives gateway events. Every callback runs on the link's reader or
// watchdog goroutine and must not block for long. The control plane applies the
// event to the music state and broadcasts a channel update.
type Handler interface {
	// GatewayMetadata records the title, author and duration of the track.
	GatewayMetadata(channelID, revision uint64, title, author string, durationMS uint64)
	// GatewayPosition aligns the track anchor with the reported position.
	GatewayPosition(channelID, revision uint64, positionMS uint64)
	// GatewayFinished removes the track after the gateway played it to the end.
	GatewayFinished(channelID, revision uint64)
	// GatewayFailed removes the track when the gateway could not play it or the
	// link broke. code is a short stable string, not user-facing text.
	GatewayFailed(channelID, revision uint64, code string)
}

// Config wires a Link. Address and Token are required; everything else has a
// default.
type Config struct {
	// Address is the loopback listen address, for example 127.0.0.1:7893. A
	// non-loopback address is refused: the token is the only authentication.
	Address string
	// Token is the shared secret the gateway sends in its hello message.
	Token string
	// Handler receives the events. Required.
	Handler Handler
	// Logger is optional; a discard logger is used when nil.
	Logger *slog.Logger
	// Now overrides the clock in tests. Nil means time.Now.
	Now func() time.Time
	// StallTimeout overrides DefaultStallTimeout. Zero means the default.
	StallTimeout time.Duration
}

// PlayRequest is one "play this link in this channel" command.
type PlayRequest struct {
	// Channel is the control-plane channel id.
	Channel uint64
	// Revision is the music revision the command belongs to. The gateway echoes
	// it in every event so a replaced track cannot be confused with the new one.
	Revision uint64
	// URL is the link the starter pasted; the gateway resolves it.
	URL string
	// PositionMS is where playback starts.
	PositionMS uint64
	// Room is the LiveKit room name (channel-<id>).
	Room string
	// MediaURL is the LiveKit signalling URL the gateway should join.
	MediaURL string
	// Token is a room-bound LiveKit token for the hidden "music" participant.
	Token string
	// Identity is the participant identity to join with.
	Identity string
	// Cookies is an optional Netscape cookie file for a provider that refuses
	// anonymous extraction. It is sent only over the loopback link and is
	// never logged.
	Cookies string
}

// Link is the server side of the gateway connection. One gateway serves all
// channels; a second connection replaces the first.
type Link struct {
	cfg   Config
	now   func() time.Time
	log   *slog.Logger
	stall time.Duration

	mu       sync.Mutex
	listener net.Listener
	conn     net.Conn
	encoder  *json.Encoder
	sessions map[uint64]session
	closed   bool
	done     chan struct{}
	wg       sync.WaitGroup
}

type session struct {
	revision uint64
	last     time.Time
}

type hello struct {
	Cmd     string `json:"cmd"`
	API     int    `json:"api"`
	Token   string `json:"token"`
	Name    string `json:"name,omitempty"`
	Version string `json:"version,omitempty"`
}

type command struct {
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

type event struct {
	Evt        string `json:"evt"`
	API        int    `json:"api,omitempty"`
	Channel    uint64 `json:"channel"`
	Revision   uint64 `json:"revision"`
	Title      string `json:"title,omitempty"`
	Author     string `json:"author,omitempty"`
	DurationMS uint64 `json:"duration_ms,omitempty"`
	PositionMS uint64 `json:"position_ms,omitempty"`
	Code       string `json:"code,omitempty"`
	Message    string `json:"message,omitempty"`
}

// New validates the configuration and returns an unstarted link.
func New(cfg Config) (*Link, error) {
	if cfg.Address == "" || cfg.Token == "" {
		return nil, ErrDisabled
	}
	if cfg.Handler == nil {
		return nil, errors.New("music gateway: no event handler")
	}
	host, _, err := net.SplitHostPort(cfg.Address)
	if err != nil {
		return nil, fmt.Errorf("music gateway: address %q: %w", cfg.Address, err)
	}
	if host != "localhost" {
		ip := net.ParseIP(host)
		if ip == nil || !ip.IsLoopback() {
			return nil, fmt.Errorf("music gateway: address %q is not loopback", cfg.Address)
		}
	}
	now := cfg.Now
	if now == nil {
		now = time.Now
	}
	logger := cfg.Logger
	if logger == nil {
		logger = slog.New(slog.DiscardHandler)
	}
	stall := cfg.StallTimeout
	if stall <= 0 {
		stall = DefaultStallTimeout
	}
	return &Link{
		cfg:      cfg,
		now:      now,
		log:      logger,
		stall:    stall,
		sessions: make(map[uint64]session),
		done:     make(chan struct{}),
	}, nil
}

// Start binds the loopback listener and begins accepting gateway connections.
func (l *Link) Start() error {
	l.mu.Lock()
	if l.closed {
		l.mu.Unlock()
		return errors.New("music gateway: link is closed")
	}
	listener, err := net.Listen("tcp", l.cfg.Address)
	if err != nil {
		l.mu.Unlock()
		return fmt.Errorf("music gateway: listen %s: %w", l.cfg.Address, err)
	}
	l.listener = listener
	l.mu.Unlock()

	l.wg.Add(2)
	go l.acceptLoop()
	go l.watchdog()
	l.log.Info("music gateway listening", "address", l.cfg.Address)
	return nil
}

// Close stops the listener, drops the connection and waits for the goroutines.
func (l *Link) Close() error {
	l.mu.Lock()
	if l.closed {
		l.mu.Unlock()
		return nil
	}
	l.closed = true
	close(l.done)
	listener := l.listener
	if l.conn != nil {
		_ = l.conn.Close()
		l.conn = nil
		l.encoder = nil
	}
	l.mu.Unlock()
	if listener != nil {
		_ = listener.Close()
	}
	l.wg.Wait()
	return nil
}

// Addr is the bound listen address; tests use it after Start with port zero.
func (l *Link) Addr() string {
	l.mu.Lock()
	defer l.mu.Unlock()
	if l.listener == nil {
		return ""
	}
	return l.listener.Addr().String()
}

// Connected reports whether a gateway is authenticated right now.
func (l *Link) Connected() bool {
	l.mu.Lock()
	defer l.mu.Unlock()
	return l.conn != nil
}

// Sessions lists the channels the gateway was told to play. The control plane
// reconciles them with the music state after the hub cleared a track directly.
func (l *Link) Sessions() []uint64 {
	l.mu.Lock()
	defer l.mu.Unlock()
	channels := make([]uint64, 0, len(l.sessions))
	for channel := range l.sessions {
		channels = append(channels, channel)
	}
	return channels
}

// Play hands a track to the gateway.
func (l *Link) Play(req PlayRequest) error {
	if req.Channel == 0 || req.URL == "" || req.Room == "" || req.MediaURL == "" || req.Token == "" {
		return errors.New("music gateway: incomplete play request")
	}
	l.mu.Lock()
	l.sessions[req.Channel] = session{revision: req.Revision, last: l.now()}
	l.mu.Unlock()
	err := l.send(command{
		Cmd:        "play",
		Channel:    req.Channel,
		Revision:   req.Revision,
		URL:        req.URL,
		PositionMS: req.PositionMS,
		Room:       req.Room,
		MediaURL:   req.MediaURL,
		Token:      req.Token,
		Identity:   req.Identity,
		Cookies:    req.Cookies,
	})
	if err != nil {
		l.mu.Lock()
		delete(l.sessions, req.Channel)
		l.mu.Unlock()
	}
	return err
}

// Pause freezes the gateway at its current position.
func (l *Link) Pause(channel uint64, positionMS uint64) error {
	return l.send(command{Cmd: "pause", Channel: channel, PositionMS: positionMS})
}

// Resume continues a paused track.
func (l *Link) Resume(channel uint64) error {
	return l.send(command{Cmd: "resume", Channel: channel})
}

// Seek restarts the track at positionMS.
func (l *Link) Seek(channel uint64, positionMS uint64) error {
	return l.send(command{Cmd: "seek", Channel: channel, PositionMS: positionMS})
}

// Stop ends the track in a channel. It is also sent for a SoundCloud track so a
// leftover gateway session cannot outlive a replacement.
func (l *Link) Stop(channel uint64) error {
	l.mu.Lock()
	delete(l.sessions, channel)
	l.mu.Unlock()
	return l.send(command{Cmd: "stop", Channel: channel})
}

// send writes one command. A write failure drops the connection; the reader
// then reports every active session as failed.
func (l *Link) send(cmd command) error {
	l.mu.Lock()
	defer l.mu.Unlock()
	if l.conn == nil || l.encoder == nil {
		return ErrUnavailable
	}
	_ = l.conn.SetWriteDeadline(time.Now().Add(writeTimeout))
	if err := l.encoder.Encode(cmd); err != nil {
		l.dropLocked()
		return fmt.Errorf("music gateway: send %s: %w", cmd.Cmd, ErrUnavailable)
	}
	return nil
}

// dropLocked closes the current connection. The caller holds mu.
func (l *Link) dropLocked() {
	if l.conn != nil {
		_ = l.conn.Close()
	}
	l.conn = nil
	l.encoder = nil
}

func (l *Link) acceptLoop() {
	defer l.wg.Done()
	for {
		l.mu.Lock()
		listener := l.listener
		closed := l.closed
		l.mu.Unlock()
		if closed || listener == nil {
			return
		}
		conn, err := listener.Accept()
		if err != nil {
			select {
			case <-l.done:
				return
			default:
			}
			if errors.Is(err, net.ErrClosed) {
				return
			}
			l.log.Warn("music gateway accept failed", "error", err)
			continue
		}
		l.mu.Lock()
		if l.closed {
			l.mu.Unlock()
			_ = conn.Close()
			return
		}
		l.wg.Add(1)
		l.mu.Unlock()
		go l.serve(conn)
	}
}

func (l *Link) serve(conn net.Conn) {
	defer l.wg.Done()
	reader := bufio.NewReaderSize(conn, 64<<10)
	decoder := json.NewDecoder(reader)

	_ = conn.SetReadDeadline(time.Now().Add(helloTimeout))
	var first hello
	if err := decoder.Decode(&first); err != nil {
		l.log.Warn("music gateway hello failed", "error", err)
		_ = conn.Close()
		return
	}
	if first.Cmd != "hello" || first.API != ProtocolVersion ||
		subtle.ConstantTimeCompare([]byte(first.Token), []byte(l.cfg.Token)) != 1 {
		l.log.Warn("music gateway hello rejected", "api", first.API)
		_ = conn.Close()
		return
	}
	_ = conn.SetReadDeadline(time.Time{})

	l.mu.Lock()
	if l.closed {
		l.mu.Unlock()
		_ = conn.Close()
		return
	}
	if l.conn != nil {
		// One gateway at a time: a reconnect (or a second helper) replaces the
		// old connection instead of racing it.
		_ = l.conn.Close()
	}
	l.conn = conn
	l.encoder = json.NewEncoder(conn)
	l.mu.Unlock()

	l.log.Info("music gateway connected",
		"name", first.Name, "version", first.Version)
	if err := l.writeEvent(event{Evt: "welcome", API: ProtocolVersion}); err != nil {
		l.log.Warn("music gateway welcome failed", "error", err)
	}

	for {
		var ev event
		if err := decoder.Decode(&ev); err != nil {
			break
		}
		l.apply(&ev)
	}

	l.mu.Lock()
	mine := l.conn == conn
	if mine {
		l.dropLocked()
	}
	type lost struct {
		channel  uint64
		revision uint64
	}
	orphaned := make([]lost, 0, len(l.sessions))
	if mine {
		for channel, s := range l.sessions {
			orphaned = append(orphaned, lost{channel: channel, revision: s.revision})
		}
		l.sessions = make(map[uint64]session)
	}
	l.mu.Unlock()
	_ = conn.Close()

	if mine {
		l.log.Warn("music gateway disconnected", "sessions", len(orphaned))
		for _, s := range orphaned {
			l.cfg.Handler.GatewayFailed(s.channel, s.revision, "disconnected")
		}
	}
}

func (l *Link) writeEvent(ev event) error {
	l.mu.Lock()
	defer l.mu.Unlock()
	if l.encoder == nil {
		return ErrUnavailable
	}
	_ = l.conn.SetWriteDeadline(time.Now().Add(writeTimeout))
	if err := l.encoder.Encode(ev); err != nil {
		l.dropLocked()
		return err
	}
	return nil
}

// apply records the event and forwards it. The handler runs without the lock.
func (l *Link) apply(ev *event) {
	switch ev.Evt {
	case "ready":
		l.touch(ev.Channel, ev.Revision)
	case "meta", "position":
		if !l.touch(ev.Channel, ev.Revision) {
			return
		}
		if ev.Evt == "meta" {
			l.cfg.Handler.GatewayMetadata(ev.Channel, ev.Revision, ev.Title, ev.Author, ev.DurationMS)
			return
		}
		l.cfg.Handler.GatewayPosition(ev.Channel, ev.Revision, ev.PositionMS)
	case "ended":
		if !l.finish(ev.Channel, ev.Revision) {
			return
		}
		l.cfg.Handler.GatewayFinished(ev.Channel, ev.Revision)
	case "error":
		if !l.finish(ev.Channel, ev.Revision) {
			return
		}
		code := ev.Code
		if code == "" {
			code = "failed"
		}
		// The message is for the gateway's own log: it may repeat a track id or
		// a provider error that the server must not write down.
		l.log.Warn("music gateway reported an error",
			"channel_id", ev.Channel, "code", code)
		l.cfg.Handler.GatewayFailed(ev.Channel, ev.Revision, code)
	default:
		l.log.Debug("music gateway sent an unknown event", "evt", ev.Evt)
	}
}

// touch accepts a report only for the current revision of a channel. A stale
// event from a replaced track is dropped.
func (l *Link) touch(channel, revision uint64) bool {
	l.mu.Lock()
	defer l.mu.Unlock()
	s, ok := l.sessions[channel]
	if !ok || s.revision != revision {
		return false
	}
	s.last = l.now()
	l.sessions[channel] = s
	return true
}

func (l *Link) finish(channel, revision uint64) bool {
	l.mu.Lock()
	defer l.mu.Unlock()
	s, ok := l.sessions[channel]
	if !ok || s.revision != revision {
		return false
	}
	delete(l.sessions, channel)
	return true
}

func (l *Link) watchdog() {
	defer l.wg.Done()
	interval := l.stall / 5
	if interval < 50*time.Millisecond {
		interval = 50 * time.Millisecond
	}
	ticker := time.NewTicker(interval)
	defer ticker.Stop()
	for {
		select {
		case <-l.done:
			return
		case <-ticker.C:
			l.sweep()
		}
	}
}

// sweep fails sessions that stopped reporting. It is a method so tests call it
// directly with a fake clock.
func (l *Link) sweep() {
	now := l.now()
	type stale struct {
		channel  uint64
		revision uint64
	}
	var failed []stale
	l.mu.Lock()
	for channel, s := range l.sessions {
		if now.Sub(s.last) > l.stall {
			failed = append(failed, stale{channel: channel, revision: s.revision})
			delete(l.sessions, channel)
		}
	}
	l.mu.Unlock()
	for _, f := range failed {
		l.log.Warn("music gateway session stalled",
			"channel_id", f.channel, "revision", f.revision)
		l.cfg.Handler.GatewayFailed(f.channel, f.revision, "stalled")
	}
}

// ValidateMediaURL checks that the signalling URL the gateway receives is a
// WebSocket URL. The control plane builds it from the loopback signal port or
// from an explicit override.
func ValidateMediaURL(raw string) error {
	lower := strings.ToLower(raw)
	if !strings.HasPrefix(lower, "ws://") && !strings.HasPrefix(lower, "wss://") {
		return fmt.Errorf("music gateway: media URL %q is not ws:// or wss://", raw)
	}
	return nil
}
