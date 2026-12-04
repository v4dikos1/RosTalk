package session

import (
	"context"
	"errors"
	"sync"
	"testing"
	"time"

	"github.com/v4dikos1/RosTalk/tools/music-gateway/internal/extract"
	"github.com/v4dikos1/RosTalk/tools/music-gateway/internal/gwerr"
	"github.com/v4dikos1/RosTalk/tools/music-gateway/internal/player"
	"github.com/v4dikos1/RosTalk/tools/music-gateway/internal/protocol"
)

type fakeEmitter struct {
	events chan protocol.Event
}

func newFakeEmitter() *fakeEmitter {
	return &fakeEmitter{events: make(chan protocol.Event, 256)}
}

func (e *fakeEmitter) Send(ev protocol.Event) error {
	e.events <- ev
	return nil
}

type fakeExtractor struct {
	track   extract.Track
	err     error
	delay   time.Duration
	started chan struct{}
}

func newFakeExtractor(track extract.Track) *fakeExtractor {
	return &fakeExtractor{track: track, started: make(chan struct{}, 16)}
}

func (e *fakeExtractor) Resolve(ctx context.Context, _, _ string) (extract.Track, error) {
	e.started <- struct{}{}
	if e.delay > 0 {
		select {
		case <-time.After(e.delay):
		case <-ctx.Done():
			return extract.Track{}, ctx.Err()
		}
	}
	if ctx.Err() != nil {
		return extract.Track{}, ctx.Err()
	}
	return e.track, e.err
}

type fakeWriter struct {
	mu       sync.Mutex
	samples  [][]byte
	closedCh chan struct{}
	once     sync.Once
}

func newFakeWriter() *fakeWriter {
	return &fakeWriter{closedCh: make(chan struct{})}
}

func (w *fakeWriter) WriteSample(data []byte, _ time.Duration) error {
	w.mu.Lock()
	defer w.mu.Unlock()
	w.samples = append(w.samples, append([]byte(nil), data...))
	return nil
}

func (w *fakeWriter) Bound() bool { return true }

func (w *fakeWriter) Close() error {
	w.once.Do(func() {
		close(w.closedCh)
	})
	return nil
}

func (w *fakeWriter) count() int {
	w.mu.Lock()
	defer w.mu.Unlock()
	return len(w.samples)
}

type fakePublisher struct {
	err     error
	started chan *fakeWriter
	mu      sync.Mutex
	writers []*fakeWriter
}

func newFakePublisher() *fakePublisher {
	return &fakePublisher{started: make(chan *fakeWriter, 16)}
}

func (p *fakePublisher) Publish(context.Context, PublishRequest) (TrackWriter, error) {
	if p.err != nil {
		return nil, p.err
	}
	writer := newFakeWriter()
	p.mu.Lock()
	p.writers = append(p.writers, writer)
	p.mu.Unlock()
	p.started <- writer
	return writer, nil
}

type fakePlayer struct {
	frames     chan player.Frame
	done       chan error
	restarts   chan time.Duration
	closed     chan struct{}
	closeOnce  sync.Once
	closeCount int
	mu         sync.Mutex
}

func newFakePlayer() *fakePlayer {
	return &fakePlayer{
		frames:   make(chan player.Frame, 32),
		done:     make(chan error, 1),
		restarts: make(chan time.Duration, 8),
		closed:   make(chan struct{}),
	}
}

func (p *fakePlayer) Frames() <-chan player.Frame { return p.frames }
func (p *fakePlayer) Done() <-chan error          { return p.done }

func (p *fakePlayer) Restart(position time.Duration) error {
	p.restarts <- position
	return nil
}

func (p *fakePlayer) Close() error {
	p.closeOnce.Do(func() {
		p.mu.Lock()
		p.closeCount++
		p.mu.Unlock()
		close(p.closed)
	})
	return nil
}

func (p *fakePlayer) wasClosed() bool {
	select {
	case <-p.closed:
		return true
	default:
		return false
	}
}

type playerSet struct {
	started chan *fakePlayer
	err     error
}

func newPlayerSet() *playerSet {
	return &playerSet{started: make(chan *fakePlayer, 16)}
}

func (s *playerSet) factory(_ context.Context, _ player.Source, _ time.Duration) (player.Player, error) {
	if s.err != nil {
		return nil, s.err
	}
	p := newFakePlayer()
	s.started <- p
	return p, nil
}

func newManager(t *testing.T, emitter *fakeEmitter, extractor *fakeExtractor, publisher *fakePublisher, players *playerSet, tune func(*Config)) *Manager {
	t.Helper()
	cfg := Config{
		Extractor:        extractor,
		Publisher:        publisher,
		Emitter:          emitter,
		PlayerFactory:    players.factory,
		PositionInterval: 20 * time.Millisecond,
		StopTimeout:      2 * time.Second,
	}
	if tune != nil {
		tune(&cfg)
	}
	manager, err := New(cfg)
	if err != nil {
		t.Fatalf("New: %v", err)
	}
	return manager
}

func playCommand(channel, revision uint64) protocol.Command {
	return protocol.Command{
		Cmd:      "play",
		Channel:  channel,
		Revision: revision,
		URL:      "https://youtu.be/abc",
		Room:     "channel-" + itoa(channel),
		MediaURL: "ws://127.0.0.1:7880",
		Token:    "livekit-token",
		Identity: "music",
	}
}

func itoa(value uint64) string {
	if value == 0 {
		return "0"
	}
	var digits [20]byte
	i := len(digits)
	for value > 0 {
		i--
		digits[i] = byte('0' + value%10)
		value /= 10
	}
	return string(digits[i:])
}

func waitEvent(t *testing.T, events <-chan protocol.Event, name string, match func(protocol.Event) bool) protocol.Event {
	t.Helper()
	deadline := time.After(3 * time.Second)
	for {
		select {
		case ev := <-events:
			if ev.Evt == name && (match == nil || match(ev)) {
				return ev
			}
		case <-deadline:
			t.Fatalf("no %q event", name)
		}
	}
}

func waitWriter(t *testing.T, publisher *fakePublisher) *fakeWriter {
	t.Helper()
	select {
	case writer := <-publisher.started:
		return writer
	case <-time.After(3 * time.Second):
		t.Fatal("publisher did not start")
		return nil
	}
}

func waitPlayer(t *testing.T, players *playerSet) *fakePlayer {
	t.Helper()
	select {
	case p := <-players.started:
		return p
	case <-time.After(3 * time.Second):
		t.Fatal("player did not start")
		return nil
	}
}

func TestPlayEmitsMetaReadyAndPositionWithRevision(t *testing.T) {
	emitter := newFakeEmitter()
	extractor := newFakeExtractor(extract.Track{
		Title: "Song", Author: "Artist", DurationMS: 214000,
		StreamURL: "https://r1---sn-test.googlevideo.com/videoplayback", Host: "youtu.be",
	})
	publisher := newFakePublisher()
	players := newPlayerSet()
	manager := newManager(t, emitter, extractor, publisher, players, nil)

	manager.Handle(playCommand(7, 3))
	writer := waitWriter(t, publisher)
	decoder := waitPlayer(t, players)

	meta := waitEvent(t, emitter.events, "meta", nil)
	if meta.Channel != 7 || meta.Revision != 3 || meta.Title != "Song" || meta.DurationMS != 214000 {
		t.Fatalf("meta = %+v", meta)
	}

	decoder.frames <- player.Frame{Data: []byte{1}, Duration: 20 * time.Millisecond}
	ready := waitEvent(t, emitter.events, "ready", nil)
	if ready.Channel != 7 || ready.Revision != 3 {
		t.Fatalf("ready = %+v", ready)
	}
	if writer.count() != 1 {
		t.Fatalf("written frames = %d, want 1", writer.count())
	}

	position := waitEvent(t, emitter.events, "position", func(ev protocol.Event) bool {
		return ev.PositionMS >= 20
	})
	if position.Channel != 7 || position.Revision != 3 {
		t.Fatalf("position = %+v", position)
	}

	manager.Handle(protocol.Command{Cmd: "stop", Channel: 7})
	waitClosed(t, writer)
	if !decoder.wasClosed() {
		t.Fatal("decoder was not closed on stop")
	}
	if manager.Count() != 0 {
		t.Fatalf("sessions = %d after stop", manager.Count())
	}
}

// The server watchdog starts at play and treats meta, ready and position as a
// sign of life. A slow extraction used to send nothing between play and meta,
// so the server could fail the track as stalled while ffmpeg was still
// starting. The keepalive reports position 0 often enough to keep touching the
// server-side session until ready.
func TestKeepaliveTouchesSessionDuringSlowExtraction(t *testing.T) {
	const stall = 150 * time.Millisecond
	emitter := newFakeEmitter()
	extractor := newFakeExtractor(extract.Track{
		Title: "Song", StreamURL: "https://r1---sn-test.googlevideo.com/x",
	})
	// Longer than the shortened stall window, like two slow yt-dlp runs.
	extractor.delay = 3 * stall
	publisher := newFakePublisher()
	players := newPlayerSet()
	manager := newManager(t, emitter, extractor, publisher, players, func(cfg *Config) {
		cfg.KeepaliveInterval = stall / 5
		// Keep the real ticker out of the post-ready assertion.
		cfg.PositionInterval = time.Second
	})

	start := time.Now()
	manager.Handle(playCommand(11, 7))
	select {
	case <-extractor.started:
	case <-time.After(time.Second):
		t.Fatal("extractor did not start")
	}

	lastTouch := start
	keepalives := 0
	for metaSeen := false; !metaSeen; {
		select {
		case ev := <-emitter.events:
			now := time.Now()
			if gap := now.Sub(lastTouch); gap > stall {
				t.Fatalf("server session would stall: %v without a touch (stall %v)", gap, stall)
			}
			switch ev.Evt {
			case "position":
				if ev.Channel != 11 || ev.Revision != 7 || ev.PositionMS != 0 {
					t.Fatalf("keepalive = %+v", ev)
				}
				keepalives++
				lastTouch = now
			case "meta":
				if ev.Channel != 11 || ev.Revision != 7 {
					t.Fatalf("meta = %+v", ev)
				}
				metaSeen = true
				lastTouch = now
			default:
				t.Fatalf("unexpected event during extraction: %+v", ev)
			}
		case <-time.After(3 * time.Second):
			t.Fatal("track did not reach meta")
		}
	}
	if keepalives < 2 {
		t.Fatalf("keepalives during %v extraction = %d, want at least 2", extractor.delay, keepalives)
	}

	decoder := waitPlayer(t, players)
	decoder.frames <- player.Frame{Data: []byte{1}, Duration: 20 * time.Millisecond}
	waitEvent(t, emitter.events, "ready", nil)

	// Nothing may follow ready from the heartbeat.
	select {
	case ev := <-emitter.events:
		t.Fatalf("event after ready: %+v", ev)
	case <-time.After(5 * (stall / 5)):
	}
	manager.StopAll()
}

func TestPausedPositionKeepsTickingAndDropsSamples(t *testing.T) {
	emitter := newFakeEmitter()
	extractor := newFakeExtractor(extract.Track{StreamURL: "https://r1---sn-test.googlevideo.com/x"})
	publisher := newFakePublisher()
	players := newPlayerSet()
	manager := newManager(t, emitter, extractor, publisher, players, func(cfg *Config) {
		cfg.PositionInterval = 10 * time.Millisecond
	})

	manager.Handle(playCommand(5, 1))
	writer := waitWriter(t, publisher)
	decoder := waitPlayer(t, players)
	decoder.frames <- player.Frame{Data: []byte{1}, Duration: 20 * time.Millisecond}
	waitEvent(t, emitter.events, "ready", nil)
	before := writer.count()

	manager.Handle(protocol.Command{Cmd: "pause", Channel: 5, PositionMS: 1000})
	// Frames read while paused are dropped but must not block ffmpeg.
	for i := 0; i < 5; i++ {
		decoder.frames <- player.Frame{Data: []byte{2}, Duration: 20 * time.Millisecond}
	}
	position := waitEvent(t, emitter.events, "position", func(ev protocol.Event) bool {
		return ev.PositionMS == 1000
	})
	if position.Revision != 1 {
		t.Fatalf("paused position revision = %d", position.Revision)
	}
	if got := writer.count(); got != before {
		t.Fatalf("writer received %d frames while paused, want %d", got, before)
	}

	manager.Handle(protocol.Command{Cmd: "resume", Channel: 5})
	decoder.frames <- player.Frame{Data: []byte{3}, Duration: 20 * time.Millisecond}
	waitCondition(t, func() bool { return writer.count() == before+1 })
	waitEvent(t, emitter.events, "position", func(ev protocol.Event) bool {
		return ev.PositionMS > 1000
	})
	manager.StopAll()
}

func TestStopUnknownChannelIsNoopAndStopIsIdempotent(t *testing.T) {
	emitter := newFakeEmitter()
	extractor := newFakeExtractor(extract.Track{StreamURL: "https://r1---sn-test.googlevideo.com/x"})
	publisher := newFakePublisher()
	players := newPlayerSet()
	manager := newManager(t, emitter, extractor, publisher, players, nil)

	manager.Handle(protocol.Command{Cmd: "stop", Channel: 99})
	select {
	case ev := <-emitter.events:
		t.Fatalf("unknown stop emitted %+v", ev)
	case <-time.After(50 * time.Millisecond):
	}

	manager.Handle(playCommand(2, 1))
	waitWriter(t, publisher)
	waitPlayer(t, players)
	manager.Handle(protocol.Command{Cmd: "stop", Channel: 2})
	manager.Handle(protocol.Command{Cmd: "stop", Channel: 2})
	waitCondition(t, func() bool { return manager.Count() == 0 })
	select {
	case ev := <-emitter.events:
		if ev.Evt == "ended" || ev.Evt == "error" {
			t.Fatalf("stop emitted %+v", ev)
		}
	case <-time.After(50 * time.Millisecond):
	}
}

func TestSeekRestartsDecoderAtPosition(t *testing.T) {
	emitter := newFakeEmitter()
	extractor := newFakeExtractor(extract.Track{StreamURL: "https://r1---sn-test.googlevideo.com/x"})
	publisher := newFakePublisher()
	players := newPlayerSet()
	manager := newManager(t, emitter, extractor, publisher, players, nil)

	manager.Handle(playCommand(3, 4))
	waitWriter(t, publisher)
	decoder := waitPlayer(t, players)

	manager.Handle(protocol.Command{Cmd: "seek", Channel: 3, PositionMS: 90000})
	select {
	case position := <-decoder.restarts:
		if position != 90*time.Second {
			t.Fatalf("restart position = %v, want 90s", position)
		}
	case <-time.After(3 * time.Second):
		t.Fatal("seek did not restart the decoder")
	}
	waitEvent(t, emitter.events, "position", func(ev protocol.Event) bool {
		return ev.PositionMS >= 90000
	})
	manager.StopAll()
}

func TestExtractorErrorEmitsStableCode(t *testing.T) {
	emitter := newFakeEmitter()
	extractor := newFakeExtractor(extract.Track{})
	extractor.err = gwerr.New(gwerr.Unsupported, errors.New("bad host"))
	publisher := newFakePublisher()
	players := newPlayerSet()
	manager := newManager(t, emitter, extractor, publisher, players, nil)

	manager.Handle(playCommand(8, 9))
	ev := waitEvent(t, emitter.events, "error", nil)
	if ev.Code != gwerr.Unsupported || ev.Channel != 8 || ev.Revision != 9 {
		t.Fatalf("error event = %+v", ev)
	}
	select {
	case <-publisher.started:
		t.Fatal("publisher started after an extractor error")
	case <-time.After(50 * time.Millisecond):
	}
}

func TestEndedEventAndWriterClose(t *testing.T) {
	emitter := newFakeEmitter()
	extractor := newFakeExtractor(extract.Track{StreamURL: "https://r1---sn-test.googlevideo.com/x"})
	publisher := newFakePublisher()
	players := newPlayerSet()
	manager := newManager(t, emitter, extractor, publisher, players, nil)

	manager.Handle(playCommand(6, 2))
	writer := waitWriter(t, publisher)
	decoder := waitPlayer(t, players)
	decoder.frames <- player.Frame{Data: []byte{1}, Duration: 20 * time.Millisecond}
	waitEvent(t, emitter.events, "ready", nil)

	decoder.done <- player.ErrEnded
	waitEvent(t, emitter.events, "ended", nil)
	waitClosed(t, writer)
	waitCondition(t, func() bool { return manager.Count() == 0 })
}

func TestFifthSessionIsBusy(t *testing.T) {
	emitter := newFakeEmitter()
	extractor := newFakeExtractor(extract.Track{StreamURL: "https://r1---sn-test.googlevideo.com/x"})
	publisher := newFakePublisher()
	players := newPlayerSet()
	manager := newManager(t, emitter, extractor, publisher, players, nil)

	for channel := uint64(1); channel <= 4; channel++ {
		manager.Handle(playCommand(channel, 1))
		waitWriter(t, publisher)
		waitPlayer(t, players)
	}
	manager.Handle(playCommand(5, 1))
	busy := waitEvent(t, emitter.events, "error", func(ev protocol.Event) bool {
		return ev.Code == gwerr.Busy
	})
	if busy.Channel != 5 {
		t.Fatalf("busy event = %+v", busy)
	}
	if manager.Count() != 4 {
		t.Fatalf("sessions = %d, want 4", manager.Count())
	}
	manager.StopAll()
}

func TestReplacementCancelsThePreviousSession(t *testing.T) {
	emitter := newFakeEmitter()
	extractor := newFakeExtractor(extract.Track{StreamURL: "https://r1---sn-test.googlevideo.com/x"})
	publisher := newFakePublisher()
	players := newPlayerSet()
	manager := newManager(t, emitter, extractor, publisher, players, nil)

	manager.Handle(playCommand(4, 1))
	firstWriter := waitWriter(t, publisher)
	firstDecoder := waitPlayer(t, players)
	waitEvent(t, emitter.events, "meta", nil)

	manager.Handle(playCommand(4, 2))
	secondWriter := waitWriter(t, publisher)
	_ = waitPlayer(t, players)
	waitEvent(t, emitter.events, "meta", func(ev protocol.Event) bool { return ev.Revision == 2 })

	waitCondition(t, firstDecoder.wasClosed)
	waitClosed(t, firstWriter)
	if manager.Count() != 1 {
		t.Fatalf("sessions = %d, want 1", manager.Count())
	}
	_ = secondWriter
	manager.StopAll()
}

func waitClosed(t *testing.T, writer *fakeWriter) {
	t.Helper()
	select {
	case <-writer.closedCh:
	case <-time.After(3 * time.Second):
		t.Fatal("writer was not closed")
	}
}

func waitCondition(t *testing.T, condition func() bool) {
	t.Helper()
	deadline := time.Now().Add(3 * time.Second)
	for time.Now().Before(deadline) {
		if condition() {
			return
		}
		time.Sleep(2 * time.Millisecond)
	}
	t.Fatal("condition was not met")
}
