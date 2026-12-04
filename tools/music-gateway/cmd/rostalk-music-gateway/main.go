// Command rostalk-music-gateway is the external audio source for RosTalk. It
// connects to the server's loopback gateway link, resolves a track, publishes
// one Opus track into the channel room as the "music" participant and reports
// its state back.
package main

import (
	"context"
	"flag"
	"fmt"
	"log/slog"
	"net"
	"os"
	"os/signal"
	"syscall"
	"time"

	"github.com/v4dikos1/RosTalk/tools/music-gateway/internal/extract"
	"github.com/v4dikos1/RosTalk/tools/music-gateway/internal/gwerr"
	"github.com/v4dikos1/RosTalk/tools/music-gateway/internal/link"
	"github.com/v4dikos1/RosTalk/tools/music-gateway/internal/media"
	"github.com/v4dikos1/RosTalk/tools/music-gateway/internal/player"
	"github.com/v4dikos1/RosTalk/tools/music-gateway/internal/publisher"
	"github.com/v4dikos1/RosTalk/tools/music-gateway/internal/session"
)

// version is the value sent in hello and printed by -version.
var version = "0.1.0"

const defaultName = "rostalk-music-gateway"

func main() {
	tone := flag.Bool("tone", false, "publish a generated tone instead of resolving a track URL")
	showVersion := flag.Bool("version", false, "print the gateway version and exit")
	flag.Parse()

	if *showVersion {
		fmt.Println(version)
		return
	}

	logger := slog.New(slog.NewTextHandler(os.Stderr, &slog.HandlerOptions{
		Level: slog.LevelInfo,
	}))
	if err := run(*tone, logger); err != nil {
		logger.Error("music gateway stopped", "code", gwerr.Code(err))
		os.Exit(1)
	}
}

func run(tone bool, logger *slog.Logger) error {
	address := os.Getenv("ROSTALK_MUSIC_GATEWAY_ADDR")
	token := os.Getenv("ROSTALK_MUSIC_GATEWAY_TOKEN")
	if address == "" || token == "" {
		return gwerr.New(gwerr.Internal,
			fmt.Errorf("ROSTALK_MUSIC_GATEWAY_ADDR and ROSTALK_MUSIC_GATEWAY_TOKEN are required"))
	}
	if err := checkLoopback(address); err != nil {
		return err
	}
	name := os.Getenv("ROSTALK_MUSIC_GATEWAY_NAME")
	if name == "" {
		name = defaultName
	}

	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()

	resolver := extract.New(extract.Options{Logger: logger})
	if !tone {
		if value, err := resolver.Version(ctx); err != nil {
			logger.Warn("music gateway yt-dlp is not available", "code", gwerr.Extract)
		} else {
			logger.Info("music gateway yt-dlp", "version", value)
		}
	}

	manager, err := session.New(session.Config{
		Extractor: resolver,
		Publisher: publisher.New(publisher.Options{Logger: logger}),
		Emitter:   nil, // replaced below once the link exists
		PlayerFactory: func(ctx context.Context, source player.Source, start time.Duration) (player.Player, error) {
			return media.New(ctx, source, start, media.Options{Logger: logger})
		},
		Logger: logger,
		Tone:   tone,
	})
	if err != nil {
		return err
	}
	client, err := link.New(link.Config{
		Address: address,
		Token:   token,
		Name:    name,
		Version: version,
		Handler: manager,
		Logger:  logger,
	})
	if err != nil {
		return err
	}
	// The manager emits through the client. It is created before the client so
	// the link and the manager can share one object without a cycle.
	manager.SetEmitter(client)

	logger.Info("music gateway starting",
		"version", version, "name", name, "address", address, "tone", tone)
	defer manager.StopAll()
	return client.Run(ctx)
}

func checkLoopback(address string) error {
	host, _, err := net.SplitHostPort(address)
	if err != nil {
		return fmt.Errorf("music gateway: address %q: %w", address, err)
	}
	if host == "localhost" {
		return nil
	}
	ip := net.ParseIP(host)
	if ip == nil || !ip.IsLoopback() {
		return fmt.Errorf("music gateway: address %q is not loopback", address)
	}
	return nil
}
