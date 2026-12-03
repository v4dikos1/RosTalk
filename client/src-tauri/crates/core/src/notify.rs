//! Chat toast notifications (stage P39, ADR 0052).
//!
//! The core decides which messages deserve a Windows toast; the shell only
//! wraps the platform notification API. Keeping the decision here, with the
//! clock injected, makes the rate limits and the focus rules testable without
//! a window, a server or a real clock.
//!
//! The caller feeds every `MessageCreated` into [`NotificationBatcher::push`]
//! and calls [`NotificationBatcher::poll`] from a timer. `poll` returns the
//! toasts that are due; an empty result does not mean the queue is empty, only
//! that nothing may be shown yet.

use std::time::{Duration, Instant};

use crate::model::{ChatTarget, MessageView};
use crate::settings::{LocalePreference, NotificationScope, NotificationSettings};

/// Waiting time before the first message of a conversation becomes a toast.
///
/// A burst within this window is summarised as one toast instead of one toast
/// per message.
pub const TOAST_BATCH_DELAY: Duration = Duration::from_millis(1_500);
/// Minimum distance between two toasts of the same conversation.
pub const CONVERSATION_TOAST_INTERVAL: Duration = Duration::from_secs(8);
/// Minimum distance between any two toasts.
pub const GLOBAL_TOAST_INTERVAL: Duration = Duration::from_secs(4);
/// Hard limit of a toast body, in characters.
pub const MAX_TOAST_BODY_CHARS: usize = 140;

/// One notification ready to be handed to the platform.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Toast {
    pub title: String,
    pub body: String,
}

/// What one poll found: one conversation or a summary of several.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ToastSummary {
    /// Number of conversations included, 1 for a single conversation.
    pub conversations: usize,
    /// Total number of messages included.
    pub messages: u32,
    /// Conversation name for a single conversation; empty for a summary.
    pub conversation: String,
    /// Latest message text when `show_text` is on and the batch has one
    /// message; `None` otherwise.
    pub preview: Option<String>,
}

/// Per-message context the batcher cannot read from the message alone.
#[derive(Debug, Clone, Copy)]
pub struct NotificationContext<'a> {
    /// Id of the caller; own messages never notify and mentions match on it.
    pub self_user_id: u64,
    /// Channel name, or the peer nickname of a direct conversation.
    pub conversation_name: &'a str,
}

/// Russian plural form: `one` for 1/21/31…, `few` for 2–4/22–24…, `many` for
/// the rest, including 11–14.
#[must_use]
pub fn ru_plural(n: u64, one: &'static str, few: &'static str, many: &'static str) -> &'static str {
    let last = n % 10;
    let last_two = n % 100;
    if last == 1 && last_two != 11 {
        one
    } else if (2..=4).contains(&last) && !(12..=14).contains(&last_two) {
        few
    } else {
        many
    }
}

/// Formats one summary as a toast in the requested language.
#[must_use]
pub fn toast_text(locale: LocalePreference, summary: &ToastSummary) -> Toast {
    let title = if summary.conversations > 1 || summary.conversation.is_empty() {
        "RosTalk".to_owned()
    } else {
        summary.conversation.clone()
    };
    let body = if summary.conversations > 1 {
        multiple_text(locale, summary.messages, summary.conversations)
    } else if summary.messages > 1 {
        count_text(locale, summary.messages)
    } else {
        summary.preview.clone().unwrap_or_else(|| match locale {
            LocalePreference::Ru => "Новое сообщение".to_owned(),
            LocalePreference::En => "New message".to_owned(),
        })
    };
    Toast {
        title,
        body: truncated(body),
    }
}

fn count_text(locale: LocalePreference, messages: u32) -> String {
    match locale {
        LocalePreference::Ru => format!(
            "{messages} {}",
            ru_plural(
                u64::from(messages),
                "новое сообщение",
                "новых сообщения",
                "новых сообщений"
            )
        ),
        LocalePreference::En => format!("{messages} new messages"),
    }
}

fn multiple_text(locale: LocalePreference, messages: u32, conversations: usize) -> String {
    match locale {
        LocalePreference::Ru => format!(
            "{messages} {} в {conversations} {}",
            ru_plural(u64::from(messages), "сообщение", "сообщения", "сообщений"),
            // Prepositional case: "в одной беседе", "в двух беседах".
            ru_plural(conversations as u64, "беседе", "беседах", "беседах")
        ),
        LocalePreference::En => {
            format!("{messages} messages in {conversations} conversations")
        }
    }
}

fn truncated(body: String) -> String {
    if body.chars().count() <= MAX_TOAST_BODY_CHARS {
        return body;
    }
    let mut out: String = body.chars().take(MAX_TOAST_BODY_CHARS - 1).collect();
    out.push('…');
    out
}

#[derive(Debug, Clone)]
struct PendingConversation {
    target: ChatTarget,
    title: String,
    messages: u32,
    first_at: Instant,
    preview: Option<String>,
    /// Every channel message in this entry mentioned the caller. A direct
    /// conversation needs no flag; a channel entry kept by a wider scope loses
    /// the flag as soon as one ordinary message joins it.
    mention_only: bool,
}

/// Collects incoming messages and decides when a Windows toast is due.
///
/// The window focus and the conversation the UI shows are pushed in; the
/// batcher never reads the UI itself. Time is a parameter of every method, so
/// tests drive it with fixed instants.
#[derive(Debug)]
pub struct NotificationBatcher {
    settings: NotificationSettings,
    locale: LocalePreference,
    focused: bool,
    active: Option<ChatTarget>,
    pending: Vec<PendingConversation>,
    last_toast_at: Vec<(ChatTarget, Instant)>,
    last_global_toast: Option<Instant>,
}

impl Default for NotificationBatcher {
    fn default() -> Self {
        Self::new()
    }
}

impl NotificationBatcher {
    #[must_use]
    pub fn new() -> Self {
        Self {
            settings: NotificationSettings::default(),
            locale: LocalePreference::Ru,
            focused: false,
            active: None,
            pending: Vec::new(),
            last_toast_at: Vec::new(),
            last_global_toast: None,
        }
    }

    /// Replaces the notification settings and the toast language.
    ///
    /// Every queued entry is re-evaluated with the new values: turning
    /// notifications off drops the queue, narrowing the scope drops entries
    /// that no longer match, and turning the text off blanks the previews that
    /// were captured when the messages arrived. The delay between enqueue and
    /// delivery must not show what the user has already refused.
    pub fn set_settings(&mut self, settings: NotificationSettings, locale: LocalePreference) {
        self.settings = settings;
        self.locale = locale;
        self.reevaluate();
    }

    fn reevaluate(&mut self) {
        if !self.settings.enabled {
            self.pending.clear();
            return;
        }
        let scope = self.settings.scope;
        self.pending.retain(|entry| entry_in_scope(scope, entry));
        if !self.settings.show_text {
            for entry in &mut self.pending {
                entry.preview = None;
            }
        }
    }

    /// Records whether the main window has input focus.
    ///
    pub fn set_focused(&mut self, focused: bool) {
        self.focused = focused;
        self.clear_visible_conversation();
    }

    /// Records the conversation the UI currently shows.
    pub fn set_active(&mut self, active: Option<ChatTarget>) {
        self.active = active;
        self.clear_visible_conversation();
    }

    /// Drops every queue and rate limit; used when the server changes.
    pub fn reset(&mut self) {
        self.pending.clear();
        self.last_toast_at.clear();
        self.last_global_toast = None;
    }

    /// True while a message waits for its batch window or its rate limit.
    #[must_use]
    pub fn has_pending(&self) -> bool {
        !self.pending.is_empty()
    }

    /// Offers one incoming message.
    ///
    /// Own messages, a disabled setting, a scope the message does not match
    /// and a visible conversation are ignored without recording anything.
    pub fn push(&mut self, now: Instant, message: &MessageView, ctx: &NotificationContext<'_>) {
        if !self.settings.enabled {
            self.pending.clear();
            return;
        }
        let target = conversation_of(message);
        if self.visible_conversation() == Some(target) {
            return;
        }
        if message.sender_id == 0
            || message.sender_id == ctx.self_user_id
            || !self.matches_scope(message, ctx.self_user_id)
        {
            return;
        }

        let preview = self.preview(message);
        let mentioned = message.mention_user_ids.contains(&ctx.self_user_id);
        if let Some(entry) = self.pending.iter_mut().find(|entry| entry.target == target) {
            entry.messages = entry.messages.saturating_add(1);
            // A count replaces the text; keeping the body would only retain
            // content the user is not going to read in the toast.
            entry.preview = None;
            // One ordinary message makes the channel entry ineligible for the
            // narrower scope, even though the wider scope accepted it now.
            entry.mention_only = entry.mention_only && mentioned;
            return;
        }
        self.pending.push(PendingConversation {
            target,
            title: ctx.conversation_name.to_owned(),
            messages: 1,
            first_at: now,
            preview,
            mention_only: message.channel_id != 0 && mentioned,
        });
    }

    /// Returns the toasts that are due at `now`.
    ///
    /// A message waits for [`TOAST_BATCH_DELAY`] from the first message of its
    /// conversation; a further toast of the same conversation waits for
    /// [`CONVERSATION_TOAST_INTERVAL`] after the previous one; every toast waits
    /// for [`GLOBAL_TOAST_INTERVAL`] after the previous toast of any
    /// conversation.
    pub fn poll(&mut self, now: Instant) -> Vec<Toast> {
        // The batch is committed here, possibly long after the messages were
        // queued, so this is the final word on whether and how it may be
        // shown: a settings change after the enqueue must not leak a preview
        // that the user has since refused.
        if !self.settings.enabled {
            self.pending.clear();
            return Vec::new();
        }
        self.clear_visible_conversation();
        // Drop entries the current scope no longer covers. `set_settings`
        // already does this on every change; repeating it here keeps the
        // decision at delivery even if a future caller edits settings directly.
        let scope = self.settings.scope;
        self.pending.retain(|entry| entry_in_scope(scope, entry));
        if let Some(last) = self.last_global_toast {
            if now.saturating_duration_since(last) < GLOBAL_TOAST_INTERVAL {
                return Vec::new();
            }
        }
        self.last_toast_at
            .retain(|(_, at)| now.saturating_duration_since(*at) < CONVERSATION_TOAST_INTERVAL);

        let ready: Vec<usize> = self
            .pending
            .iter()
            .enumerate()
            .filter(|(_, entry)| self.ready_at(entry) <= now)
            .map(|(index, _)| index)
            .collect();
        if ready.is_empty() {
            return Vec::new();
        }

        let summary = if ready.len() == 1 {
            let entry = &self.pending[ready[0]];
            ToastSummary {
                conversations: 1,
                messages: entry.messages,
                conversation: entry.title.clone(),
                // Rebuilt from the stored line with the setting as it is now,
                // not as it was when the message arrived.
                preview: if self.settings.show_text {
                    entry.preview.clone()
                } else {
                    None
                },
            }
        } else {
            ToastSummary {
                conversations: ready.len(),
                messages: ready
                    .iter()
                    .map(|&index| self.pending[index].messages)
                    .sum(),
                conversation: String::new(),
                preview: None,
            }
        };
        let targets: Vec<ChatTarget> = ready
            .iter()
            .map(|&index| self.pending[index].target)
            .collect();
        for &index in ready.iter().rev() {
            self.pending.remove(index);
        }
        for target in targets {
            self.last_toast_at.push((target, now));
        }
        self.last_global_toast = Some(now);
        vec![toast_text(self.locale, &summary)]
    }

    fn matches_scope(&self, message: &MessageView, self_user_id: u64) -> bool {
        match self.settings.scope {
            NotificationScope::All => true,
            NotificationScope::DirectAndMentions => {
                message.channel_id == 0 || message.mention_user_ids.contains(&self_user_id)
            }
        }
    }

    /// The line this message would contribute to a toast.
    ///
    /// It ignores `show_text`: that switch is read when the batch is committed,
    /// so turning the text off after the enqueue cannot leave a stale preview
    /// in the queue. A batched entry (more than one message) drops the line
    /// because the count replaces it.
    fn preview(&self, message: &MessageView) -> Option<String> {
        if message.body.trim().is_empty() {
            return None;
        }
        if message.channel_id == 0 {
            Some(message.body.clone())
        } else {
            // A channel toast names the channel in the title, so the body has
            // to say who wrote it.
            Some(format!("{}: {}", message.sender_nickname, message.body))
        }
    }

    fn visible_conversation(&self) -> Option<ChatTarget> {
        self.active.filter(|_| self.focused)
    }

    fn clear_visible_conversation(&mut self) {
        if let Some(active) = self.visible_conversation() {
            self.pending.retain(|entry| entry.target != active);
        }
    }

    fn ready_at(&self, entry: &PendingConversation) -> Instant {
        let batch_ready = entry.first_at + TOAST_BATCH_DELAY;
        self.last_toast_at
            .iter()
            .find(|(target, _)| *target == entry.target)
            .map_or(batch_ready, |(_, at)| {
                (*at + CONVERSATION_TOAST_INTERVAL).max(batch_ready)
            })
    }
}

/// Whether the scope still covers one queued conversation. A channel entry
/// kept by the wider scope must have been built from mentions only to survive
/// a switch to direct messages and mentions.
fn entry_in_scope(scope: NotificationScope, entry: &PendingConversation) -> bool {
    scope == NotificationScope::All
        || matches!(entry.target, ChatTarget::Dm { .. })
        || entry.mention_only
}

fn conversation_of(message: &MessageView) -> ChatTarget {
    if message.channel_id == 0 {
        ChatTarget::Dm {
            peer_id: message.sender_id,
        }
    } else {
        ChatTarget::Channel {
            channel_id: message.channel_id,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::MessageView;

    /// Settings with toasts switched on; the product default is off.
    fn settings(scope: NotificationScope) -> NotificationSettings {
        NotificationSettings {
            enabled: true,
            scope,
            ..NotificationSettings::default()
        }
    }

    fn context<'a>(name: &'a str) -> NotificationContext<'a> {
        NotificationContext {
            self_user_id: 1,
            conversation_name: name,
        }
    }

    fn message(id: u64, channel_id: u64, sender_id: u64, body: &str) -> MessageView {
        MessageView {
            id,
            channel_id,
            sender_id,
            recipient_id: if channel_id == 0 { 1 } else { 0 },
            sender_nickname: "Anya".to_owned(),
            body: body.to_owned(),
            created_at_unix_ms: 1_700_000_000_000 + id as i64,
            edited_at_unix_ms: 0,
            attachments: Vec::new(),
            mention_user_ids: Vec::new(),
            reactions: Vec::new(),
            reply: None,
        }
    }

    fn direct(id: u64, peer_id: u64, body: &str) -> MessageView {
        message(id, 0, peer_id, body)
    }

    fn at(start: Instant, millis: u64) -> Instant {
        start + Duration::from_millis(millis)
    }

    #[test]
    fn skips_active_conversation_when_focused() {
        let start = Instant::now();
        let mut batcher = NotificationBatcher::new();
        batcher.set_settings(
            settings(NotificationScope::DirectAndMentions),
            LocalePreference::Ru,
        );
        batcher.set_active(Some(ChatTarget::Dm { peer_id: 2 }));
        batcher.set_focused(true);

        batcher.push(at(start, 0), &direct(1, 2, "hi"), &context("Anya"));

        assert!(batcher.poll(at(start, 2_000)).is_empty());
        assert!(!batcher.has_pending());
    }

    #[test]
    fn notifies_other_conversations_while_focused() {
        let start = Instant::now();
        let mut batcher = NotificationBatcher::new();
        batcher.set_settings(settings(NotificationScope::All), LocalePreference::Ru);
        batcher.set_active(Some(ChatTarget::Dm { peer_id: 2 }));
        batcher.push(start, &direct(1, 2, "visible"), &context("Anya"));
        batcher.push(start, &direct(2, 3, "queued"), &context("Maxim"));
        batcher.set_focused(true);
        batcher.push(start, &message(3, 4, 3, "new"), &context("general"));
        batcher.set_active(Some(ChatTarget::Channel { channel_id: 4 }));
        batcher.push(start, &direct(4, 6, "another"), &context("Oleg"));

        let toasts = batcher.poll(at(start, 2_000));
        assert_eq!(toasts.len(), 1);
        assert_eq!(toasts[0].body, "2 сообщения в 2 беседах");
        assert!(!batcher.has_pending());
    }

    #[test]
    fn notifies_active_conversation_when_minimized() {
        let start = Instant::now();
        let mut batcher = NotificationBatcher::new();
        batcher.set_settings(
            settings(NotificationScope::DirectAndMentions),
            LocalePreference::Ru,
        );
        batcher.set_active(Some(ChatTarget::Dm { peer_id: 2 }));
        batcher.set_focused(false);

        batcher.push(at(start, 0), &direct(1, 2, "hi"), &context("Anya"));

        let toasts = batcher.poll(at(start, 1_500));
        assert_eq!(toasts.len(), 1);
        assert_eq!(toasts[0].title, "Anya");
        assert_eq!(toasts[0].body, "hi");
    }

    #[test]
    fn skips_own_messages() {
        let start = Instant::now();
        let mut batcher = NotificationBatcher::new();
        batcher.set_settings(settings(NotificationScope::All), LocalePreference::Ru);

        // Sender 1 is the caller.
        batcher.push(at(start, 0), &message(1, 3, 1, "mine"), &context("general"));

        assert!(batcher.poll(at(start, 2_000)).is_empty());
    }

    #[test]
    fn scope_direct_and_mentions_skips_plain_channel_message() {
        let start = Instant::now();
        let mut batcher = NotificationBatcher::new();
        batcher.set_settings(
            settings(NotificationScope::DirectAndMentions),
            LocalePreference::Ru,
        );

        batcher.push(
            at(start, 0),
            &message(1, 3, 2, "noise"),
            &context("general"),
        );
        assert!(batcher.poll(at(start, 2_000)).is_empty());

        let mut mentioned = message(2, 3, 2, "for you");
        mentioned.mention_user_ids = vec![1];
        batcher.push(at(start, 2_100), &mentioned, &context("general"));

        let toasts = batcher.poll(at(start, 4_000));
        assert_eq!(toasts.len(), 1);
        assert_eq!(toasts[0].body, "Anya: for you");
    }

    #[test]
    fn all_scope_includes_channel_messages() {
        let start = Instant::now();
        let mut batcher = NotificationBatcher::new();
        batcher.set_settings(settings(NotificationScope::All), LocalePreference::Ru);

        batcher.push(
            at(start, 0),
            &message(1, 3, 2, "hello"),
            &context("general"),
        );

        let toasts = batcher.poll(at(start, 2_000));
        assert_eq!(toasts.len(), 1);
        assert_eq!(toasts[0].title, "general");
        assert_eq!(toasts[0].body, "Anya: hello");
    }

    #[test]
    fn batches_burst_into_one_toast() {
        let start = Instant::now();
        let mut batcher = NotificationBatcher::new();
        batcher.set_settings(
            settings(NotificationScope::DirectAndMentions),
            LocalePreference::Ru,
        );

        for (index, millis) in [0, 100, 200].into_iter().enumerate() {
            batcher.push(
                at(start, millis),
                &direct(index as u64 + 1, 2, "hi"),
                &context("Anya"),
            );
        }

        assert!(batcher.poll(at(start, 1_400)).is_empty());
        let toasts = batcher.poll(at(start, 1_500));
        assert_eq!(toasts.len(), 1);
        assert_eq!(toasts[0].title, "Anya");
        assert_eq!(toasts[0].body, "3 новых сообщения");
        assert!(!batcher.has_pending());
    }

    #[test]
    fn summarizes_several_conversations() {
        let start = Instant::now();
        let mut batcher = NotificationBatcher::new();
        batcher.set_settings(
            settings(NotificationScope::DirectAndMentions),
            LocalePreference::Ru,
        );

        batcher.push(at(start, 0), &direct(1, 2, "one"), &context("Anya"));
        batcher.push(at(start, 0), &direct(2, 3, "two"), &context("Maxim"));

        let toasts = batcher.poll(at(start, 1_500));
        assert_eq!(toasts.len(), 1);
        assert_eq!(toasts[0].title, "RosTalk");
        assert_eq!(toasts[0].body, "2 сообщения в 2 беседах");
    }

    #[test]
    fn respects_global_interval() {
        let start = Instant::now();
        let mut batcher = NotificationBatcher::new();
        batcher.set_settings(
            settings(NotificationScope::DirectAndMentions),
            LocalePreference::Ru,
        );

        batcher.push(at(start, 0), &direct(1, 2, "one"), &context("Anya"));
        assert!(batcher.poll(at(start, 1_400)).is_empty());
        assert_eq!(batcher.poll(at(start, 1_500)).len(), 1);

        batcher.push(at(start, 1_600), &direct(2, 3, "two"), &context("Maxim"));
        // Its own batch window is over, but the previous toast was less than
        // four seconds ago.
        assert!(batcher.poll(at(start, 3_500)).is_empty());
        assert_eq!(batcher.poll(at(start, 5_500)).len(), 1);
    }

    #[test]
    fn disabled_setting_never_notifies() {
        let start = Instant::now();
        let mut batcher = NotificationBatcher::new();
        batcher.set_settings(
            NotificationSettings {
                enabled: false,
                ..NotificationSettings::default()
            },
            LocalePreference::Ru,
        );

        batcher.push(at(start, 0), &direct(1, 2, "hi"), &context("Anya"));

        assert!(batcher.poll(at(start, 10_000)).is_empty());
    }

    #[test]
    fn hides_text_when_show_text_is_off() {
        let start = Instant::now();
        let mut batcher = NotificationBatcher::new();
        batcher.set_settings(
            NotificationSettings {
                enabled: true,
                show_text: false,
                ..NotificationSettings::default()
            },
            LocalePreference::Ru,
        );

        batcher.push(
            at(start, 0),
            &direct(1, 2, "secret plans"),
            &context("Anya"),
        );

        let toasts = batcher.poll(at(start, 1_500));
        assert_eq!(toasts.len(), 1);
        assert_eq!(toasts[0].body, "Новое сообщение");
        assert!(!toasts[0].body.contains("secret"));
    }

    #[test]
    fn turning_text_off_before_delivery_hides_the_queued_preview() {
        let start = Instant::now();
        let mut batcher = NotificationBatcher::new();
        batcher.set_settings(
            settings(NotificationScope::DirectAndMentions),
            LocalePreference::Ru,
        );
        batcher.push(
            at(start, 0),
            &direct(1, 2, "secret plans"),
            &context("Anya"),
        );
        assert!(batcher.has_pending());

        // The user turns the text off after the message was queued but before
        // the batch delay expired: the stored body must not reach Windows.
        batcher.set_settings(
            NotificationSettings {
                enabled: true,
                show_text: false,
                ..NotificationSettings::default()
            },
            LocalePreference::Ru,
        );

        let toasts = batcher.poll(at(start, 1_500));
        assert_eq!(toasts.len(), 1);
        assert_eq!(toasts[0].body, "Новое сообщение");
        assert!(!toasts[0].body.contains("secret"));
    }

    #[test]
    fn disabling_drops_a_queued_toast() {
        let start = Instant::now();
        let mut batcher = NotificationBatcher::new();
        batcher.set_settings(
            settings(NotificationScope::DirectAndMentions),
            LocalePreference::Ru,
        );
        batcher.push(at(start, 0), &direct(1, 2, "hi"), &context("Anya"));

        batcher.set_settings(
            NotificationSettings {
                enabled: false,
                ..NotificationSettings::default()
            },
            LocalePreference::Ru,
        );

        assert!(!batcher.has_pending());
        assert!(batcher.poll(at(start, 10_000)).is_empty());
    }

    #[test]
    fn delivery_time_check_hides_a_preview_the_queue_still_holds() {
        let start = Instant::now();
        let mut batcher = NotificationBatcher::new();
        batcher.set_settings(
            settings(NotificationScope::DirectAndMentions),
            LocalePreference::Ru,
        );
        batcher.push(
            at(start, 0),
            &direct(1, 2, "secret plans"),
            &context("Anya"),
        );

        // The queue is normally re-evaluated on save; this flips the switch
        // behind its back to prove the commit checks `show_text` itself. A
        // toast must not disclose text that is off at delivery time.
        batcher.settings.show_text = false;

        let toasts = batcher.poll(at(start, 1_500));
        assert_eq!(toasts.len(), 1);
        assert_eq!(toasts[0].body, "Новое сообщение");
        assert!(!toasts[0].body.contains("secret"));
    }

    #[test]
    fn delivery_time_check_cancels_a_batch_disabled_after_enqueue() {
        let start = Instant::now();
        let mut batcher = NotificationBatcher::new();
        batcher.set_settings(
            settings(NotificationScope::DirectAndMentions),
            LocalePreference::Ru,
        );
        batcher.push(at(start, 0), &direct(1, 2, "hi"), &context("Anya"));

        // Same idea for the master switch: the commit drops the batch even if
        // the queue was not re-evaluated.
        batcher.settings.enabled = false;

        assert!(batcher.poll(at(start, 10_000)).is_empty());
        assert!(!batcher.has_pending());
    }

    #[test]
    fn delivery_time_check_drops_a_batch_outside_the_scope() {
        let start = Instant::now();
        let mut batcher = NotificationBatcher::new();
        batcher.set_settings(settings(NotificationScope::All), LocalePreference::Ru);
        batcher.push(
            at(start, 0),
            &message(1, 3, 2, "noise"),
            &context("general"),
        );

        // A channel message without a mention is outside the narrower scope at
        // the moment the batch would be shown.
        batcher.settings.scope = NotificationScope::DirectAndMentions;

        assert!(batcher.poll(at(start, 2_000)).is_empty());
        assert!(!batcher.has_pending());
    }

    #[test]
    fn narrowing_scope_drops_a_queued_channel_message() {
        let start = Instant::now();
        let mut batcher = NotificationBatcher::new();
        batcher.set_settings(settings(NotificationScope::All), LocalePreference::Ru);
        batcher.push(
            at(start, 0),
            &message(1, 3, 2, "noise"),
            &context("general"),
        );
        assert!(batcher.has_pending());

        batcher.set_settings(
            settings(NotificationScope::DirectAndMentions),
            LocalePreference::Ru,
        );

        assert!(!batcher.has_pending());
        assert!(batcher.poll(at(start, 2_000)).is_empty());
    }

    #[test]
    fn narrowing_scope_keeps_a_queued_mention_and_direct_message() {
        let start = Instant::now();
        let mut batcher = NotificationBatcher::new();
        batcher.set_settings(settings(NotificationScope::All), LocalePreference::Ru);
        let mut mentioned = message(1, 3, 2, "for you");
        mentioned.mention_user_ids = vec![1];
        batcher.push(at(start, 0), &mentioned, &context("general"));
        batcher.push(at(start, 0), &direct(2, 2, "hi"), &context("Anya"));

        batcher.set_settings(
            settings(NotificationScope::DirectAndMentions),
            LocalePreference::Ru,
        );

        // Two conversations: the mention and the direct message survive.
        let toasts = batcher.poll(at(start, 1_500));
        assert_eq!(toasts.len(), 1);
        assert_eq!(toasts[0].title, "RosTalk");
        assert_eq!(toasts[0].body, "2 сообщения в 2 беседах");
    }

    #[test]
    fn narrowing_scope_drops_a_mention_entry_that_gained_an_ordinary_message() {
        let start = Instant::now();
        let mut batcher = NotificationBatcher::new();
        batcher.set_settings(settings(NotificationScope::All), LocalePreference::Ru);
        let mut mentioned = message(1, 3, 2, "for you");
        mentioned.mention_user_ids = vec![1];
        batcher.push(at(start, 0), &mentioned, &context("general"));
        batcher.push(
            at(start, 100),
            &message(2, 3, 2, "everyone"),
            &context("general"),
        );

        batcher.set_settings(
            settings(NotificationScope::DirectAndMentions),
            LocalePreference::Ru,
        );

        assert!(!batcher.has_pending());
        assert!(batcher.poll(at(start, 2_000)).is_empty());
    }

    #[test]
    fn truncates_body_to_140_chars() {
        let start = Instant::now();
        let mut batcher = NotificationBatcher::new();
        batcher.set_settings(
            settings(NotificationScope::DirectAndMentions),
            LocalePreference::Ru,
        );
        let long = "я".repeat(200);

        batcher.push(at(start, 0), &direct(1, 2, &long), &context("Anya"));

        let toasts = batcher.poll(at(start, 1_500));
        assert_eq!(toasts.len(), 1);
        assert_eq!(toasts[0].body.chars().count(), MAX_TOAST_BODY_CHARS);
        assert!(toasts[0].body.ends_with('…'));
    }

    #[test]
    fn ru_plural_forms() {
        let forms = |n: u64| ru_plural(n, "сообщение", "сообщения", "сообщений");
        assert_eq!(forms(1), "сообщение");
        assert_eq!(forms(2), "сообщения");
        assert_eq!(forms(5), "сообщений");
        assert_eq!(forms(11), "сообщений");
        assert_eq!(forms(21), "сообщение");
        assert_eq!(forms(22), "сообщения");
        assert_eq!(forms(25), "сообщений");
    }
}
