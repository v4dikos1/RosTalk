//! Local per-participant mutes and volumes (P36).
//!
//! The saved preferences are keyed by `server_id:user_id` because user ids are
//! only unique inside one server. The engine knows tracks by their media
//! identity (`<user id>:voice`), so this module is the one place that translates
//! one into the other and pushes the whole map with one atomic command. Before
//! P36 the map reached the engine only when the context menu opened, so a saved
//! mute was lost after a restart, a server switch or a reconnect.
//!
//! "Mute everyone in my channel" is a temporary overlay on top of the manual
//! mutes, not a saved preference: it is a snapshot of the channel at the moment
//! of the press, it never includes the user, it never touches the server state,
//! and it is cleared by a channel or server change, a disconnect and a restart.
//! Its identity lives in this module so the global hotkey keeps working while
//! the window is destroyed by economy mode (design 5.5).

use std::sync::{Arc, Mutex, OnceLock};

use rostalk_core::{ClientSettings, ConnectionPhase, CoreError, CoreHandle, CoreState};
use rostalk_voice::VoiceHandle;

use crate::SessionKey;

/// The mute-all overlay and the session it was taken in.
#[derive(Debug, Clone, PartialEq, Eq)]
struct StoredChannelMute {
    /// `None` when the client is not connected; the snapshot then cannot live.
    session: Option<SessionKey>,
    identities: Vec<String>,
}

fn channel_mute() -> &'static Mutex<Option<StoredChannelMute>> {
    static OVERLAY: OnceLock<Mutex<Option<StoredChannelMute>>> = OnceLock::new();
    OVERLAY.get_or_init(|| Mutex::new(None))
}

/// Media identity of one user's voice track.
///
/// The screen-share audio is `<id>:voice#screen_share_audio` and keeps its own
/// gain: the overlay and the manual mutes are for voice only (Q6).
fn voice_identity(user_id: u64) -> String {
    format!("{user_id}:voice")
}

/// User id of one preference key, for the same server.
///
/// `server_id` is the current server identity or `None`; the key is
/// `server_id:user_id` with `local` for no server (`participantKey` in the UI).
/// User id of a preference key that belongs to the current server.
pub(crate) fn current_server_user_id(key: &str, server_id: Option<&str>) -> Option<u64> {
    let prefix = format!("{}:", server_id.unwrap_or("local"));
    key.strip_prefix(&prefix)?.parse().ok()
}

/// User id a participant key may toggle right now, if any.
///
/// A key is a saved preference, so it must stay harmless while its owner is
/// away: the press does nothing when the client is not connected, when the key
/// belongs to another server, names the local user or a participant who is not
/// in the current `users` list (P36).
fn resolve_user_mute(state: &CoreState, key: &str) -> Option<u64> {
    if state.connection != ConnectionPhase::Connected {
        return None;
    }
    let server_id = state.server.as_ref().map(|server| server.id.as_str());
    let user_id = current_server_user_id(key, server_id)?;
    if user_id == state.self_user_id {
        return None;
    }
    state
        .users
        .iter()
        .any(|user| user.id == user_id)
        .then_some(user_id)
}

/// Saved volume and mute of one participant key.
///
/// The UI defaults an unknown participant to 100 % and unmuted
/// (`participantPreference`), so the key path must use the same base value or a
/// first press would also change the volume.
fn saved_mute(settings: &ClientSettings, key: &str) -> (u8, bool) {
    settings
        .participants
        .iter()
        .find(|entry| entry.key == key)
        .map_or((100, false), |entry| (entry.volume, entry.muted))
}

/// Toggles the manual local mute of one participant by its preference key.
///
/// The global participant key and the context menu must agree, so this is the
/// same path as `set_participant_preference`: save the preference, drop the
/// user from the mute-all overlay on an unmute and push the whole map to the
/// engine. `Ok(false)` means nobody was toggled: the person is offline, is the
/// local user, belongs to another server or the client is disconnected.
pub(crate) fn toggle_user_mute(
    core: &Arc<CoreHandle>,
    voice: &VoiceHandle,
    key: &str,
) -> Result<bool, CoreError> {
    let state = core.state();
    let Some(user_id) = resolve_user_mute(&state, key) else {
        return Ok(false);
    };
    let settings = core.settings();
    // The UI defaults an unknown participant to full volume and no mute
    // (`participantPreference`); both sides must pick the same base value or
    // the first key press would change the volume as a side effect.
    let (volume, muted) = saved_mute(&settings, key);
    let next = !muted;
    core.set_participant_preference(key, volume, next)?;
    if !next {
        forget_channel_member(voice, user_id);
    }
    sync_participants(core, voice, &core.settings());
    Ok(true)
}

/// The saved preferences of the current server, as engine identities.
///
/// Only entries of the current server are sent: the engine replaces both maps,
/// so a preference of another server cannot stay on a track with the same user
/// id.
fn saved_prefs(
    settings: &ClientSettings,
    server_id: Option<&str>,
) -> (Vec<(String, f32)>, Vec<String>) {
    let mut volumes = Vec::new();
    let mut muted = Vec::new();
    for entry in &settings.participants {
        let Some(user_id) = current_server_user_id(&entry.key, server_id) else {
            continue;
        };
        let identity = voice_identity(user_id);
        volumes.push((identity.clone(), f32::from(entry.volume) / 100.0));
        if entry.muted {
            muted.push(identity);
        }
    }
    (volumes, muted)
}

/// Pushes the saved preferences of the current server into the engine.
///
/// Called after every settings write, on every media update (channel join,
/// reconnect, unavailable) and after one preference is saved, so a stored mute
/// works without opening the context menu. The overlay is dropped first when
/// the session changed: a mute-all must not survive a channel or server move.
pub(crate) fn sync_participants(
    core: &Arc<CoreHandle>,
    voice: &VoiceHandle,
    settings: &ClientSettings,
) {
    let state = core.state();
    let server_id = state.server.as_ref().map(|server| server.id.as_str());
    let (volumes, muted) = saved_prefs(settings, server_id);
    if let Err(error) = voice.replace_participant_prefs(volumes, muted) {
        log::warn!(
            "could not apply the saved participant preferences: {}",
            error.user_message()
        );
    }
    reset_overlay_if_stale(&state, voice);
}

/// True when a stored overlay belongs to another session and must be dropped.
fn overlay_is_stale(stored: &StoredChannelMute, current: &Option<SessionKey>) -> bool {
    !stored.identities.is_empty() && stored.session.as_ref() != current.as_ref()
}

fn reset_overlay_if_stale(state: &CoreState, voice: &VoiceHandle) {
    let current = crate::session_key(state);
    let stale = channel_mute()
        .lock()
        .map(|stored| {
            stored
                .as_ref()
                .is_some_and(|stored| overlay_is_stale(stored, &current))
        })
        .unwrap_or(false);
    if stale {
        clear_overlay(voice);
    }
}

fn clear_overlay(voice: &VoiceHandle) {
    if let Ok(mut stored) = channel_mute().lock() {
        *stored = None;
    }
    if let Err(error) = voice.set_channel_mute(Vec::new()) {
        log::warn!(
            "could not clear the channel mute overlay: {}",
            error.user_message()
        );
    }
}

/// Identities of the other members of the own voice channel, for the snapshot.
///
/// `None` when the user is not in a voice channel: there is nobody to mute.
fn channel_snapshot(state: &CoreState) -> Option<Vec<String>> {
    let self_user = state
        .users
        .iter()
        .find(|user| user.id == state.self_user_id)?;
    if self_user.channel_id == 0 {
        return None;
    }
    Some(
        state
            .users
            .iter()
            .filter(|user| user.id != state.self_user_id && user.channel_id == self_user.channel_id)
            .map(|user| voice_identity(user.id))
            .collect(),
    )
}

/// Toggles "mute everyone in my channel".
///
/// The first press snapshots the channel without the user; the second clears the
/// overlay and every participant returns to their manual state. `Ok(false)`
/// means there was nobody to mute; the UI shows a short notice, not an error.
pub(crate) fn toggle_channel_mute(
    core: &Arc<CoreHandle>,
    voice: &VoiceHandle,
) -> Result<bool, CoreError> {
    let state = core.state();
    let current = crate::session_key(&state);
    let existing = channel_mute()
        .lock()
        .map(|stored| stored.clone())
        .unwrap_or(None);
    if let Some(stored) = existing {
        if stored.session == current && !stored.identities.is_empty() {
            clear_overlay(voice);
            return Ok(true);
        }
        // A snapshot of a previous session cannot be toggled off by this press:
        // drop it and take a new one below.
        clear_overlay(voice);
    }
    let Some(identities) = channel_snapshot(&state) else {
        return Ok(false);
    };
    if identities.is_empty() {
        return Ok(false);
    }
    voice
        .set_channel_mute(identities.clone())
        .map_err(|error| CoreError::internal(error.user_message()))?;
    if let Ok(mut stored) = channel_mute().lock() {
        *stored = Some(StoredChannelMute {
            session: current,
            identities,
        });
    }
    Ok(true)
}

/// Removes one user from the overlay after a manual unmute.
///
/// A manual action is stronger than the bulk one: the person stays audible for
/// the rest of the overlay (P36).
pub(crate) fn forget_channel_member(voice: &VoiceHandle, user_id: u64) {
    let mut next: Option<Vec<String>> = None;
    if let Ok(mut stored) = channel_mute().lock() {
        if let Some(overlay) = stored.as_mut() {
            let identity = voice_identity(user_id);
            let before = overlay.identities.len();
            overlay.identities.retain(|item| item != &identity);
            if overlay.identities.len() != before {
                next = Some(overlay.identities.clone());
            }
        }
    }
    if let Some(identities) = next {
        if let Err(error) = voice.set_channel_mute(identities) {
            log::warn!(
                "could not remove a participant from the channel mute overlay: {}",
                error.user_message()
            );
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use rostalk_core::settings::ParticipantSettings;
    use rostalk_core::{ConnectionPhase, ServerView, UserView, VoiceStateView};

    fn settings_with(entries: &[(&str, u8, bool)]) -> ClientSettings {
        let mut settings = ClientSettings::default();
        settings.participants = entries
            .iter()
            .map(|(key, volume, muted)| ParticipantSettings {
                key: (*key).to_owned(),
                volume: *volume,
                muted: *muted,
            })
            .collect();
        settings
    }

    fn server(id: &str) -> ServerView {
        ServerView {
            id: id.to_owned(),
            name: "Test".to_owned(),
            version: "0.1.0".to_owned(),
            protocol_version: 1,
            login_mode: rostalk_core::LoginModeView::Open,
            max_users: 32,
            online_users: 2,
            password_set: false,
            max_attachment_bytes: 1024,
            icon_hash: String::new(),
            gif_enabled: false,
            chat_typing: false,
            chat_reactions: false,
            chat_replies: false,
        }
    }

    fn user(id: u64, channel_id: u64, connected_at_unix_ms: i64) -> UserView {
        UserView {
            id,
            nickname: format!("user-{id}"),
            role_ids: Vec::new(),
            color: None,
            channel_id,
            voice: VoiceStateView::default(),
            streaming: false,
            stream_system_audio: false,
            watching_user_ids: Vec::new(),
            connected_at_unix_ms,
            avatar_hash: String::new(),
        }
    }

    fn connected_state(server_id: &str, users: Vec<UserView>, self_id: u64) -> CoreState {
        let mut state = CoreState::disconnected("test");
        state.connection = ConnectionPhase::Connected;
        state.server = Some(server(server_id));
        state.users = users;
        state.self_user_id = self_id;
        state
    }

    fn session(server: Option<&str>, channel: u64, connected_at: i64) -> SessionKey {
        SessionKey {
            server: server.map(str::to_owned),
            self_user_id: 1,
            channel_id: channel,
            connected_at_unix_ms: connected_at,
        }
    }

    #[test]
    fn the_preference_key_matches_the_shared_vectors() {
        // The same vectors as `participantKey` in `client/ui/src/lib/settings.ts`.
        assert_eq!(rostalk_core::participant_key(None, 5), "local:5");
        assert_eq!(rostalk_core::participant_key(Some("srv"), 7), "srv:7");
        assert_eq!(rostalk_core::participant_key(Some("a1b2"), 42), "a1b2:42");
    }

    #[test]
    fn a_preference_key_of_another_server_is_not_the_current_user() {
        assert_eq!(current_server_user_id("srv:7", Some("srv")), Some(7));
        assert_eq!(current_server_user_id("local:7", None), Some(7));
        assert_eq!(current_server_user_id("other:7", Some("srv")), None);
        assert_eq!(
            current_server_user_id("srv:not-a-number", Some("srv")),
            None
        );
        assert_eq!(current_server_user_id("srv:7", None), None);
    }

    #[test]
    fn only_the_current_server_and_the_local_fallback_are_sent() {
        let settings = settings_with(&[
            ("srv:7", 50, true),
            ("srv:9", 120, false),
            ("other:7", 25, true),
            ("local:3", 80, true),
        ]);
        let (volumes, muted) = saved_prefs(&settings, Some("srv"));
        assert_eq!(
            volumes,
            vec![("7:voice".to_owned(), 0.5), ("9:voice".to_owned(), 1.2)]
        );
        assert_eq!(muted, vec!["7:voice".to_owned()]);
        // Without a server the keys use the `local` fallback and a server
        // identity from a previous session is ignored.
        let (volumes, muted) = saved_prefs(&settings, None);
        assert_eq!(volumes, vec![("3:voice".to_owned(), 0.8)]);
        assert_eq!(muted, vec!["3:voice".to_owned()]);
    }

    #[test]
    fn a_snapshot_excludes_self_and_an_empty_channel_has_nobody() {
        let state = connected_state(
            "srv",
            vec![
                user(1, 4, 10),
                user(7, 4, 11),
                user(9, 4, 12),
                user(5, 3, 13),
            ],
            1,
        );
        assert_eq!(
            channel_snapshot(&state),
            Some(vec!["7:voice".to_owned(), "9:voice".to_owned()])
        );

        // Alone in the channel: nothing to mute.
        let alone = connected_state("srv", vec![user(1, 4, 10), user(5, 3, 13)], 1);
        assert_eq!(channel_snapshot(&alone), Some(Vec::new()));
        // Not in a voice channel at all.
        let idle = connected_state("srv", vec![user(1, 0, 10), user(7, 4, 11)], 1);
        assert_eq!(channel_snapshot(&idle), None);
        assert_eq!(channel_snapshot(&CoreState::disconnected("test")), None);
    }

    #[test]
    fn newcomers_are_not_muted_by_an_existing_snapshot() {
        let mut state = connected_state("srv", vec![user(1, 4, 10), user(7, 4, 11)], 1);
        let snapshot = channel_snapshot(&state).expect("snapshot");
        // Somebody joins after the press: the snapshot was taken at press time.
        state.users.push(user(11, 4, 20));
        assert_eq!(snapshot, vec!["7:voice".to_owned()]);
        assert!(!snapshot.contains(&"11:voice".to_owned()));
    }

    #[test]
    fn any_session_difference_makes_the_overlay_stale() {
        let stored = StoredChannelMute {
            session: Some(session(Some("srv"), 4, 10)),
            identities: vec!["7:voice".to_owned()],
        };
        let same = Some(session(Some("srv"), 4, 10));
        assert!(!overlay_is_stale(&stored, &same));
        // Channel move, reconnect, server switch and disconnect all differ.
        for current in [
            Some(session(Some("srv"), 3, 10)),
            Some(session(Some("srv"), 4, 11)),
            Some(session(Some("other"), 4, 10)),
            None,
        ] {
            assert!(overlay_is_stale(&stored, &current), "{current:?}");
        }
        // An empty overlay has nothing to reset.
        let empty = StoredChannelMute {
            identities: Vec::new(),
            ..stored
        };
        assert!(!overlay_is_stale(&empty, &None));
    }

    #[test]
    fn a_manual_unmute_removes_only_that_identity() {
        let mut identities = vec!["7:voice".to_owned(), "9:voice".to_owned()];
        let identity = voice_identity(7);
        identities.retain(|item| item != &identity);
        assert_eq!(identities, vec!["9:voice".to_owned()]);
        // The screen-share audio of the same user is never in the overlay.
        assert_ne!(voice_identity(7), "7:voice#screen_share_audio");
    }

    #[test]
    fn a_participant_key_reaches_only_an_online_member_of_this_server() {
        let state = connected_state(
            "srv",
            vec![user(1, 4, 10), user(7, 4, 11), user(9, 3, 12)],
            1,
        );
        // Any member of the server, whether or not they share the channel.
        assert_eq!(resolve_user_mute(&state, "srv:7"), Some(7));
        assert_eq!(resolve_user_mute(&state, "srv:9"), Some(9));
        // The local user never toggles themselves.
        assert_eq!(resolve_user_mute(&state, "srv:1"), None);
        // User ids are only unique per server: the same id on another server
        // is a different person and must not inherit the key.
        assert_eq!(resolve_user_mute(&state, "other:7"), None);
        // A saved participant who is not on the server now.
        assert_eq!(resolve_user_mute(&state, "srv:11"), None);
        assert_eq!(resolve_user_mute(&state, "srv:not-a-number"), None);
        // Without a server the `local` prefix applies; a server key does not.
        let mut local = state.clone();
        local.server = None;
        assert_eq!(resolve_user_mute(&local, "local:7"), Some(7));
        assert_eq!(resolve_user_mute(&local, "srv:7"), None);
        // Not connected: a key must stay harmless.
        assert_eq!(
            resolve_user_mute(&CoreState::disconnected("test"), "srv:7"),
            None
        );
    }

    #[test]
    fn a_user_key_toggles_from_the_same_saved_state_as_the_menu() {
        // Both sides must read the same base value: an unknown participant is
        // full volume and unmuted, so a first key press only mutes.
        let settings = settings_with(&[("srv:7", 130, false), ("srv:9", 40, true)]);
        assert_eq!(saved_mute(&settings, "srv:7"), (130, false));
        assert_eq!(saved_mute(&settings, "srv:9"), (40, true));
        assert_eq!(saved_mute(&settings, "srv:8"), (100, false));
    }
}
