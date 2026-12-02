//! RosTalk client core.
//!
//! Owns everything that is not a window: the local identity, the control-plane
//! connection, the state store, reconnection and the IPC contract (design 5.1).
//! The UI never talks to the server directly.
//!
//! Stage 2.2 originally shipped the generated protocol and the IPC health check
//! (`ping`). The health check stays because the settings pane uses it to
//! demonstrate a working IPC round trip.

use serde::{Deserialize, Serialize};

pub mod engine;
pub mod error;
pub mod identity;
pub mod link;
pub mod model;
pub mod notify;
pub mod proto;
pub mod protocol;
pub mod proxy;
pub mod settings;
pub mod state;
pub mod stream_proxy;
pub mod tls;

pub use engine::{
    ConnectRequest, ConnectTarget, CoreHandle, IdentityInfo, NativeStreamConfig,
    StreamCredentialsView, VoiceMediaCredentials, VoiceStatePatch, VoiceToggle,
};
pub use error::{CoreError, CoreErrorCode, ServerErrorCode};
pub use identity::IdentityProvider;
pub use link::{InviteLink, ServerMode};
pub use model::{
    AttachmentView, BookmarkLogin, ChannelKindView, ChannelMusicAction, ChannelMusicRequest,
    ChannelMusicView, ChannelPermissionsView, ChannelView, ChatProxyView, ChatTarget,
    ConnectionPhase, CoreEvent, CoreState, LoginModeView, MessageDeletedDelta, MessageView,
    MusicStopReason, PermissionsView, ReconnectInfo, ResetDelta, RoleView, ServerBookmark,
    ServerProbeView, ServerView, StateDelta, UnreadView, UserView, VoiceProfileView,
    VoiceStateView,
};
pub use notify::{
    ru_plural, toast_text, NotificationBatcher, NotificationContext, Toast, ToastSummary,
    CONVERSATION_TOAST_INTERVAL, GLOBAL_TOAST_INTERVAL, MAX_TOAST_BODY_CHARS, TOAST_BATCH_DELAY,
};
pub use protocol::{HelloParams, Incoming, Session};
pub use settings::{
    participant_key, AudioProcessing, ClientSettings, CueSettings, CustomSound, DiagnosticsConsent,
    DiagnosticsSettings, GateSettings, HotkeyAction, HotkeyBinding, LocalePreference, MusicConsent,
    MusicSettings, NoiseSuppressor, NotificationScope, NotificationSettings, ParticipantSettings,
    PendingMandatory, ProfileView, SoundEvent, ThemePreference, UserHotkey, VoicePreferences,
    VoiceSettings, MAX_CUSTOM_SOUND_DURATION_MS, MAX_CUSTOM_SOUND_NAME_CHARS, MAX_USER_HOTKEYS,
    SOUND_EVENT_COUNT,
};

/// Wire protocol version implemented by this client. Must match
/// `Hello.protocol_version` and `ServerInfo.protocol_version` in
/// `proto/rostalk/v1`.
pub const PROTOCOL_VERSION: u32 = 1;

/// Reply to the stage 2.1 IPC health check.
///
/// The type lives in the core rather than in the Tauri shell so it can be
/// tested without linking the desktop shell, and so later commands can reuse
/// the same serialization rules.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct PingReply {
    /// Human-readable answer, always `pong`.
    pub message: String,
    /// Wire protocol version implemented by this client.
    pub protocol_version: u32,
    /// Desktop client version: the shell crate (`client/src-tauri/Cargo.toml`)
    /// supplies it, never the `rostalk-core` crate's own version (P34).
    pub client_version: String,
}

/// Builds the reply for the IPC health check. Performs no I/O.
///
/// `client_version` is the desktop shell version; the core crate does not read
/// its own `CARGO_PKG_VERSION` (P34).
#[must_use]
pub fn ping(client_version: &str) -> PingReply {
    PingReply {
        message: "pong".to_owned(),
        protocol_version: PROTOCOL_VERSION,
        client_version: client_version.to_owned(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ping_reports_the_protocol_version() {
        let reply = ping("test");
        assert_eq!(reply.message, "pong");
        assert_eq!(reply.protocol_version, PROTOCOL_VERSION);
        assert!(!reply.client_version.is_empty());
    }

    #[test]
    fn ping_reports_the_injected_client_version() {
        assert_eq!(ping("1.2.3").client_version, "1.2.3");
    }
}
