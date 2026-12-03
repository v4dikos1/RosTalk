package control

import (
	"path/filepath"
	"sync"
	"testing"
	"time"

	rostalkv1 "github.com/v4dikos1/RosTalk/proto/gen/go/rostalk/v1"

	"github.com/v4dikos1/RosTalk/server/internal/media"
	"github.com/v4dikos1/RosTalk/server/internal/music/gateway"
	"github.com/v4dikos1/RosTalk/server/internal/musiccookies"
)

// fakeMusicGateway is the control plane's gateway in tests: it records the
// commands and answers immediately.
type fakeMusicGateway struct {
	mu      sync.Mutex
	plays   []gateway.PlayRequest
	stops   []uint64
	pauses  []uint64
	resumes []uint64
	seeks   []uint64
	err     error
}

func (f *fakeMusicGateway) Play(req gateway.PlayRequest) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	if f.err != nil {
		return f.err
	}
	f.plays = append(f.plays, req)
	return nil
}

func (f *fakeMusicGateway) Stop(channel uint64) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.stops = append(f.stops, channel)
	return nil
}

func (f *fakeMusicGateway) Pause(channel uint64, _ uint64) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.pauses = append(f.pauses, channel)
	return nil
}

func (f *fakeMusicGateway) Resume(channel uint64) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.resumes = append(f.resumes, channel)
	return nil
}

func (f *fakeMusicGateway) Seek(channel uint64, _ uint64) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.seeks = append(f.seeks, channel)
	return nil
}

func (f *fakeMusicGateway) Sessions() []uint64 { return nil }

func (f *fakeMusicGateway) requirePlay(t *testing.T) gateway.PlayRequest {
	t.Helper()
	deadline := time.Now().Add(2 * time.Second)
	for time.Now().Before(deadline) {
		f.mu.Lock()
		if len(f.plays) > 0 {
			req := f.plays[0]
			f.mu.Unlock()
			return req
		}
		f.mu.Unlock()
		time.Sleep(time.Millisecond)
	}
	t.Fatal("the gateway got no play command")
	return gateway.PlayRequest{}
}

func (f *fakeMusicGateway) requireStop(t *testing.T, channel uint64) {
	t.Helper()
	deadline := time.Now().Add(2 * time.Second)
	for time.Now().Before(deadline) {
		f.mu.Lock()
		for _, got := range f.stops {
			if got == channel {
				f.mu.Unlock()
				return
			}
		}
		f.mu.Unlock()
		time.Sleep(time.Millisecond)
	}
	t.Fatalf("the gateway got no stop command for channel %d", channel)
}

func musicAction(requestID uint64, action *rostalkv1.SetChannelMusic) *rostalkv1.ClientFrame {
	return &rostalkv1.ClientFrame{
		RequestId: requestID,
		Payload:   &rostalkv1.ClientFrame_SetChannelMusic{SetChannelMusic: action},
	}
}

func externalStart(requestID uint64, url string) *rostalkv1.ClientFrame {
	return musicAction(requestID, &rostalkv1.SetChannelMusic{
		Action: &rostalkv1.SetChannelMusic_Start{Start: &rostalkv1.MusicStart{
			Url:      url,
			Provider: rostalkv1.MusicProvider_MUSIC_PROVIDER_EXTERNAL,
		}},
	})
}

func TestExternalMusicStartsThroughGateway(t *testing.T) {
	fake := &fakeMusicGateway{}
	fixture := newPlaneFixtureWith(t, func(cfg *Config) {
		cfg.MusicGateway = fake
		cfg.MusicGatewayMediaURL = "ws://127.0.0.1:7880"
	})
	transport := newQueueTransport(joinFrame(3, uint64(fixture.lobby.ID)))
	fixture.start(t, transport, 1, false)
	requireCredentials(t, waitReply(t, transport, 3))

	channelID := uint64(fixture.lobby.ID)
	transport.push(externalStart(4, "https://example.test/track"))
	if reply := waitReply(t, transport, 4); reply.GetAck() == nil {
		t.Fatalf("start reply = %v, want Ack", reply.GetPayload())
	}

	play := fake.requirePlay(t)
	if play.Channel != channelID || play.URL != "https://example.test/track" ||
		play.Room != media.RoomName(channelID) || play.Identity != "music" ||
		play.MediaURL != "ws://127.0.0.1:7880" || play.Token == "" || play.Revision == 0 {
		t.Fatalf("play request = %+v", play)
	}
	current := fixture.plane.music.ChannelMusic(channelID)
	if current.GetProvider() != rostalkv1.MusicProvider_MUSIC_PROVIDER_EXTERNAL ||
		current.GetUrl() != play.URL {
		t.Fatalf("channel music = %+v", current)
	}

	fixture.plane.GatewayMetadata(channelID, play.Revision, "Song", "Artist", 200_000)
	current = fixture.plane.music.ChannelMusic(channelID)
	if current.GetTitle() != "Song" || current.GetAuthor() != "Artist" ||
		current.GetDurationMs() != 200_000 {
		t.Fatalf("metadata = %+v", current)
	}

	fixture.plane.GatewayPosition(channelID, play.Revision, 42_000)
	if got := fixture.plane.music.ChannelMusic(channelID).GetPositionMs(); got != 42_000 {
		t.Fatalf("position = %d, want 42000", got)
	}

	fixture.plane.GatewayFinished(channelID, play.Revision)
	if fixture.plane.music.ChannelMusic(channelID) != nil {
		t.Fatal("the track survived GatewayFinished")
	}
}

func TestExternalMusicSendsMusicCookies(t *testing.T) {
	const cookies = "# Netscape HTTP Cookie File\n.example.test\tTRUE\t/\tTRUE\t1\tSID\tsecret\n"
	store, err := musiccookies.Open(filepath.Join(t.TempDir(), "music-cookies.txt"))
	if err != nil {
		t.Fatalf("open the cookie store: %v", err)
	}
	if err := store.Set([]byte(cookies)); err != nil {
		t.Fatalf("set the cookie store: %v", err)
	}

	fake := &fakeMusicGateway{}
	fixture := newPlaneFixtureWith(t, func(cfg *Config) {
		cfg.MusicGateway = fake
		cfg.MusicGatewayMediaURL = "ws://127.0.0.1:7880"
		cfg.MusicCookies = store
	})
	transport := newQueueTransport(joinFrame(3, uint64(fixture.lobby.ID)))
	fixture.start(t, transport, 1, false)
	requireCredentials(t, waitReply(t, transport, 3))

	transport.push(externalStart(4, "https://example.test/track"))
	if reply := waitReply(t, transport, 4); reply.GetAck() == nil {
		t.Fatalf("start reply = %v, want Ack", reply.GetPayload())
	}
	if play := fake.requirePlay(t); play.Cookies != cookies {
		t.Fatalf("play.cookies = %q, want the stored file", play.Cookies)
	}
}

func TestExternalMusicIsRejectedWithoutAGateway(t *testing.T) {
	fixture := newPlaneFixture(t)
	transport := newQueueTransport(joinFrame(3, uint64(fixture.lobby.ID)))
	fixture.start(t, transport, 1, false)
	requireCredentials(t, waitReply(t, transport, 3))

	transport.push(externalStart(4, "https://example.test/track"))
	reply := waitReply(t, transport, 4)
	if reply.GetError() == nil ||
		reply.GetError().GetCode() != rostalkv1.ErrorCode_ERROR_CODE_INVALID_REQUEST {
		t.Fatalf("reply = %v, want INVALID_REQUEST", reply.GetPayload())
	}
	if fixture.plane.music.ChannelMusic(uint64(fixture.lobby.ID)) != nil {
		t.Fatal("a rejected external start left a track")
	}
}

func TestExternalMusicStopIsForwarded(t *testing.T) {
	fake := &fakeMusicGateway{}
	fixture := newPlaneFixtureWith(t, func(cfg *Config) {
		cfg.MusicGateway = fake
		cfg.MusicGatewayMediaURL = "ws://127.0.0.1:7880"
	})
	transport := newQueueTransport(joinFrame(3, uint64(fixture.lobby.ID)))
	fixture.start(t, transport, 1, false)
	requireCredentials(t, waitReply(t, transport, 3))
	channelID := uint64(fixture.lobby.ID)

	transport.push(externalStart(4, "https://example.test/track"))
	if reply := waitReply(t, transport, 4); reply.GetAck() == nil {
		t.Fatalf("start reply = %v", reply.GetPayload())
	}
	_ = fake.requirePlay(t)

	transport.push(musicAction(5, &rostalkv1.SetChannelMusic{
		Action: &rostalkv1.SetChannelMusic_Stop{Stop: &rostalkv1.MusicStop{
			Reason: rostalkv1.MusicStopReason_MUSIC_STOP_REASON_STOPPED,
		}},
	}))
	if reply := waitReply(t, transport, 5); reply.GetAck() == nil {
		t.Fatalf("stop reply = %v", reply.GetPayload())
	}
	fake.requireStop(t, channelID)
	if fixture.plane.music.ChannelMusic(channelID) != nil {
		t.Fatal("the stopped track is still present")
	}
}

func TestSoundCloudStartStopsALeftoverGatewaySession(t *testing.T) {
	fake := &fakeMusicGateway{}
	fixture := newPlaneFixtureWith(t, func(cfg *Config) {
		cfg.MusicGateway = fake
		cfg.MusicGatewayMediaURL = "ws://127.0.0.1:7880"
	})
	transport := newQueueTransport(joinFrame(3, uint64(fixture.lobby.ID)))
	fixture.start(t, transport, 1, false)
	requireCredentials(t, waitReply(t, transport, 3))
	channelID := uint64(fixture.lobby.ID)

	transport.push(musicAction(4, &rostalkv1.SetChannelMusic{
		Action: &rostalkv1.SetChannelMusic_Start{Start: &rostalkv1.MusicStart{
			Url: "https://soundcloud.com/artist/track",
		}},
	}))
	if reply := waitReply(t, transport, 4); reply.GetAck() == nil {
		t.Fatalf("start reply = %v", reply.GetPayload())
	}
	fake.requireStop(t, channelID)
	if provider, ok := fixture.plane.music.Provider(channelID); !ok ||
		provider != rostalkv1.MusicProvider_MUSIC_PROVIDER_SOUNDCLOUD {
		t.Fatalf("provider = %v, %v", provider, ok)
	}
}
