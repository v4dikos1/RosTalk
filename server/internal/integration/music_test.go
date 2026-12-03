package integration

import (
	"context"
	"log/slog"
	"strings"
	"testing"
	"time"

	rostalkv1 "github.com/v4dikos1/RosTalk/proto/gen/go/rostalk/v1"

	"github.com/v4dikos1/RosTalk/server/internal/media"
	"github.com/v4dikos1/RosTalk/server/internal/media/mediafake"
	"github.com/v4dikos1/RosTalk/server/internal/perms"
	"github.com/v4dikos1/RosTalk/server/internal/roles"
	"github.com/v4dikos1/RosTalk/server/internal/server"
	"github.com/v4dikos1/RosTalk/server/internal/store"
)

const sharedTrack = "https://soundcloud.com/artist/shared-track"

func musicStart(trackURL string) *rostalkv1.SetChannelMusic {
	return &rostalkv1.SetChannelMusic{
		Action: &rostalkv1.SetChannelMusic_Start{
			Start: &rostalkv1.MusicStart{Url: trackURL},
		},
	}
}

func requestMusic(t *testing.T, client *testClient, action *rostalkv1.SetChannelMusic) *rostalkv1.ServerFrame {
	t.Helper()
	ctx, cancel := connectContext(t)
	defer cancel()
	reply, err := client.request(ctx, action)
	if err != nil {
		t.Fatalf("SetChannelMusic: %v", err)
	}
	return reply
}

func requireMusicError(t *testing.T, reply *rostalkv1.ServerFrame, want rostalkv1.ErrorCode) {
	t.Helper()
	if reply.GetError() == nil {
		t.Fatalf("reply = %v, want %v", reply.GetPayload(), want)
	}
	if got := reply.GetError().GetCode(); got != want {
		t.Fatalf("error = %v, want %v", got, want)
	}
}

// waitMusic waits until the client's mirrored copy of Channel.music matches
// check. A nil check expects no music.
func waitMusic(t *testing.T, client *testClient, channelID uint64, check func(*rostalkv1.ChannelMusic) bool) {
	t.Helper()
	deadline := time.Now().Add(5 * time.Second)
	for time.Now().Before(deadline) {
		current := client.musicOf(channelID)
		if check == nil && current == nil {
			return
		}
		if check != nil && current != nil && check(current) {
			return
		}
		time.Sleep(5 * time.Millisecond)
	}
	t.Fatalf("channel %d music = %+v, did not reach the expected state", channelID, client.musicOf(channelID))
}

func waitMusicTrack(t *testing.T, client *testClient, channelID uint64, trackURL string, startedBy uint64) {
	t.Helper()
	waitMusic(t, client, channelID, func(current *rostalkv1.ChannelMusic) bool {
		return current.GetUrl() == trackURL &&
			current.GetStartedBy() == startedBy &&
			!current.GetPaused() &&
			current.GetRevision() > 0
	})
}

// TestChannelMusicReachesEveryListenerAndALateJoiner covers the allowed path:
// two clients in one channel see the track, a third client that logs in later
// finds it in the Welcome snapshot with a positive position, and the track
// disappears for everyone when the starter leaves.
func TestChannelMusicReachesEveryListenerAndALateJoiner(t *testing.T) {
	app := newChannelsTestApp(t)
	lobby := app.Channels.List()[0]
	channelID := uint64(lobby.ID)

	starter := connectTestClient(t, app, "dj")
	listener := connectTestClient(t, app, "listener")
	ctx, cancel := connectContext(t)
	defer cancel()
	for _, client := range []*testClient{starter, listener} {
		if err := client.join(ctx, channelID, ""); err != nil {
			t.Fatalf("join lobby: %v", err)
		}
	}
	starterID := starter.conn.welcome.GetSelfUserId()

	reply := requestMusic(t, starter, musicStart(sharedTrack))
	if reply.GetAck() == nil {
		t.Fatalf("start reply = %v, want Ack", reply.GetPayload())
	}
	for _, client := range []*testClient{starter, listener} {
		waitMusicTrack(t, client, channelID, sharedTrack, starterID)
	}

	// The position advances while the track plays, and a client that connects
	// after the start receives it in the Welcome snapshot.
	first := listener.musicOf(channelID).GetPositionMs()
	time.Sleep(60 * time.Millisecond)
	late := connectTestClient(t, app, "late")
	lateMusic := late.musicOf(channelID)
	if lateMusic == nil {
		t.Fatalf("the late client's snapshot has no music for channel %d", channelID)
	}
	if lateMusic.GetUrl() != sharedTrack || lateMusic.GetPositionMs() == 0 {
		t.Fatalf("late snapshot music = %+v", lateMusic)
	}
	// The server builds position_ms when it builds a frame; clients extrapolate
	// between frames (docs/api.md). A join is such a frame: it must carry a
	// larger position than the start frame did.
	if err := late.join(ctx, channelID, ""); err != nil {
		t.Fatalf("late join: %v", err)
	}
	waitMusic(t, listener, channelID, func(current *rostalkv1.ChannelMusic) bool {
		return current.GetPositionMs() > first
	})

	// The starter leaving ends shared listening for the channel.
	if err := starter.leave(ctx); err != nil {
		t.Fatalf("starter leave: %v", err)
	}
	waitMusic(t, listener, channelID, nil)
	waitMusic(t, late, channelID, nil)
}

func TestChannelMusicQueueFromAnotherParticipant(t *testing.T) {
	app := newChannelsTestApp(t)
	channelID := uint64(app.Channels.List()[0].ID)
	starter := connectTestClient(t, app, "queue-starter")
	listener := connectTestClient(t, app, "queue-listener")
	ctx, cancel := connectContext(t)
	defer cancel()
	for _, client := range []*testClient{starter, listener} {
		if err := client.join(ctx, channelID, ""); err != nil {
			t.Fatalf("join lobby: %v", err)
		}
	}
	start := musicStart(sharedTrack)
	start.GetStart().SupportsQueue = true
	if reply := requestMusic(t, starter, start); reply.GetAck() == nil {
		t.Fatalf("start: %v", reply.GetError())
	}
	const nextURL = "https://soundcloud.com/artist/queued-track"
	enqueue := &rostalkv1.SetChannelMusic{Action: &rostalkv1.SetChannelMusic_Enqueue{
		Enqueue: &rostalkv1.MusicEnqueue{Url: nextURL},
	}}
	if reply := requestMusic(t, listener, enqueue); reply.GetAck() == nil {
		t.Fatalf("enqueue: %v", reply.GetError())
	}
	waitMusic(t, starter, channelID, func(current *rostalkv1.ChannelMusic) bool {
		queue := current.GetQueue()
		return len(queue) == 1 && queue[0].GetUrl() == nextURL &&
			queue[0].GetAddedBy() == listener.conn.welcome.GetSelfUserId()
	})
	finish := &rostalkv1.SetChannelMusic{Action: &rostalkv1.SetChannelMusic_Stop{
		Stop: &rostalkv1.MusicStop{
			Reason:  rostalkv1.MusicStopReason_MUSIC_STOP_REASON_FINISHED,
			TrackId: starter.musicOf(channelID).GetTrackId(),
		},
	}}
	if reply := requestMusic(t, starter, finish); reply.GetAck() == nil {
		t.Fatalf("finish: %v", reply.GetError())
	}
	waitMusicTrack(t, listener, channelID, nextURL, starter.conn.welcome.GetSelfUserId())
	requireMusicError(t, requestMusic(t, starter, finish), rostalkv1.ErrorCode_ERROR_CODE_REJECTED)
}

// TestChannelMusicRejectsPrivateLinks pins the privacy decision: an
// unlisted `/s-<secret>` link is refused before it can reach the Welcome
// snapshot or a ChannelUpdated that every viewer of the channel receives.
func TestChannelMusicRejectsPrivateLinks(t *testing.T) {
	app := newChannelsTestApp(t)
	lobby := app.Channels.List()[0]
	channelID := uint64(lobby.ID)
	ctx, cancel := connectContext(t)
	defer cancel()

	starter := connectTestClient(t, app, "private")
	if err := starter.join(ctx, channelID, ""); err != nil {
		t.Fatalf("join lobby: %v", err)
	}
	reply := requestMusic(t, starter, musicStart("https://soundcloud.com/artist/track/s-AbC123"))
	requireMusicError(t, reply, rostalkv1.ErrorCode_ERROR_CODE_INVALID_REQUEST)
	if reply.GetError().GetMessage() != "Приватные ссылки не поддерживаются" {
		t.Fatalf("error message = %q", reply.GetError().GetMessage())
	}
	if music := app.Music.ChannelMusic(channelID); music != nil {
		t.Fatalf("a private link was stored: %+v", music)
	}
}

// TestChannelMusicIsRefusedWhileUnfilteredStreamAudioRuns covers the second
// startup order: a share already publishes the unfiltered WebView system audio,
// which would carry the widget back to viewers. Music must stay out until that
// audio stops; a filtered core share publishes from the voice participant and
// never sets the flag (see TestStreamingFlagFollowsScreenShareEvents).
func TestChannelMusicIsRefusedWhileUnfilteredStreamAudioRuns(t *testing.T) {
	app := newChannelsTestApp(t)
	lobby := app.Channels.List()[0]
	channelID := uint64(lobby.ID)
	ctx, cancel := connectContext(t)
	defer cancel()

	streamer := connectTestClient(t, app, "streamer")
	if err := streamer.join(ctx, channelID, ""); err != nil {
		t.Fatalf("join lobby: %v", err)
	}
	userID := int64(streamer.conn.welcome.GetSelfUserId())
	backend := app.Media.(*mediafake.Backend)
	identity := media.IdentityFor(userID, media.KindStream)
	audio := media.Event{
		Kind: media.EventTrackPublished, Room: media.RoomName(channelID),
		ChannelID: channelID, Identity: identity, UserID: userID,
		ParticipantKind: media.KindStream, Track: "audio",
		Source: media.SourceScreenShareAudio,
	}

	backend.Publish(audio)
	waitSystemAudio := func(want bool) {
		t.Helper()
		deadline := time.Now().Add(5 * time.Second)
		for time.Now().Before(deadline) {
			if presence, ok := app.Hub.Presence(userID); ok && presence.StreamSystemAudio == want {
				return
			}
			time.Sleep(5 * time.Millisecond)
		}
		presence, _ := app.Hub.Presence(userID)
		t.Fatalf("stream system audio = %t, want %t", presence.StreamSystemAudio, want)
	}
	waitSystemAudio(true)

	reply := requestMusic(t, streamer, musicStart(sharedTrack))
	requireMusicError(t, reply, rostalkv1.ErrorCode_ERROR_CODE_REJECTED)
	if music := app.Music.ChannelMusic(channelID); music != nil {
		t.Fatalf("music started beside unfiltered stream audio: %+v", music)
	}

	audio.Kind = media.EventTrackUnpublished
	backend.Publish(audio)
	waitSystemAudio(false)

	reply = requestMusic(t, streamer, musicStart(sharedTrack))
	if reply.GetAck() == nil {
		t.Fatalf("start after the audio stopped = %v, want Ack", reply.GetPayload())
	}
}

func TestChannelMusicNeedsStreamPermission(t *testing.T) {
	app := newChannelsTestApp(t)
	lobby := app.Channels.List()[0]
	ctx, cancel := connectContext(t)
	defer cancel()

	memberRole, ok := app.Roles.RoleByName(roles.MemberName)
	if !ok {
		t.Fatal("the Member role is missing")
	}
	if _, err := app.Roles.SetOverride(ctx, roles.System, lobby.ID, memberRole.ID,
		0, perms.Mask(rostalkv1.Permission_PERMISSION_STREAM)); err != nil {
		t.Fatalf("deny stream: %v", err)
	}

	member := connectTestClient(t, app, "member")
	if err := member.join(ctx, uint64(lobby.ID), ""); err != nil {
		t.Fatalf("join lobby: %v", err)
	}
	reply := requestMusic(t, member, musicStart(sharedTrack))
	requireMusicError(t, reply, rostalkv1.ErrorCode_ERROR_CODE_PERMISSION_DENIED)
	if music := app.Music.ChannelMusic(uint64(lobby.ID)); music != nil {
		t.Fatalf("music was stored without PERMISSION_STREAM: %+v", music)
	}
}

func TestChannelMusicIsRefusedInTheIdleChannel(t *testing.T) {
	app := newChannelsTestApp(t)
	var afkChannelID uint64
	for _, channel := range app.Channels.List() {
		if channel.AFK {
			afkChannelID = uint64(channel.ID)
			break
		}
	}
	if afkChannelID == 0 {
		t.Fatal("the server has no idle channel")
	}
	ctx, cancel := connectContext(t)
	defer cancel()

	member := connectTestClient(t, app, "afk-member")
	if err := member.join(ctx, afkChannelID, ""); err != nil {
		t.Fatalf("join the idle channel: %v", err)
	}
	reply := requestMusic(t, member, musicStart(sharedTrack))
	requireMusicError(t, reply, rostalkv1.ErrorCode_ERROR_CODE_PERMISSION_DENIED)
	if music := app.Music.ChannelMusic(afkChannelID); music != nil {
		t.Fatalf("music was stored in the idle channel: %+v", music)
	}
}

func TestChannelMusicIsRateLimited(t *testing.T) {
	app := newChannelsTestApp(t)
	lobby := app.Channels.List()[0]
	ctx, cancel := connectContext(t)
	defer cancel()

	member := connectTestClient(t, app, "spammer")
	if err := member.join(ctx, uint64(lobby.ID), ""); err != nil {
		t.Fatalf("join lobby: %v", err)
	}

	// Ten requests fit in the window. The first one starts the track; the next
	// nine are refused as a second start, not as rate limiting.
	for i := 0; i < 10; i++ {
		reply := requestMusic(t, member, musicStart(sharedTrack))
		if code := reply.GetError().GetCode(); code == rostalkv1.ErrorCode_ERROR_CODE_RATE_LIMITED {
			t.Fatalf("request %d was rate limited too early", i+1)
		}
	}
	reply := requestMusic(t, member, musicStart(sharedTrack))
	requireMusicError(t, reply, rostalkv1.ErrorCode_ERROR_CODE_RATE_LIMITED)
}

// TestChannelMusicURLIsNeverLogged starts a track with a distinctive slug and
// attempts an invalid short link, then asserts that neither URL reached slog.
func TestChannelMusicURLIsNeverLogged(t *testing.T) {
	logs := &lockedBuffer{}
	app := newTestAppWithConfig(t, func(st *store.Store) {
		ctx := context.Background()
		if err := st.SetSetting(ctx, "login_mode", "open"); err != nil {
			t.Fatalf("SetSetting login_mode: %v", err)
		}
		if err := st.SetSetting(ctx, "auth_attempts_limit", "10000"); err != nil {
			t.Fatalf("SetSetting auth_attempts_limit: %v", err)
		}
	}, func(cfg *server.Config) {
		cfg.Logger = slog.New(slog.NewTextHandler(logs, &slog.HandlerOptions{Level: slog.LevelDebug}))
	})

	lobby := app.Channels.List()[0]
	ctx, cancel := connectContext(t)
	defer cancel()
	member := connectTestClient(t, app, "logger")
	if err := member.join(ctx, uint64(lobby.ID), ""); err != nil {
		t.Fatalf("join lobby: %v", err)
	}

	const secretTrack = "https://soundcloud.com/secret-artist-zz/secret-track-zz"
	if reply := requestMusic(t, member, musicStart(secretTrack)); reply.GetAck() == nil {
		t.Fatalf("start reply = %v, want Ack", reply.GetPayload())
	}
	// A rejected link must not be echoed either.
	reply := requestMusic(t, member, musicStart("https://on.soundcloud.com/secret-short-zz"))
	requireMusicError(t, reply, rostalkv1.ErrorCode_ERROR_CODE_INVALID_REQUEST)

	logged := logs.String()
	if !strings.Contains(logged, "shared listening changed") {
		t.Fatalf("the music log line was not captured: %s", logged)
	}
	for _, secret := range []string{"secret-artist-zz", "secret-track-zz", "secret-short-zz"} {
		if strings.Contains(logged, secret) {
			t.Fatalf("the server log contains %q:\n%s", secret, logged)
		}
	}
}
