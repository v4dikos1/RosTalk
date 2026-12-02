//! Insurance for remote microphone subscriptions.
//!
//! A lost `TrackPublished`/`TrackSubscribed` event, or a full SDK restart that
//! drops every remote participant, used to leave a microphone silent until the
//! next join: the engine only subscribed on the event and had no second look
//! (P40, item 7). This module owns the pure part of the fix (P40 A4): given the
//! remote microphone publications, the number of live receive tasks, the clock
//! and the per-sid [`Backoff`], it returns the repairs to run:
//!
//! - [`SweepAction::Subscribe`] when the publication is not subscribed and the
//!   SFU allows it;
//! - [`SweepAction::Resubscribe`] when it stays `Desired` for longer than
//!   [`RESUBSCRIBE_AFTER`]: the SFU accepted the request but no track arrived;
//! - [`SweepAction::Attach`] when the SDK already holds the track but the
//!   engine has no live receive task: the `TrackSubscribed` event was lost.
//!
//! Attempts for one sid are spaced by [`BACKOFF_DELAYS`] (5, 10, 20, 60 s and
//! then the ceiling), so a sweep every few seconds neither spams
//! `set_subscribed` nor gives up on a gateway that is still reconnecting. A
//! publication that is not allowed is left alone: the server said no.
//!
//! Only microphone sources are considered here; screen-share audio and any
//! foreign source belong to the stream-audio path and are never touched.
//!
//! Nothing here awaits, logs or touches the SDK: the engine owns the room, the
//! clock and every side effect.

use std::collections::{HashMap, HashSet};
use std::time::{Duration, Instant};

/// How long a publication may stay `Desired` (requested, but no track) before
/// the sweep drops the subscription and asks again.
pub const RESUBSCRIBE_AFTER: Duration = Duration::from_secs(10);

/// Delays between two attempts for the same sid. The last value is the ceiling.
pub const BACKOFF_DELAYS: [Duration; 4] = [
    Duration::from_secs(5),
    Duration::from_secs(10),
    Duration::from_secs(20),
    Duration::from_secs(60),
];

/// Where a publication came from, as far as the sweep cares.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Source {
    /// A voice microphone; the only source this module repairs.
    Microphone,
    /// The computer-audio stream; owned by `sync_stream_subscriptions`.
    ScreenshareAudio,
    /// Anything else the server may publish.
    Other,
}

/// Subscription state of one publication.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Status {
    /// Neither requested nor subscribed.
    Unsubscribed,
    /// Requested from the SFU, but no track has arrived yet.
    Desired,
    /// The SDK holds the track.
    Subscribed,
}

/// One remote microphone publication as the sweep sees it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MicPub {
    /// Participant identity (user id plus a per-connection suffix).
    pub identity: String,
    /// Track sid of the publication.
    pub sid: String,
    /// Track source; only [`Source::Microphone`] is repaired.
    pub source: Source,
    /// Whether the subscription is requested or already fulfilled.
    pub status: Status,
    /// The server allows this subscription.
    pub allowed: bool,
    /// The SDK already holds the track (`RemoteTrackPublication::track`).
    pub has_track: bool,
    /// The engine's receive task for this identity existed and has ended.
    pub task_finished: bool,
}

/// One repair the engine must run, in order.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum SweepAction {
    /// Ask the SFU for the track of an unsubscribed publication.
    Subscribe {
        /// Participant identity, for the log line.
        identity: String,
        /// Track sid, for the log line.
        sid: String,
    },
    /// Drop and re-request a subscription that stayed desired too long.
    Resubscribe {
        /// Participant identity, for the log line.
        identity: String,
        /// Track sid, for the log line.
        sid: String,
    },
    /// Consume a track the SDK already holds; the `TrackSubscribed` event was
    /// lost, so the engine has no receive task for it.
    Attach {
        /// Participant identity, the key of the engine's receive task.
        identity: String,
        /// Track sid, for the log line.
        sid: String,
    },
}

/// Per-sid attempt spacing and the `Desired` timer.
///
/// The engine keeps one instance for the live room and drops it with the room;
/// a new room starts with fresh attempts.
#[derive(Debug, Default)]
pub struct Backoff {
    /// Earliest time of the next attempt for a sid.
    next: HashMap<String, Instant>,
    /// Consecutive attempts for a sid; indexes [`BACKOFF_DELAYS`].
    attempts: HashMap<String, u32>,
    /// When a publication first reported `Desired`.
    desired_since: HashMap<String, Instant>,
}

impl Backoff {
    /// Empty state: the first repair of every sid runs immediately.
    #[must_use]
    pub fn new() -> Self {
        Self::default()
    }

    /// Whether an attempt for `sid` may run now.
    fn ready(&self, sid: &str, now: Instant) -> bool {
        self.next.get(sid).is_none_or(|at| now >= *at)
    }

    /// Records an attempt for `sid` and schedules the next one by the sequence.
    fn record(&mut self, sid: &str, now: Instant) {
        let attempt = self.attempts.entry(sid.to_owned()).or_insert(0);
        let index = (*attempt as usize).min(BACKOFF_DELAYS.len() - 1);
        let delay = BACKOFF_DELAYS[index];
        self.next.insert(sid.to_owned(), now + delay);
        *attempt = attempt.saturating_add(1);
    }

    /// Forgets the failures of a sid: the next problem starts at the first
    /// delay again. The engine calls it when a subscription actually arrives.
    pub(crate) fn reset(&mut self, sid: &str) {
        self.next.remove(sid);
        self.attempts.remove(sid);
        self.desired_since.remove(sid);
    }

    /// Tracks how long a publication has been `Desired`.
    fn note_status(&mut self, sid: &str, status: Status, now: Instant) {
        match status {
            Status::Desired => {
                self.desired_since.entry(sid.to_owned()).or_insert(now);
            }
            Status::Unsubscribed | Status::Subscribed => {
                self.desired_since.remove(sid);
            }
        }
    }

    /// Restarts the `Desired` timer after a re-request.
    fn restart_desired(&mut self, sid: &str, now: Instant) {
        self.desired_since.insert(sid.to_owned(), now);
    }

    /// How long the publication has been `Desired`.
    fn desired_for(&self, sid: &str, now: Instant) -> Duration {
        self.desired_since.get(sid).map_or(Duration::ZERO, |since| {
            now.saturating_duration_since(*since)
        })
    }

    /// Drops the state of publications that are gone (unpublished, or the room
    /// changed), so a returning sid is not delayed by an old attempt.
    fn retain(&mut self, present: &HashSet<&str>) {
        self.next.retain(|sid, _| present.contains(sid.as_str()));
        self.attempts
            .retain(|sid, _| present.contains(sid.as_str()));
        self.desired_since
            .retain(|sid, _| present.contains(sid.as_str()));
    }
}

/// Plans the subscription repairs of one sweep.
///
/// `attached` holds the identities with a live receive task. Actions come in
/// input order; a publication produces at most one action.
#[must_use]
pub fn plan_sweep(
    pubs: &[MicPub],
    attached: &HashSet<String>,
    now: Instant,
    backoff: &mut Backoff,
) -> Vec<SweepAction> {
    let mut actions = Vec::new();
    let mut seen: HashSet<&str> = HashSet::new();
    for publication in pubs {
        // Screen-share audio and foreign sources are not ours; a publication
        // we do not look at must not keep an entry in the backoff either.
        if publication.source != Source::Microphone {
            continue;
        }
        seen.insert(publication.sid.as_str());
        backoff.note_status(&publication.sid, publication.status, now);

        // The server said no: no request, no re-request, no attach.
        if !publication.allowed {
            continue;
        }

        // The SDK has the track but the engine does not consume it: the
        // `TrackSubscribed` event was lost, or the receive task died. Attach
        // is local, but it is still an attempt and is spaced like the rest so
        // a track that ends immediately cannot spin the sweep.
        if publication.has_track
            && (publication.task_finished || !attached.contains(&publication.identity))
        {
            if backoff.ready(&publication.sid, now) {
                backoff.record(&publication.sid, now);
                actions.push(SweepAction::Attach {
                    identity: publication.identity.clone(),
                    sid: publication.sid.clone(),
                });
            }
            continue;
        }

        match publication.status {
            Status::Unsubscribed => {
                if backoff.ready(&publication.sid, now) {
                    backoff.record(&publication.sid, now);
                    actions.push(SweepAction::Subscribe {
                        identity: publication.identity.clone(),
                        sid: publication.sid.clone(),
                    });
                }
            }
            Status::Desired => {
                if backoff.desired_for(&publication.sid, now) >= RESUBSCRIBE_AFTER
                    && backoff.ready(&publication.sid, now)
                {
                    backoff.record(&publication.sid, now);
                    backoff.restart_desired(&publication.sid, now);
                    actions.push(SweepAction::Resubscribe {
                        identity: publication.identity.clone(),
                        sid: publication.sid.clone(),
                    });
                }
            }
            Status::Subscribed => backoff.reset(&publication.sid),
        }
    }
    backoff.retain(&seen);
    actions
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A microphone publication with the fields a test does not set defaulted
    /// to a healthy, allowed, not-yet-subscribed state.
    fn mic(sid: &str) -> MicPub {
        MicPub {
            identity: "7:voice".to_owned(),
            sid: sid.to_owned(),
            source: Source::Microphone,
            status: Status::Unsubscribed,
            allowed: true,
            has_track: false,
            task_finished: false,
        }
    }

    fn subscribed(sid: &str) -> MicPub {
        MicPub {
            status: Status::Subscribed,
            has_track: true,
            ..mic(sid)
        }
    }

    fn desired(sid: &str) -> MicPub {
        MicPub {
            status: Status::Desired,
            ..mic(sid)
        }
    }

    fn attached(identity: &str) -> HashSet<String> {
        HashSet::from([identity.to_owned()])
    }

    #[test]
    fn a_lost_subscription_event_is_repaired_by_attaching_the_track_the_sdk_has() {
        let now = Instant::now();
        let mut backoff = Backoff::new();
        let actions = plan_sweep(&[subscribed("TR_a")], &HashSet::new(), now, &mut backoff);
        assert_eq!(
            actions,
            vec![SweepAction::Attach {
                identity: "7:voice".to_owned(),
                sid: "TR_a".to_owned(),
            }],
            "the SDK holds the track, the engine has no receive task"
        );
    }

    #[test]
    fn a_receive_task_that_ended_is_attached_again() {
        let now = Instant::now();
        let mut backoff = Backoff::new();
        let mut publication = subscribed("TR_a");
        publication.task_finished = true;
        // The identity is in `attached` because the engine still keeps the
        // finished entry until the sweep replaces it.
        let actions = plan_sweep(&[publication], &attached("7:voice"), now, &mut backoff);
        assert!(matches!(actions.as_slice(), [SweepAction::Attach { .. }]));
    }

    #[test]
    fn an_unsubscribed_publication_is_asked_once_per_backoff_window() {
        let start = Instant::now();
        let mut backoff = Backoff::new();
        let publications = [mic("TR_a")];

        let first = plan_sweep(&publications, &HashSet::new(), start, &mut backoff);
        assert!(matches!(first.as_slice(), [SweepAction::Subscribe { .. }]));

        // The heartbeat sweeps again before the window closes: no spam.
        assert!(plan_sweep(
            &publications,
            &HashSet::new(),
            start + Duration::from_secs(1),
            &mut backoff
        )
        .is_empty());
        assert!(plan_sweep(
            &publications,
            &HashSet::new(),
            start + Duration::from_secs(4),
            &mut backoff
        )
        .is_empty());

        // 5 s after the first attempt the next one is due, then 10, 20, 60.
        let mut at = start;
        for delay in BACKOFF_DELAYS {
            at += delay;
            assert!(
                matches!(
                    plan_sweep(&publications, &HashSet::new(), at, &mut backoff).as_slice(),
                    [SweepAction::Subscribe { .. }]
                ),
                "an attempt must be due after {delay:?}"
            );
            assert!(
                plan_sweep(
                    &publications,
                    &HashSet::new(),
                    at + Duration::from_secs(1),
                    &mut backoff
                )
                .is_empty(),
                "the window after the attempt must stay quiet"
            );
        }
    }

    #[test]
    fn a_publication_the_server_does_not_allow_is_left_alone() {
        let start = Instant::now();
        let mut backoff = Backoff::new();
        let mut publication = mic("TR_a");
        publication.allowed = false;
        for step in [0, 5, 60, 600] {
            assert!(plan_sweep(
                &[publication.clone()],
                &HashSet::new(),
                start + Duration::from_secs(step),
                &mut backoff
            )
            .is_empty());
        }
    }

    #[test]
    fn screen_share_audio_and_foreign_sources_are_not_touched() {
        let now = Instant::now();
        let mut backoff = Backoff::new();
        let mut screen = mic("TR_screen");
        screen.source = Source::ScreenshareAudio;
        let mut other = subscribed("TR_other");
        other.source = Source::Other;
        assert!(plan_sweep(&[screen, other], &HashSet::new(), now, &mut backoff).is_empty());
    }

    #[test]
    fn a_healthy_subscription_plans_nothing() {
        let now = Instant::now();
        let mut backoff = Backoff::new();
        assert!(
            plan_sweep(
                &[subscribed("TR_a"), subscribed("TR_b")],
                &attached("7:voice"),
                now,
                &mut backoff,
            )
            .is_empty(),
            "status, track and receive task are all in place"
        );
    }

    #[test]
    fn a_publication_that_stays_desired_is_resubscribed_after_ten_seconds() {
        let start = Instant::now();
        let mut backoff = Backoff::new();
        let publications = [desired("TR_a")];
        assert!(
            plan_sweep(&publications, &HashSet::new(), start, &mut backoff).is_empty(),
            "a fresh request is given time to arrive"
        );
        assert!(plan_sweep(
            &publications,
            &HashSet::new(),
            start + RESUBSCRIBE_AFTER - Duration::from_secs(1),
            &mut backoff
        )
        .is_empty());
        assert!(matches!(
            plan_sweep(
                &publications,
                &HashSet::new(),
                start + RESUBSCRIBE_AFTER,
                &mut backoff
            )
            .as_slice(),
            [SweepAction::Resubscribe { .. }]
        ));
        // The timer restarts: no new re-request within the next 10 s.
        assert!(plan_sweep(
            &publications,
            &HashSet::new(),
            start + RESUBSCRIBE_AFTER + Duration::from_secs(9),
            &mut backoff
        )
        .is_empty());
        assert!(matches!(
            plan_sweep(
                &publications,
                &HashSet::new(),
                start + RESUBSCRIBE_AFTER * 2,
                &mut backoff
            )
            .as_slice(),
            [SweepAction::Resubscribe { .. }]
        ));
    }

    #[test]
    fn a_publication_that_recovered_starts_its_backoff_over() {
        let start = Instant::now();
        let mut backoff = Backoff::new();
        let broken = [mic("TR_a")];
        assert!(matches!(
            plan_sweep(&broken, &HashSet::new(), start, &mut backoff).as_slice(),
            [SweepAction::Subscribe { .. }]
        ));
        // The subscription arrived: the attempt counter is forgotten, so a
        // later loss may be repaired at once.
        assert!(plan_sweep(
            &[subscribed("TR_a")],
            &attached("7:voice"),
            start + Duration::from_secs(1),
            &mut backoff
        )
        .is_empty());
        assert!(matches!(
            plan_sweep(
                &broken,
                &HashSet::new(),
                start + Duration::from_secs(2),
                &mut backoff
            )
            .as_slice(),
            [SweepAction::Subscribe { .. }]
        ));
    }

    #[test]
    fn a_vanished_publication_forgets_its_backoff() {
        let start = Instant::now();
        let mut backoff = Backoff::new();
        assert!(matches!(
            plan_sweep(&[mic("TR_a")], &HashSet::new(), start, &mut backoff).as_slice(),
            [SweepAction::Subscribe { .. }]
        ));
        // The track was unpublished; the sweep sees no publications.
        assert!(plan_sweep(&[], &HashSet::new(), start, &mut backoff).is_empty());
        // A publication with the same sid comes back: no leftover delay.
        assert!(matches!(
            plan_sweep(
                &[mic("TR_a")],
                &HashSet::new(),
                start + Duration::from_millis(1),
                &mut backoff
            )
            .as_slice(),
            [SweepAction::Subscribe { .. }]
        ));
    }
}
