package rtpstream

import (
	"testing"
	"time"

	"github.com/pion/rtp"
)

func TestDecodeAndAssembleTwentyMillisecondFrames(t *testing.T) {
	payloads := [][]byte{{0xf8, 1}, {0xf8, 2}, {0xf8, 3}}
	var assembler Assembler
	for i, payload := range payloads {
		packet := rtp.Packet{
			Header: rtp.Header{
				Version:        2,
				PayloadType:    111,
				SequenceNumber: uint16(i),
				Timestamp:      uint32(i * 960),
				SSRC:           77,
			},
			Payload: payload,
		}
		data, err := packet.Marshal()
		if err != nil {
			t.Fatalf("marshal: %v", err)
		}
		decoded, err := Decode(data)
		if err != nil {
			t.Fatalf("Decode: %v", err)
		}
		if string(decoded) != string(payload) {
			t.Fatalf("payload %d = %v, want %v", i, decoded, payload)
		}
		sample := assembler.Push(decoded)
		if sample.Duration != 20*time.Millisecond {
			t.Fatalf("sample %d duration = %v", i, sample.Duration)
		}
		wantPosition := time.Duration(i) * 20 * time.Millisecond
		if sample.Position != wantPosition {
			t.Fatalf("sample %d position = %v, want %v", i, sample.Position, wantPosition)
		}
	}
	if assembler.Position() != 60*time.Millisecond {
		t.Fatalf("position = %v, want 60ms", assembler.Position())
	}
	assembler.Reset(90 * time.Second)
	if assembler.Position() != 90*time.Second {
		t.Fatalf("reset position = %v", assembler.Position())
	}
}

func TestDecodeRejectsBadPackets(t *testing.T) {
	if _, err := Decode([]byte{0x01}); err == nil {
		t.Fatal("short packet accepted")
	}
	packet := rtp.Packet{Header: rtp.Header{Version: 2, PayloadType: 111}}
	data, err := packet.Marshal()
	if err != nil {
		t.Fatalf("marshal: %v", err)
	}
	if _, err := Decode(data); err == nil {
		t.Fatal("empty payload accepted")
	}
}
