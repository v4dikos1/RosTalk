// Package player defines the audio source abstraction used by a session. The
// real implementation decodes with ffmpeg and reads RTP; tests replace it with a
// controllable frame stream.
package player

import (
	"context"
	"errors"
	"time"
)

// ErrEnded means the source reached its end without an error.
var ErrEnded = errors.New("playback ended")

// Frame is one Opus sample.
type Frame struct {
	Data     []byte
	Duration time.Duration
}

// Source is what ffmpeg should read.
type Source struct {
	// URL is a validated direct media URL. It is not used in tone mode.
	URL string
	// Tone asks for a generated sine instead of a URL, for the S1 live test.
	Tone bool
}

// Player is one decoder attached to an already published track.
type Player interface {
	// Frames is the decoded Opus stream.
	Frames() <-chan Frame
	// Done reports the terminal state once; ErrEnded is a normal finish.
	Done() <-chan error
	// Restart kills the decoder and starts it again at position, keeping the
	// published track.
	Restart(position time.Duration) error
	// Close kills the decoder.
	Close() error
}

// Factory starts a Player.
type Factory func(ctx context.Context, source Source, start time.Duration) (Player, error)
