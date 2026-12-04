package media_test

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"slices"
	"testing"
	"time"

	"github.com/v4dikos1/RosTalk/tools/music-gateway/internal/media"
	"github.com/v4dikos1/RosTalk/tools/music-gateway/internal/player"
	"github.com/v4dikos1/RosTalk/tools/music-gateway/internal/testbin"
)

func TestMain(m *testing.M) {
	if testbin.RunIfHelper() {
		return
	}
	os.Exit(m.Run())
}

func TestPlayerForwardsRTPFramesAndReportsEnd(t *testing.T) {
	testbin.Install(t, "ffmpeg")
	t.Setenv("FAKE_FFMPEG_PACKETS", "3")

	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	decoder, err := media.New(ctx, player.Source{URL: "https://example.test/audio"}, 0, media.Options{})
	if err != nil {
		t.Fatalf("New: %v", err)
	}
	defer func() { _ = decoder.Close() }()

	for i := 1; i <= 3; i++ {
		select {
		case frame := <-decoder.Frames():
			if len(frame.Data) == 0 || frame.Duration != 20*time.Millisecond {
				t.Fatalf("frame %d = %+v", i, frame)
			}
			if frame.Data[0] != byte(i) {
				t.Fatalf("frame %d payload = %v", i, frame.Data)
			}
		case <-time.After(3 * time.Second):
			t.Fatalf("frame %d did not arrive", i)
		}
	}
	select {
	case err := <-decoder.Done():
		if !errors.Is(err, player.ErrEnded) {
			t.Fatalf("Done = %v, want ErrEnded", err)
		}
	case <-time.After(3 * time.Second):
		t.Fatal("Done did not report the end")
	}
}

func TestToneModeUsesLavfiAndOpusRTP(t *testing.T) {
	testbin.Install(t, "ffmpeg")
	reportPath := filepath.Join(t.TempDir(), "ffmpeg.json")
	t.Setenv("FAKE_FFMPEG_REPORT", reportPath)

	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	decoder, err := media.New(ctx, player.Source{Tone: true}, 0, media.Options{})
	if err != nil {
		t.Fatalf("New: %v", err)
	}
	select {
	case err := <-decoder.Done():
		if err != nil && !errors.Is(err, player.ErrEnded) {
			t.Fatalf("Done = %v, want a normal end", err)
		}
	case <-time.After(3 * time.Second):
		t.Fatal("ffmpeg did not finish")
	}
	_ = decoder.Close()

	data, err := os.ReadFile(reportPath)
	if err != nil {
		t.Fatalf("args report: %v", err)
	}
	var args []string
	if err := json.Unmarshal(data, &args); err != nil {
		t.Fatalf("args JSON: %v", err)
	}
	for _, want := range []string{
		"-re",
		"-f", "lavfi", "-i", "sine=frequency=440:sample_rate=48000",
		"-ac", "2", "-ar", "48000", "-c:a", "libopus",
		"-frame_duration", "20", "-f", "rtp", "-payload_type", "111",
	} {
		if !slices.Contains(args, want) {
			t.Fatalf("ffmpeg args %v do not contain %q", args, want)
		}
	}
	if len(args) == 0 || args[len(args)-1][0:6] != "rtp://" {
		t.Fatalf("last ffmpeg arg is not the RTP target: %v", args)
	}
}

func TestDecoderFailureIsNotEnded(t *testing.T) {
	testbin.Install(t, "ffmpeg")
	t.Setenv("FAKE_FFMPEG_EXIT", "2")

	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	decoder, err := media.New(ctx, player.Source{URL: "https://example.test/audio"}, 0, media.Options{})
	if err != nil {
		t.Fatalf("New: %v", err)
	}
	defer func() { _ = decoder.Close() }()

	select {
	case err := <-decoder.Done():
		if err == nil || errors.Is(err, player.ErrEnded) {
			t.Fatalf("Done = %v, want a decoder failure", err)
		}
	case <-time.After(3 * time.Second):
		t.Fatal("Done did not report the failure")
	}
}
