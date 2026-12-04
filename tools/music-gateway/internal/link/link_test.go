package link

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"log/slog"
	"net"
	"sync"
	"testing"
	"time"

	"github.com/v4dikos1/RosTalk/tools/music-gateway/internal/protocol"
)

type captured struct {
	mu           sync.Mutex
	commands     []protocol.Command
	connected    chan struct{}
	disconnected chan struct{}
}

func newCaptured() *captured {
	return &captured{
		connected:    make(chan struct{}, 1),
		disconnected: make(chan struct{}, 1),
	}
}

func (c *captured) Handle(cmd protocol.Command) {
	c.mu.Lock()
	c.commands = append(c.commands, cmd)
	c.mu.Unlock()
}

func (c *captured) Connected()    { c.connected <- struct{}{} }
func (c *captured) Disconnected() { c.disconnected <- struct{}{} }

func (c *captured) snapshot() []protocol.Command {
	c.mu.Lock()
	defer c.mu.Unlock()
	return append([]protocol.Command(nil), c.commands...)
}

func newTestClient(t *testing.T, address string, handler Handler) *Client {
	t.Helper()
	client, err := New(Config{
		Address:      address,
		Token:        "0123456789abcdef",
		Name:         "test",
		Version:      "1",
		Handler:      handler,
		Logger:       slog.New(slog.DiscardHandler),
		MinBackoff:   10 * time.Millisecond,
		MaxBackoff:   50 * time.Millisecond,
		HelloTimeout: time.Second,
	})
	if err != nil {
		t.Fatalf("New: %v", err)
	}
	return client
}

func TestHandshakeCommandsAndMalformedLine(t *testing.T) {
	listener, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatalf("listen: %v", err)
	}
	defer func() { _ = listener.Close() }()

	serverErr := make(chan error, 1)
	go func() {
		conn, err := listener.Accept()
		if err != nil {
			serverErr <- err
			return
		}
		defer func() { _ = conn.Close() }()
		reader := bufio.NewScanner(conn)
		if !reader.Scan() {
			serverErr <- errors.New("no hello")
			return
		}
		var hello protocol.Hello
		if err := json.Unmarshal(reader.Bytes(), &hello); err != nil {
			serverErr <- err
			return
		}
		if hello.Cmd != "hello" || hello.API != protocol.Version || hello.Token != "0123456789abcdef" {
			serverErr <- errors.New("bad hello")
			return
		}
		if err := json.NewEncoder(conn).Encode(protocol.Welcome{Evt: "welcome", API: protocol.Version}); err != nil {
			serverErr <- err
			return
		}
		lines := []string{
			`{"cmd":"play","channel":7,"revision":3,"url":"https://example.test/x","future":42}`,
			`{not json`,
			`{"cmd":"stop","channel":7,"extra":{"x":1}}`,
		}
		for _, line := range lines {
			if _, err := conn.Write([]byte(line + "\n")); err != nil {
				serverErr <- err
				return
			}
		}
		serverErr <- nil
	}()

	handler := newCaptured()
	client := newTestClient(t, listener.Addr().String(), handler)
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	done := make(chan error, 1)
	go func() { done <- client.Run(ctx) }()

	select {
	case <-handler.connected:
	case <-time.After(2 * time.Second):
		t.Fatal("no Connected callback")
	}
	waitCommands(t, handler, 2)
	commands := handler.snapshot()
	if commands[0].Cmd != "play" || commands[0].Channel != 7 || commands[0].Revision != 3 {
		t.Fatalf("first command = %+v", commands[0])
	}
	if commands[1].Cmd != "stop" || commands[1].Channel != 7 {
		t.Fatalf("malformed line broke the stream: %+v", commands[1])
	}
	if err := <-serverErr; err != nil {
		t.Fatalf("server: %v", err)
	}

	cancel()
	select {
	case err := <-done:
		if err != nil {
			t.Fatalf("Run: %v", err)
		}
	case <-time.After(2 * time.Second):
		t.Fatal("Run did not stop")
	}
}

func TestUnexpectedWelcomeIsRejected(t *testing.T) {
	listener, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatalf("listen: %v", err)
	}
	defer func() { _ = listener.Close() }()
	go func() {
		conn, err := listener.Accept()
		if err != nil {
			return
		}
		defer func() { _ = conn.Close() }()
		reader := bufio.NewScanner(conn)
		_ = reader.Scan()
		_ = json.NewEncoder(conn).Encode(protocol.Welcome{Evt: "not-welcome", API: 2})
	}()

	handler := newCaptured()
	client := newTestClient(t, listener.Addr().String(), handler)
	err = client.serve(context.Background())
	if err == nil {
		t.Fatal("serve accepted an unexpected welcome")
	}
	select {
	case <-handler.connected:
		t.Fatal("Connected was called without a valid welcome")
	default:
	}
}

func TestSendWithoutConnection(t *testing.T) {
	handler := newCaptured()
	client := newTestClient(t, "127.0.0.1:1", handler)
	err := client.Send(protocol.Event{Evt: "position", Channel: 1, Revision: 1})
	if !errors.Is(err, ErrUnavailable) {
		t.Fatalf("Send = %v, want ErrUnavailable", err)
	}
}

func TestRetryDelayBoundsAndCap(t *testing.T) {
	handler := newCaptured()
	client := newTestClient(t, "127.0.0.1:1", handler)
	client.cfg.MinBackoff = time.Second
	client.cfg.MaxBackoff = 30 * time.Second
	for attempt := 1; attempt <= 12; attempt++ {
		delay := client.retryDelay(attempt)
		base := time.Second
		for i := 1; i < attempt && base < 30*time.Second; i++ {
			base *= 2
		}
		if base > 30*time.Second {
			base = 30 * time.Second
		}
		low := base - base/4
		high := base + base/4
		if delay < low || delay > high {
			t.Fatalf("attempt %d delay = %v, want %v..%v", attempt, delay, low, high)
		}
		if delay > 38*time.Second {
			t.Fatalf("attempt %d delay = %v, above the jittered cap", attempt, delay)
		}
	}
}

func waitCommands(t *testing.T, handler *captured, want int) {
	t.Helper()
	deadline := time.Now().Add(2 * time.Second)
	for time.Now().Before(deadline) {
		if len(handler.snapshot()) >= want {
			return
		}
		time.Sleep(5 * time.Millisecond)
	}
	t.Fatalf("got %d commands, want %d", len(handler.snapshot()), want)
}
