package session

import (
	"context"
	"errors"
	"log/slog"
	"sync"
	"time"

	"github.com/v4dikos1/RosTalk/tools/music-gateway/internal/gwerr"
	"github.com/v4dikos1/RosTalk/tools/music-gateway/internal/player"
	"github.com/v4dikos1/RosTalk/tools/music-gateway/internal/protocol"
)

type session struct {
	cfg Config
	cmd protocol.Command
	log *slog.Logger

	ctx    context.Context
	cancel context.CancelFunc
	done   chan struct{}

	stateMu sync.Mutex
	paused  bool
	base    time.Duration
	elapsed time.Duration

	seekCh chan time.Duration
}

func newSession(cfg Config, cmd protocol.Command) *session {
	ctx, cancel := context.WithCancel(context.Background())
	return &session{
		cfg:    cfg,
		cmd:    cmd,
		log:    cfg.Logger,
		ctx:    ctx,
		cancel: cancel,
		done:   make(chan struct{}),
		base:   millis(cmd.PositionMS),
		seekCh: make(chan time.Duration, 4),
	}
}

func (s *session) Stop() { s.cancel() }

func (s *session) Wait(timeout time.Duration) bool {
	timer := time.NewTimer(timeout)
	defer timer.Stop()
	select {
	case <-s.done:
		return true
	case <-timer.C:
		return false
	}
}

func (s *session) Pause(positionMS uint64) {
	s.stateMu.Lock()
	s.paused = true
	s.base = millis(positionMS)
	s.elapsed = 0
	s.stateMu.Unlock()
}

func (s *session) Resume() {
	s.stateMu.Lock()
	s.paused = false
	s.stateMu.Unlock()
}

func (s *session) Seek(positionMS uint64) {
	position := millis(positionMS)
	s.stateMu.Lock()
	s.base = position
	s.elapsed = 0
	s.stateMu.Unlock()
	// The run loop owns the decoder. A seek that arrives before it starts is
	// covered by the new base; this extra request is harmless.
	select {
	case s.seekCh <- position:
	default:
	}
}

func (s *session) Run() {
	defer close(s.done)

	// The server's stall watchdog starts at play and only accepts meta, ready
	// and position. Extraction can run two yt-dlp calls, so keep the session
	// touched until ready even before the decoder exists.
	heartbeatCtx, stopHeartbeat := context.WithCancel(s.ctx)
	var heartbeat sync.WaitGroup
	heartbeat.Add(1)
	go func() {
		defer heartbeat.Done()
		s.keepalive(heartbeatCtx)
	}()
	defer func() {
		stopHeartbeat()
		heartbeat.Wait()
	}()

	track := Track{Title: "Test tone", Author: "RosTalk"}
	if !s.cfg.Tone {
		resolved, err := s.cfg.Extractor.Resolve(s.ctx, s.cmd.URL, s.cmd.Cookies)
		if err != nil {
			if s.ctx.Err() != nil {
				return
			}
			s.fail(gwerr.Code(err))
			return
		}
		track = resolved
	}

	s.log.Info("music gateway track started",
		"channel_id", s.cmd.Channel, "revision", s.cmd.Revision, "host", track.Host)
	s.send(protocol.Event{
		Evt:        "meta",
		Channel:    s.cmd.Channel,
		Revision:   s.cmd.Revision,
		Title:      track.Title,
		Author:     track.Author,
		DurationMS: track.DurationMS,
	})

	writer, err := s.cfg.Publisher.Publish(s.ctx, PublishRequest{
		Channel:  s.cmd.Channel,
		Revision: s.cmd.Revision,
		Room:     s.cmd.Room,
		MediaURL: s.cmd.MediaURL,
		Token:    s.cmd.Token,
		Identity: s.cmd.Identity,
	})
	if err != nil {
		if s.ctx.Err() != nil {
			return
		}
		s.fail(gwerr.Publish)
		return
	}
	defer func() { _ = writer.Close() }()

	source := player.Source{URL: track.StreamURL, Tone: s.cfg.Tone}
	decoder, err := s.cfg.PlayerFactory(s.ctx, source, s.position())
	if err != nil {
		if s.ctx.Err() != nil {
			return
		}
		s.fail(gwerr.Decode)
		return
	}
	defer func() { _ = decoder.Close() }()

	ticker := time.NewTicker(s.cfg.PositionInterval)
	defer ticker.Stop()

	frames := decoder.Frames()
	done := decoder.Done()
	ready := false
	for {
		select {
		case <-s.ctx.Done():
			return
		case <-ticker.C:
			// Also sent while paused: the server watchdog has no paused flag.
			s.sendPosition()
		case position := <-s.seekCh:
			if s.ctx.Err() != nil {
				return
			}
			if err := decoder.Restart(position); err != nil {
				s.fail(gwerr.Decode)
				return
			}
		case frame, ok := <-frames:
			if !ok {
				frames = nil
				continue
			}
			if s.isPaused() {
				// Keep reading so ffmpeg does not block on the pipe; the server
				// still receives a position every second.
				continue
			}
			if err := writer.WriteSample(frame.Data, frame.Duration); err != nil {
				if s.ctx.Err() != nil {
					return
				}
				s.fail(gwerr.Publish)
				return
			}
			if !writer.Bound() {
				// The SDK drops samples until the track is bound, so do not move
				// the position and do not claim ready yet.
				continue
			}
			s.advance(frame.Duration)
			if !ready {
				ready = true
				// Stop the keepalive before ready so it cannot interleave with
				// the real position ticker.
				stopHeartbeat()
				heartbeat.Wait()
				s.send(protocol.Event{
					Evt:      "ready",
					Channel:  s.cmd.Channel,
					Revision: s.cmd.Revision,
				})
			}
		case err, ok := <-done:
			if !ok {
				done = nil
				continue
			}
			if s.ctx.Err() != nil {
				return
			}
			if err == nil || errors.Is(err, player.ErrEnded) {
				s.send(protocol.Event{
					Evt:      "ended",
					Channel:  s.cmd.Channel,
					Revision: s.cmd.Revision,
				})
				return
			}
			s.fail(gwerr.Decode)
			return
		}
		if frames == nil && done == nil {
			if s.ctx.Err() != nil {
				return
			}
			s.fail(gwerr.Decode)
			return
		}
	}
}

func (s *session) fail(code string) {
	s.log.Warn("music gateway track failed",
		"channel_id", s.cmd.Channel, "revision", s.cmd.Revision, "code", code)
	s.send(protocol.Event{
		Evt:      "error",
		Channel:  s.cmd.Channel,
		Revision: s.cmd.Revision,
		Code:     code,
	})
}

// keepalive reports position 0 while the track is still being prepared. It
// stops at ready, on an error and when the session context is cancelled, so it
// stays bounded and never competes with the real position ticker. It logs
// nothing: the URL must not be written down.
func (s *session) keepalive(ctx context.Context) {
	interval := s.cfg.KeepaliveInterval
	if interval <= 0 {
		return
	}
	ticker := time.NewTicker(interval)
	defer ticker.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			s.send(protocol.Event{
				Evt:        "position",
				Channel:    s.cmd.Channel,
				Revision:   s.cmd.Revision,
				PositionMS: 0,
			})
		}
	}
}

func (s *session) sendPosition() {
	s.send(protocol.Event{
		Evt:        "position",
		Channel:    s.cmd.Channel,
		Revision:   s.cmd.Revision,
		PositionMS: uint64(s.position() / time.Millisecond),
	})
}

func (s *session) send(ev protocol.Event) {
	if s.cfg.Emitter == nil {
		return
	}
	if err := s.cfg.Emitter.Send(ev); err != nil {
		s.log.Debug("music gateway could not send an event",
			"evt", ev.Evt, "channel_id", ev.Channel, "revision", ev.Revision)
	}
}

func (s *session) isPaused() bool {
	s.stateMu.Lock()
	defer s.stateMu.Unlock()
	return s.paused
}

func (s *session) advance(d time.Duration) {
	s.stateMu.Lock()
	s.elapsed += d
	s.stateMu.Unlock()
}

func (s *session) position() time.Duration {
	s.stateMu.Lock()
	defer s.stateMu.Unlock()
	return s.base + s.elapsed
}

func millis(ms uint64) time.Duration {
	return time.Duration(ms) * time.Millisecond
}
