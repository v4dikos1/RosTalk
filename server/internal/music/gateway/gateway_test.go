package gateway

import (
	"bufio"
	"encoding/json"
	"log/slog"
	"net"
	"sync"
	"testing"
	"time"
)

const testToken = "0123456789abcdef"

// recorder is a Handler that counts events and exposes a channel for the tests
// that have to wait for an asynchronous callback.
type recorder struct {
	mu        sync.Mutex
	meta      []string
	positions []uint64
	finished  []uint64
	failed    []string
	events    chan string
}

func newRecorder() *recorder {
	return &recorder{events: make(chan string, 16)}
}

func (r *recorder) GatewayMetadata(channelID, revision uint64, title, author string, durationMS uint64) {
	r.mu.Lock()
	r.meta = append(r.meta, title)
	r.mu.Unlock()
	r.events <- "meta"
}

func (r *recorder) GatewayPosition(channelID, revision uint64, positionMS uint64) {
	r.mu.Lock()
	r.positions = append(r.positions, positionMS)
	r.mu.Unlock()
	r.events <- "position"
}

func (r *recorder) GatewayFinished(channelID, revision uint64) {
	r.mu.Lock()
	r.finished = append(r.finished, channelID)
	r.mu.Unlock()
	r.events <- "finished"
}

func (r *recorder) GatewayFailed(channelID, revision uint64, code string) {
	r.mu.Lock()
	r.failed = append(r.failed, code)
	r.mu.Unlock()
	r.events <- "failed"
}

func (r *recorder) wait(t *testing.T, kind string) {
	t.Helper()
	select {
	case got := <-r.events:
		if got != kind {
			t.Fatalf("event = %q, want %q", got, kind)
		}
	case <-time.After(2 * time.Second):
		t.Fatalf("no %q event", kind)
	}
}

func (r *recorder) countFailed() int {
	r.mu.Lock()
	defer r.mu.Unlock()
	return len(r.failed)
}

func newLink(t *testing.T, handler Handler, now func() time.Time) *Link {
	t.Helper()
	link, err := New(Config{
		Address:      "127.0.0.1:0",
		Token:        testToken,
		Handler:      handler,
		Logger:       slog.New(slog.DiscardHandler),
		Now:          now,
		StallTimeout: time.Minute,
	})
	if err != nil {
		t.Fatalf("New: %v", err)
	}
	if err := link.Start(); err != nil {
		t.Fatalf("Start: %v", err)
	}
	t.Cleanup(func() { _ = link.Close() })
	return link
}

type fakeGateway struct {
	conn net.Conn
	enc  *json.Encoder
	dec  *json.Decoder
}

func dial(t *testing.T, link *Link, token string) *fakeGateway {
	t.Helper()
	conn, err := net.Dial("tcp", link.Addr())
	if err != nil {
		t.Fatalf("dial: %v", err)
	}
	gateway := &fakeGateway{conn: conn, enc: json.NewEncoder(conn), dec: json.NewDecoder(bufio.NewReader(conn))}
	t.Cleanup(func() { _ = conn.Close() })
	if err := gateway.enc.Encode(map[string]any{
		"cmd": "hello", "api": ProtocolVersion, "token": token, "name": "fake", "version": "1",
	}); err != nil {
		t.Fatalf("hello: %v", err)
	}
	var welcome map[string]any
	_ = conn.SetReadDeadline(time.Now().Add(2 * time.Second))
	if err := gateway.dec.Decode(&welcome); err != nil {
		t.Fatalf("welcome: %v", err)
	}
	_ = conn.SetReadDeadline(time.Time{})
	return gateway
}

func (f *fakeGateway) command(t *testing.T) command {
	t.Helper()
	_ = f.conn.SetReadDeadline(time.Now().Add(2 * time.Second))
	var cmd command
	if err := f.dec.Decode(&cmd); err != nil {
		t.Fatalf("command: %v", err)
	}
	return cmd
}

func (f *fakeGateway) send(t *testing.T, ev event) {
	t.Helper()
	if err := f.enc.Encode(ev); err != nil {
		t.Fatalf("send %s: %v", ev.Evt, err)
	}
}

func TestWrongTokenIsRejected(t *testing.T) {
	link := newLink(t, newRecorder(), nil)
	conn, err := net.Dial("tcp", link.Addr())
	if err != nil {
		t.Fatalf("dial: %v", err)
	}
	defer func() { _ = conn.Close() }()
	if err := json.NewEncoder(conn).Encode(map[string]any{
		"cmd": "hello", "api": ProtocolVersion, "token": "wrong",
	}); err != nil {
		t.Fatalf("hello: %v", err)
	}
	_ = conn.SetReadDeadline(time.Now().Add(time.Second))
	var anyMessage map[string]any
	if err := json.NewDecoder(conn).Decode(&anyMessage); err == nil {
		t.Fatal("the server answered a wrong token")
	}
	if link.Connected() {
		t.Fatal("a rejected peer is connected")
	}
}

func TestPlayDeliversCommandsAndEvents(t *testing.T) {
	handler := newRecorder()
	link := newLink(t, handler, nil)
	fake := dial(t, link, testToken)
	if !link.Connected() {
		t.Fatal("not connected after a valid hello")
	}

	err := link.Play(PlayRequest{
		Channel: 7, Revision: 3, URL: "https://example.test/track",
		PositionMS: 1500, Room: "channel-7", MediaURL: "ws://127.0.0.1:7880",
		Token: "livekit-token", Identity: "music",
	})
	if err != nil {
		t.Fatalf("Play: %v", err)
	}
	cmd := fake.command(t)
	if cmd.Cmd != "play" || cmd.Channel != 7 || cmd.Revision != 3 ||
		cmd.URL != "https://example.test/track" || cmd.PositionMS != 1500 ||
		cmd.Room != "channel-7" || cmd.MediaURL != "ws://127.0.0.1:7880" ||
		cmd.Token != "livekit-token" || cmd.Identity != "music" {
		t.Fatalf("play command = %+v", cmd)
	}

	fake.send(t, event{Evt: "meta", Channel: 7, Revision: 3, Title: "Song", Author: "Artist", DurationMS: 200_000})
	handler.wait(t, "meta")
	fake.send(t, event{Evt: "position", Channel: 7, Revision: 3, PositionMS: 4000})
	handler.wait(t, "position")

	if got := link.Sessions(); len(got) != 1 || got[0] != 7 {
		t.Fatalf("sessions = %v", got)
	}
	fake.send(t, event{Evt: "ended", Channel: 7, Revision: 3})
	handler.wait(t, "finished")
	if got := link.Sessions(); len(got) != 0 {
		t.Fatalf("sessions after ended = %v", got)
	}
	if err := link.Stop(7); err != nil {
		t.Fatalf("Stop: %v", err)
	}
	if cmd := fake.command(t); cmd.Cmd != "stop" {
		t.Fatalf("stop command = %+v", cmd)
	}
}

func TestStaleRevisionIsIgnored(t *testing.T) {
	handler := newRecorder()
	link := newLink(t, handler, nil)
	fake := dial(t, link, testToken)

	if err := link.Play(PlayRequest{
		Channel: 2, Revision: 9, URL: "https://example.test/track", Room: "channel-2",
		MediaURL: "ws://127.0.0.1:7880", Token: "t", Identity: "music",
	}); err != nil {
		t.Fatalf("Play: %v", err)
	}
	_ = fake.command(t)

	// A late position from the replaced track must not be forwarded.
	fake.send(t, event{Evt: "position", Channel: 2, Revision: 8, PositionMS: 1})
	select {
	case got := <-handler.events:
		t.Fatalf("stale event was forwarded: %q", got)
	case <-time.After(150 * time.Millisecond):
	}
	fake.send(t, event{Evt: "position", Channel: 2, Revision: 9, PositionMS: 2})
	handler.wait(t, "position")
}

func TestDisconnectFailsEverySession(t *testing.T) {
	handler := newRecorder()
	link := newLink(t, handler, nil)
	fake := dial(t, link, testToken)

	if err := link.Play(PlayRequest{
		Channel: 4, Revision: 1, URL: "https://example.test/track", Room: "channel-4",
		MediaURL: "ws://127.0.0.1:7880", Token: "t", Identity: "music",
	}); err != nil {
		t.Fatalf("Play: %v", err)
	}
	_ = fake.command(t)
	_ = fake.conn.Close()
	handler.wait(t, "failed")
	if handler.countFailed() != 1 {
		t.Fatalf("failed events = %d, want 1", handler.countFailed())
	}
	if got := link.Sessions(); len(got) != 0 {
		t.Fatalf("sessions after disconnect = %v", got)
	}
}

func TestUnavailableWithoutAGateway(t *testing.T) {
	link := newLink(t, newRecorder(), nil)
	err := link.Play(PlayRequest{
		Channel: 1, Revision: 1, URL: "https://example.test/track", Room: "channel-1",
		MediaURL: "ws://127.0.0.1:7880", Token: "t", Identity: "music",
	})
	if err == nil {
		t.Fatal("Play succeeded without a gateway")
	}
}

func TestStallSweepFailsAnIdleSession(t *testing.T) {
	now := time.Date(2026, time.December, 3, 12, 0, 0, 0, time.UTC)
	clock := func() time.Time { return now }
	handler := newRecorder()
	link := newLink(t, handler, clock)
	fake := dial(t, link, testToken)

	if err := link.Play(PlayRequest{
		Channel: 5, Revision: 2, URL: "https://example.test/track", Room: "channel-5",
		MediaURL: "ws://127.0.0.1:7880", Token: "t", Identity: "music",
	}); err != nil {
		t.Fatalf("Play: %v", err)
	}
	_ = fake.command(t)
	now = now.Add(link.stall + time.Second)
	link.sweep()
	handler.wait(t, "failed")
	if got := link.Sessions(); len(got) != 0 {
		t.Fatalf("sessions after a stall = %v", got)
	}
}

func TestValidateMediaURL(t *testing.T) {
	for _, ok := range []string{"ws://127.0.0.1:7880", "wss://chat.example/rtc"} {
		if err := ValidateMediaURL(ok); err != nil {
			t.Fatalf("ValidateMediaURL(%q) = %v", ok, err)
		}
	}
	for _, bad := range []string{"http://127.0.0.1", "udp://x", ""} {
		if err := ValidateMediaURL(bad); err == nil {
			t.Fatalf("ValidateMediaURL(%q) accepted", bad)
		}
	}
}

func TestNoHandler(t *testing.T) {
	if _, err := New(Config{Address: "127.0.0.1:1", Token: testToken}); err == nil {
		t.Fatal("New accepted a link without a handler")
	}
}
