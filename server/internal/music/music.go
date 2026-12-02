package music

import (
	"errors"
	"sync"
	"time"

	rostalkv1 "github.com/v4dikos1/RosTalk/proto/gen/go/rostalk/v1"
)

// State-machine errors. Callers map them to protocol codes:
// ErrNoChannel and ErrForbidden to PERMISSION_DENIED, ErrNoTrack and
// ErrConflict to REJECTED.
var (
	// ErrNoChannel means the caller is not in a voice channel.
	ErrNoChannel = errors.New("the caller is not in a voice channel")
	// ErrNoTrack means there is no shared track in the caller's channel.
	ErrNoTrack = errors.New("no shared track is playing")
	// ErrConflict means the action is refused because of the current track:
	// another user already started one, or a non-starter reported FINISHED.
	ErrConflict = errors.New("the shared track belongs to another user")
	// ErrForbidden means the caller is neither the starter nor a moderator.
	ErrForbidden = errors.New("only the starter or a moderator may change the track")
)

// Actor is the participant issuing a music action.
type Actor struct {
	// UserID is the caller's stable user id.
	UserID int64
	// Moderator is true when the caller holds PERMISSION_MUTE_MEMBERS in the
	// channel. A moderator may replace, pause, resume, seek and stop a track
	// started by someone else, but only the starter may report FINISHED or
	// FAILED.
	Moderator bool
}

// StopReason is why a track stops.
type StopReason int

const (
	// StopStopped is a normal stop by the starter or a moderator.
	StopStopped StopReason = iota
	// StopFinished means the widget played the track to its end.
	StopFinished
	// StopFailed means the widget could not play the track.
	StopFailed
)

// Config wires a Service.
type Config struct {
	// Now overrides the monotonic clock in tests. Nil means time.Now.
	Now func() time.Time
}

// Service is the in-memory shared music state of every voice channel. State is
// never persisted: it disappears on restart, when the starter leaves the
// channel and when the channel is deleted.
type Service struct {
	mu       sync.Mutex
	now      func() time.Time
	channels map[uint64]*channelState
}

// channelState keeps the current track and the last revision of one channel.
// The revision survives a stop, so a replacement track always has a revision
// newer than anything a client may still hold.
type channelState struct {
	track    *track
	revision uint64
}

type track struct {
	url       string
	startedBy int64
	paused    bool
	baseMS    uint64
	anchor    time.Time
}

// New creates an empty service.
func New(cfg Config) *Service {
	now := cfg.Now
	if now == nil {
		now = time.Now
	}
	return &Service{
		now:      now,
		channels: make(map[uint64]*channelState),
	}
}

// Start puts a canonical track URL into the channel. When a track is already
// playing, only its starter or a moderator may replace it; everyone else gets
// ErrConflict. positionMS is the initial position, normally zero.
func (s *Service) Start(channelID uint64, actor Actor, trackURL string, positionMS uint64) error {
	if channelID == 0 {
		return ErrNoChannel
	}
	s.mu.Lock()
	defer s.mu.Unlock()

	state := s.channelLocked(channelID)
	if state.track != nil && state.track.startedBy != actor.UserID && !actor.Moderator {
		return ErrConflict
	}
	state.revision++
	state.track = &track{
		url:       trackURL,
		startedBy: actor.UserID,
		baseMS:    positionMS,
		anchor:    s.now(),
	}
	return nil
}

// Pause freezes the current track. Pausing a paused track is a no-op.
func (s *Service) Pause(channelID uint64, actor Actor) error {
	s.mu.Lock()
	defer s.mu.Unlock()

	state := s.channelLocked(channelID)
	if state.track == nil {
		return ErrNoTrack
	}
	if !mayControl(state.track, actor) {
		return ErrForbidden
	}
	if state.track.paused {
		return nil
	}
	state.track.baseMS = s.positionLocked(state.track)
	state.track.anchor = s.now()
	state.track.paused = true
	state.revision++
	return nil
}

// Resume continues a paused track from its frozen position. Resuming a playing
// track is a no-op.
func (s *Service) Resume(channelID uint64, actor Actor) error {
	s.mu.Lock()
	defer s.mu.Unlock()

	state := s.channelLocked(channelID)
	if state.track == nil {
		return ErrNoTrack
	}
	if !mayControl(state.track, actor) {
		return ErrForbidden
	}
	if !state.track.paused {
		return nil
	}
	state.track.anchor = s.now()
	state.track.paused = false
	state.revision++
	return nil
}

// Seek moves the current track to positionMS, preserving the pause flag.
func (s *Service) Seek(channelID uint64, actor Actor, positionMS uint64) error {
	s.mu.Lock()
	defer s.mu.Unlock()

	state := s.channelLocked(channelID)
	if state.track == nil {
		return ErrNoTrack
	}
	if !mayControl(state.track, actor) {
		return ErrForbidden
	}
	state.track.baseMS = positionMS
	state.track.anchor = s.now()
	state.revision++
	return nil
}

// Stop removes the current track. FINISHED and FAILED are playback reports and
// are accepted only from the starter; STOPPED is also allowed for a moderator.
func (s *Service) Stop(channelID uint64, actor Actor, reason StopReason) error {
	s.mu.Lock()
	defer s.mu.Unlock()

	state := s.channelLocked(channelID)
	if state.track == nil {
		return ErrNoTrack
	}
	if !mayControl(state.track, actor) {
		return ErrForbidden
	}
	if reason != StopStopped && state.track.startedBy != actor.UserID {
		return ErrConflict
	}
	state.track = nil
	state.revision++
	return nil
}

// ChannelMusic returns the wire state at this moment, or nil when nothing
// plays. The position is computed from the server's monotonic anchor.
func (s *Service) ChannelMusic(channelID uint64) *rostalkv1.ChannelMusic {
	if channelID == 0 {
		return nil
	}
	s.mu.Lock()
	defer s.mu.Unlock()

	state, ok := s.channels[channelID]
	if !ok || state.track == nil {
		return nil
	}
	return &rostalkv1.ChannelMusic{
		Url:        state.track.url,
		StartedBy:  uint64(state.track.startedBy),
		Paused:     state.track.paused,
		PositionMs: s.positionLocked(state.track),
		Revision:   state.revision,
	}
}

// Clear removes the track of a channel. It reports whether anything changed.
func (s *Service) Clear(channelID uint64) bool {
	s.mu.Lock()
	defer s.mu.Unlock()

	state, ok := s.channels[channelID]
	if !ok || state.track == nil {
		return false
	}
	state.track = nil
	state.revision++
	return true
}

// ClearOwnedBy removes the track of a channel when userID started it. The
// starter leaving the channel or the server ends the shared listening for
// everyone. It reports whether anything changed.
func (s *Service) ClearOwnedBy(channelID uint64, userID int64) bool {
	s.mu.Lock()
	defer s.mu.Unlock()

	state, ok := s.channels[channelID]
	if !ok || state.track == nil || state.track.startedBy != userID {
		return false
	}
	state.track = nil
	state.revision++
	return true
}

func (s *Service) channelLocked(channelID uint64) *channelState {
	state, ok := s.channels[channelID]
	if !ok {
		state = &channelState{}
		s.channels[channelID] = state
	}
	return state
}

func (s *Service) positionLocked(t *track) uint64 {
	if t.paused {
		return t.baseMS
	}
	elapsed := s.now().Sub(t.anchor)
	if elapsed <= 0 {
		return t.baseMS
	}
	return t.baseMS + uint64(elapsed/time.Millisecond)
}

func mayControl(t *track, actor Actor) bool {
	return t.startedBy == actor.UserID || actor.Moderator
}

// DefaultRequestLimit is the number of SetChannelMusic requests one session may
// send per DefaultRequestWindow.
const DefaultRequestLimit = 10

// DefaultRequestWindow is the shared-listening rate-limit window.
const DefaultRequestWindow = 10 * time.Second

// Limiter is a sliding-window rate limiter keyed by session user id. The
// control plane allows a small number of music requests per window so a client
// cannot make the hub broadcast on every frame.
type Limiter struct {
	mu     sync.Mutex
	now    func() time.Time
	window time.Duration
	limit  int
	hits   map[int64][]time.Time
}

// NewLimiter creates a limiter. A non-positive limit disables limiting.
func NewLimiter(limit int, window time.Duration, now func() time.Time) *Limiter {
	if now == nil {
		now = time.Now
	}
	return &Limiter{
		now:    now,
		window: window,
		limit:  limit,
		hits:   make(map[int64][]time.Time),
	}
}

// Allow records one request and reports whether it fits in the window.
func (l *Limiter) Allow(userID int64) bool {
	if l == nil || l.limit <= 0 {
		return true
	}
	l.mu.Lock()
	defer l.mu.Unlock()

	now := l.now()
	cutoff := now.Add(-l.window)
	hits := l.hits[userID]
	kept := hits[:0]
	for _, hit := range hits {
		if hit.After(cutoff) {
			kept = append(kept, hit)
		}
	}
	if len(kept) >= l.limit {
		l.hits[userID] = kept
		return false
	}
	l.hits[userID] = append(kept, now)
	return true
}

// Forget drops the history of a session that ended.
func (l *Limiter) Forget(userID int64) {
	if l == nil {
		return
	}
	l.mu.Lock()
	delete(l.hits, userID)
	l.mu.Unlock()
}
