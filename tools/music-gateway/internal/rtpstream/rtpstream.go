// Package rtpstream converts the RTP packets produced by ffmpeg into Opus
// frames. ffmpeg is asked for one 20 ms Opus frame per packet, so every payload
// becomes one media sample.
package rtpstream

import (
	"errors"
	"time"

	"github.com/pion/rtp"
)

// FrameDuration is the duration of one ffmpeg -frame_duration 20 packet.
const FrameDuration = 20 * time.Millisecond

// Sample is one Opus frame with its duration and position in the track.
type Sample struct {
	Data     []byte
	Duration time.Duration
	Position time.Duration
}

// Decode extracts the payload from one RTP datagram.
func Decode(datagram []byte) ([]byte, error) {
	var packet rtp.Packet
	if err := packet.Unmarshal(datagram); err != nil {
		return nil, err
	}
	if len(packet.Payload) == 0 {
		return nil, errors.New("rtp: empty payload")
	}
	payload := make([]byte, len(packet.Payload))
	copy(payload, packet.Payload)
	return payload, nil
}

// Assembler turns payloads into samples and tracks their position. A fixed
// 20 ms duration is correct for the ffmpeg command; the server uses the
// position only for the progress bar.
type Assembler struct {
	position time.Duration
}

// Push returns the sample for one Opus payload and advances the position.
func (a *Assembler) Push(payload []byte) Sample {
	sample := Sample{
		Data:     payload,
		Duration: FrameDuration,
		Position: a.position,
	}
	a.position += FrameDuration
	return sample
}

// Reset moves the assembler to an absolute position, used after seek.
func (a *Assembler) Reset(position time.Duration) {
	a.position = position
}

// Position is where the next pushed frame will start.
func (a *Assembler) Position() time.Duration {
	return a.position
}
