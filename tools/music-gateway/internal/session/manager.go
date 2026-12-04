// Package session owns the per-channel playback sessions: it queues a track,
// connects to the room, publishes one Opus track and reports meta, ready,
// position, ended and error events back over the control link.
package session

import (
	"context"
	"errors"
	"log/slog"
	"sync"
	"time"

	"github.com/v4dikos1/RosTalk/tools/music-gateway/internal/extract"
	"github.com/v4dikos1/RosTalk/tools/music-gateway/internal/gwerr"
	"github.com/v4dikos1/RosTalk/tools/music-gateway/internal/player"
	"github.com/v4dikos1/RosTalk/tools/music-gateway/internal/protocol"
)

// DefaultMaxSessions is the number of channels one gateway decodes at once.
const DefaultMaxSessions = 4

// Emitter writes one event to the server.
type Emitter interface {
	Send(protocol.Event) error
}

// Extractor resolves a track link.
type Extractor interface {
	Resolve(ctx context.Context, rawURL, cookies string) (Track, error)
}

// Track is one resolved playable item.
type Track = extract.Track

// Publisher joins a room and publishes one track.
type Publisher interface {
	Publish(ctx context.Context, req PublishRequest) (TrackWriter, error)
}

// TrackWriter receives encoded Opus frames.
type TrackWriter interface {
	WriteSample(data []byte, duration time.Duration) error
	// Bound reports whether the track is attached to the peer connection. The
	// ready event is sent only after a frame was written to a bound track.
	Bound() bool
	Close() error
}

// PublishRequest is everything the LiveKit publisher needs.
type PublishRequest struct {
	Channel  uint64
	Revision uint64
	Room     string
	MediaURL string
	Token    string
	Identity string
}

// Config wires a Manager. Extractor may be nil in tone mode; Publisher and
// PlayerFactory are always required.
type Config struct {
	Extractor     Extractor
	Publisher     Publisher
	Emitter       Emitter
	PlayerFactory player.Factory
	Logger        *slog.Logger
	// Tone makes every play publish a generated sine instead of resolving the
	// URL. It is the S1 live test path and needs no yt-dlp.
	Tone bool
	// MaxSessions defaults to DefaultMaxSessions.
	MaxSessions int
	// PositionInterval defaults to one second.
	PositionInterval time.Duration
	// KeepaliveInterval defaults to five seconds. It must stay well under the
	// server's 25 s stall watchdog, because extraction (two yt-dlp runs) can take
	// longer than that before the first position tick.
	KeepaliveInterval time.Duration
	// StopTimeout bounds how long a replacement waits for the old session.
	StopTimeout time.Duration
}

// Manager routes commands to sessions. It implements link.Handler.
type Manager struct {
	cfg Config
	log *slog.Logger

	mu       sync.Mutex
	sessions map[uint64]*session
}

// New validates the configuration.
func New(cfg Config) (*Manager, error) {
	if cfg.Publisher == nil {
		return nil, errors.New("music gateway: no publisher")
	}
	if cfg.PlayerFactory == nil {
		return nil, errors.New("music gateway: no player factory")
	}
	if cfg.Extractor == nil && !cfg.Tone {
		return nil, errors.New("music gateway: no extractor")
	}
	if cfg.MaxSessions <= 0 {
		cfg.MaxSessions = DefaultMaxSessions
	}
	if cfg.PositionInterval <= 0 {
		cfg.PositionInterval = time.Second
	}
	if cfg.KeepaliveInterval <= 0 {
		cfg.KeepaliveInterval = 5 * time.Second
	}
	if cfg.StopTimeout <= 0 {
		cfg.StopTimeout = 5 * time.Second
	}
	logger := cfg.Logger
	if logger == nil {
		logger = slog.New(slog.DiscardHandler)
	}
	cfg.Logger = logger
	return &Manager{
		cfg:      cfg,
		log:      logger,
		sessions: make(map[uint64]*session),
	}, nil
}

// SetEmitter installs the control-link writer. It is called once before the
// link starts accepting commands, but the lock keeps the race detector honest.
func (m *Manager) SetEmitter(emitter Emitter) {
	m.mu.Lock()
	m.cfg.Emitter = emitter
	m.mu.Unlock()
}

// Handle applies one command. It returns quickly; session work runs in its own
// goroutine.
func (m *Manager) Handle(cmd protocol.Command) {
	switch cmd.Cmd {
	case "play":
		m.play(cmd)
	case "pause":
		m.withSession(cmd.Channel, func(s *session) { s.Pause(cmd.PositionMS) })
	case "resume":
		m.withSession(cmd.Channel, func(s *session) { s.Resume() })
	case "seek":
		m.withSession(cmd.Channel, func(s *session) { s.Seek(cmd.PositionMS) })
	case "stop":
		m.stop(cmd.Channel)
	default:
		m.log.Debug("music gateway ignored an unknown command", "cmd", cmd.Cmd)
	}
}

// Connected is part of link.Handler.
func (m *Manager) Connected() {
	m.log.Info("music gateway server link connected")
}

// Disconnected is part of link.Handler. The server drops every session when the
// link breaks, so the gateway must stop its decoders too.
func (m *Manager) Disconnected() {
	m.log.Warn("music gateway server link lost, stopping sessions")
	m.StopAll()
}

// StopAll cancels every session without reporting ended or error.
func (m *Manager) StopAll() {
	m.mu.Lock()
	sessions := make([]*session, 0, len(m.sessions))
	for _, s := range m.sessions {
		sessions = append(sessions, s)
	}
	m.sessions = make(map[uint64]*session)
	m.mu.Unlock()
	for _, s := range sessions {
		s.Stop()
	}
}

// Count is the number of active sessions.
func (m *Manager) Count() int {
	m.mu.Lock()
	defer m.mu.Unlock()
	return len(m.sessions)
}

func (m *Manager) play(cmd protocol.Command) {
	if cmd.Channel == 0 {
		m.log.Warn("music gateway ignored a play without a channel")
		return
	}

	m.mu.Lock()
	old := m.sessions[cmd.Channel]
	if old != nil {
		delete(m.sessions, cmd.Channel)
	}
	m.mu.Unlock()

	if old != nil {
		old.Stop()
		if !old.Wait(m.cfg.StopTimeout) {
			m.log.Warn("music gateway old session did not stop in time",
				"channel_id", cmd.Channel, "revision", cmd.Revision)
		}
	}

	m.mu.Lock()
	if len(m.sessions) >= m.cfg.MaxSessions {
		m.mu.Unlock()
		m.send(protocol.Event{
			Evt:      "error",
			Channel:  cmd.Channel,
			Revision: cmd.Revision,
			Code:     gwerr.Busy,
		})
		m.log.Warn("music gateway rejected a track",
			"channel_id", cmd.Channel, "revision", cmd.Revision, "code", gwerr.Busy)
		return
	}
	s := newSession(m.cfg, cmd)
	m.sessions[cmd.Channel] = s
	m.mu.Unlock()

	go m.run(s)
}

func (m *Manager) run(s *session) {
	defer m.remove(s)
	s.Run()
}

func (m *Manager) remove(s *session) {
	m.mu.Lock()
	if m.sessions[s.cmd.Channel] == s {
		delete(m.sessions, s.cmd.Channel)
	}
	m.mu.Unlock()
}

func (m *Manager) stop(channel uint64) {
	if channel == 0 {
		return
	}
	m.mu.Lock()
	s := m.sessions[channel]
	if s != nil {
		delete(m.sessions, channel)
	}
	m.mu.Unlock()
	if s == nil {
		// Stop is also sent for a SoundCloud track, so an unknown channel is a
		// normal no-op.
		return
	}
	s.Stop()
}

func (m *Manager) withSession(channel uint64, fn func(*session)) {
	if channel == 0 {
		return
	}
	m.mu.Lock()
	s := m.sessions[channel]
	m.mu.Unlock()
	if s != nil {
		fn(s)
	}
}

func (m *Manager) send(ev protocol.Event) {
	m.mu.Lock()
	emitter := m.cfg.Emitter
	m.mu.Unlock()
	if emitter == nil {
		return
	}
	if err := emitter.Send(ev); err != nil {
		m.log.Debug("music gateway could not send an event",
			"evt", ev.Evt, "channel_id", ev.Channel, "revision", ev.Revision)
	}
}
