// Package publisher joins the LiveKit room from the play command and publishes
// one microphone-source Opus track as the hidden "music" participant.
package publisher

import (
	"context"
	"fmt"
	"log/slog"
	"sync"
	"time"

	"github.com/livekit/protocol/livekit"
	protoLogger "github.com/livekit/protocol/logger"
	lksdk "github.com/livekit/server-sdk-go/v2"
	"github.com/pion/webrtc/v4"
	"github.com/pion/webrtc/v4/pkg/media"

	"github.com/v4dikos1/RosTalk/tools/music-gateway/internal/session"
)

// Options configures the LiveKit publisher.
type Options struct {
	// Logger is optional; the SDK itself is kept quiet.
	Logger *slog.Logger
	// JoinTimeout bounds room connection and publication. Default 20 seconds.
	JoinTimeout time.Duration
}

// LiveKit is the real Publisher.
type LiveKit struct {
	log         *slog.Logger
	joinTimeout time.Duration
}

var (
	_ session.Publisher   = (*LiveKit)(nil)
	_ session.TrackWriter = (*roomWriter)(nil)
)

// New returns a publisher.
func New(opts Options) *LiveKit {
	logger := opts.Logger
	if logger == nil {
		logger = slog.New(slog.DiscardHandler)
	}
	timeout := opts.JoinTimeout
	if timeout <= 0 {
		timeout = 20 * time.Second
	}
	return &LiveKit{log: logger, joinTimeout: timeout}
}

// Publish joins the room and publishes the track. The returned writer keeps the
// room alive until Close.
func (p *LiveKit) Publish(ctx context.Context, req session.PublishRequest) (session.TrackWriter, error) {
	ctx, cancel := context.WithTimeout(ctx, p.joinTimeout)
	defer cancel()

	room := lksdk.NewRoom(nil)
	if err := room.JoinWithContextAndToken(ctx, req.MediaURL, req.Token,
		lksdk.WithAutoSubscribe(false),
		lksdk.WithLogger(protoLogger.GetDiscardLogger()),
	); err != nil {
		room.Disconnect()
		return nil, fmt.Errorf("music gateway: join room: %w", err)
	}

	track, err := lksdk.NewLocalSampleTrack(webrtc.RTPCodecCapability{
		MimeType:  webrtc.MimeTypeOpus,
		ClockRate: 48000,
		Channels:  2,
	})
	if err != nil {
		room.Disconnect()
		return nil, fmt.Errorf("music gateway: create track: %w", err)
	}

	publication, err := room.LocalParticipant.PublishTrack(track, &lksdk.TrackPublicationOptions{
		Name:   "music",
		Source: livekit.TrackSource_MICROPHONE,
		Stereo: true,
	})
	if err != nil {
		room.Disconnect()
		return nil, fmt.Errorf("music gateway: publish track: %w", err)
	}

	p.log.Info("music gateway published room track",
		"channel_id", req.Channel, "revision", req.Revision)
	return &roomWriter{room: room, publication: publication, track: track}, nil
}

type roomWriter struct {
	room        *lksdk.Room
	publication *lksdk.LocalTrackPublication
	track       *lksdk.LocalTrack

	once sync.Once
}

func (w *roomWriter) WriteSample(data []byte, duration time.Duration) error {
	return w.track.WriteSample(media.Sample{Data: data, Duration: duration}, nil)
}

func (w *roomWriter) Bound() bool { return w.track.IsBound() }

func (w *roomWriter) Close() error {
	w.once.Do(func() {
		if w.publication != nil {
			_ = w.room.LocalParticipant.UnpublishTrack(w.publication.SID())
		}
		w.room.Disconnect()
	})
	return nil
}
