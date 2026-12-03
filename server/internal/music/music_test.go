package music

import (
	"errors"
	"testing"
	"time"

	rostalkv1 "github.com/v4dikos1/RosTalk/proto/gen/go/rostalk/v1"
)

// fakeClock is a manually advanced clock. Tests never sleep.
type fakeClock struct {
	now time.Time
}

func newFakeClock() *fakeClock {
	return &fakeClock{now: time.Date(2026, time.December, 2, 12, 0, 0, 0, time.UTC)}
}

func (c *fakeClock) Now() time.Time { return c.now }

func (c *fakeClock) Advance(d time.Duration) { c.now = c.now.Add(d) }

func newTestService() (*Service, *fakeClock) {
	clock := newFakeClock()
	return New(Config{Now: clock.Now}), clock
}

var testTrack = Track{
	Provider: rostalkv1.MusicProvider_MUSIC_PROVIDER_SOUNDCLOUD,
	URL:      "https://soundcloud.com/artist/track",
}

const (
	testUser  = int64(10)
	otherUser = int64(20)
)

func TestExternalTrackMetadataPositionAndFinish(t *testing.T) {
	service, clock := newTestService()
	actor := Actor{UserID: testUser}
	external := Track{
		Provider: rostalkv1.MusicProvider_MUSIC_PROVIDER_EXTERNAL,
		URL:      "https://example.test/track",
	}
	if err := service.Start(2, actor, external, 1_000); err != nil {
		t.Fatalf("Start: %v", err)
	}
	current := service.ChannelMusic(2)
	if current.GetProvider() != rostalkv1.MusicProvider_MUSIC_PROVIDER_EXTERNAL ||
		current.GetUrl() != external.URL || current.GetPositionMs() != 1_000 {
		t.Fatalf("external track = %+v", current)
	}
	if provider, ok := service.Provider(2); !ok ||
		provider != rostalkv1.MusicProvider_MUSIC_PROVIDER_EXTERNAL {
		t.Fatalf("Provider = %v, %v", provider, ok)
	}
	revision := current.GetRevision()

	if !service.SetMetadata(2, revision, "Song", "Artist", 180_000) {
		t.Fatal("SetMetadata was rejected")
	}
	current = service.ChannelMusic(2)
	if current.GetTitle() != "Song" || current.GetAuthor() != "Artist" || current.GetDurationMs() != 180_000 {
		t.Fatalf("metadata = %+v", current)
	}

	// The gateway is the clock: its report moves the anchor.
	clock.Advance(2 * time.Second)
	if !service.ReportPosition(2, revision, 5_000) {
		t.Fatal("ReportPosition was rejected")
	}
	if got := service.ChannelMusic(2).GetPositionMs(); got != 5_000 {
		t.Fatalf("position after a report = %d, want 5000", got)
	}
	clock.Advance(1500 * time.Millisecond)
	if got := service.ChannelMusic(2).GetPositionMs(); got != 6_500 {
		t.Fatalf("position after the report anchor = %d, want 6500", got)
	}

	// A report for a revision that is no longer current changes nothing.
	if service.SetMetadata(2, revision+1, "Other", "Other", 1) {
		t.Fatal("stale metadata was accepted")
	}
	if service.ReportPosition(2, revision+1, 1) {
		t.Fatal("stale position was accepted")
	}
	if service.Finish(2, revision+1, StopFinished) {
		t.Fatal("stale finish was accepted")
	}
	if service.ChannelMusic(2) == nil {
		t.Fatal("a stale finish removed the track")
	}

	if !service.Finish(2, revision, StopFinished) {
		t.Fatal("Finish was rejected")
	}
	if service.ChannelMusic(2) != nil {
		t.Fatal("the track survived Finish")
	}
	if service.Finish(2, revision, StopFinished) {
		t.Fatal("a repeated Finish changed the state")
	}
}

func TestSoundCloudIgnoresGatewayReports(t *testing.T) {
	service, _ := newTestService()
	actor := Actor{UserID: testUser}
	if err := service.Start(3, actor, testTrack, 0); err != nil {
		t.Fatalf("Start: %v", err)
	}
	revision := service.ChannelMusic(3).GetRevision()
	if service.SetMetadata(3, revision, "Song", "Artist", 1) {
		t.Fatal("SetMetadata accepted a SoundCloud track")
	}
	if service.ReportPosition(3, revision, 1) {
		t.Fatal("ReportPosition accepted a SoundCloud track")
	}
	if service.Finish(3, revision, StopFinished) {
		t.Fatal("Finish accepted a SoundCloud track")
	}
	if service.ChannelMusic(3) == nil {
		t.Fatal("the SoundCloud track disappeared")
	}
}

func TestServiceStartPauseResumeSeekAndStop(t *testing.T) {
	service, clock := newTestService()
	actor := Actor{UserID: testUser}

	if err := service.Start(1, actor, testTrack, 0); err != nil {
		t.Fatalf("Start: %v", err)
	}
	current := service.ChannelMusic(1)
	if current == nil {
		t.Fatal("music is nil after Start")
	}
	if current.GetUrl() != testTrack.URL || current.GetStartedBy() != uint64(testUser) {
		t.Fatalf("music = %+v", current)
	}
	if current.GetPaused() || current.GetPositionMs() != 0 || current.GetRevision() != 1 {
		t.Fatalf("fresh track = %+v", current)
	}

	// Position grows only while playing.
	clock.Advance(1500 * time.Millisecond)
	if got := service.ChannelMusic(1).GetPositionMs(); got != 1500 {
		t.Fatalf("position = %d, want 1500", got)
	}

	if err := service.Pause(1, actor); err != nil {
		t.Fatalf("Pause: %v", err)
	}
	current = service.ChannelMusic(1)
	if !current.GetPaused() || current.GetPositionMs() != 1500 || current.GetRevision() != 2 {
		t.Fatalf("paused track = %+v", current)
	}
	clock.Advance(5 * time.Second)
	if got := service.ChannelMusic(1).GetPositionMs(); got != 1500 {
		t.Fatalf("paused position moved to %d", got)
	}

	// Pausing an already paused track is a no-op and does not bump the revision.
	if err := service.Pause(1, actor); err != nil {
		t.Fatalf("second Pause: %v", err)
	}
	if got := service.ChannelMusic(1).GetRevision(); got != 2 {
		t.Fatalf("revision after a no-op pause = %d, want 2", got)
	}

	if err := service.Resume(1, actor); err != nil {
		t.Fatalf("Resume: %v", err)
	}
	clock.Advance(500 * time.Millisecond)
	current = service.ChannelMusic(1)
	if current.GetPaused() || current.GetPositionMs() != 2000 || current.GetRevision() != 3 {
		t.Fatalf("resumed track = %+v", current)
	}

	// Resuming a playing track is a no-op as well.
	if err := service.Resume(1, actor); err != nil {
		t.Fatalf("second Resume: %v", err)
	}
	if got := service.ChannelMusic(1).GetRevision(); got != 3 {
		t.Fatalf("revision after a no-op resume = %d, want 3", got)
	}

	if err := service.Seek(1, actor, 10_000); err != nil {
		t.Fatalf("Seek: %v", err)
	}
	clock.Advance(100 * time.Millisecond)
	current = service.ChannelMusic(1)
	if current.GetPositionMs() != 10_100 || current.GetRevision() != 4 {
		t.Fatalf("sought track = %+v", current)
	}

	if err := service.Stop(1, actor, StopStopped); err != nil {
		t.Fatalf("Stop: %v", err)
	}
	if current := service.ChannelMusic(1); current != nil {
		t.Fatalf("music still present after Stop: %+v", current)
	}

	// A replacement starts above every revision a client may still hold.
	if err := service.Start(1, actor, testTrack, 0); err != nil {
		t.Fatalf("Start after Stop: %v", err)
	}
	if got := service.ChannelMusic(1).GetRevision(); got != 6 {
		t.Fatalf("revision after replacement = %d, want 6", got)
	}
}

func TestServiceSeekWorksWhilePaused(t *testing.T) {
	service, clock := newTestService()
	actor := Actor{UserID: testUser}
	if err := service.Start(1, actor, testTrack, 5_000); err != nil {
		t.Fatalf("Start: %v", err)
	}
	if err := service.Pause(1, actor); err != nil {
		t.Fatalf("Pause: %v", err)
	}
	if err := service.Seek(1, actor, 1_000); err != nil {
		t.Fatalf("Seek: %v", err)
	}
	clock.Advance(time.Second)
	current := service.ChannelMusic(1)
	if !current.GetPaused() || current.GetPositionMs() != 1_000 {
		t.Fatalf("paused seek = %+v", current)
	}
}

func TestServiceSecondStartAndRights(t *testing.T) {
	service, _ := newTestService()
	owner := Actor{UserID: testUser}
	moderator := Actor{UserID: otherUser, Moderator: true}
	other := Actor{UserID: 30}

	if err := service.Start(1, owner, testTrack, 0); err != nil {
		t.Fatalf("Start: %v", err)
	}
	if err := service.Start(1, other, Track{URL: "https://soundcloud.com/other/track"}, 0); !errors.Is(err, ErrConflict) {
		t.Fatalf("second Start by a non-owner = %v, want ErrConflict", err)
	}
	if got := service.ChannelMusic(1).GetUrl(); got != testTrack.URL {
		t.Fatalf("URL changed after the refused start: %q", got)
	}

	// Pause, resume, seek and stop are forbidden for a non-owner without the
	// moderator right.
	if err := service.Pause(1, other); !errors.Is(err, ErrForbidden) {
		t.Fatalf("Pause by a stranger = %v, want ErrForbidden", err)
	}
	if err := service.Resume(1, other); !errors.Is(err, ErrForbidden) {
		t.Fatalf("Resume by a stranger = %v, want ErrForbidden", err)
	}
	if err := service.Seek(1, other, 1); !errors.Is(err, ErrForbidden) {
		t.Fatalf("Seek by a stranger = %v, want ErrForbidden", err)
	}
	if err := service.Stop(1, other, StopStopped); !errors.Is(err, ErrForbidden) {
		t.Fatalf("Stop by a stranger = %v, want ErrForbidden", err)
	}

	// A moderator may replace the track and control it.
	if err := service.Start(1, moderator, Track{URL: "https://soundcloud.com/other/track"}, 0); err != nil {
		t.Fatalf("Start by a moderator: %v", err)
	}
	if got := service.ChannelMusic(1).GetStartedBy(); got != uint64(otherUser) {
		t.Fatalf("starter after replacement = %d, want %d", got, otherUser)
	}
	if err := service.Pause(1, moderator); err != nil {
		t.Fatalf("Pause by the new starter: %v", err)
	}
	if err := service.Resume(1, owner); !errors.Is(err, ErrForbidden) {
		t.Fatalf("Resume by the previous starter = %v, want ErrForbidden", err)
	}

	// FINISHED and FAILED are playback reports: only the starter may send
	// them, not even a moderator.
	previousOwnerModerator := Actor{UserID: testUser, Moderator: true}
	if err := service.Stop(1, previousOwnerModerator, StopFinished); !errors.Is(err, ErrConflict) {
		t.Fatalf("FINISHED by a moderator = %v, want ErrConflict", err)
	}
	if service.ChannelMusic(1) == nil {
		t.Fatal("a refused FINISHED removed the track")
	}
	if err := service.Stop(1, moderator, StopFinished); err != nil {
		t.Fatalf("FINISHED by the starter: %v", err)
	}

	// FAILED follows the same rule.
	if err := service.Start(1, owner, testTrack, 0); err != nil {
		t.Fatalf("Start again: %v", err)
	}
	if err := service.Stop(1, moderator, StopFailed); !errors.Is(err, ErrConflict) {
		t.Fatalf("FAILED by a moderator = %v, want ErrConflict", err)
	}
	if err := service.Stop(1, owner, StopFailed); err != nil {
		t.Fatalf("FAILED by the starter: %v", err)
	}
}

func TestServiceActionsWithoutATrack(t *testing.T) {
	service, _ := newTestService()
	actor := Actor{UserID: testUser, Moderator: true}
	if err := service.Pause(1, actor); !errors.Is(err, ErrNoTrack) {
		t.Fatalf("Pause = %v, want ErrNoTrack", err)
	}
	if err := service.Resume(1, actor); !errors.Is(err, ErrNoTrack) {
		t.Fatalf("Resume = %v, want ErrNoTrack", err)
	}
	if err := service.Seek(1, actor, 1); !errors.Is(err, ErrNoTrack) {
		t.Fatalf("Seek = %v, want ErrNoTrack", err)
	}
	if err := service.Stop(1, actor, StopStopped); !errors.Is(err, ErrNoTrack) {
		t.Fatalf("Stop = %v, want ErrNoTrack", err)
	}
	if err := service.Start(0, actor, testTrack, 0); !errors.Is(err, ErrNoChannel) {
		t.Fatalf("Start without a channel = %v, want ErrNoChannel", err)
	}
}

func TestServiceClearAndClearOwnedBy(t *testing.T) {
	service, _ := newTestService()
	actor := Actor{UserID: testUser}
	if err := service.Start(1, actor, testTrack, 0); err != nil {
		t.Fatalf("Start: %v", err)
	}
	if service.ClearOwnedBy(1, otherUser) {
		t.Fatal("ClearOwnedBy removed another user's track")
	}
	if service.ChannelMusic(1) == nil {
		t.Fatal("track disappeared after a refused cleanup")
	}
	if !service.ClearOwnedBy(1, testUser) {
		t.Fatal("ClearOwnedBy by the starter reported no change")
	}
	if current := service.ChannelMusic(1); current != nil {
		t.Fatalf("music after ClearOwnedBy = %+v", current)
	}
	if service.ClearOwnedBy(1, testUser) {
		t.Fatal("second ClearOwnedBy reported a change")
	}

	if err := service.Start(2, actor, testTrack, 0); err != nil {
		t.Fatalf("Start in channel 2: %v", err)
	}
	if !service.Clear(2) {
		t.Fatal("Clear reported no change")
	}
	if service.Clear(2) {
		t.Fatal("second Clear reported a change")
	}
}

func TestMusicQueueAdvanceAndRejectLateReports(t *testing.T) {
	service := New(Config{})
	owner, listener, other := Actor{UserID: 1}, Actor{UserID: 2}, Actor{UserID: 3}
	const channel = 8
	const currentURL = "https://soundcloud.com/artist/current"
	if err := service.StartTrack(channel, owner, Track{URL: currentURL}, 0, true); err != nil {
		t.Fatal(err)
	}
	first := service.ChannelMusic(channel).GetTrackId()
	if first == 0 {
		t.Fatal("missing generation")
	}
	for _, url := range []string{currentURL, "https://soundcloud.com/artist/remove", "https://soundcloud.com/artist/last"} {
		if err := service.Enqueue(channel, listener, url); err != nil {
			t.Fatal(err)
		}
	}
	removeID := service.ChannelMusic(channel).GetQueue()[1].GetId()
	if err := service.RemoveQueued(channel, other, removeID); !errors.Is(err, ErrForbidden) {
		t.Fatalf("unrelated listener removal = %v", err)
	}
	if err := service.RemoveQueued(channel, listener, removeID); err != nil {
		t.Fatal(err)
	}
	if err := service.StopTrack(channel, owner, StopFinished, first); err != nil {
		t.Fatal(err)
	}
	second := service.ChannelMusic(channel)
	if second.GetUrl() != currentURL || second.GetTrackId() == first || len(second.GetQueue()) != 1 {
		t.Fatalf("repeat track should get a fresh generation: %v", second)
	}
	if err := service.StopTrack(channel, owner, StopFinished, first); !errors.Is(err, ErrConflict) {
		t.Fatalf("late report = %v", err)
	}
	if err := service.StopTrack(channel, owner, StopSkipped, second.GetTrackId()); err != nil {
		t.Fatal(err)
	}
	last := service.ChannelMusic(channel)
	if last.GetUrl() != "https://soundcloud.com/artist/last" || last.GetStartedBy() != uint64(owner.UserID) || len(last.GetQueue()) != 0 {
		t.Fatalf("skip should play the next queued track: %v", last)
	}
}

func TestMusicQueueLimitAndLegacyPlayback(t *testing.T) {
	service := New(Config{})
	actor := Actor{UserID: 1}
	const channel = 1
	const url = "https://soundcloud.com/artist/track"
	if err := service.Start(channel, actor, Track{URL: url}, 0); err != nil {
		t.Fatal(err)
	}
	if err := service.Enqueue(channel, actor, url); !errors.Is(err, ErrNoTrack) {
		t.Fatalf("enqueue under a legacy starter = %v", err)
	}
	if err := service.StartTrack(channel, actor, Track{URL: url}, 0, true); err != nil {
		t.Fatal(err)
	}
	for range QueueLimit {
		if err := service.Enqueue(channel, actor, url); err != nil {
			t.Fatal(err)
		}
	}
	if err := service.Enqueue(channel, actor, url); !errors.Is(err, ErrQueueFull) {
		t.Fatalf("queue beyond the limit = %v", err)
	}
	if !service.ClearOwnedBy(channel, actor.UserID) || service.ChannelMusic(channel) != nil {
		t.Fatal("leaving the channel should end the session")
	}
}

func TestLimiterSlidingWindow(t *testing.T) {
	clock := newFakeClock()
	limiter := NewLimiter(10, 10*time.Second, clock.Now)

	for i := 0; i < 10; i++ {
		if !limiter.Allow(testUser) {
			t.Fatalf("request %d was limited", i+1)
		}
	}
	if limiter.Allow(testUser) {
		t.Fatal("the 11th request was allowed")
	}
	if !limiter.Allow(otherUser) {
		t.Fatal("another user was limited by the first user's window")
	}

	clock.Advance(10*time.Second - time.Millisecond)
	if limiter.Allow(testUser) {
		t.Fatal("a request inside the window was allowed")
	}
	clock.Advance(2 * time.Millisecond)
	if !limiter.Allow(testUser) {
		t.Fatal("a request after the window was limited")
	}

	limiter.Forget(testUser)
	for i := 0; i < 10; i++ {
		if !limiter.Allow(testUser) {
			t.Fatalf("request %d after Forget was limited", i+1)
		}
	}
}
