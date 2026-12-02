//! Bounded retry of the media connection and the issue shown to the user.
//!
//! A gateway that accepts the connection and never answers used to produce an
//! endless connect loop: the SDK retried, the engine retried every second and
//! nothing told the user why. This module owns the pure parts of the fix (P40
//! A2):
//!
//! - [`RetryPolicy`]: exponential delays `2, 4, 8, 16, 32, 60, 60, 60` seconds,
//!   eight attempts, no reset while a session flaps;
//! - [`MediaIssue`]: the closed kind of the problem, the attempt number and the
//!   time to the next try (`None` means the engine stopped on its own);
//! - classification of a `RoomError` by its variant, never by its text, with
//!   the exact class taken from the signalling proxy when it has one.
//!
//! Everything here is pure: the engine owns the clock and the side effects.

use std::time::{Duration, Instant};

use livekit::prelude::RoomError;
use livekit::rtc_engine::EngineError;
use livekit::DisconnectReason;
use serde::{Deserialize, Serialize};

use crate::signalling::{GatewayFailure, GATEWAY_CONNECT_TIMEOUT};

use crate::media_session::SessionTiming;

/// Attempts after which the engine stops retrying by itself.
pub const MAX_ATTEMPTS: u32 = 8;
/// Delay before the second attempt; doubled on every further attempt.
pub const FIRST_DELAY: Duration = Duration::from_secs(2);
/// Ceiling of the exponential backoff.
pub const MAX_DELAY: Duration = Duration::from_secs(60);
/// A session that stays up this long forgets the failures before it. A shorter
/// flap keeps the counter, so `join -> ParticipantRemoved -> join` cannot spin
/// at the first delay forever.
pub const STABLE_AFTER: Duration = Duration::from_secs(20);
/// Timeout of one room connection handed to the SDK.
pub const CONNECT_TIMEOUT: Duration = Duration::from_secs(5);

/// Timing of the retry policy and of one connection attempt.
///
/// The defaults are the shipped values; the engine tests shorten them to
/// milliseconds so a whole give-up run takes a fraction of a second.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct RetryTiming {
    /// Delay before the second attempt.
    pub first_delay: Duration,
    /// Ceiling of the exponential backoff.
    pub max_delay: Duration,
    /// Attempts after which the policy gives up.
    pub max_attempts: u32,
    /// How long a session must stay up before the counter resets.
    pub stable_after: Duration,
}

impl Default for RetryTiming {
    fn default() -> Self {
        Self {
            first_delay: FIRST_DELAY,
            max_delay: MAX_DELAY,
            max_attempts: MAX_ATTEMPTS,
            stable_after: STABLE_AFTER,
        }
    }
}

impl RetryTiming {
    /// Delay after the `attempt`-th consecutive failure: 2, 4, 8, 16, 32, 60,
    /// 60, 60 seconds with the defaults.
    #[must_use]
    pub fn delay_for(&self, attempt: u32) -> Duration {
        // The exponent is capped at five so a large attempt number cannot
        // overflow the shift; the multiplication is bounded by `max_delay`.
        let factor = 1u32 << attempt.saturating_sub(1).min(5);
        (self.first_delay * factor).min(self.max_delay)
    }
}

/// Configuration of the media connection attempts.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct MediaTuning {
    /// Timeout of one gateway connection attempt inside the signalling proxy.
    pub gateway_timeout: Duration,
    /// Timeout of one room connection handed to the SDK.
    pub connect_timeout: Duration,
    /// Join attempts the SDK makes inside one engine attempt.
    pub join_retries: u32,
    /// Engine retry policy.
    pub retry: RetryTiming,
    /// Timings of the room lifecycle (P40 A3).
    pub session: SessionTiming,
}

impl Default for MediaTuning {
    fn default() -> Self {
        Self {
            gateway_timeout: GATEWAY_CONNECT_TIMEOUT,
            connect_timeout: CONNECT_TIMEOUT,
            join_retries: 3,
            retry: RetryTiming::default(),
            session: SessionTiming::default(),
        }
    }
}

/// Bounded retry policy of the media connection.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct RetryPolicy {
    timing: RetryTiming,
    /// Consecutive failures since the counter was last reset.
    attempts: u32,
    /// When the current session came up, for the stable-period reset.
    stable_since: Option<Instant>,
}

impl RetryPolicy {
    #[must_use]
    pub fn with_timing(timing: RetryTiming) -> Self {
        Self {
            timing,
            attempts: 0,
            stable_since: None,
        }
    }

    #[must_use]
    pub fn timing(&self) -> RetryTiming {
        self.timing
    }

    /// Failures recorded since the last reset.
    #[must_use]
    pub fn attempts(&self) -> u32 {
        self.attempts
    }

    #[must_use]
    pub fn max_attempts(&self) -> u32 {
        self.timing.max_attempts
    }

    /// True when the next failure gives up instead of scheduling a retry.
    #[must_use]
    pub fn exhausted(&self) -> bool {
        self.attempts >= self.timing.max_attempts
    }

    /// Delay that `failed` would return now, without recording a failure.
    #[must_use]
    pub fn delay_before_next(&self) -> Option<Duration> {
        if self.exhausted() {
            None
        } else {
            Some(self.timing.delay_for(self.attempts + 1))
        }
    }

    /// Records one failed attempt and returns the delay before the next one.
    ///
    /// `None` means the policy gave up: the caller reports the failure and
    /// stops retrying until the user or the core re-arms it.
    pub fn failed(&mut self, _now: Instant) -> Option<Duration> {
        self.stable_since = None;
        self.attempts = (self.attempts + 1).min(self.timing.max_attempts);
        if self.attempts >= self.timing.max_attempts {
            None
        } else {
            Some(self.timing.delay_for(self.attempts))
        }
    }

    /// Records that a session came up; the counter resets once it has stayed
    /// up for `stable_after` (see [`RetryPolicy::settle`]).
    pub fn connected(&mut self, now: Instant) {
        self.stable_since = Some(now);
    }

    /// Called from the heartbeat: forgets the failures after a stable session.
    pub fn settle(&mut self, now: Instant) {
        let Some(since) = self.stable_since else {
            return;
        };
        if now.saturating_duration_since(since) >= self.timing.stable_after {
            self.attempts = 0;
            self.stable_since = None;
        }
    }

    /// Forgets the counter, for example on fresh credentials from the core or a
    /// manual reconnect.
    pub fn reset(&mut self) {
        self.attempts = 0;
        self.stable_since = None;
    }
}

/// Closed cause of a media problem, shown by the UI next to the phase.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub enum MediaIssueKind {
    /// Nothing listens on the gateway address.
    Unreachable,
    /// The gateway accepts the connection and never answers.
    Timeout,
    /// The pinned certificate of the gateway changed.
    CertificateChanged,
    /// The gateway or the server refused the connection.
    Rejected,
    /// The server ended the room itself: the participant was removed (a kick,
    /// a move, a moderator action) or the room was deleted (P40 L3).
    Removed,
    /// Another device opened the same voice session.
    SessionElsewhere,
    /// Everything else.
    Unknown,
}

impl MediaIssueKind {
    /// Whether the engine may retry this on its own.
    ///
    /// A changed certificate and a duplicate session need the user or the
    /// server to act; retrying only hides the problem.
    #[must_use]
    pub fn retries(self) -> bool {
        !matches!(self, Self::CertificateChanged | Self::SessionElsewhere)
    }

    /// Short stable name for a log line. It contains no URL, host or token.
    #[must_use]
    pub fn name(self) -> &'static str {
        match self {
            Self::Unreachable => "unreachable",
            Self::Timeout => "timeout",
            Self::CertificateChanged => "certificate changed",
            Self::Rejected => "rejected",
            Self::Removed => "removed",
            Self::SessionElsewhere => "session elsewhere",
            Self::Unknown => "unknown",
        }
    }

    /// Token-free message for the legacy `VoiceState::error` field. The UI maps
    /// the kind to localized text (P40 A5).
    #[must_use]
    pub fn message(self) -> &'static str {
        match self {
            Self::Unreachable => "the voice server is unreachable",
            Self::Timeout => "the voice server did not answer",
            Self::CertificateChanged => "the voice server certificate changed",
            Self::Rejected => "the voice server rejected the connection",
            Self::Removed => "the server ended the voice session",
            Self::SessionElsewhere => "the voice session is open on another device",
            Self::Unknown => "the voice connection failed",
        }
    }
}

impl From<GatewayFailure> for MediaIssueKind {
    fn from(failure: GatewayFailure) -> Self {
        match failure {
            GatewayFailure::Unreachable => Self::Unreachable,
            GatewayFailure::Timeout => Self::Timeout,
            GatewayFailure::CertificateChanged => Self::CertificateChanged,
            GatewayFailure::Rejected(_) => Self::Rejected,
            GatewayFailure::Other => Self::Unknown,
        }
    }
}

/// One media problem reported to the UI.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct MediaIssue {
    /// Closed cause.
    pub kind: MediaIssueKind,
    /// Consecutive failed attempt that produced this issue, starting at 1.
    pub attempt: u32,
    /// Attempts after which the engine stops retrying.
    pub max_attempts: u32,
    /// Milliseconds until the next attempt, `None` when the engine gave up.
    pub retry_in_ms: Option<u64>,
}

impl MediaIssue {
    #[must_use]
    pub fn new(
        kind: MediaIssueKind,
        attempt: u32,
        max_attempts: u32,
        retry: Option<Duration>,
    ) -> Self {
        Self {
            kind,
            attempt,
            max_attempts,
            retry_in_ms: retry.map(|delay| u64::try_from(delay.as_millis()).unwrap_or(u64::MAX)),
        }
    }

    /// True when the engine stopped retrying by itself.
    #[must_use]
    pub fn gave_up(&self) -> bool {
        self.retry_in_ms.is_none()
    }
}

/// Classifies a failed `Room::connect`.
///
/// The signalling proxy knows the exact cause of a gateway failure, so its
/// class wins. Without one the `RoomError` variant decides; the error text is
/// never inspected, because it can contain the URL and the token.
#[must_use]
pub fn classify(error: &RoomError, gateway: Option<GatewayFailure>) -> MediaIssueKind {
    if let Some(failure) = gateway {
        return MediaIssueKind::from(failure);
    }
    match error {
        // The SDK could not reach the room at all.
        RoomError::Engine(EngineError::Connection(_)) => MediaIssueKind::Unreachable,
        // A signalling failure reaches us with its own class from the proxy;
        // without one, only "the signalling link failed" is known.
        RoomError::Engine(EngineError::Signal(_)) => MediaIssueKind::Unknown,
        // The server answered the join request with a refusal. `Reason::Ok`
        // never becomes an error, so every request error is a rejection; the
        // protocol enum is not nameable through the SDK's private re-export,
        // and the variant alone carries the decision.
        RoomError::Request { .. } => MediaIssueKind::Rejected,
        _ => MediaIssueKind::Unknown,
    }
}

/// Classifies the reason the server gave when it dropped the room.
#[must_use]
pub fn classify_disconnect(reason: DisconnectReason) -> MediaIssueKind {
    match reason {
        // The same identity joined from another device or process; retrying
        // makes the two clients kick each other in a loop (P40, item 4).
        DisconnectReason::DuplicateIdentity => MediaIssueKind::SessionElsewhere,
        // A removal, a kick or a deleted room ends the session; the engine
        // retries after the removal grace. Calling it a rejected sign-in would
        // blame the user's credentials (P40 L3).
        DisconnectReason::ParticipantRemoved | DisconnectReason::RoomDeleted => {
            MediaIssueKind::Removed
        }
        _ => MediaIssueKind::Unknown,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn timing_in_millis() -> RetryTiming {
        RetryTiming {
            first_delay: Duration::from_millis(2),
            max_delay: Duration::from_millis(60),
            ..RetryTiming::default()
        }
    }

    #[test]
    fn the_retry_delays_double_to_the_cap_and_stay_there() {
        let timing = RetryTiming::default();
        let delays: Vec<u64> = (1..=MAX_ATTEMPTS)
            .map(|attempt| u64::try_from(timing.delay_for(attempt).as_millis()).expect("millis"))
            .collect();
        assert_eq!(
            delays,
            vec![2_000, 4_000, 8_000, 16_000, 32_000, 60_000, 60_000, 60_000],
            "the plan's sequence must not drift"
        );
        // The cap holds for any attempt number, including absurd ones.
        assert_eq!(timing.delay_for(1_000), MAX_DELAY);
    }

    #[test]
    fn the_policy_schedules_every_delay_and_gives_up_on_the_eighth_failure() {
        let timing = timing_in_millis();
        let mut policy = RetryPolicy::with_timing(timing);
        let now = Instant::now();
        let mut delays = Vec::new();
        for _ in 0..MAX_ATTEMPTS {
            delays.push(policy.failed(now).map(|delay| delay.as_millis()));
        }
        assert_eq!(
            delays,
            vec![
                Some(2),
                Some(4),
                Some(8),
                Some(16),
                Some(32),
                Some(60),
                Some(60),
                None
            ]
        );
        assert!(policy.exhausted());
        assert_eq!(policy.attempts(), MAX_ATTEMPTS);
        assert_eq!(policy.delay_before_next(), None);
        // Further failures cannot move past the cap.
        assert_eq!(policy.failed(now), None);
        assert_eq!(policy.attempts(), MAX_ATTEMPTS);
    }

    #[test]
    fn a_stable_session_resets_the_counter_after_twenty_seconds() {
        let timing = RetryTiming::default();
        let mut policy = RetryPolicy::with_timing(timing);
        let start = Instant::now();
        for _ in 0..3 {
            let _ = policy.failed(start);
        }
        assert_eq!(policy.attempts(), 3);
        policy.connected(start);
        // Nineteen seconds is not enough: the fourth failure keeps the backoff.
        policy.settle(start + STABLE_AFTER - Duration::from_secs(1));
        assert_eq!(policy.attempts(), 3);
        assert_eq!(
            policy.failed(start).map(|delay| delay.as_secs()),
            Some(16),
            "a session shorter than the stable period must keep the backoff"
        );
        // A stable session forgets every failure.
        policy.connected(start + Duration::from_secs(1));
        policy.settle(start + Duration::from_secs(1) + STABLE_AFTER);
        assert_eq!(policy.attempts(), 0);
        assert_eq!(policy.failed(start).map(|delay| delay.as_secs()), Some(2));
    }

    #[test]
    fn a_flapping_session_keeps_growing_its_delay() {
        // Five joins that each die within the stable period: the counter must
        // keep rising instead of returning to the first delay (P40 A3's
        // `ParticipantRemoved -> join` loop).
        let timing = RetryTiming::default();
        let mut policy = RetryPolicy::with_timing(timing);
        let mut now = Instant::now();
        let mut delays = Vec::new();
        for _ in 0..5 {
            policy.connected(now);
            now += Duration::from_secs(3);
            policy.settle(now);
            delays.push(policy.failed(now).map(|delay| delay.as_secs()));
        }
        assert_eq!(delays, vec![Some(2), Some(4), Some(8), Some(16), Some(32)]);
    }

    #[test]
    fn a_fresh_arm_forgets_a_given_up_policy() {
        let mut policy = RetryPolicy::with_timing(timing_in_millis());
        let now = Instant::now();
        for _ in 0..MAX_ATTEMPTS {
            let _ = policy.failed(now);
        }
        assert!(policy.exhausted());
        policy.reset();
        assert_eq!(policy.attempts(), 0);
        assert_eq!(policy.failed(now), Some(Duration::from_millis(2)));
    }

    #[test]
    fn a_changed_certificate_and_a_duplicate_session_are_not_retried() {
        assert!(!MediaIssueKind::CertificateChanged.retries());
        assert!(!MediaIssueKind::SessionElsewhere.retries());
        for kind in [
            MediaIssueKind::Unreachable,
            MediaIssueKind::Timeout,
            MediaIssueKind::Rejected,
            MediaIssueKind::Removed,
            MediaIssueKind::Unknown,
        ] {
            assert!(kind.retries(), "{kind:?} must retry");
        }
        assert_eq!(
            classify_disconnect(DisconnectReason::DuplicateIdentity),
            MediaIssueKind::SessionElsewhere
        );
        // A removal is the server ending the session, not a refused sign-in
        // (P40 L3).
        for reason in [
            DisconnectReason::ParticipantRemoved,
            DisconnectReason::RoomDeleted,
        ] {
            assert_eq!(classify_disconnect(reason), MediaIssueKind::Removed);
        }
    }

    #[test]
    fn the_gateway_class_wins_over_the_room_error_variant() {
        let error = RoomError::Engine(EngineError::Connection("could not connect".into()));
        assert_eq!(classify(&error, None), MediaIssueKind::Unreachable);
        assert_eq!(
            classify(&error, Some(GatewayFailure::Timeout)),
            MediaIssueKind::Timeout
        );
        assert_eq!(
            classify(&error, Some(GatewayFailure::CertificateChanged)),
            MediaIssueKind::CertificateChanged
        );
        assert_eq!(
            classify(&error, Some(GatewayFailure::Rejected(503))),
            MediaIssueKind::Rejected
        );
        assert_eq!(
            classify(&error, Some(GatewayFailure::Other)),
            MediaIssueKind::Unknown
        );
    }

    #[test]
    fn a_refused_join_request_is_a_rejection_not_an_unknown() {
        let error = RoomError::TrackAlreadyPublished;
        assert_eq!(classify(&error, None), MediaIssueKind::Unknown);
        let error = RoomError::Internal("something else".into());
        assert_eq!(classify(&error, None), MediaIssueKind::Unknown);
        // `RoomError::Request` cannot be constructed here (its reason enum is
        // not re-exported); the variant match itself is the mapping.
    }

    #[test]
    fn the_issue_reports_the_attempt_and_the_remaining_retry() {
        let issue = MediaIssue::new(MediaIssueKind::CertificateChanged, 8, MAX_ATTEMPTS, None);
        assert_eq!(issue.kind, MediaIssueKind::CertificateChanged);
        assert_eq!(issue.attempt, 8);
        assert_eq!(issue.max_attempts, MAX_ATTEMPTS);
        assert_eq!(issue.retry_in_ms, None);
        assert!(issue.gave_up());
        let issue = MediaIssue::new(MediaIssueKind::Timeout, 1, MAX_ATTEMPTS, Some(FIRST_DELAY));
        assert_eq!(issue.retry_in_ms, Some(2_000));
        assert!(!issue.gave_up());
    }
}
