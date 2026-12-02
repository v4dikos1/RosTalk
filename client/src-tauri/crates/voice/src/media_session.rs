//! Serialized media room transitions: one room, close then connect, last wins.
//!
//! The engine used to connect to the next room *before* it closed the old one
//! and awaited `Room::connect` with the command queue blocked. A fast
//! `ch2 -> ch1` therefore joined `ch2` first, got removed by the server and only
//! then joined `ch1`; the log showed `joined -> ParticipantRemoved -> joined`
//! (P40, item 3/4). This module owns the ordering as a pure function of inputs:
//!
//! - at most one room exists at a time: [`Action::Connect`] is only produced
//!   once the previous room reported [`Input::CloseDone`];
//! - the last credentials win: a newer target cancels an attempt in flight and
//!   replaces the target of a close that is already running;
//! - [`Input::Unavailable`] cancels the attempt for that channel;
//! - a room lost on purpose (`ClientInitiated`) is ignored, a duplicate identity
//!   stops the engine, anything else waits [`REMOVED_GRACE`] for fresh
//!   credentials and then retries by the bounded [`RetryPolicy`] of P40 A2;
//! - a session shorter than the stable period keeps the backoff, so
//!   `removed -> join -> removed` cannot spin at the first delay.
//!
//! Nothing here awaits, logs or touches the SDK: the engine owns the clock, the
//! room and every side effect, and executes the returned [`Action`]s in order.

use std::time::{Duration, Instant};

use crate::media_retry::{MediaIssue, MediaIssueKind, MediaTuning, RetryPolicy, RetryTiming};

/// Time the engine waits for a room to close before it drops it anyway.
pub const ROOM_CLOSE_TIMEOUT: Duration = Duration::from_secs(3);
/// Time the engine waits for fresh credentials after the server removed it
/// (a move, a kick, a server restart) before it retries with the old ones.
pub const REMOVED_GRACE: Duration = Duration::from_millis(1_500);

/// Timings of the room lifecycle; part of [`MediaTuning`] so the tests can
/// shorten them to milliseconds.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct SessionTiming {
    /// Upper bound of one room close.
    pub close_timeout: Duration,
    /// Window in which fresh credentials win over a retry after a removal.
    pub removed_grace: Duration,
}

impl Default for SessionTiming {
    fn default() -> Self {
        Self {
            close_timeout: ROOM_CLOSE_TIMEOUT,
            removed_grace: REMOVED_GRACE,
        }
    }
}

/// Credentials the core last asked for: one room per target.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Target {
    /// Credential generation; a new one means a new media session.
    pub generation: u64,
    /// Control-plane channel id.
    pub channel_id: u64,
}

/// Why the live room ended.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum LostReason {
    /// The engine closed the room itself; not a loss.
    ClientInitiated,
    /// The same identity joined elsewhere. Retrying would make two clients kick
    /// each other in a loop (P40, item 4).
    DuplicateIdentity,
    /// Removed by the server: a move, a kick, a shutdown, or the transport.
    Removed,
}

/// One input of the scheduler. Everything the engine learns about credentials,
/// the room and the clock arrives this way.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Input {
    /// The core handed over credentials for a channel (`generation`,
    /// `channel_id`). Equal to the live session means a token renewal.
    Credentials { generation: u64, channel_id: u64 },
    /// The channel is no longer active (left, or the control connection ended).
    Unavailable { channel_id: u64 },
    /// The previous room finished closing; the engine may connect now.
    CloseDone,
    /// `Room::connect` returned a room.
    ConnectOk,
    /// `Room::connect` failed with a classified cause.
    ConnectFailed(MediaIssueKind),
    /// The live room ended; `issue` is the classified cause for the UI.
    RoomLost {
        /// What the loss means for the scheduler.
        reason: LostReason,
        /// Closed cause reported to the UI.
        issue: MediaIssueKind,
    },
    /// The engine had to drop the room itself (an audio-tract rebuild) and
    /// needs the same target back without counting a failure.
    Rejoin,
    /// The engine took the live room down for an audio rebuild (P40 M1). The
    /// target is kept and a token renewal of it stays a renewal, but nothing
    /// reconnects until the engine reports [`Input::Rejoin`].
    RoomClosed,
    /// The clock moved; deadlines are evaluated at `now`.
    Tick(Instant),
}

/// One step the engine must execute, in order.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Action {
    /// Close the live room (`close_session`); the engine must then report
    /// [`Input::CloseDone`] (the scheduler also gives up waiting on its own
    /// after [`SessionTiming::close_timeout`]).
    CloseCurrent,
    /// Start a connection to this target. Never produced while a room exists.
    Connect(Target),
    /// Abandon the connection in flight; the engine drops the `Room::connect`
    /// future (livekit 0.12.0 closes a cancelled join itself).
    CancelConnect,
    /// Forget a close that did not finish in time; the engine logs a warning
    /// and drops the room without waiting.
    AbandonCurrent,
    /// Next attempt is due at this time; the heartbeat drives [`Input::Tick`].
    Wait(Instant),
    /// Report a failed attempt to the UI.
    SetIssue(MediaIssue),
    /// The session is healthy again; the UI may hide the issue.
    ClearIssue,
}

/// Room the engine may hold.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum RoomState {
    /// Connected and usable.
    Live(Target),
    /// `CloseCurrent` was issued and `CloseDone` has not arrived yet.
    Closing { since: Instant },
    /// `Connect` was issued and neither `ConnectOk` nor `ConnectFailed` came.
    Opening(Target),
    /// The engine dropped the room for an audio rebuild and will report
    /// [`Input::Rejoin`] when it can open it again (P40 M1).
    Suspended(Target),
}

/// Pure scheduler of media room transitions.
#[derive(Debug, Clone)]
pub struct MediaSession {
    timing: SessionTiming,
    retry: RetryPolicy,
    /// Last target the core accepted; `None` while leaving or after a stop.
    target: Option<Target>,
    room: Option<RoomState>,
    /// Earliest time of the next attempt (backoff or removal grace).
    wait_until: Option<Instant>,
    /// Only fresh credentials restart the engine (duplicate identity, gave up).
    stopped: bool,
    /// An issue was reported and `ClearIssue` has not been emitted yet.
    issue_reported: bool,
    /// Newest generation seen; older replies are stale and ignored.
    generation: u64,
    now: Instant,
}

impl MediaSession {
    #[must_use]
    pub fn new(tuning: &MediaTuning) -> Self {
        Self::with_timing(tuning.session, tuning.retry)
    }

    #[must_use]
    pub fn with_timing(timing: SessionTiming, retry: RetryTiming) -> Self {
        Self {
            timing,
            retry: RetryPolicy::with_timing(retry),
            target: None,
            room: None,
            wait_until: None,
            stopped: false,
            issue_reported: false,
            generation: 0,
            now: Instant::now(),
        }
    }

    /// True once the scheduler gave up: a duplicate identity or a cause that
    /// must not be retried. Only fresh credentials restart it (P40 A2/A3).
    #[must_use]
    pub fn stopped(&self) -> bool {
        self.stopped
    }

    /// Target the engine should be in, or `None` when the user left.
    #[must_use]
    pub fn target(&self) -> Option<Target> {
        self.target
    }

    /// Deadline of the next attempt, for the heartbeat and the tests.
    #[must_use]
    pub fn reconnect_at(&self) -> Option<Instant> {
        self.wait_until
    }

    /// True when `target` is exactly the live room, so new credentials are a
    /// token renewal and must not move the session.
    #[must_use]
    pub fn is_live(&self, target: Target) -> bool {
        self.room == Some(RoomState::Live(target))
    }

    /// True when `target` is the room the session wants: the live room or the
    /// one suspended for an audio rebuild (P40 M1). Credentials of such a
    /// target are a renewal, not a new decision.
    #[must_use]
    pub fn holds(&self, target: Target) -> bool {
        matches!(
            self.room,
            Some(RoomState::Live(live) | RoomState::Suspended(live)) if live == target
        )
    }

    /// True while the engine holds or opens a room. A room suspended for an
    /// audio rebuild is not held: the engine already dropped it.
    #[must_use]
    pub fn room_present(&self) -> bool {
        matches!(
            self.room,
            Some(RoomState::Live(_) | RoomState::Closing { .. } | RoomState::Opening(_))
        )
    }

    /// Current retry policy, for tests and the issue line.
    #[must_use]
    pub fn retry(&self) -> &RetryPolicy {
        &self.retry
    }

    /// Applies one input and returns the actions to run, in order.
    pub fn handle(&mut self, input: Input) -> Vec<Action> {
        match input {
            Input::Tick(now) => self.tick(now),
            Input::Credentials {
                generation,
                channel_id,
            } => self.credentials(generation, channel_id),
            Input::Unavailable { channel_id } => self.unavailable(channel_id),
            Input::CloseDone => self.close_done(),
            Input::ConnectOk => self.connect_ok(),
            Input::ConnectFailed(kind) => self.connect_failed(kind),
            Input::RoomLost { reason, issue } => self.room_lost(reason, issue),
            Input::Rejoin => self.rejoin(),
            Input::RoomClosed => self.room_closed(),
        }
    }

    /// Applies a non-clock input at `now`: the event is decided at `now`, and a
    /// deadline that is still due afterwards follows it. A pending retry can
    /// therefore never connect an old target over newer credentials.
    pub fn event(&mut self, input: Input, now: Instant) -> Vec<Action> {
        if matches!(input, Input::Tick(_)) {
            return self.handle(input);
        }
        // The clock advances without running deadlines first: the event decides.
        self.now = now;
        self.retry.settle(now);
        let mut actions = self.handle(input);
        if self.room.is_none() {
            actions.extend(self.tick(now));
        }
        actions
    }

    /// Emits `ClearIssue` once when an issue was reported.
    fn clear_issue(&mut self) -> Vec<Action> {
        if std::mem::take(&mut self.issue_reported) {
            vec![Action::ClearIssue]
        } else {
            Vec::new()
        }
    }

    /// Starts a connection to `target`; only valid without a room.
    fn open(&mut self, out: &mut Vec<Action>, target: Target) {
        debug_assert!(self.room.is_none(), "a room was opened while one exists");
        self.room = Some(RoomState::Opening(target));
        out.push(Action::Connect(target));
    }

    fn credentials(&mut self, generation: u64, channel_id: u64) -> Vec<Action> {
        // A reply overtaken by the next move must not rewind the session.
        if generation < self.generation {
            return Vec::new();
        }
        self.generation = generation;
        let target = Target {
            generation,
            channel_id,
        };
        match self.room {
            // Token renewal of the live session or of a room suspended for an
            // audio rebuild: the new token is only needed for a future join.
            // A suspended room must not be opened here: the tract is down.
            Some(RoomState::Live(live) | RoomState::Suspended(live)) if live == target => {
                self.target = Some(target);
                return Vec::new();
            }
            // The same room is already opening; a repeated reply changes nothing.
            Some(RoomState::Opening(opening)) if opening == target => {
                self.target = Some(target);
                return Vec::new();
            }
            _ => {}
        }
        // Fresh credentials are a new decision: the bounded retry starts again.
        self.retry.reset();
        self.stopped = false;
        self.target = Some(target);
        self.wait_until = None;
        let mut out = self.clear_issue();
        match self.room {
            Some(RoomState::Live(_)) => {
                self.room = Some(RoomState::Closing { since: self.now });
                out.push(Action::CloseCurrent);
            }
            // The target of the close is replaced; the close itself continues.
            Some(RoomState::Closing { .. }) => {}
            Some(RoomState::Opening(_)) => {
                self.room = None;
                out.push(Action::CancelConnect);
                self.open(&mut out, target);
            }
            // A suspended room is replaced by the new decision; the engine
            // opens it once the audio tract is back (P40 M1).
            Some(RoomState::Suspended(_)) | None => {
                self.room = None;
                self.open(&mut out, target);
            }
        }
        out
    }

    fn unavailable(&mut self, channel_id: u64) -> Vec<Action> {
        let mut out = Vec::new();
        let wanted = self
            .target
            .is_none_or(|target| channel_id == 0 || target.channel_id == channel_id);
        if wanted {
            self.target = None;
            self.wait_until = None;
            // The user left: a session stopped by a duplicate identity or a
            // cause that does not retry is over, not pending (P40 B2). A
            // leave of another channel does not reach here.
            self.stopped = false;
            // The generation guard is kept: a late reply for the channel the
            // user just left carries an older generation and must stay stale
            // (P40 L4). The core's counter never rewinds.
            out.extend(self.clear_issue());
        }
        match self.room {
            Some(RoomState::Opening(target))
                if channel_id == 0 || target.channel_id == channel_id =>
            {
                self.room = None;
                out.push(Action::CancelConnect);
            }
            Some(RoomState::Live(target)) if channel_id == 0 || target.channel_id == channel_id => {
                self.room = Some(RoomState::Closing { since: self.now });
                out.push(Action::CloseCurrent);
            }
            // The user left while the tract was rebuilding: there is no room
            // to close, and the suspension must not outlive the target.
            Some(RoomState::Suspended(target))
                if channel_id == 0 || target.channel_id == channel_id =>
            {
                self.room = None;
            }
            _ => {}
        }
        out
    }

    fn close_done(&mut self) -> Vec<Action> {
        if !matches!(self.room, Some(RoomState::Closing { .. })) {
            return Vec::new();
        }
        self.room = None;
        let mut out = Vec::new();
        if let Some(target) = self.target.filter(|_| !self.stopped) {
            self.open(&mut out, target);
        }
        out
    }

    fn connect_ok(&mut self) -> Vec<Action> {
        let Some(RoomState::Opening(target)) = self.room else {
            return Vec::new();
        };
        self.room = Some(RoomState::Live(target));
        self.wait_until = None;
        self.retry.connected(self.now);
        self.clear_issue()
    }

    fn connect_failed(&mut self, kind: MediaIssueKind) -> Vec<Action> {
        if !matches!(self.room, Some(RoomState::Opening(_))) {
            // A failure of an attempt that a newer target already replaced.
            return Vec::new();
        }
        self.room = None;
        let attempt = (self.retry.attempts() + 1).min(self.retry.max_attempts());
        // The policy counts every failure; a cause that must not be retried
        // only suppresses the delay (P40 A2).
        let delay = self.retry.failed(self.now).filter(|_| kind.retries());
        if self.target.is_none() {
            // The user left while the attempt was running: nothing to report.
            self.wait_until = None;
            return Vec::new();
        }
        let mut out = Vec::new();
        self.issue_reported = true;
        match delay {
            Some(delay) => {
                let at = self.now + delay;
                self.wait_until = Some(at);
                out.push(Action::SetIssue(MediaIssue::new(
                    kind,
                    attempt,
                    self.retry.max_attempts(),
                    Some(delay),
                )));
                out.push(Action::Wait(at));
            }
            None => {
                self.wait_until = None;
                self.stopped = true;
                out.push(Action::SetIssue(MediaIssue::new(
                    kind,
                    attempt,
                    self.retry.max_attempts(),
                    None,
                )));
            }
        }
        out
    }

    fn room_lost(&mut self, reason: LostReason, issue: MediaIssueKind) -> Vec<Action> {
        // A close we started reports nothing; the engine is leaving on purpose.
        if reason == LostReason::ClientInitiated {
            return Vec::new();
        }
        // Only a live room can be lost; a loss of a room that is closing or
        // opening is stale news.
        if !matches!(self.room, Some(RoomState::Live(_))) {
            return Vec::new();
        }
        self.room = None;
        self.wait_until = None;
        let attempt = (self.retry.attempts() + 1).min(self.retry.max_attempts());
        // A session that lasted the stable period forgets the failures before
        // it; a shorter flap keeps the backoff (P40 A2/A3).
        self.retry.settle(self.now);
        let delay = self.retry.failed(self.now);
        if reason == LostReason::DuplicateIdentity {
            // Retrying would make both copies kick each other forever.
            self.target = None;
            self.stopped = true;
            self.issue_reported = true;
            return vec![Action::SetIssue(MediaIssue::new(
                issue,
                attempt,
                self.retry.max_attempts(),
                None,
            ))];
        }
        if self.target.is_none() {
            return Vec::new();
        }
        let Some(delay) = delay else {
            self.stopped = true;
            self.issue_reported = true;
            return vec![Action::SetIssue(MediaIssue::new(
                issue,
                attempt,
                self.retry.max_attempts(),
                None,
            ))];
        };
        // Wait for fresh credentials first, but never sooner than the policy
        // allows: the removal itself counts as a failed attempt.
        let wait = delay.max(self.timing.removed_grace);
        let at = self.now + wait;
        self.wait_until = Some(at);
        self.issue_reported = true;
        vec![
            Action::SetIssue(MediaIssue::new(
                issue,
                attempt,
                self.retry.max_attempts(),
                Some(wait),
            )),
            Action::Wait(at),
        ]
    }

    /// The engine dropped the room by itself; open the same target again. The
    /// attempt counter is kept: an audio rebuild is not a fresh decision.
    fn rejoin(&mut self) -> Vec<Action> {
        if self.stopped {
            return Vec::new();
        }
        self.room = None;
        self.wait_until = None;
        let mut out = Vec::new();
        if let Some(target) = self.target {
            self.open(&mut out, target);
        }
        out
    }

    /// The engine took the live room down for an audio rebuild (P40 M1).
    ///
    /// The target and the attempt counter are kept; no connect is scheduled
    /// until the engine reports [`Input::Rejoin`], so the scheduler never
    /// claims a room the engine does not hold.
    fn room_closed(&mut self) -> Vec<Action> {
        let Some(RoomState::Live(target)) = self.room else {
            // A retry that is already scheduled keeps its deadline: the
            // rebuild did not cancel the failure that produced it.
            return Vec::new();
        };
        self.room = Some(RoomState::Suspended(target));
        self.wait_until = None;
        Vec::new()
    }

    fn tick(&mut self, now: Instant) -> Vec<Action> {
        self.now = now;
        self.retry.settle(now);
        if self.stopped {
            return Vec::new();
        }
        let mut out = Vec::new();
        let mut abandoned = false;
        if let Some(RoomState::Closing { since }) = self.room {
            if now.saturating_duration_since(since) >= self.timing.close_timeout {
                self.room = None;
                abandoned = true;
                out.push(Action::AbandonCurrent);
            }
        }
        if self.room.is_none() {
            let due = match self.wait_until {
                Some(at) if now >= at => {
                    self.wait_until = None;
                    true
                }
                Some(_) => false,
                None => abandoned,
            };
            if due {
                if let Some(target) = self.target {
                    self.open(&mut out, target);
                }
            }
        }
        out
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::media_retry::{MAX_ATTEMPTS, STABLE_AFTER};

    fn target(generation: u64, channel_id: u64) -> Target {
        Target {
            generation,
            channel_id,
        }
    }

    /// A scheduler at `start`, with a `Tick` applied so relative times work.
    fn scheduler(start: Instant) -> MediaSession {
        let mut session =
            MediaSession::with_timing(SessionTiming::default(), RetryTiming::default());
        let _ = session.handle(Input::Tick(start));
        session
    }

    fn credentials(target: Target) -> Input {
        Input::Credentials {
            generation: target.generation,
            channel_id: target.channel_id,
        }
    }

    /// Drives a scheduler through `join`: credentials, connect, ok. An issue of
    /// a previous attempt is cleared on the way.
    fn connect(session: &mut MediaSession, at: Instant, target: Target) {
        assert_eq!(
            session.event(credentials(target), at),
            vec![Action::Connect(target)]
        );
        let ok = session.event(Input::ConnectOk, at);
        assert!(
            ok.iter().all(|action| *action == Action::ClearIssue),
            "a successful join only clears the issue: {ok:?}"
        );
        assert_eq!(session.target(), Some(target));
    }

    #[test]
    fn a_rapid_double_switch_connects_only_to_the_last_channel() {
        let start = Instant::now();
        let mut session = scheduler(start);
        let ch2 = target(1, 2);
        let ch1 = target(2, 1);
        connect(&mut session, start, target(1, 7));

        // ch2 arrives and the close of the old room starts.
        assert_eq!(
            session.event(credentials(ch2), start + Duration::from_millis(50)),
            vec![Action::CloseCurrent]
        );
        // ch1 arrives 100 ms later, while the old room is still closing.
        let actions = session.event(credentials(ch1), start + Duration::from_millis(150));
        assert!(
            actions.is_empty(),
            "a credentials change during a close only swaps the target: {actions:?}"
        );
        // The close finishes: exactly one connect, and it is ch1.
        assert_eq!(
            session.event(Input::CloseDone, start + Duration::from_millis(200)),
            vec![Action::Connect(ch1)]
        );
        assert_eq!(session.target(), Some(ch1));
    }

    #[test]
    fn credentials_during_an_attempt_cancel_it_and_keep_the_new_target() {
        let start = Instant::now();
        let mut session = scheduler(start);
        let ch2 = target(1, 2);
        let ch1 = target(2, 1);
        assert_eq!(
            session.event(credentials(ch2), start),
            vec![Action::Connect(ch2)]
        );
        assert_eq!(
            session.event(credentials(ch1), start + Duration::from_millis(100)),
            vec![Action::CancelConnect, Action::Connect(ch1)],
            "the attempt in flight is dropped and the new target starts at once"
        );
        // The dropped attempt cannot report a result any more; the new attempt
        // of the same target comes up.
        assert!(session
            .event(Input::ConnectOk, start + Duration::from_millis(200))
            .is_empty());
        assert_eq!(session.target(), Some(ch1));
        assert!(session.is_live(ch1));
        assert!(!session.is_live(ch2));
    }

    #[test]
    fn connect_is_never_emitted_while_a_room_exists() {
        let start = Instant::now();
        let mut session = scheduler(start);
        let ch2 = target(1, 2);
        let ch1 = target(2, 1);
        connect(&mut session, start, target(1, 7));

        let actions = session.event(credentials(ch2), start);
        assert_eq!(actions, vec![Action::CloseCurrent]);
        assert!(session.room_present(), "the room is closing, not gone");
        // Ten credentials changes and ticks while the old room closes.
        for step in 1..=10u32 {
            let at = start + Duration::from_millis(u64::from(step) * 100);
            let actions = session.event(credentials(ch1), at);
            assert!(
                !actions.contains(&Action::Connect(ch2))
                    && !actions.contains(&Action::Connect(ch1)),
                "connect while a room exists: {actions:?}"
            );
            let actions = session.handle(Input::Tick(at));
            assert!(
                !actions
                    .iter()
                    .any(|action| matches!(action, Action::Connect(_))),
                "the tick must not connect either: {actions:?}"
            );
        }
        assert_eq!(
            session.event(Input::CloseDone, start + Duration::from_secs(2)),
            vec![Action::Connect(ch1)]
        );
    }

    #[test]
    fn a_duplicate_identity_stops_without_a_retry() {
        let start = Instant::now();
        let mut session = scheduler(start);
        connect(&mut session, start, target(1, 7));
        let actions = session.event(
            Input::RoomLost {
                reason: LostReason::DuplicateIdentity,
                issue: MediaIssueKind::SessionElsewhere,
            },
            start + Duration::from_secs(1),
        );
        assert_eq!(actions.len(), 1);
        let Action::SetIssue(issue) = &actions[0] else {
            panic!("expected an issue, got {actions:?}");
        };
        assert_eq!(issue.kind, MediaIssueKind::SessionElsewhere);
        assert_eq!(issue.retry_in_ms, None);
        assert!(!session.room_present());
        assert_eq!(session.target(), None);
        assert_eq!(session.reconnect_at(), None);
        // Nothing retries, neither by tick nor by a late close.
        assert!(session
            .handle(Input::Tick(start + Duration::from_secs(120)))
            .is_empty());
        // Only fresh credentials restart the engine.
        assert_eq!(
            session.event(credentials(target(2, 7)), start + Duration::from_secs(121)),
            vec![Action::ClearIssue, Action::Connect(target(2, 7))]
        );
    }

    #[test]
    fn a_client_initiated_loss_is_ignored() {
        let start = Instant::now();
        let mut session = scheduler(start);
        connect(&mut session, start, target(1, 7));
        assert!(session
            .event(
                Input::RoomLost {
                    reason: LostReason::ClientInitiated,
                    issue: MediaIssueKind::Unknown,
                },
                start + Duration::from_secs(1),
            )
            .is_empty());
        assert!(session.room_present(), "the room is still there");
        assert_eq!(session.reconnect_at(), None);
    }

    #[test]
    fn a_removal_waits_for_credentials_and_then_retries_by_the_policy() {
        let start = Instant::now();
        let mut session = scheduler(start);
        let live = target(1, 7);
        connect(&mut session, start, live);
        let lost_at = start + Duration::from_secs(1);
        let actions = session.event(
            Input::RoomLost {
                reason: LostReason::Removed,
                issue: MediaIssueKind::Rejected,
            },
            lost_at,
        );
        assert_eq!(actions.len(), 2, "an issue and a deadline: {actions:?}");
        let Action::SetIssue(issue) = &actions[0] else {
            panic!("expected an issue: {actions:?}");
        };
        assert_eq!(issue.kind, MediaIssueKind::Rejected);
        assert_eq!(
            session.reconnect_at(),
            Some(lost_at + Duration::from_secs(2)),
            "the grace and the first policy delay, whichever is later"
        );
        assert!(!session
            .handle(Input::Tick(lost_at + REMOVED_GRACE))
            .iter()
            .any(|action| matches!(action, Action::Connect(_))));

        // Fresh credentials inside the window win and never touch the old room.
        let fresh = target(2, 7);
        assert_eq!(
            session.event(credentials(fresh), lost_at + Duration::from_millis(1_400)),
            vec![Action::ClearIssue, Action::Connect(fresh)]
        );
        // The retry of the old target is gone.
        assert!(session
            .handle(Input::Tick(lost_at + Duration::from_secs(2)))
            .is_empty());
    }

    #[test]
    fn a_removal_without_credentials_retries_with_the_old_target() {
        let start = Instant::now();
        let mut session = scheduler(start);
        let live = target(1, 7);
        connect(&mut session, start, live);
        let lost_at = start + Duration::from_secs(1);
        let _ = session.event(
            Input::RoomLost {
                reason: LostReason::Removed,
                issue: MediaIssueKind::Rejected,
            },
            lost_at,
        );
        let at = session.reconnect_at().expect("a retry is scheduled");
        assert_eq!(at, lost_at + Duration::from_secs(2));
        assert!(session
            .handle(Input::Tick(at - Duration::from_millis(1)))
            .is_empty());
        assert_eq!(session.handle(Input::Tick(at)), vec![Action::Connect(live)]);
    }

    #[test]
    fn a_flapping_session_backs_off_instead_of_returning_to_the_first_delay() {
        // `joined -> ParticipantRemoved -> joined` five times, each session
        // dying well inside the stable period.
        let start = Instant::now();
        let mut session = scheduler(start);
        let live = target(1, 7);
        connect(&mut session, start, live);
        let mut now = start;
        let mut waits = Vec::new();
        for _ in 0..5 {
            now += Duration::from_secs(1);
            let lost_at = now;
            let _ = session.event(
                Input::RoomLost {
                    reason: LostReason::Removed,
                    issue: MediaIssueKind::Rejected,
                },
                lost_at,
            );
            let at = session.reconnect_at().expect("a retry is scheduled");
            waits.push(at.saturating_duration_since(lost_at).as_secs());
            now = at;
            assert_eq!(
                session.handle(Input::Tick(now)),
                vec![Action::Connect(live)],
                "the retry must use the old target"
            );
            let ok = session.event(Input::ConnectOk, now);
            assert!(
                ok.iter().all(|action| *action == Action::ClearIssue),
                "a rejoin clears the issue: {ok:?}"
            );
        }
        assert_eq!(
            waits,
            vec![2, 4, 8, 16, 32],
            "a flapping session must keep growing the delay"
        );
    }

    #[test]
    fn a_stable_session_forgets_the_backoff() {
        let start = Instant::now();
        let mut session = scheduler(start);
        let live = target(1, 7);
        assert_eq!(
            session.event(credentials(live), start),
            vec![Action::Connect(live)]
        );
        // Three failed attempts grow the delay to eight seconds.
        let mut now = start;
        for _ in 0..3 {
            let _ = session.event(Input::ConnectFailed(MediaIssueKind::Timeout), now);
            now = session.reconnect_at().expect("a retry is scheduled");
            assert_eq!(
                session.handle(Input::Tick(now)),
                vec![Action::Connect(live)]
            );
        }
        assert_eq!(session.retry().attempts(), 3);
        // The session that finally comes up lives past the stable period.
        let ok = session.event(Input::ConnectOk, now);
        assert!(
            ok.iter().all(|action| *action == Action::ClearIssue),
            "a successful join only clears the issue: {ok:?}"
        );
        let stable = now + STABLE_AFTER + Duration::from_secs(1);
        let _ = session.handle(Input::Tick(stable));
        let actions = session.event(
            Input::RoomLost {
                reason: LostReason::Removed,
                issue: MediaIssueKind::Unknown,
            },
            stable,
        );
        let Action::SetIssue(issue) = &actions[0] else {
            panic!("expected an issue");
        };
        assert_eq!(issue.attempt, 1, "a stable session restarts the count");
        assert_eq!(
            session.reconnect_at(),
            Some(stable + Duration::from_secs(2)),
            "the policy is back at its first delay"
        );
    }

    #[test]
    fn an_unavailable_channel_cancels_the_attempt_and_the_wait() {
        let start = Instant::now();
        let mut session = scheduler(start);
        let ch2 = target(1, 2);
        assert_eq!(
            session.event(credentials(ch2), start),
            vec![Action::Connect(ch2)]
        );
        assert_eq!(
            session.event(Input::Unavailable { channel_id: 2 }, start),
            vec![Action::CancelConnect]
        );
        assert_eq!(session.target(), None);
        // Nothing retries once the user left.
        assert!(session
            .handle(Input::Tick(start + Duration::from_secs(60)))
            .is_empty());
        assert!(session.event(Input::ConnectOk, start).is_empty());
    }

    #[test]
    fn an_unavailable_of_another_channel_keeps_the_live_room() {
        let start = Instant::now();
        let mut session = scheduler(start);
        let live = target(1, 7);
        connect(&mut session, start, live);
        assert!(session
            .event(Input::Unavailable { channel_id: 3 }, start)
            .is_empty());
        assert!(session.room_present());
        assert_eq!(session.target(), Some(live));
    }

    #[test]
    fn leaving_cancels_a_scheduled_retry() {
        let start = Instant::now();
        let mut session = scheduler(start);
        let live = target(1, 7);
        connect(&mut session, start, live);
        let _ = session.event(
            Input::RoomLost {
                reason: LostReason::Removed,
                issue: MediaIssueKind::Unknown,
            },
            start,
        );
        assert!(session.reconnect_at().is_some());
        assert_eq!(
            session.event(Input::Unavailable { channel_id: 7 }, start),
            vec![Action::ClearIssue],
            "leaving cancels the retry and hides the issue"
        );
        assert_eq!(session.target(), None);
        assert_eq!(session.reconnect_at(), None);
    }

    #[test]
    fn a_stale_generation_is_ignored() {
        let start = Instant::now();
        let mut session = scheduler(start);
        let ch2 = target(2, 2);
        assert_eq!(
            session.event(credentials(ch2), start),
            vec![Action::Connect(ch2)]
        );
        // An overtaken reply for the channel the user already left.
        assert!(session
            .event(credentials(target(1, 1)), start + Duration::from_millis(10))
            .is_empty());
        assert_eq!(session.target(), Some(ch2));
        assert!(!session.is_live(target(1, 1)));
    }

    #[test]
    fn a_token_renewal_does_not_transition() {
        let start = Instant::now();
        let mut session = scheduler(start);
        let live = target(1, 7);
        connect(&mut session, start, live);
        assert_eq!(
            session.event(credentials(live), start + Duration::from_secs(30)),
            Vec::new(),
            "the same generation and channel keep the room"
        );
        assert!(session.is_live(live));
        assert!(session.room_present());
        assert_eq!(session.reconnect_at(), None);
    }

    #[test]
    fn a_close_that_overruns_is_abandoned_and_the_target_connected() {
        let start = Instant::now();
        let mut session = scheduler(start);
        let live = target(1, 7);
        let next = target(2, 8);
        connect(&mut session, start, live);
        assert_eq!(
            session.event(credentials(next), start),
            vec![Action::CloseCurrent]
        );
        let timeout = ROOM_CLOSE_TIMEOUT;
        assert!(session
            .handle(Input::Tick(start + timeout - Duration::from_millis(1)))
            .is_empty());
        assert_eq!(
            session.handle(Input::Tick(start + timeout)),
            vec![Action::AbandonCurrent, Action::Connect(next)]
        );
        // The late CloseDone of the abandoned close changes nothing.
        assert!(session
            .event(
                Input::CloseDone,
                start + timeout + Duration::from_millis(10)
            )
            .is_empty());
    }

    #[test]
    fn a_failed_connect_reports_the_policy_delay_and_retries() {
        let start = Instant::now();
        let mut session = scheduler(start);
        let live = target(1, 7);
        assert_eq!(
            session.event(credentials(live), start),
            vec![Action::Connect(live)]
        );
        let actions = session.event(
            Input::ConnectFailed(MediaIssueKind::Unreachable),
            start + Duration::from_millis(5),
        );
        let Action::SetIssue(issue) = &actions[0] else {
            panic!("expected an issue: {actions:?}");
        };
        assert_eq!(issue.attempt, 1);
        assert_eq!(issue.retry_in_ms, Some(2_000));
        assert_eq!(
            session.reconnect_at(),
            Some(start + Duration::from_millis(5) + Duration::from_secs(2))
        );
        let at = session.reconnect_at().expect("deadline");
        assert_eq!(session.handle(Input::Tick(at)), vec![Action::Connect(live)]);
    }

    #[test]
    fn a_changed_certificate_gives_up_but_fresh_credentials_arm_again() {
        let start = Instant::now();
        let mut session = scheduler(start);
        let live = target(1, 7);
        assert_eq!(
            session.event(credentials(live), start),
            vec![Action::Connect(live)]
        );
        let actions = session.event(
            Input::ConnectFailed(MediaIssueKind::CertificateChanged),
            start,
        );
        let Action::SetIssue(issue) = &actions[0] else {
            panic!("expected an issue");
        };
        assert!(issue.gave_up());
        assert_eq!(session.reconnect_at(), None);
        assert!(session
            .handle(Input::Tick(start + Duration::from_secs(120)))
            .is_empty());
        assert_eq!(
            session.event(credentials(target(2, 7)), start + Duration::from_secs(121)),
            vec![Action::ClearIssue, Action::Connect(target(2, 7))]
        );
    }

    #[test]
    fn the_policy_gives_up_after_the_attempt_limit_and_a_clear_resets_the_issue() {
        let start = Instant::now();
        let mut session = scheduler(start);
        let live = target(1, 7);
        assert_eq!(
            session.event(credentials(live), start),
            vec![Action::Connect(live)]
        );
        let mut now = start;
        let mut attempts = Vec::new();
        for _ in 0..MAX_ATTEMPTS {
            let actions = session.event(Input::ConnectFailed(MediaIssueKind::Timeout), now);
            let Action::SetIssue(issue) = &actions[0] else {
                panic!("expected an issue: {actions:?}");
            };
            attempts.push(issue.attempt);
            match session.reconnect_at() {
                Some(at) => {
                    now = at;
                    let actions = session.handle(Input::Tick(now));
                    assert_eq!(actions, vec![Action::Connect(live)]);
                }
                None => break,
            }
        }
        assert_eq!(attempts, (1..=MAX_ATTEMPTS).collect::<Vec<u32>>());
        assert_eq!(session.reconnect_at(), None);
        assert!(session
            .handle(Input::Tick(now + Duration::from_secs(200)))
            .is_empty());
        // Fresh credentials clear the issue the UI still shows.
        assert_eq!(
            session.event(credentials(target(2, 7)), now),
            vec![Action::ClearIssue, Action::Connect(target(2, 7))]
        );
    }

    #[test]
    fn closing_the_last_room_leaves_nothing_to_connect() {
        let start = Instant::now();
        let mut session = scheduler(start);
        let live = target(1, 7);
        connect(&mut session, start, live);
        assert_eq!(
            session.event(Input::Unavailable { channel_id: 7 }, start),
            vec![Action::CloseCurrent]
        );
        assert!(session
            .event(Input::CloseDone, start + Duration::from_millis(50))
            .is_empty());
        assert!(!session.room_present());
        assert_eq!(session.target(), None);
    }

    #[test]
    fn fresh_credentials_replace_a_due_retry_instead_of_connecting_the_old_target() {
        let start = Instant::now();
        let mut session = scheduler(start);
        let live = target(1, 7);
        assert_eq!(
            session.event(credentials(live), start),
            vec![Action::Connect(live)]
        );
        let _ = session.event(Input::ConnectFailed(MediaIssueKind::Timeout), start);
        let at = session.reconnect_at().expect("a retry is scheduled");
        // The retry is due at the same moment the core sends new credentials.
        let fresh = target(2, 9);
        assert_eq!(
            session.event(credentials(fresh), at),
            vec![Action::ClearIssue, Action::Connect(fresh)],
            "the due retry must not connect the old target first"
        );
    }

    #[test]
    fn a_rejoin_opens_the_same_target_without_a_new_decision() {
        let start = Instant::now();
        let mut session = scheduler(start);
        let live = target(1, 7);
        connect(&mut session, start, live);
        assert_eq!(
            session.event(Input::Rejoin, start + Duration::from_secs(5)),
            vec![Action::Connect(live)],
            "an audio rebuild needs the same room back"
        );
        assert_eq!(session.target(), Some(live));
        // A stop is not undone by a rejoin: only fresh credentials re-arm.
        assert!(session.event(Input::ConnectOk, start).is_empty());
        assert!(
            session
                .event(
                    Input::RoomLost {
                        reason: LostReason::DuplicateIdentity,
                        issue: MediaIssueKind::SessionElsewhere,
                    },
                    start,
                )
                .len()
                == 1
        );
        assert!(session.event(Input::Rejoin, start).is_empty());
    }

    #[test]
    fn an_audio_rebuild_suspends_the_room_and_never_connects_it_by_itself() {
        let start = Instant::now();
        let mut session = scheduler(start);
        let live = target(1, 7);
        connect(&mut session, start, live);

        // The engine takes the tract down and tells the scheduler (P40 M1).
        assert!(session
            .event(Input::RoomClosed, start + Duration::from_secs(1))
            .is_empty());
        assert!(!session.room_present(), "the engine holds no room");
        assert!(!session.is_live(live), "the live room is gone");
        assert!(session.holds(live), "the target is still the session's");
        assert_eq!(session.reconnect_at(), None, "nothing retries by itself");
        assert!(session
            .handle(Input::Tick(start + Duration::from_secs(600)))
            .is_empty());

        // A token renewal while the tract is down must not open a room
        // without audio: it stays a renewal.
        assert!(session
            .event(credentials(live), start + Duration::from_secs(2))
            .is_empty());
        assert!(!session.room_present());
        assert!(session.holds(live));

        // The engine is ready and asks for the same target back.
        assert_eq!(
            session.event(Input::Rejoin, start + Duration::from_secs(3)),
            vec![Action::Connect(live)]
        );
        assert!(session
            .event(Input::ConnectOk, start + Duration::from_secs(3))
            .iter()
            .all(|action| *action == Action::ClearIssue));
        assert!(session.is_live(live));
    }

    #[test]
    fn leaving_during_an_audio_rebuild_forgets_the_suspended_room() {
        let start = Instant::now();
        let mut session = scheduler(start);
        let live = target(1, 7);
        connect(&mut session, start, live);
        assert!(session
            .event(Input::RoomClosed, start + Duration::from_secs(1))
            .is_empty());

        assert!(session
            .event(
                Input::Unavailable { channel_id: 7 },
                start + Duration::from_secs(2)
            )
            .is_empty());
        assert_eq!(session.target(), None);
        assert!(!session.room_present(), "the suspension is dropped");
        assert!(!session.holds(live));
        // A late rejoin of the rebuild cannot resurrect the room.
        assert!(session
            .event(Input::Rejoin, start + Duration::from_secs(3))
            .is_empty());
    }

    #[test]
    fn an_audio_rebuild_keeps_the_room_it_does_not_own() {
        let start = Instant::now();
        let mut session = scheduler(start);
        let live = target(1, 7);
        connect(&mut session, start, live);
        // No room is live: a rebuild event changes nothing and, above all,
        // must not cancel a scheduled retry.
        let _ = session.event(
            Input::RoomLost {
                reason: LostReason::Removed,
                issue: MediaIssueKind::Removed,
            },
            start,
        );
        let due = session.reconnect_at().expect("a retry is scheduled");
        assert!(session
            .event(Input::RoomClosed, start + Duration::from_millis(200))
            .is_empty());
        assert_eq!(session.reconnect_at(), Some(due));
        assert_eq!(
            session.handle(Input::Tick(due)),
            vec![Action::Connect(live)]
        );
    }

    #[test]
    fn a_leave_of_another_channel_keeps_a_stopped_session_stopped() {
        let start = Instant::now();
        let mut session = scheduler(start);
        let live = target(1, 7);
        assert_eq!(
            session.event(credentials(live), start),
            vec![Action::Connect(live)]
        );
        // A cause that must not retry stops the engine but keeps the target.
        let _ = session.event(
            Input::ConnectFailed(MediaIssueKind::CertificateChanged),
            start,
        );
        assert!(session.stopped());
        assert_eq!(session.target(), Some(live));

        // A leave of a different channel is not about this session.
        assert!(session
            .event(
                Input::Unavailable { channel_id: 8 },
                start + Duration::from_millis(10)
            )
            .is_empty());
        assert!(session.stopped(), "another channel must not restart it");
        assert_eq!(session.target(), Some(live));

        // Fresh credentials still restart the engine and connect.
        let next = target(2, 9);
        assert_eq!(
            session.event(credentials(next), start + Duration::from_millis(20)),
            vec![Action::ClearIssue, Action::Connect(next)]
        );
        assert!(!session.stopped());
        assert_eq!(session.target(), Some(next));
    }

    #[test]
    fn a_matching_leave_ends_a_stopped_session() {
        let start = Instant::now();
        let mut session = scheduler(start);
        let live = target(1, 7);
        assert_eq!(
            session.event(credentials(live), start),
            vec![Action::Connect(live)]
        );
        let _ = session.event(
            Input::ConnectFailed(MediaIssueKind::CertificateChanged),
            start,
        );
        assert!(session.stopped());

        // The user leaves the channel the stopped session belongs to.
        assert_eq!(
            session.event(Input::Unavailable { channel_id: 7 }, start),
            vec![Action::ClearIssue],
            "there is no room to close, only the issue to clear"
        );
        assert!(!session.stopped(), "the stop is over with the leave");
        assert_eq!(session.target(), None);
        assert_eq!(session.reconnect_at(), None);
    }

    #[test]
    fn a_stale_generation_after_leaving_is_ignored() {
        let start = Instant::now();
        let mut session = scheduler(start);
        let live = target(2, 7);
        connect(&mut session, start, live);
        assert_eq!(
            session.event(Input::Unavailable { channel_id: 7 }, start),
            vec![Action::CloseCurrent]
        );
        assert!(session
            .event(Input::CloseDone, start + Duration::from_millis(50))
            .is_empty());
        // A reply for the session the user just left must not reopen it.
        assert!(session
            .event(credentials(target(1, 7)), start + Duration::from_millis(60))
            .is_empty());
        assert_eq!(session.target(), None);
        assert!(!session.room_present());
    }

    #[test]
    fn the_close_deadline_is_three_seconds_and_the_grace_is_one_and_a_half() {
        assert_eq!(SessionTiming::default().close_timeout, ROOM_CLOSE_TIMEOUT);
        assert_eq!(SessionTiming::default().removed_grace, REMOVED_GRACE);
        assert_eq!(ROOM_CLOSE_TIMEOUT, Duration::from_secs(3));
        assert_eq!(REMOVED_GRACE, Duration::from_millis(1_500));
    }
}
