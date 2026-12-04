// Package link is the gateway side of the loopback control connection. It
// authenticates with hello/welcome, reads line-delimited JSON commands and
// reconnects with exponential backoff when the server goes away.
package link

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"math/rand/v2"
	"net"
	"sync"
	"time"

	"github.com/v4dikos1/RosTalk/tools/music-gateway/internal/protocol"
)

// ErrUnavailable means the gateway is not connected to the server right now.
var ErrUnavailable = errors.New("music gateway link is not connected")

// Handler receives commands and connection transitions. All callbacks run on
// the link reader goroutine, except Send which may be called from sessions.
type Handler interface {
	// Handle applies one command. It must return quickly: long work belongs in
	// a session goroutine.
	Handle(protocol.Command)
	// Connected runs after a successful hello/welcome exchange.
	Connected()
	// Disconnected runs when an established connection ends. Sessions belong to
	// the connection, so they must be stopped here.
	Disconnected()
}

// Config wires a Client.
type Config struct {
	// Address is the loopback server address, for example 127.0.0.1:7893.
	Address string
	// Token is the shared secret from ROSTALK_MUSIC_GATEWAY_TOKEN.
	Token string
	// Name and Version are informational values in hello.
	Name    string
	Version string
	// Handler is required.
	Handler Handler
	// Logger is optional.
	Logger *slog.Logger

	DialTimeout  time.Duration
	HelloTimeout time.Duration
	WriteTimeout time.Duration
	MinBackoff   time.Duration
	MaxBackoff   time.Duration
	// Dial overrides net.Dialer.DialContext in tests.
	Dial func(ctx context.Context, network, address string) (net.Conn, error)
}

// Client maintains one authenticated connection to the server.
type Client struct {
	cfg Config
	log *slog.Logger

	mu      sync.Mutex
	conn    net.Conn
	writeMu sync.Mutex
}

// New returns an unstarted client.
func New(cfg Config) (*Client, error) {
	if cfg.Address == "" {
		return nil, errors.New("music gateway link: no address")
	}
	if cfg.Token == "" {
		return nil, errors.New("music gateway link: no token")
	}
	if cfg.Handler == nil {
		return nil, errors.New("music gateway link: no handler")
	}
	if cfg.Name == "" {
		cfg.Name = "rostalk-music-gateway"
	}
	if cfg.DialTimeout <= 0 {
		cfg.DialTimeout = 5 * time.Second
	}
	if cfg.HelloTimeout <= 0 {
		cfg.HelloTimeout = 5 * time.Second
	}
	if cfg.WriteTimeout <= 0 {
		cfg.WriteTimeout = 5 * time.Second
	}
	if cfg.MinBackoff <= 0 {
		cfg.MinBackoff = time.Second
	}
	if cfg.MaxBackoff <= 0 {
		cfg.MaxBackoff = 30 * time.Second
	}
	if cfg.MaxBackoff < cfg.MinBackoff {
		cfg.MaxBackoff = cfg.MinBackoff
	}
	logger := cfg.Logger
	if logger == nil {
		logger = slog.New(slog.DiscardHandler)
	}
	return &Client{cfg: cfg, log: logger}, nil
}

// Run connects until ctx is canceled. A failed connection is retried with the
// configured backoff and jitter.
func (c *Client) Run(ctx context.Context) error {
	attempt := 0
	for {
		if ctx.Err() != nil {
			return nil
		}
		err := c.serve(ctx)
		if ctx.Err() != nil {
			return nil
		}
		attempt++
		delay := c.retryDelay(attempt)
		c.log.Warn("music gateway link lost, retrying",
			"retry_in_ms", delay.Milliseconds())
		if err != nil {
			c.log.Debug("music gateway link error", "error", err)
		}
		timer := time.NewTimer(delay)
		select {
		case <-ctx.Done():
			timer.Stop()
			return nil
		case <-timer.C:
		}
	}
}

// Send writes one event. It is safe to call from session goroutines.
func (c *Client) Send(ev protocol.Event) error {
	line, err := json.Marshal(ev)
	if err != nil {
		return fmt.Errorf("music gateway link: encode %s: %w", ev.Evt, err)
	}
	line = append(line, '\n')

	c.mu.Lock()
	conn := c.conn
	c.mu.Unlock()
	if conn == nil {
		return ErrUnavailable
	}

	c.writeMu.Lock()
	defer c.writeMu.Unlock()
	_ = conn.SetWriteDeadline(time.Now().Add(c.cfg.WriteTimeout))
	if _, err := conn.Write(line); err != nil {
		c.clearConn(conn)
		_ = conn.Close()
		return fmt.Errorf("music gateway link: send %s: %w", ev.Evt, ErrUnavailable)
	}
	return nil
}

func (c *Client) retryDelay(attempt int) time.Duration {
	delay := c.cfg.MinBackoff
	for i := 1; i < attempt && delay < c.cfg.MaxBackoff; i++ {
		delay *= 2
		if delay > c.cfg.MaxBackoff {
			delay = c.cfg.MaxBackoff
		}
	}
	quarter := delay / 4
	if quarter <= 0 {
		return delay
	}
	return delay - quarter + time.Duration(rand.Int64N(int64(2*quarter)+1))
}

func (c *Client) serve(ctx context.Context) error {
	dial := c.cfg.Dial
	if dial == nil {
		dialer := &net.Dialer{Timeout: c.cfg.DialTimeout}
		dial = dialer.DialContext
	}
	conn, err := dial(ctx, "tcp", c.cfg.Address)
	if err != nil {
		return err
	}
	defer func() { _ = conn.Close() }()

	stop := make(chan struct{})
	defer close(stop)
	go func() {
		select {
		case <-ctx.Done():
			_ = conn.Close()
		case <-stop:
		}
	}()

	reader := bufio.NewScanner(conn)
	reader.Buffer(make([]byte, 64*1024), 4<<20)

	hello, err := json.Marshal(protocol.Hello{
		Cmd:     "hello",
		API:     protocol.Version,
		Token:   c.cfg.Token,
		Name:    c.cfg.Name,
		Version: c.cfg.Version,
	})
	if err != nil {
		return err
	}
	_ = conn.SetWriteDeadline(time.Now().Add(c.cfg.HelloTimeout))
	if _, err := conn.Write(append(hello, '\n')); err != nil {
		return fmt.Errorf("music gateway link: hello: %w", err)
	}

	_ = conn.SetReadDeadline(time.Now().Add(c.cfg.HelloTimeout))
	if !reader.Scan() {
		if err := reader.Err(); err != nil {
			return fmt.Errorf("music gateway link: welcome: %w", err)
		}
		return io.EOF
	}
	var welcome protocol.Welcome
	if err := json.Unmarshal(reader.Bytes(), &welcome); err != nil {
		return fmt.Errorf("music gateway link: welcome: %w", err)
	}
	if welcome.Evt != "welcome" || welcome.API != protocol.Version {
		return fmt.Errorf("music gateway link: unexpected welcome")
	}
	_ = conn.SetReadDeadline(time.Time{})

	c.setConn(conn)
	defer func() {
		c.clearConn(conn)
		c.cfg.Handler.Disconnected()
	}()
	c.cfg.Handler.Connected()

	for reader.Scan() {
		line := bytes.TrimSpace(reader.Bytes())
		if len(line) == 0 {
			continue
		}
		var cmd protocol.Command
		if err := json.Unmarshal(line, &cmd); err != nil {
			// One malformed line must not desynchronise valid commands after it:
			// the framing is line based, so the next line is independent.
			c.log.Warn("music gateway ignored a malformed command",
				"bytes", len(line))
			continue
		}
		if cmd.Cmd == "" {
			c.log.Debug("music gateway ignored a command without a name")
			continue
		}
		c.cfg.Handler.Handle(cmd)
		if ctx.Err() != nil {
			return nil
		}
	}
	if err := reader.Err(); err != nil {
		return fmt.Errorf("music gateway link: read: %w", err)
	}
	return io.EOF
}

func (c *Client) setConn(conn net.Conn) {
	c.mu.Lock()
	c.conn = conn
	c.mu.Unlock()
}

func (c *Client) clearConn(conn net.Conn) {
	c.mu.Lock()
	if c.conn == conn {
		c.conn = nil
	}
	c.mu.Unlock()
}
