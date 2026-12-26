//! Persisted client settings (stages 2.3.1 and 2.4).
//!
//! The core owns these values, not the WebView: they survive a restart, a
//! reinstall of the UI bundle and a window that is recreated from the tray
//! (design 5.1, stage 2.4 requirement 8). The single file lives next to
//! `servers.json`; it never contains tokens, passwords or private keys.
//!
//! Stage 2.4 shipped a separate `settings.json` with theme/language and a
//! `profile.json` from stage 2.3.1 with the nickname and the self mute/deafen
//! flags. The integration keeps one store: the profile fields live in
//! `ClientSettings`, and a legacy `profile.json` (and the stage 2.4 settings
//! layout) is migrated on the first start without losing the user's theme,
//! language, nickname or devices.
//!
//! The UI sends a whole [`ClientSettings`] object on every change. The store
//! sanitises it (ranges, unknown locales, duplicate hotkeys) before writing, so
//! a bug in the WebView cannot persist an invalid configuration.

use std::path::{Path, PathBuf};

use serde::{Deserialize, Deserializer, Serialize};
use serde_json::Value;

use crate::error::{CoreError, CoreErrorCode};

/// Version of the settings file layout. Version 2 adds the appearance section
/// (preset, accent, density, radius, scale, chat background); version 3 adds
/// the diagnostics consent; version 4 adds the plugin installation state;
/// version 5 added the retired GIF catalogue section, which is read and
/// dropped on the next write (P37 moved the catalogue to the server).
/// A version 1 file is migrated on load: the old
/// `theme` selects the initial preset, so a light theme becomes `paper` and a
/// dark one stays `rostalk`. Files older than version 3 get `Undecided`: the
/// client never assumes consent for a log it was not allowed to keep.
pub const SETTINGS_FORMAT_VERSION: u32 = 5;

/// File name inside the application data directory.
const SETTINGS_FILE: &str = "settings.json";

/// Stage 2.3.1 profile file, imported and then left untouched on disk.
pub const LEGACY_PROFILE_FILE: &str = "profile.json";

/// Theme selected by the user. The desktop client ships two themes.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub enum ThemePreference {
    Dark,
    Light,
}

/// Design preset. The preset owns surfaces, text and semantic colours; the
/// accent is layered on top. `theme` stays a stored field for the tray, the
/// window title and an older UI bundle, but it is always derived from here.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub enum AppearancePreset {
    /// Warm dark surfaces with the ember accent. Settings written before the
    /// RosTalk rename store it as `hearth` (ADR 0033).
    #[default]
    #[serde(rename = "rostalk", alias = "hearth")]
    RosTalk,
    /// Retired in stage P9: it duplicated `RosTalk`. Still parsed so an older
    /// settings file loads; `sanitized` migrates it to `RosTalk`.
    Graphite,
    /// Warm light paper with dark ink.
    Paper,
    /// True black for OLED panels.
    Amoled,
    /// High-contrast variant.
    Contrast,
    /// Cold dark-blue surfaces with a neutral accent (stage P36).
    #[serde(rename = "midnight")]
    Midnight,
    /// Cold light theme, the pair of `Paper` (stage P36).
    #[serde(rename = "frost")]
    Frost,
    /// Pine-green surfaces, a gold accent and a red danger (stage P36).
    #[serde(rename = "newyear")]
    NewYear,
}

impl AppearancePreset {
    /// Dark/light flag written to `theme`.
    #[must_use]
    pub fn theme(self) -> ThemePreference {
        match self {
            Self::Paper | Self::Frost => ThemePreference::Light,
            Self::RosTalk
            | Self::Graphite
            | Self::Amoled
            | Self::Contrast
            | Self::Midnight
            | Self::NewYear => ThemePreference::Dark,
        }
    }

    /// Preset that matches a pre-appearance theme.
    #[must_use]
    pub fn from_theme(theme: ThemePreference) -> Self {
        match theme {
            ThemePreference::Dark => Self::RosTalk,
            ThemePreference::Light => Self::Paper,
        }
    }
}

/// Reads a preset name and keeps a value this build does not know from
/// discarding the whole settings file.
///
/// A file written by a newer client may select a preset that old tokens do not
/// implement. A plain enum rejects the file, and `parse_settings` then resets
/// every setting; here only the preset falls back to `RosTalk` and the accent,
/// density and the rest still load. Released builds older than stage P36 do not
/// have this guard, so rolling back with a new preset still resets the file.
fn deserialize_preset<'de, D>(deserializer: D) -> Result<AppearancePreset, D::Error>
where
    D: Deserializer<'de>,
{
    let value = Value::deserialize(deserializer)?;
    Ok(serde_json::from_value(value).unwrap_or(AppearancePreset::RosTalk))
}

/// Accent layered over the preset. `Auto` keeps the preset's own accent.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub enum AppearanceAccent {
    #[default]
    Auto,
    Ember,
    Ice,
    Violet,
    Moss,
    Rose,
    Mono,
}

/// Row density of lists.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub enum AppearanceDensity {
    #[default]
    Comfortable,
    Compact,
}

/// Corner radius family.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub enum AppearanceRadius {
    Sharp,
    #[default]
    Default,
    Round,
}

/// Pattern behind the message feed. Retired in stage P9: the feed has no
/// pattern any more. The values still parse; `sanitized` resets them to `None`.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub enum ChatBackground {
    #[default]
    None,
    Dots,
    Grid,
}

/// Scale of the whole interface in percent. Only values supported by the
/// stylesheet are persisted; anything else is snapped to the nearest one.
pub const FONT_SCALES: [u16; 3] = [100, 112, 125];

/// Appearance settings (stage UI polish). Stored next to the rest of the
/// client settings so the tray, the next window and an older bundle agree.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct AppearanceSettings {
    #[serde(default)]
    pub experimental: bool,
    // `deserialize_with` keeps an unknown preset from resetting the file, and
    // specta still exports the plain enum it deserializes to.
    #[serde(default, deserialize_with = "deserialize_preset")]
    #[specta(type = AppearancePreset)]
    pub preset: AppearancePreset,
    #[serde(default)]
    pub accent: AppearanceAccent,
    #[serde(default)]
    pub density: AppearanceDensity,
    #[serde(default)]
    pub radius: AppearanceRadius,
    /// 100, 112 or 125 percent.
    #[serde(default = "default_font_scale")]
    pub font_scale: u16,
    #[serde(default)]
    pub chat_background: ChatBackground,
}

const fn default_font_scale() -> u16 {
    100
}

impl Default for AppearanceSettings {
    fn default() -> Self {
        Self {
            experimental: false,
            preset: AppearancePreset::RosTalk,
            accent: AppearanceAccent::Auto,
            density: AppearanceDensity::Comfortable,
            radius: AppearanceRadius::Default,
            font_scale: default_font_scale(),
            chat_background: ChatBackground::None,
        }
    }
}

impl AppearanceSettings {
    fn sanitized(mut self) -> Self {
        // Stage P9 retired the graphite preset and the feed patterns.
        if self.preset == AppearancePreset::Graphite {
            self.preset = AppearancePreset::RosTalk;
        }
        self.chat_background = ChatBackground::None;
        self.font_scale = FONT_SCALES
            .into_iter()
            .min_by_key(|value| value.abs_diff(self.font_scale))
            .unwrap_or(100);
        self
    }
}

/// Whether the user allows the local diagnostics log to be written.
///
/// `Undecided` is the state before the first-run wizard asks and the state of
/// a settings file that predates the consent. Only `Granted` opens the file;
/// `Denied` and `Undecided` keep it closed. Nothing is ever uploaded.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub enum DiagnosticsConsent {
    #[default]
    Undecided,
    Granted,
    Denied,
}

/// Diagnostics preferences. The section is stored next to the rest of the
/// client settings and survives a UI bundle that does not know about it.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct DiagnosticsSettings {
    #[serde(default)]
    pub consent: DiagnosticsConsent,
}

/// Which chat messages may produce a Windows toast (stage P39, ADR 0052).
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub enum NotificationScope {
    /// Direct messages and channel messages that mention the caller.
    #[default]
    DirectAndMentions,
    /// Every message in every conversation.
    All,
}

/// Chat toast notifications (stage P39, ADR 0052).
///
/// The core shows the toast, not the WebView: it has to work while the window
/// is in the tray or the WebView is destroyed by economy mode. `show_text`
/// keeps the message body out of Windows when the user prefers the generic
/// line; the title (conversation name) is shown either way.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct NotificationSettings {
    /// Off until the user turns it on. The feature ships off pending the live
    /// Vanguard gate (ADR 0052); a settings file without the field stays off.
    #[serde(default)]
    pub enabled: bool,
    #[serde(default)]
    pub scope: NotificationScope,
    #[serde(default = "default_true")]
    pub show_text: bool,
}

impl Default for NotificationSettings {
    fn default() -> Self {
        Self {
            enabled: false,
            scope: NotificationScope::DirectAndMentions,
            show_text: true,
        }
    }
}

/// Interface language. Russian and English are the supported locales.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub enum LocalePreference {
    Ru,
    En,
}

impl LocalePreference {
    /// Two-letter tag understood by `Intl` and i18next.
    #[must_use]
    pub fn tag(self) -> &'static str {
        match self {
            Self::Ru => "ru",
            Self::En => "en",
        }
    }
}

/// How the microphone is gated before transmission.
///
/// This is the persisted counterpart of `rostalk_voice::GateMode`; the core
/// does not depend on the voice crate, so the shell converts between them.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize, specta::Type)]
#[serde(tag = "mode", rename_all = "camelCase")]
pub enum GateSettings {
    /// Always transmit while the microphone is open.
    Continuous,
    /// Transmit only while the push-to-talk key/button is held.
    PushToTalk,
    /// Transmit while the level stays above the activation threshold.
    VoiceActivation {
        /// Opening threshold in dBFS.
        threshold_db: f32,
        /// How long the gate stays open after the level drops, ms.
        hold_ms: u32,
    },
}

impl Default for GateSettings {
    fn default() -> Self {
        Self::VoiceActivation {
            threshold_db: -45.0,
            hold_ms: 300,
        }
    }
}

impl GateSettings {
    fn sanitized(self) -> Self {
        match self {
            Self::VoiceActivation {
                threshold_db,
                hold_ms,
            } => Self::VoiceActivation {
                threshold_db: threshold_db.clamp(-80.0, 0.0),
                hold_ms: hold_ms.min(2_000),
            },
            other => other,
        }
    }
}

/// Which noise suppressor runs on the capture path.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub enum NoiseSuppressor {
    Off,
    WebRtc,
    #[default]
    RnNoise,
    /// DeepFilterNet3, the "strong" mode (stage P17, ADR 0029).
    DeepFilter,
}

/// Audio-processing stages from design 5.2.
///
/// The names mirror `rostalk_voice::ProcessingSettings`; the shell converts.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct AudioProcessing {
    /// Acoustic echo cancellation (AEC3 in the engine).
    pub echo_cancellation: bool,
    /// Noise suppression master switch.
    pub noise_suppression: bool,
    /// Which noise suppressor to run.
    pub noise_model: NoiseSuppressor,
    /// Automatic gain control.
    pub gain_control: bool,
    /// High-pass filter.
    pub high_pass_filter: bool,
}

impl Default for AudioProcessing {
    fn default() -> Self {
        // Stage 2.3.2e: RNNoise without AGC (ADR 0014).
        Self {
            echo_cancellation: true,
            noise_suppression: true,
            noise_model: NoiseSuppressor::RnNoise,
            gain_control: false,
            high_pass_filter: true,
        }
    }
}

/// Event cue settings (P10 groups; stage 2.4 had join/leave/mute).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct CueSettings {
    /// Master switch for every cue.
    pub enabled: bool,
    /// Playback volume in percent, 0..=100.
    pub volume: u8,
    /// Self and other participants joining/leaving a channel.
    pub channel: bool,
    /// Own microphone muted/unmuted.
    pub microphone: bool,
    /// Incoming sound (deafen) on/off.
    pub sound: bool,
    /// Screen shares starting and stopping.
    pub streams: bool,
    /// Direct messages.
    pub messages: bool,
    /// Mentions of the user in channel messages.
    pub mentions: bool,
    /// Lost and restored media connection.
    pub connection: bool,
    /// Push-to-talk pressed/released (off by default).
    pub push_to_talk: bool,
}

impl Default for CueSettings {
    fn default() -> Self {
        Self {
            enabled: true,
            volume: 70,
            channel: true,
            microphone: true,
            sound: true,
            streams: true,
            messages: true,
            mentions: true,
            connection: true,
            push_to_talk: false,
        }
    }
}

/// Whether this installation may load the SoundCloud widget (stage P41).
///
/// The widget is an external document: loading it reveals the listener's IP
/// address to SoundCloud. Every installation must see the one-time disclosure
/// and accept it before the first request; `Declined` keeps the player hidden
/// behind an explicit "enable" action.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub enum MusicConsent {
    /// The disclosure has not been answered yet.
    #[default]
    Unset,
    /// The user agreed to load the external widget.
    Accepted,
    /// The user refused; the card stays hidden until they enable it.
    Declined,
}

/// Local playback of the shared channel music (stage P41).
///
/// These are per-listener values: every participant plays the track in its own
/// widget, so the volume and the ducking switch never leave this client. A file
/// written before P41 has no `music` object and gets the defaults.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase", default)]
pub struct MusicSettings {
    /// Playback volume of the widget, 0..=100 %.
    pub volume: u8,
    /// Lower the music to 40 % of the slider while somebody speaks.
    pub ducking: bool,
    /// Whether the external SoundCloud widget may load on this installation.
    pub listener_consent: MusicConsent,
}

impl Default for MusicSettings {
    fn default() -> Self {
        Self {
            volume: 70,
            ducking: true,
            listener_consent: MusicConsent::Unset,
        }
    }
}

/// Wire shape for reading cue settings; every field is optional so a file from
/// stage 2.4 (`join`/`leave`/`mute`) and a file with missing new groups load.
#[derive(Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
struct CueSettingsWire {
    enabled: Option<bool>,
    volume: Option<u8>,
    channel: Option<bool>,
    microphone: Option<bool>,
    sound: Option<bool>,
    streams: Option<bool>,
    messages: Option<bool>,
    /// Missing in every file written before stage P36; those inherit
    /// `messages` so a user who muted message cues does not start hearing tags.
    mentions: Option<bool>,
    connection: Option<bool>,
    push_to_talk: Option<bool>,
    // Stage 2.4 keys.
    join: Option<bool>,
    leave: Option<bool>,
    mute: Option<bool>,
}

impl<'de> Deserialize<'de> for CueSettings {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        let wire = CueSettingsWire::deserialize(deserializer)?;
        let defaults = Self::default();
        // Stage 2.4 had one switch for join and one for leave; the P10 group
        // covers both, so a disabled half keeps the group off.
        let legacy_channel = wire.join.unwrap_or(true) && wire.leave.unwrap_or(true);
        let messages = wire.messages.unwrap_or(defaults.messages);
        Ok(Self {
            enabled: wire.enabled.unwrap_or(defaults.enabled),
            volume: wire.volume.unwrap_or(defaults.volume),
            channel: wire.channel.unwrap_or(legacy_channel),
            microphone: wire.microphone.or(wire.mute).unwrap_or(defaults.microphone),
            sound: wire.sound.unwrap_or(defaults.sound),
            streams: wire.streams.unwrap_or(defaults.streams),
            messages,
            // Stage P36 split tags out of `messages`. A file from an earlier
            // build has no `mentions`, and inheriting `messages` keeps a user
            // who turned message cues off from hearing tags after an update.
            mentions: wire.mentions.unwrap_or(messages),
            connection: wire.connection.unwrap_or(defaults.connection),
            push_to_talk: wire.push_to_talk.unwrap_or(defaults.push_to_talk),
        })
    }
}

/// Actions that can be bound to a keyboard shortcut or a mouse button.
#[derive(
    Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize, specta::Type,
)]
#[serde(rename_all = "camelCase")]
pub enum HotkeyAction {
    PushToTalk,
    ToggleMute,
    ToggleDeafen,
    MuteChannel,
    CommandPalette,
    OpenSettings,
    LeaveChannel,
}

impl HotkeyAction {
    /// Stable id used by the UI for labels and tests.
    #[must_use]
    pub fn id(self) -> &'static str {
        match self {
            Self::PushToTalk => "pushToTalk",
            Self::ToggleMute => "toggleMute",
            Self::ToggleDeafen => "toggleDeafen",
            Self::MuteChannel => "muteChannel",
            Self::CommandPalette => "commandPalette",
            Self::OpenSettings => "openSettings",
            Self::LeaveChannel => "leaveChannel",
        }
    }

    /// All actions in the order shown in the settings window.
    #[must_use]
    pub fn all() -> [Self; 7] {
        [
            Self::PushToTalk,
            Self::ToggleMute,
            Self::ToggleDeafen,
            Self::MuteChannel,
            Self::CommandPalette,
            Self::OpenSettings,
            Self::LeaveChannel,
        ]
    }
}

/// One hotkey assignment. `accelerator` is a canonical string such as
/// `Ctrl+Shift+K`, `F8` or `X1/X2`; `None` means unbound.
///
/// Push-to-talk defaults to the X1/X2 side buttons handled by the global Raw
/// Input hook; the value is shown as a hint and a plain key can be bound
/// explicitly in the settings window.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct HotkeyBinding {
    pub action: HotkeyAction,
    pub accelerator: Option<String>,
}

/// Most participant keys one settings file may carry (P36).
///
/// A key per person is a convenience, not a second keymap: the limit keeps a
/// hand-edited or synced file from growing without bound.
pub const MAX_USER_HOTKEYS: usize = 32;

/// A key that toggles the manual local mute of one participant (P36).
///
/// The key is the same `server_id:user_id` as [`ParticipantSettings::key`], so
/// a server switch cannot hand one person's key to another server's user with
/// the same id. `name` is the nickname at the moment of assigning: it keeps
/// the list readable while that person is offline.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct UserHotkey {
    /// `<server identity>:<user id>`; at most 160 bytes.
    pub key: String,
    /// Canonical accelerator such as `Ctrl+Shift+1` or `Mouse4`.
    pub accelerator: String,
    /// Nickname when the key was assigned; at most 64 characters.
    pub name: String,
}

/// Per-user playback preferences, keyed by `server_id:user_id`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct ParticipantSettings {
    /// `<server identity>:<user id>`; user ids are only unique per server.
    pub key: String,
    /// Playback volume in percent, 0..=200.
    pub volume: u8,
    /// Locally muted for this user.
    pub muted: bool,
}

/// Preference key of one participant: `server_id:user_id`, with `local` when
/// the client is not on a server.
///
/// User ids are only unique inside one server, so the bare id is not enough
/// (P36). The UI computes the same key through `participantKey`; both sides are
/// covered by the same test vectors so the engine and the settings cannot
/// disagree about which person a preference belongs to.
#[must_use]
pub fn participant_key(server_id: Option<&str>, user_id: u64) -> String {
    format!("{}:{user_id}", server_id.unwrap_or("local"))
}

/// Cue a user can replace with a local WAV file (P36).
///
/// The list mirrors `rostalk_voice::EventSound`; the shell maps between the two
/// at the IPC boundary. The string form is the same camelCase id the engine and
/// the UI use, and it is also the file name inside the custom-sound folder.
#[derive(
    Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, specta::Type, PartialOrd, Ord,
)]
#[serde(rename_all = "camelCase")]
pub enum SoundEvent {
    SelfJoin,
    SelfLeave,
    UserJoin,
    UserLeave,
    MicOff,
    MicOn,
    SoundOff,
    SoundOn,
    StreamStarted,
    SelfStreamStarted,
    SelfStreamEnded,
    StreamViewerJoined,
    DirectMessage,
    ConnectionLost,
    ConnectionRestored,
    PttDown,
    PttUp,
    Mention,
}

/// Number of replaceable cues.
pub const SOUND_EVENT_COUNT: usize = 18;

impl SoundEvent {
    /// Every replaceable cue, in the bank order.
    pub const ALL: [Self; SOUND_EVENT_COUNT] = [
        Self::SelfJoin,
        Self::SelfLeave,
        Self::UserJoin,
        Self::UserLeave,
        Self::MicOff,
        Self::MicOn,
        Self::SoundOff,
        Self::SoundOn,
        Self::StreamStarted,
        Self::SelfStreamStarted,
        Self::SelfStreamEnded,
        Self::StreamViewerJoined,
        Self::DirectMessage,
        Self::ConnectionLost,
        Self::ConnectionRestored,
        Self::PttDown,
        Self::PttUp,
        Self::Mention,
    ];

    /// Position in the bank, used to keep the stored list in a stable order.
    #[must_use]
    pub fn index(self) -> usize {
        match self {
            Self::SelfJoin => 0,
            Self::SelfLeave => 1,
            Self::UserJoin => 2,
            Self::UserLeave => 3,
            Self::MicOff => 4,
            Self::MicOn => 5,
            Self::SoundOff => 6,
            Self::SoundOn => 7,
            Self::StreamStarted => 8,
            Self::SelfStreamStarted => 9,
            Self::SelfStreamEnded => 10,
            Self::StreamViewerJoined => 11,
            Self::DirectMessage => 12,
            Self::ConnectionLost => 13,
            Self::ConnectionRestored => 14,
            Self::PttDown => 15,
            Self::PttUp => 16,
            Self::Mention => 17,
        }
    }

    /// Stable id, the same as the serialized form.
    #[must_use]
    pub fn id(self) -> &'static str {
        match self {
            Self::SelfJoin => "selfJoin",
            Self::SelfLeave => "selfLeave",
            Self::UserJoin => "userJoin",
            Self::UserLeave => "userLeave",
            Self::MicOff => "micOff",
            Self::MicOn => "micOn",
            Self::SoundOff => "soundOff",
            Self::SoundOn => "soundOn",
            Self::StreamStarted => "streamStarted",
            Self::SelfStreamStarted => "selfStreamStarted",
            Self::SelfStreamEnded => "selfStreamEnded",
            Self::StreamViewerJoined => "streamViewerJoined",
            Self::DirectMessage => "directMessage",
            Self::ConnectionLost => "connectionLost",
            Self::ConnectionRestored => "connectionRestored",
            Self::PttDown => "pttDown",
            Self::PttUp => "pttUp",
            Self::Mention => "mention",
        }
    }

    /// Looks up a stored id; unknown ids are dropped instead of failing the
    /// whole settings file (a newer client may have added an event).
    #[must_use]
    pub fn from_id(id: &str) -> Option<Self> {
        Self::ALL.into_iter().find(|event| event.id() == id)
    }
}

/// Longest display name of an imported sound, in characters.
pub const MAX_CUSTOM_SOUND_NAME_CHARS: usize = 64;
/// Longest accepted custom clip, in milliseconds.
pub const MAX_CUSTOM_SOUND_DURATION_MS: u32 = 5_000;

/// One event cue replaced by a local file (P36).
///
/// Only the display name is stored: the source path never reaches the settings,
/// the logs or the UI. The canonical file lives at
/// `<app data>/sounds/custom/<event>.wav` and is the source of the audio.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct CustomSound {
    /// Which cue is replaced.
    pub event: SoundEvent,
    /// Basename shown in the settings window, at most 64 characters.
    pub name: String,
    /// Duration of the clip in milliseconds.
    pub duration_ms: u32,
}

/// Wire shape for reading; an unknown event is skipped instead of rejecting the
/// whole settings file.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct CustomSoundWire {
    event: String,
    #[serde(default)]
    name: String,
    #[serde(default)]
    duration_ms: u32,
}

fn deserialize_custom_sounds<'de, D>(deserializer: D) -> Result<Vec<CustomSound>, D::Error>
where
    D: Deserializer<'de>,
{
    let wires = Vec::<CustomSoundWire>::deserialize(deserializer)?;
    Ok(wires
        .into_iter()
        .filter_map(|wire| {
            SoundEvent::from_id(&wire.event).map(|event| CustomSound {
                event,
                name: wire.name,
                duration_ms: wire.duration_ms,
            })
        })
        .collect())
}

/// Voice settings from design 5.2.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct VoiceSettings {
    /// Device id from the OS, `None` means the system default.
    pub input_device: Option<String>,
    /// Device id from the OS, `None` means the system default.
    pub output_device: Option<String>,
    pub gate: GateSettings,
    pub processing: AudioProcessing,
    /// Output volume in percent, 0..=200.
    pub output_volume: u8,
    /// Last voice-activation threshold in dBFS. It lives next to the gate mode
    /// so switching to push-to-talk and back keeps the user's calibrated
    /// threshold instead of resetting it to the default (stage P25).
    #[serde(default = "default_activation_threshold")]
    pub activation_threshold_db: f32,
    /// Level the loudness of incoming voices (stage P17). On by default since
    /// stage P25: a quiet headset was masked by game sound, and the fixed
    /// leveler now reaches the common target (ADR 0037).
    #[serde(default = "default_level_voices")]
    pub level_voices: bool,
    /// Capture the keyboard in the background, including combinations such as
    /// `Ctrl+Shift+M` (P34, ADR 0012).
    ///
    /// On by default: hotkeys work while a game is focused without a separate
    /// opt-in. The settings switch is the inverse master switch ("do not
    /// capture the keyboard in the background"); turning it off drops every
    /// keyboard trigger and leaves the mouse side buttons X1/X2 working.
    #[serde(default = "default_background_keyboard")]
    pub background_keyboard: bool,
    pub sounds: CueSettings,
    /// Local volume and ducking of the shared channel music (stage P41).
    #[serde(default)]
    pub music: MusicSettings,
    pub hotkeys: Vec<HotkeyBinding>,
    /// Keys that toggle one participant's manual local mute while the RosTalk
    /// window is focused (P36). Empty in every file written before the field
    /// existed.
    #[serde(default)]
    pub user_hotkeys: Vec<UserHotkey>,
    /// Event cues replaced by local files (P36). Kept outside `CueSettings` so
    /// the engine's copyable `SoundSettings` stays `Copy`. Empty in every file
    /// written before the field existed.
    #[serde(default, deserialize_with = "deserialize_custom_sounds")]
    #[specta(type = Vec<CustomSound>)]
    pub custom_sounds: Vec<CustomSound>,
}

impl Default for VoiceSettings {
    fn default() -> Self {
        Self {
            input_device: None,
            output_device: None,
            gate: GateSettings::default(),
            processing: AudioProcessing::default(),
            output_volume: 100,
            activation_threshold_db: default_activation_threshold(),
            level_voices: default_level_voices(),
            background_keyboard: default_background_keyboard(),
            sounds: CueSettings::default(),
            music: MusicSettings::default(),
            hotkeys: default_hotkeys(),
            user_hotkeys: Vec::new(),
            custom_sounds: Vec::new(),
        }
    }
}

/// Default hotkeys. Push-to-talk is the X1/X2 side button pair.
#[must_use]
pub fn default_hotkeys() -> Vec<HotkeyBinding> {
    HotkeyAction::all()
        .into_iter()
        .map(|action| HotkeyBinding {
            action,
            accelerator: match action {
                HotkeyAction::PushToTalk => Some("X1/X2".to_owned()),
                HotkeyAction::ToggleMute => Some("Ctrl+Shift+M".to_owned()),
                HotkeyAction::ToggleDeafen => Some("Ctrl+Shift+D".to_owned()),
                // The overlay is a deliberate bulk action: never capture a new
                // combination without the user's decision (P36).
                HotkeyAction::MuteChannel => None,
                HotkeyAction::CommandPalette => Some("Ctrl+K".to_owned()),
                HotkeyAction::OpenSettings => Some("Ctrl+Comma".to_owned()),
                HotkeyAction::LeaveChannel => Some("Ctrl+Shift+L".to_owned()),
            },
        })
        .collect()
}

/// ЙЦУКЕН character and the QWERTY key in the same place (playtest-1, P4).
///
/// Settings written before P4 stored the character the layout produced, so
/// `Ctrl+Л` never matched `Ctrl+K` in the English layout. The values are the
/// canonical spellings the store keeps.
const YCUKEN_TO_QWERTY: [(char, &str); 33] = [
    ('й', "Q"),
    ('ц', "W"),
    ('у', "E"),
    ('к', "R"),
    ('е', "T"),
    ('н', "Y"),
    ('г', "U"),
    ('ш', "I"),
    ('щ', "O"),
    ('з', "P"),
    ('х', "["),
    ('ъ', "]"),
    ('ф', "A"),
    ('ы', "S"),
    ('в', "D"),
    ('а', "F"),
    ('п', "G"),
    ('р', "H"),
    ('о', "J"),
    ('л', "K"),
    ('д', "L"),
    ('ж', ";"),
    ('э', "'"),
    ('я', "Z"),
    ('ч', "X"),
    ('с', "C"),
    ('м', "V"),
    ('и', "B"),
    ('т', "N"),
    ('ь', "M"),
    ('б', "Comma"),
    ('ю', "Period"),
    ('ё', "`"),
];

/// QWERTY key of a single Cyrillic character, or `None` for anything else.
fn latin_key(key: &str) -> Option<&'static str> {
    let mut chars = key.chars();
    let (Some(ch), None) = (chars.next(), chars.next()) else {
        return None;
    };
    let lower = ch.to_lowercase().next().unwrap_or(ch);
    YCUKEN_TO_QWERTY
        .iter()
        .find(|(cyrillic, _)| *cyrillic == lower)
        .map(|(_, latin)| *latin)
}

/// Rewrites a saved accelerator to the physical key: `Ctrl+Л` -> `Ctrl+K`.
fn migrate_accelerator(accelerator: &str) -> String {
    let trimmed = accelerator.trim();
    let Some((modifiers, key)) = trimmed.rsplit_once('+') else {
        return latin_key(trimmed).map_or_else(|| trimmed.to_owned(), |latin| latin.to_owned());
    };
    match latin_key(key) {
        Some(latin) => format!("{modifiers}+{latin}"),
        None => trimmed.to_owned(),
    }
}

/// The local profile the UI mirrors.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct ProfileView {
    /// Preferred nickname. Empty until the user has chosen one.
    pub nickname: String,
}

/// Last self mute/deafen flags, restored on the next start and reconnect.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct VoicePreferences {
    /// The own microphone is muted.
    pub self_muted: bool,
    /// All playback is muted.
    pub self_deafened: bool,
}

/// Whether the economy mode is on by default. It only frees memory the user
/// does not see: the WebView is rebuilt from a core snapshot on the next open.
fn default_economy_mode() -> bool {
    true
}

/// The toast text is on once the user enables notifications (stage P39).
fn default_true() -> bool {
    true
}

/// Minutes in the tray before the WebView is destroyed.
fn default_economy_minutes() -> u32 {
    5
}

/// The channel member pane is shown on a wide window by default.
fn default_members_pane_open() -> bool {
    true
}

/// Loudness leveling of remote voices is on by default (stage P25, ADR 0037).
fn default_level_voices() -> bool {
    true
}

/// Background keyboard capture is on by default (P34, ADR 0012).
fn default_background_keyboard() -> bool {
    true
}

/// Voice-activation threshold kept across PTT and continuous mode changes.
fn default_activation_threshold() -> f32 {
    -45.0
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub enum NewYearPluginState {
    #[default]
    Absent,
    Enabled,
    Disabled,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct PluginSettings {
    pub new_year: NewYearPluginState,
}

/// A mandatory release the client has seen but not installed yet (P40).
///
/// The record is the fail-open half of the mandatory update (ADR 0019): while
/// the source cannot be read, the client still knows which version it must
/// reach and asks the user instead of silently letting them in.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct PendingMandatory {
    /// Version the manifest marked as mandatory.
    pub version: String,
    /// Unix seconds when the release was first seen as mandatory.
    pub seen_at: u64,
}

/// Everything the core persists for the interface and the voice engine.
///
/// `theme` and `compact` stay in the file: the tray, the window title and an
/// older UI bundle still read them. Both are derived from `appearance` whenever
/// the core saves or loads, so the two representations cannot disagree.
#[derive(Debug, Clone, PartialEq, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct ClientSettings {
    pub version: u32,
    pub theme: ThemePreference,
    pub locale: LocalePreference,
    /// Dense rows (28 px instead of 30 px); derived from `appearance.density`.
    pub compact: bool,
    /// Closing the window hides it to the tray instead of quitting.
    pub close_to_tray: bool,
    /// Destroy the WebView after the window sits in the tray (design 5.5).
    /// The core and the voice engine keep running.
    #[serde(default = "default_economy_mode")]
    pub economy_mode: bool,
    /// Minutes in the tray before the WebView is destroyed.
    #[serde(default = "default_economy_minutes")]
    pub economy_mode_idle_minutes: u32,
    /// The right-hand channel member pane is shown (stage P8). On a narrow
    /// window the pane opens over the content and is not persisted, so this
    /// value only describes the wide layout.
    #[serde(default = "default_members_pane_open")]
    pub members_pane_open: bool,
    /// First-run wizard finished (or skipped by a returning user).
    pub onboarding_complete: bool,
    /// Where the client looks for updates (stage 6.2): an `https://` URL to a
    /// static `latest.json` manifest or a local directory containing it. Empty
    /// means "not configured"; `ROSTALK_UPDATE_SOURCE` overrides it at runtime.
    #[serde(default)]
    pub update_source: Option<String>,
    /// Unix seconds of the last automatic update check attempt (P34). Stamped
    /// before the request, so an offline start is not retried on every launch.
    /// The manual check in the settings window does not touch it.
    #[serde(default)]
    pub last_update_check: Option<u64>,
    /// A mandatory release that was already announced and not installed yet
    /// (P40). While a fresh record exists, the daily check runs on every launch
    /// and an unreachable source shows the fail-open window.
    #[serde(default)]
    pub pending_mandatory: Option<PendingMandatory>,
    /// Start the client at Windows logon, minimized to the tray (stage 6.2).
    /// Off by default. The justification lives outside the file: HKCU Run.
    #[serde(default)]
    pub autostart: bool,
    /// Last nickname, offered on the next connect.
    pub nickname: String,
    /// Own microphone was muted on the last run (stage 2.3.1).
    #[serde(default)]
    pub self_muted: bool,
    /// Playback was muted on the last run (stage 2.3.1).
    #[serde(default)]
    pub self_deafened: bool,
    /// Design preset, accent and layout options.
    pub appearance: AppearanceSettings,
    /// Local diagnostics consent and nothing else.
    pub diagnostics: DiagnosticsSettings,
    /// Chat toast notifications (stage P39). A settings file written before
    /// P39 has no section and gets the defaults.
    #[serde(default)]
    pub notifications: NotificationSettings,
    pub plugins: PluginSettings,
    pub voice: VoiceSettings,
    pub participants: Vec<ParticipantSettings>,
    /// True when the incoming payload carried an `appearance` section. An UI
    /// bundle built before the appearance stage sends the whole settings
    /// object without it; `replace` then keeps the stored section instead of
    /// resetting the user's preset.
    #[serde(skip)]
    appearance_provided: bool,
    /// Same rule for `diagnostics`: an older bundle must not silently reset
    /// the user's consent to `Undecided` (or, worse, to a decision they made).
    #[serde(skip)]
    diagnostics_provided: bool,
    #[serde(skip)]
    plugins_provided: bool,
}

/// Wire shape used to notice whole sections omitted by older bundles.
/// Serde cannot tell "absent" from "defaulted" once the struct is built, so the
/// answer is recorded while parsing.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ClientSettingsWire {
    version: u32,
    theme: ThemePreference,
    locale: LocalePreference,
    compact: bool,
    close_to_tray: bool,
    #[serde(default = "default_economy_mode")]
    economy_mode: bool,
    #[serde(default = "default_economy_minutes")]
    economy_mode_idle_minutes: u32,
    #[serde(default = "default_members_pane_open")]
    members_pane_open: bool,
    onboarding_complete: bool,
    #[serde(default)]
    update_source: Option<String>,
    #[serde(default)]
    last_update_check: Option<u64>,
    #[serde(default)]
    pending_mandatory: Option<PendingMandatory>,
    #[serde(default)]
    autostart: bool,
    nickname: String,
    #[serde(default)]
    self_muted: bool,
    #[serde(default)]
    self_deafened: bool,
    #[serde(default)]
    appearance: Option<AppearanceSettings>,
    #[serde(default)]
    diagnostics: Option<DiagnosticsSettings>,
    #[serde(default)]
    notifications: NotificationSettings,
    #[serde(default)]
    plugins: Option<PluginSettings>,
    voice: VoiceSettings,
    #[serde(default)]
    participants: Vec<ParticipantSettings>,
}

impl<'de> Deserialize<'de> for ClientSettings {
    fn deserialize<D>(deserializer: D) -> Result<Self, D::Error>
    where
        D: Deserializer<'de>,
    {
        let wire = ClientSettingsWire::deserialize(deserializer)?;
        let appearance_provided = wire.appearance.is_some();
        let diagnostics_provided = wire.diagnostics.is_some();
        let plugins_provided = wire.plugins.is_some();
        Ok(Self {
            version: wire.version,
            theme: wire.theme,
            locale: wire.locale,
            compact: wire.compact,
            close_to_tray: wire.close_to_tray,
            economy_mode: wire.economy_mode,
            economy_mode_idle_minutes: wire.economy_mode_idle_minutes,
            members_pane_open: wire.members_pane_open,
            onboarding_complete: wire.onboarding_complete,
            update_source: wire.update_source,
            last_update_check: wire.last_update_check,
            pending_mandatory: wire.pending_mandatory,
            autostart: wire.autostart,
            nickname: wire.nickname,
            self_muted: wire.self_muted,
            self_deafened: wire.self_deafened,
            appearance: wire.appearance.unwrap_or_default(),
            diagnostics: wire.diagnostics.unwrap_or_default(),
            notifications: wire.notifications,
            plugins: wire.plugins.unwrap_or_default(),
            voice: wire.voice,
            participants: wire.participants,
            appearance_provided,
            diagnostics_provided,
            plugins_provided,
        })
    }
}

impl Default for ClientSettings {
    fn default() -> Self {
        Self {
            version: SETTINGS_FORMAT_VERSION,
            theme: ThemePreference::Dark,
            locale: LocalePreference::Ru,
            compact: false,
            close_to_tray: true,
            economy_mode: default_economy_mode(),
            economy_mode_idle_minutes: default_economy_minutes(),
            members_pane_open: default_members_pane_open(),
            onboarding_complete: false,
            update_source: None,
            last_update_check: None,
            pending_mandatory: None,
            autostart: false,
            nickname: String::new(),
            self_muted: false,
            self_deafened: false,
            appearance: AppearanceSettings::default(),
            diagnostics: DiagnosticsSettings::default(),
            notifications: NotificationSettings::default(),
            plugins: PluginSettings::default(),
            voice: VoiceSettings::default(),
            participants: Vec::new(),
            appearance_provided: true,
            diagnostics_provided: true,
            plugins_provided: true,
        }
    }
}

impl ClientSettings {
    /// Volume and mute for one user, falling back to 100 % and unmuted.    #[must_use]
    pub fn participant(&self, key: &str) -> (u8, bool) {
        self.participants
            .iter()
            .find(|entry| entry.key == key)
            .map_or((100, false), |entry| (entry.volume, entry.muted))
    }

    /// The profile part of the settings, for `CoreState.profile`.
    #[must_use]
    pub fn profile(&self) -> ProfileView {
        ProfileView {
            nickname: self.nickname.clone(),
        }
    }

    /// Last self mute/deafen flags.
    #[must_use]
    pub fn voice_preferences(&self) -> VoicePreferences {
        VoicePreferences {
            self_muted: self.self_muted,
            self_deafened: self.self_deafened,
        }
    }

    /// Applies the same invariants the store enforces on load and save.
    fn sanitized(mut self) -> Self {
        self.version = SETTINGS_FORMAT_VERSION;
        self.appearance_provided = true;
        self.diagnostics_provided = true;
        self.plugins_provided = true;
        self.appearance = self.appearance.sanitized();
        // Derived fields: the appearance section is the only source of truth.
        self.theme = self.appearance.preset.theme();
        self.compact = self.appearance.density == AppearanceDensity::Compact;
        self.economy_mode_idle_minutes = self.economy_mode_idle_minutes.clamp(1, 240);
        self.nickname = self.nickname.trim().chars().take(64).collect();
        self.update_source = self
            .update_source
            .map(|value| value.trim().to_owned())
            .filter(|value| !value.is_empty())
            .map(|value| value.chars().take(2048).collect());
        if let Some(pending) = self.pending_mandatory.as_mut() {
            pending.version = pending.version.trim().chars().take(64).collect();
            if pending.version.is_empty() {
                self.pending_mandatory = None;
            }
        }
        self.voice.output_volume = self.voice.output_volume.min(200);
        self.voice.sounds.volume = self.voice.sounds.volume.min(100);
        self.voice.music.volume = self.voice.music.volume.min(100);
        self.voice.gate = self.voice.gate.sanitized();
        self.voice.activation_threshold_db = self.voice.activation_threshold_db.clamp(-80.0, 0.0);
        if let GateSettings::VoiceActivation { threshold_db, .. } = self.voice.gate {
            // The gate in voice activation is the source of truth; the separate
            // field only preserves that value while another mode is active.
            self.voice.activation_threshold_db = threshold_db;
        }
        self.participants.retain(|entry| entry.key.len() <= 160);
        for entry in &mut self.participants {
            entry.volume = entry.volume.min(200);
        }
        self.participants.sort_by(|a, b| a.key.cmp(&b.key));
        self.participants.dedup_by(|a, b| a.key == b.key);

        // Every action appears exactly once, in the UI order. Unknown actions
        // are dropped and missing ones get an unbound entry.
        let mut bindings = Vec::with_capacity(HotkeyAction::all().len());
        for action in HotkeyAction::all() {
            let accelerator = self
                .voice
                .hotkeys
                .iter()
                .find(|binding| binding.action == action)
                .and_then(|binding| binding.accelerator.clone())
                .map(|value| migrate_accelerator(&value))
                .filter(|value| !value.is_empty());
            bindings.push(HotkeyBinding {
                action,
                accelerator,
            });
        }
        for binding in &mut bindings {
            if binding.action == HotkeyAction::PushToTalk && binding.accelerator.is_none() {
                // The global hook always captures X1/X2; an "unbound" PTT
                // would contradict what the engine actually does.
                binding.accelerator = Some("X1/X2".to_owned());
            }
        }
        // Two actions on one input would fire twice; the first (in UI order)
        // keeps it. `X1/X2` occupies both side buttons, `Mouse4`/`Mouse5` one
        // each, so a pair and a single button cannot overlap unnoticed.
        let mut used: Vec<String> = Vec::new();
        for binding in &mut bindings {
            if let Some(accelerator) = &binding.accelerator {
                let occupants = accelerator_occupants(accelerator);
                if occupants.iter().any(|taken| used.contains(taken)) {
                    binding.accelerator = None;
                } else {
                    used.extend(occupants);
                }
            }
        }
        self.voice.hotkeys = bindings;

        // Participant keys share the same occupied inputs with the fixed
        // actions (P36). The UI applies "last edit wins" before saving, so a
        // stored clash means the file was edited by hand: the first entry in
        // stored order keeps the key, like the actions above.
        let mut occupied = used;
        let mut keys: Vec<String> = Vec::new();
        let mut user_hotkeys = Vec::new();
        for entry in std::mem::take(&mut self.voice.user_hotkeys) {
            if user_hotkeys.len() >= MAX_USER_HOTKEYS {
                break;
            }
            let key = entry.key.trim();
            if key.is_empty() || key.len() > 160 || keys.iter().any(|known| known == key) {
                continue;
            }
            let accelerator = migrate_accelerator(entry.accelerator.trim());
            if accelerator.is_empty() {
                continue;
            }
            let occupants = accelerator_occupants(&accelerator);
            if occupants.iter().any(|input| occupied.contains(input)) {
                continue;
            }
            occupied.extend(occupants);
            keys.push(key.to_owned());
            user_hotkeys.push(UserHotkey {
                key: key.to_owned(),
                accelerator,
                name: entry.name.trim().chars().take(64).collect(),
            });
        }
        self.voice.user_hotkeys = user_hotkeys;

        // Custom sounds: one entry per event, in bank order, with a display name
        // that cannot carry control characters. A file that is missing on disk
        // is dropped separately by `SettingsStore`, which knows the folder.
        let mut seen_events: Vec<SoundEvent> = Vec::new();
        let mut custom_sounds = Vec::new();
        for entry in std::mem::take(&mut self.voice.custom_sounds) {
            if seen_events.contains(&entry.event) {
                continue;
            }
            let name = sanitize_custom_sound_name(&entry.name);
            if name.is_empty() {
                continue;
            }
            seen_events.push(entry.event);
            custom_sounds.push(CustomSound {
                event: entry.event,
                name,
                duration_ms: entry.duration_ms.min(MAX_CUSTOM_SOUND_DURATION_MS),
            });
        }
        custom_sounds.sort_by_key(|entry| entry.event.index());
        self.voice.custom_sounds = custom_sounds;
        self
    }
}

/// Trims a display name, drops control characters and keeps at most
/// [`MAX_CUSTOM_SOUND_NAME_CHARS`] characters.
fn sanitize_custom_sound_name(name: &str) -> String {
    name.chars()
        .filter(|character| !character.is_control())
        .collect::<String>()
        .trim()
        .chars()
        .take(MAX_CUSTOM_SOUND_NAME_CHARS)
        .collect()
}

/// Drops entries whose canonical `<event>.wav` is not in `dir`.
///
/// Logs only the event id: the full path is never written anywhere. Returns
/// whether an entry was dropped.
fn drop_missing_custom_sounds(sounds: &mut Vec<CustomSound>, dir: &Path) -> bool {
    let before = sounds.len();
    sounds.retain(|entry| {
        let exists = dir.join(format!("{}.wav", entry.event.id())).is_file();
        if !exists {
            log::warn!(
                "custom sound {} has no file and was dropped",
                entry.event.id()
            );
        }
        exists
    });
    sounds.len() != before
}

/// Physical inputs one accelerator claims for the duplicate check.
///
/// Push-to-talk's implicit side buttons are deliberately not claimed: an
/// explicit mute/deafen binding on `Mouse4` wins over the default pair while
/// the engine keeps the remaining side button for push-to-talk.
fn accelerator_occupants(accelerator: &str) -> Vec<String> {
    let value = accelerator.trim();
    if value.eq_ignore_ascii_case("X1/X2") {
        vec!["mouse4".to_owned(), "mouse5".to_owned()]
    } else if value.eq_ignore_ascii_case("Mouse4") || value.eq_ignore_ascii_case("X1") {
        vec!["mouse4".to_owned()]
    } else if value.eq_ignore_ascii_case("Mouse5") || value.eq_ignore_ascii_case("X2") {
        vec!["mouse5".to_owned()]
    } else {
        vec![value.to_ascii_lowercase()]
    }
}

/// Settings on disk.
#[derive(Debug)]
pub struct SettingsStore {
    path: PathBuf,
    settings: ClientSettings,
}

impl SettingsStore {
    /// Loads `settings.json` from `dir`, importing the stage 2.4 layout and the
    /// stage 2.3.1 `profile.json` when needed. A missing or damaged file yields
    /// the defaults: a broken settings file must not prevent the client from
    /// starting.
    #[must_use]
    pub fn open(dir: &Path) -> Self {
        let path = dir.join(SETTINGS_FILE);
        let legacy = read_legacy_profile(dir);
        let (mut settings, imported) = match std::fs::read(&path) {
            Ok(data) => match parse_settings(&data) {
                Some(settings) => (settings, false),
                None => {
                    log::warn!("settings.json is damaged and will be ignored");
                    (ClientSettings::default(), false)
                }
            },
            Err(err) if err.kind() == std::io::ErrorKind::NotFound => {
                (ClientSettings::default(), legacy.is_some())
            }
            Err(err) => {
                log::warn!("could not read settings.json: {err}");
                (ClientSettings::default(), false)
            }
        };
        // A profile from stage 2.3.1 fills gaps only on the first migration;
        // after `settings.json` exists it is the single source of truth.
        let mut changed = false;
        if imported {
            if let Some(profile) = legacy {
                if settings.nickname.trim().is_empty() && !profile.nickname.trim().is_empty() {
                    settings.nickname = profile.nickname;
                    changed = true;
                }
                if profile.self_muted && !settings.self_muted {
                    settings.self_muted = true;
                    changed = true;
                }
                if profile.self_deafened && !settings.self_deafened {
                    settings.self_deafened = true;
                    changed = true;
                }
            }
        }
        let sanitized = settings.clone().sanitized();
        // Sanitising also migrates old values (a Cyrillic accelerator, a file
        // format bump). Persisting that difference keeps `settings.json` a
        // single canonical source instead of migrating again on every start.
        let normalized = sanitized != settings;
        let mut store = Self {
            path,
            settings: sanitized,
        };
        let pruned = store.prune_missing_custom_sounds();
        if (imported || changed || normalized || pruned) && !store.path.as_os_str().is_empty() {
            if let Err(err) = store.save() {
                log::warn!("could not write the migrated settings: {}", err.message);
            }
        }
        store
    }

    /// In-memory store for unit tests.
    #[must_use]
    pub fn in_memory() -> Self {
        Self {
            path: PathBuf::new(),
            settings: ClientSettings::default(),
        }
    }

    /// Current settings.
    #[must_use]
    pub fn settings(&self) -> ClientSettings {
        self.settings.clone()
    }

    /// Stored nickname, empty when the user has not chosen one.
    #[must_use]
    pub fn nickname(&self) -> &str {
        &self.settings.nickname
    }

    /// Stored self mute/deafen flags.
    #[must_use]
    pub fn voice_preferences(&self) -> VoicePreferences {
        self.settings.voice_preferences()
    }

    /// Replaces the self mute/deafen flags and writes the file.
    pub fn set_voice_preferences(&mut self, voice: VoicePreferences) -> Result<(), CoreError> {
        if self.settings.voice_preferences() == voice {
            return Ok(());
        }
        self.settings.self_muted = voice.self_muted;
        self.settings.self_deafened = voice.self_deafened;
        self.save()
    }

    /// Replaces the nickname and writes the file. The nickname is trimmed and
    /// must not be empty.
    pub fn set_nickname(&mut self, nickname: &str) -> Result<ProfileView, CoreError> {
        let nickname = nickname.trim();
        if nickname.is_empty() {
            return Err(CoreError::new(
                CoreErrorCode::InvalidRequest,
                "nickname must not be empty",
            ));
        }
        if nickname.chars().count() > 64 {
            return Err(CoreError::new(
                CoreErrorCode::InvalidRequest,
                "nickname is longer than 64 characters",
            ));
        }
        self.settings.nickname = nickname.to_owned();
        self.save()?;
        Ok(self.settings.profile())
    }

    /// Replaces and persists the settings. Returns the sanitised value.
    ///
    /// A payload from a UI bundle built before the appearance stage has no
    /// `appearance` field; the stored section is kept instead of being reset to
    /// the defaults. The same guard applies to `diagnostics` and `plugins`.
    pub fn replace(&mut self, settings: ClientSettings) -> Result<ClientSettings, CoreError> {
        let mut settings = settings;
        if !settings.appearance_provided {
            settings.appearance = self.settings.appearance.clone();
        }
        if !settings.diagnostics_provided {
            settings.diagnostics = self.settings.diagnostics;
        }
        if !settings.plugins_provided {
            settings.plugins = self.settings.plugins;
        }
        let mut settings = settings.sanitized();
        if let Some(dir) = self.custom_sounds_dir() {
            drop_missing_custom_sounds(&mut settings.voice.custom_sounds, &dir);
        }
        self.save_settings(&settings)?;
        self.settings = settings;
        Ok(self.settings())
    }

    /// The automatic update check stamp (P34), unix seconds.
    ///
    /// Owned by the shell: the daily check writes it, and a settings write from
    /// a stale UI mirror must not move it back.
    #[must_use]
    pub fn last_update_check(&self) -> Option<u64> {
        self.settings.last_update_check
    }

    /// Records one automatic update check attempt (P34).
    ///
    /// Called before the request, so an offline start or a missing manifest is
    /// not retried on every launch.
    pub fn set_last_update_check(&mut self, seconds: u64) -> Result<(), CoreError> {
        self.settings.last_update_check = Some(seconds);
        self.save()
    }

    /// The mandatory release seen last and not installed yet (P40).
    ///
    /// Owned by the shell like [`Self::last_update_check`]: a full settings
    /// write from a stale UI mirror must not drop the record and let the user
    /// past a required update.
    #[must_use]
    pub fn pending_mandatory(&self) -> Option<PendingMandatory> {
        self.settings.pending_mandatory.clone()
    }

    /// Stores or clears the pending mandatory record (P40).
    ///
    /// Written when a check announces a newer mandatory version and cleared
    /// after a successful check without one or after a successful install.
    pub fn set_pending_mandatory(
        &mut self,
        pending: Option<PendingMandatory>,
    ) -> Result<(), CoreError> {
        self.settings.pending_mandatory = pending;
        self.save()
    }

    /// Stored local sound replacements (P36).
    #[must_use]
    pub fn custom_sounds(&self) -> Vec<CustomSound> {
        self.settings.voice.custom_sounds.clone()
    }

    /// Saved per-participant volume and mute preferences (P36).
    ///
    /// Owned by [`Self::set_participant`]: the menu, a window key and a global
    /// participant key all write through it, while a whole settings save from
    /// a stale UI mirror must not rewrite the list.
    #[must_use]
    pub fn participants(&self) -> Vec<ParticipantSettings> {
        self.settings.participants.clone()
    }

    /// Stores one local sound replacement, replacing the entry of its event.
    pub fn set_custom_sound(&mut self, sound: CustomSound) -> Result<Vec<CustomSound>, CoreError> {
        let mut sounds = std::mem::take(&mut self.settings.voice.custom_sounds);
        sounds.retain(|entry| entry.event != sound.event);
        sounds.push(sound);
        self.settings.voice.custom_sounds = sounds;
        self.settings = self.settings.clone().sanitized();
        self.save()?;
        Ok(self.custom_sounds())
    }

    /// Drops the local replacement of one event, if there is one.
    pub fn remove_custom_sound(
        &mut self,
        event: SoundEvent,
    ) -> Result<Vec<CustomSound>, CoreError> {
        let before = self.settings.voice.custom_sounds.len();
        self.settings
            .voice
            .custom_sounds
            .retain(|entry| entry.event != event);
        if self.settings.voice.custom_sounds.len() != before {
            self.save()?;
        }
        Ok(self.custom_sounds())
    }

    /// Drops every local replacement.
    pub fn clear_custom_sounds(&mut self) -> Result<Vec<CustomSound>, CoreError> {
        if !self.settings.voice.custom_sounds.is_empty() {
            self.settings.voice.custom_sounds.clear();
            self.save()?;
        }
        Ok(self.custom_sounds())
    }

    /// Folder with the canonical custom files, when the store has a path.
    fn custom_sounds_dir(&self) -> Option<PathBuf> {
        let parent = self.path.parent()?;
        if parent.as_os_str().is_empty() {
            return None;
        }
        Some(parent.join("sounds").join("custom"))
    }

    /// Drops entries whose canonical file is gone, logging only the event id.
    fn prune_missing_custom_sounds(&mut self) -> bool {
        let Some(dir) = self.custom_sounds_dir() else {
            return false;
        };
        let before = self.settings.voice.custom_sounds.len();
        drop_missing_custom_sounds(&mut self.settings.voice.custom_sounds, &dir);
        self.settings.voice.custom_sounds.len() != before
    }

    /// Stores one user's volume and local mute.
    pub fn set_participant(
        &mut self,
        key: &str,
        volume: u8,
        muted: bool,
    ) -> Result<Vec<ParticipantSettings>, CoreError> {
        let volume = volume.min(200);
        let existing = self
            .settings
            .participants
            .iter_mut()
            .find(|entry| entry.key == key);
        if let Some(entry) = existing {
            entry.volume = volume;
            entry.muted = muted;
        } else {
            self.settings.participants.push(ParticipantSettings {
                key: key.to_owned(),
                volume,
                muted,
            });
        }
        self.settings = self.settings.clone().sanitized();
        self.save()?;
        Ok(self.settings.participants.clone())
    }

    /// Marks the first-run wizard as finished.
    pub fn complete_onboarding(&mut self, nickname: &str) -> Result<ClientSettings, CoreError> {
        self.settings.onboarding_complete = true;
        self.settings.nickname = nickname.to_owned();
        self.settings = self.settings.clone().sanitized();
        self.save()?;
        Ok(self.settings())
    }

    /// Shows the first-run wizard again (settings action).
    pub fn reset_onboarding(&mut self) -> Result<ClientSettings, CoreError> {
        self.settings.onboarding_complete = false;
        self.save()?;
        Ok(self.settings())
    }

    fn save(&self) -> Result<(), CoreError> {
        self.save_settings(&self.settings)
    }

    fn save_settings(&self, settings: &ClientSettings) -> Result<(), CoreError> {
        if self.path.as_os_str().is_empty() {
            return Ok(());
        }
        let data = serde_json::to_vec_pretty(settings)
            .map_err(|err| CoreError::internal(format!("encode settings.json: {err}")))?;
        if let Some(parent) = self.path.parent() {
            std::fs::create_dir_all(parent)
                .map_err(|err| CoreError::internal(format!("create app data dir: {err}")))?;
        }
        let tmp = self.path.with_extension("json.tmp");
        std::fs::write(&tmp, data)
            .map_err(|err| CoreError::internal(format!("write settings.json: {err}")))?;
        std::fs::rename(&tmp, &self.path)
            .map_err(|err| CoreError::internal(format!("replace settings.json: {err}")))
    }
}

/// Parses a settings file of either layout (stage 2.4 or unified).
///
/// The stage 2.4 file used a plain string for the gate and different names for
/// two APM switches. Rewriting it as JSON first keeps the parser simple and
/// keeps a single `ClientSettings` shape.
fn parse_settings(data: &[u8]) -> Option<ClientSettings> {
    // A file saved by an editor or an older tool may start with a UTF-8 BOM;
    // `serde_json` rejects it, and the user would lose every setting.
    let data = data.strip_prefix(&[0xEF, 0xBB, 0xBF]).unwrap_or(data);
    let mut value: Value = serde_json::from_slice(data).ok()?;
    let version = value.get("version").and_then(Value::as_u64).unwrap_or(1);
    // Version 1 is the unified layout without `appearance`; version 2 adds it
    // and versions 3 and 4 add `diagnostics` and `plugins` with safe defaults.
    // A file from a newer client is reset rather than half-read.
    if version == 0 || version > u64::from(SETTINGS_FORMAT_VERSION) {
        log::warn!("settings.json has an unknown version and will be reset");
        return None;
    }
    if let Some(voice) = value.get_mut("voice").and_then(Value::as_object_mut) {
        let legacy_gate = voice.get("gate").and_then(Value::as_str).map(str::to_owned);
        if let Some(gate) = legacy_gate {
            let threshold = voice
                .get("activationThresholdDb")
                .and_then(Value::as_f64)
                .unwrap_or(-45.0);
            let converted = match gate.as_str() {
                "pushToTalk" => serde_json::json!({ "mode": "pushToTalk" }),
                "continuous" => serde_json::json!({ "mode": "continuous" }),
                _ => serde_json::json!({
                    "mode": "voiceActivation",
                    "threshold_db": threshold,
                    "hold_ms": 300,
                }),
            };
            voice.insert("gate".to_owned(), converted);
        }
        voice.remove("activationThresholdDb");
        if let Some(processing) = voice.get_mut("processing").and_then(Value::as_object_mut) {
            if let Some(gain) = processing.remove("automaticGain") {
                processing.entry("gainControl").or_insert(gain);
            }
            if let Some(high_pass) = processing.remove("highPass") {
                processing.entry("highPassFilter").or_insert(high_pass);
            }
            if !processing.contains_key("noiseModel") {
                let noise = processing
                    .get("noiseSuppression")
                    .and_then(Value::as_bool)
                    .unwrap_or(true);
                processing.insert(
                    "noiseModel".to_owned(),
                    Value::String(if noise { "rnNoise" } else { "off" }.to_owned()),
                );
            }
        }
    }
    let mut settings: ClientSettings = serde_json::from_value(value)
        .map_err(|err| {
            log::warn!("settings.json has an invalid shape and will be ignored: {err}");
        })
        .ok()?;
    if version == 1 && !settings.appearance_provided {
        // The old theme select becomes the initial preset: a light theme is
        // paper, a dark one stays the default rostalk. Other appearance fields
        // start from their defaults.
        settings.appearance.preset = AppearancePreset::from_theme(settings.theme);
        settings.appearance.density = if settings.compact {
            AppearanceDensity::Compact
        } else {
            AppearanceDensity::Comfortable
        };
        settings.appearance_provided = true;
    }
    Some(settings)
}

/// Reads the stage 2.3.1 `profile.json` if it is present.
fn read_legacy_profile(dir: &Path) -> Option<LegacyProfile> {
    let path = dir.join(LEGACY_PROFILE_FILE);
    let data = std::fs::read(&path).ok()?;
    let data = data.strip_prefix(&[0xEF, 0xBB, 0xBF]).unwrap_or(&data);
    match serde_json::from_slice::<LegacyProfile>(data) {
        Ok(profile) => Some(profile),
        Err(err) => {
            log::warn!("profile.json is damaged and will be ignored: {err}");
            None
        }
    }
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct LegacyProfile {
    #[serde(default)]
    nickname: String,
    #[serde(default)]
    self_muted: bool,
    #[serde(default)]
    self_deafened: bool,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn defaults_enable_the_voice_profile_and_bind_ptt_to_the_side_buttons() {
        let settings = ClientSettings::default();
        assert_eq!(settings.theme, ThemePreference::Dark);
        assert_eq!(settings.appearance.preset, AppearancePreset::RosTalk);
        assert_eq!(settings.appearance.accent, AppearanceAccent::Auto);
        assert_eq!(settings.appearance.font_scale, 100);
        assert_eq!(settings.locale, LocalePreference::Ru);
        assert_eq!(settings.voice.gate, GateSettings::default());
        assert!(settings.voice.processing.echo_cancellation);
        assert_eq!(
            settings.voice.processing.noise_model,
            NoiseSuppressor::RnNoise
        );
        let ptt = settings
            .voice
            .hotkeys
            .iter()
            .find(|binding| binding.action == HotkeyAction::PushToTalk);
        assert_eq!(
            ptt.and_then(|binding| binding.accelerator.as_deref()),
            Some("X1/X2")
        );
        let palette = settings
            .voice
            .hotkeys
            .iter()
            .find(|binding| binding.action == HotkeyAction::CommandPalette);
        assert_eq!(
            palette.and_then(|binding| binding.accelerator.as_deref()),
            Some("Ctrl+K")
        );
        // Stage P25: quiet participants are leveled by default, and the
        // activation threshold survives a mode change.
        assert!(settings.voice.level_voices);
        assert_eq!(settings.voice.activation_threshold_db, -45.0);
    }

    /// Stage P25, rework: the new default applies to a record without the old
    /// field, but an explicit `levelVoices: false` from 0.3.0 is not overwritten
    /// on load or on the next save.
    #[test]
    fn an_explicit_leveling_opt_out_survives_and_a_missing_field_gets_the_default() {
        let value = serde_json::to_value(ClientSettings::default()).expect("settings json");

        let mut without = value.clone();
        without["voice"]
            .as_object_mut()
            .expect("voice object")
            .remove("levelVoices");
        let loaded: ClientSettings = serde_json::from_value(without).expect("legacy settings");
        assert!(
            loaded.voice.level_voices,
            "a record without the field must get the new default"
        );

        let mut explicit = value;
        explicit["voice"]["levelVoices"] = serde_json::json!(false);
        let loaded: ClientSettings = serde_json::from_value(explicit).expect("opt-out settings");
        assert!(
            !loaded.voice.level_voices,
            "an explicit old opt-out must survive"
        );
        assert!(!loaded.sanitized().voice.level_voices);
    }

    #[test]
    fn the_activation_threshold_survives_a_push_to_talk_round_trip() {
        let mut settings = ClientSettings::default();
        settings.voice.gate = GateSettings::VoiceActivation {
            threshold_db: -61.0,
            hold_ms: 300,
        };
        let settings = settings.sanitized();
        assert_eq!(settings.voice.activation_threshold_db, -61.0);

        // The UI switches to push-to-talk; the gate no longer carries the
        // threshold, but the separate field keeps it for the return trip.
        let mut push_to_talk = settings.clone();
        push_to_talk.voice.gate = GateSettings::PushToTalk;
        let saved = push_to_talk.sanitized();
        assert_eq!(saved.voice.activation_threshold_db, -61.0);

        let mut back = saved;
        back.voice.gate = GateSettings::VoiceActivation {
            threshold_db: -20.0,
            hold_ms: 300,
        };
        // Voice activation is the source of truth while it is active.
        let sanitized = back.sanitized();
        assert_eq!(sanitized.voice.activation_threshold_db, -20.0);
        assert!(sanitized.voice.level_voices);
    }

    #[test]
    fn cue_settings_load_from_every_layout_and_round_trip() {
        // Stage 2.4 layout: independent join/leave/mute switches.
        let legacy: CueSettings = serde_json::from_value(serde_json::json!({
            "enabled": true,
            "volume": 45,
            "join": false,
            "leave": true,
            "mute": false,
        }))
        .expect("stage 2.4 cue settings");
        assert_eq!(legacy.volume, 45);
        assert!(!legacy.channel);
        assert!(!legacy.microphone);
        assert!(!legacy.push_to_talk);

        // A file with only the master switch fills every group with defaults.
        let sparse: CueSettings =
            serde_json::from_value(serde_json::json!({ "enabled": false })).expect("sparse");
        assert!(!sparse.enabled);
        assert!(sparse.channel && sparse.streams && sparse.connection);
        assert!(!sparse.push_to_talk);

        // The current layout survives a write and a read.
        let current = CueSettings {
            enabled: true,
            volume: 80,
            channel: true,
            microphone: false,
            sound: true,
            streams: false,
            messages: true,
            mentions: false,
            connection: true,
            push_to_talk: true,
        };
        let json = serde_json::to_value(current).expect("json");
        let restored: CueSettings = serde_json::from_value(json).expect("round trip");
        assert_eq!(restored, current);
    }

    #[test]
    fn the_mention_switch_follows_the_old_message_switch() {
        // Stage P36 splits tags out of `messages`. Files written before the
        // split have no `mentions`: they inherit `messages`, so a user who
        // turned message cues off does not get tags on the next start.
        let read = |value: serde_json::Value| -> CueSettings {
            serde_json::from_value(value).expect("cue settings")
        };
        let messages_off = read(serde_json::json!({ "messages": false }));
        assert!(!messages_off.messages);
        assert!(!messages_off.mentions);

        let messages_on = read(serde_json::json!({ "messages": true }));
        assert!(messages_on.messages);
        assert!(messages_on.mentions);

        // A file without either key is a fresh install: both are on.
        let fresh = read(serde_json::json!({ "volume": 70 }));
        assert!(fresh.messages);
        assert!(fresh.mentions);

        // An explicit new key wins over the inherited value.
        let explicit = read(serde_json::json!({ "messages": false, "mentions": true }));
        assert!(!explicit.messages);
        assert!(explicit.mentions);
    }

    #[test]
    fn the_retired_sound_set_key_is_ignored_and_not_written_back() {
        // Stage P34 shipped one sound bank; `"set"` from P10 files must keep
        // loading and must not come back on the next write.
        let dir = tempfile::tempdir().expect("tempdir");
        let mut value = serde_json::to_value(ClientSettings::default()).expect("json");
        value["voice"]["sounds"]["set"] = serde_json::json!("bright");
        value["voice"]["sounds"]["volume"] = serde_json::json!(35);
        std::fs::write(
            dir.path().join(SETTINGS_FILE),
            serde_json::to_vec(&value).expect("json"),
        )
        .expect("write");

        let mut store = SettingsStore::open(dir.path());
        let settings = store.settings();
        assert_eq!(settings.voice.sounds.volume, 35);
        assert!(settings.voice.sounds.channel);

        let mut changed = settings;
        changed.voice.sounds.volume = 45;
        let saved = store.replace(changed).expect("save");
        assert_eq!(saved.voice.sounds.volume, 45);
        let written = std::fs::read(dir.path().join(SETTINGS_FILE)).expect("read");
        let written: Value = serde_json::from_slice(&written).expect("json");
        assert!(
            written["voice"]["sounds"].get("set").is_none(),
            "the retired key came back: {written}"
        );
    }

    #[test]
    fn mute_channel_is_the_seventh_action_without_a_default_key() {
        assert_eq!(HotkeyAction::all().len(), 7);
        assert_eq!(HotkeyAction::MuteChannel.id(), "muteChannel");
        let defaults = ClientSettings::default();
        let mute_channel = defaults
            .voice
            .hotkeys
            .iter()
            .find(|binding| binding.action == HotkeyAction::MuteChannel)
            .expect("mute channel action");
        assert_eq!(
            mute_channel.accelerator, None,
            "no new key is captured without the user's decision"
        );

        // A file written before P36 has no `muteChannel`: it gains an unbound
        // entry and does not lose or move the existing bindings.
        let mut value = serde_json::to_value(ClientSettings::default()).expect("json");
        let hotkeys = value["voice"]["hotkeys"]
            .as_array_mut()
            .expect("hotkeys array");
        hotkeys.retain(|binding| binding["action"] != "muteChannel");
        let loaded: ClientSettings = serde_json::from_value(value).expect("old settings");
        let sanitized = loaded.sanitized();
        let restored = sanitized
            .voice
            .hotkeys
            .iter()
            .find(|binding| binding.action == HotkeyAction::MuteChannel)
            .expect("restored action");
        assert_eq!(restored.accelerator, None);
        assert_eq!(
            sanitized
                .voice
                .hotkeys
                .iter()
                .find(|binding| binding.action == HotkeyAction::ToggleMute)
                .and_then(|binding| binding.accelerator.as_deref()),
            Some("Ctrl+Shift+M")
        );
    }

    #[test]
    fn a_duplicate_mute_channel_key_is_rejected_in_favour_of_the_earlier_action() {
        let mut settings = ClientSettings::default();
        settings.voice.hotkeys = vec![
            HotkeyBinding {
                action: HotkeyAction::MuteChannel,
                accelerator: Some("F9".to_owned()),
            },
            HotkeyBinding {
                action: HotkeyAction::ToggleMute,
                accelerator: Some("F9".to_owned()),
            },
        ];
        let settings = settings.sanitized();
        let toggle_mute = settings
            .voice
            .hotkeys
            .iter()
            .find(|binding| binding.action == HotkeyAction::ToggleMute)
            .expect("mute");
        let mute_channel = settings
            .voice
            .hotkeys
            .iter()
            .find(|binding| binding.action == HotkeyAction::MuteChannel)
            .expect("channel mute");
        // The order shown in the settings window decides: toggle mute comes
        // before mute-all and keeps the key.
        assert_eq!(toggle_mute.accelerator.as_deref(), Some("F9"));
        assert_eq!(mute_channel.accelerator, None);
    }

    #[test]
    fn values_are_clamped_and_hotkey_conflicts_are_resolved() {
        let mut settings = ClientSettings::default();
        settings.voice.output_volume = 250;
        settings.voice.gate = GateSettings::VoiceActivation {
            threshold_db: -300.0,
            hold_ms: 9_999,
        };
        settings.voice.hotkeys = vec![
            HotkeyBinding {
                action: HotkeyAction::PushToTalk,
                accelerator: Some("F8".to_owned()),
            },
            HotkeyBinding {
                action: HotkeyAction::ToggleMute,
                accelerator: Some("f8".to_owned()),
            },
        ];
        let settings = settings.sanitized();
        assert_eq!(settings.voice.output_volume, 200);
        match settings.voice.gate {
            GateSettings::VoiceActivation {
                threshold_db,
                hold_ms,
            } => {
                assert_eq!(threshold_db, -80.0);
                assert_eq!(hold_ms, 2_000);
            }
            other => panic!("unexpected gate {other:?}"),
        }
        // Every action is present exactly once.
        assert_eq!(settings.voice.hotkeys.len(), HotkeyAction::all().len());
        let bindings: Vec<_> = settings
            .voice
            .hotkeys
            .iter()
            .filter(|binding| binding.accelerator.as_deref() == Some("F8"))
            .collect();
        assert_eq!(bindings.len(), 1);
        assert_eq!(bindings[0].action, HotkeyAction::PushToTalk);
    }

    #[test]
    fn the_side_button_pair_conflicts_with_a_single_side_button() {
        let mut settings = ClientSettings::default();
        settings.voice.hotkeys = vec![
            HotkeyBinding {
                action: HotkeyAction::PushToTalk,
                accelerator: Some("X1/X2".to_owned()),
            },
            HotkeyBinding {
                action: HotkeyAction::ToggleMute,
                accelerator: Some("Mouse4".to_owned()),
            },
        ];
        let settings = settings.sanitized();
        let mute = settings
            .voice
            .hotkeys
            .iter()
            .find(|binding| binding.action == HotkeyAction::ToggleMute)
            .expect("mute");
        // Push-to-talk comes first and keeps the pair; the editor rewrites the
        // pair to the remaining button when the user assigns the other one.
        assert_eq!(mute.accelerator, None);
    }

    #[test]
    fn an_explicit_side_button_survives_a_keyboard_push_to_talk() {
        let mut settings = ClientSettings::default();
        settings.voice.hotkeys = vec![
            HotkeyBinding {
                action: HotkeyAction::PushToTalk,
                accelerator: Some("V".to_owned()),
            },
            HotkeyBinding {
                action: HotkeyAction::ToggleMute,
                accelerator: Some("Mouse4".to_owned()),
            },
        ];
        let settings = settings.sanitized();
        let mute = settings
            .voice
            .hotkeys
            .iter()
            .find(|binding| binding.action == HotkeyAction::ToggleMute)
            .expect("mute");
        assert_eq!(mute.accelerator.as_deref(), Some("Mouse4"));
    }

    /// The occupied-input dictionary must agree with the UI's
    /// `acceleratorOccupants`; both sides feed the same conflict rule.
    #[test]
    fn the_occupied_input_dictionary_matches_the_ui_vectors() {
        assert_eq!(accelerator_occupants("F9"), vec!["f9".to_owned()]);
        assert_eq!(
            accelerator_occupants("Ctrl+Shift+M"),
            vec!["ctrl+shift+m".to_owned()]
        );
        assert_eq!(accelerator_occupants("Mouse4"), vec!["mouse4".to_owned()]);
        assert_eq!(accelerator_occupants("X1"), vec!["mouse4".to_owned()]);
        assert_eq!(accelerator_occupants("Mouse5"), vec!["mouse5".to_owned()]);
        assert_eq!(accelerator_occupants("X2"), vec!["mouse5".to_owned()]);
        assert_eq!(
            accelerator_occupants("X1/X2"),
            vec!["mouse4".to_owned(), "mouse5".to_owned()]
        );
    }

    #[test]
    fn participant_keys_are_limited_to_32_in_stored_order() {
        let mut settings = ClientSettings::default();
        settings.voice.user_hotkeys = (0..40)
            .map(|index| UserHotkey {
                key: format!("srv:{index}"),
                accelerator: format!("Ctrl+Alt+{index}"),
                name: format!("User {index}"),
            })
            .collect();
        let settings = settings.sanitized();
        assert_eq!(settings.voice.user_hotkeys.len(), MAX_USER_HOTKEYS);
        assert_eq!(MAX_USER_HOTKEYS, 32);
        assert_eq!(settings.voice.user_hotkeys[0].key, "srv:0");
        assert_eq!(settings.voice.user_hotkeys[31].key, "srv:31");
    }

    #[test]
    fn participant_keys_drop_duplicates_and_trim_the_name() {
        let mut settings = ClientSettings::default();
        settings.voice.user_hotkeys = vec![
            UserHotkey {
                key: "srv:2".to_owned(),
                accelerator: "Ctrl+Alt+2".to_owned(),
                name: "  Anya  ".to_owned(),
            },
            // The same person twice: the first entry keeps the key.
            UserHotkey {
                key: "srv:2".to_owned(),
                accelerator: "Ctrl+Alt+3".to_owned(),
                name: "Anya again".to_owned(),
            },
            // Empty key and empty accelerator are not assignments.
            UserHotkey {
                key: "   ".to_owned(),
                accelerator: "Ctrl+Alt+4".to_owned(),
                name: "Nobody".to_owned(),
            },
            UserHotkey {
                key: "srv:5".to_owned(),
                accelerator: "  ".to_owned(),
                name: "Ghost".to_owned(),
            },
            UserHotkey {
                key: "srv:6".to_owned(),
                accelerator: "Ctrl+Alt+6".to_owned(),
                name: "x".repeat(70),
            },
        ];
        let settings = settings.sanitized();
        assert_eq!(settings.voice.user_hotkeys.len(), 2);
        assert_eq!(settings.voice.user_hotkeys[0].key, "srv:2");
        assert_eq!(settings.voice.user_hotkeys[0].accelerator, "Ctrl+Alt+2");
        assert_eq!(settings.voice.user_hotkeys[0].name, "Anya");
        assert_eq!(settings.voice.user_hotkeys[1].name.chars().count(), 64);
    }

    #[test]
    fn participant_keys_cannot_take_a_fixed_action_or_each_other_input() {
        let mut settings = ClientSettings::default();
        settings.voice.hotkeys = vec![
            // A keyboard push-to-talk frees both side buttons.
            HotkeyBinding {
                action: HotkeyAction::PushToTalk,
                accelerator: Some("V".to_owned()),
            },
            HotkeyBinding {
                action: HotkeyAction::ToggleMute,
                accelerator: Some("F9".to_owned()),
            },
        ];
        settings.voice.user_hotkeys = vec![
            UserHotkey {
                key: "srv:1".to_owned(),
                accelerator: "F9".to_owned(),
                name: "Taken".to_owned(),
            },
            UserHotkey {
                key: "srv:2".to_owned(),
                accelerator: "Mouse4".to_owned(),
                name: "Freed".to_owned(),
            },
            UserHotkey {
                key: "srv:3".to_owned(),
                accelerator: "Ctrl+Я".to_owned(),
                name: "Migrated".to_owned(),
            },
            // Two participants on one key: the first in stored order wins.
            UserHotkey {
                key: "srv:4".to_owned(),
                accelerator: "Ctrl+Z".to_owned(),
                name: "Winner".to_owned(),
            },
            UserHotkey {
                key: "srv:5".to_owned(),
                accelerator: "Mouse5".to_owned(),
                name: "Pair".to_owned(),
            },
            UserHotkey {
                key: "srv:6".to_owned(),
                accelerator: "X1/X2".to_owned(),
                name: "Loser".to_owned(),
            },
        ];
        let settings = settings.sanitized();
        let accelerators: Vec<_> = settings
            .voice
            .user_hotkeys
            .iter()
            .map(|entry| (entry.key.as_str(), entry.accelerator.as_str()))
            .collect();
        assert_eq!(
            accelerators,
            vec![
                // `Ctrl+Я` is the physical `Ctrl+Z`, so the later entry loses.
                ("srv:2", "Mouse4"),
                ("srv:3", "Ctrl+Z"),
                ("srv:5", "Mouse5"),
            ]
        );
    }

    #[test]
    fn a_settings_file_without_participant_keys_reads_as_empty() {
        let mut value = serde_json::to_value(ClientSettings::default()).expect("settings json");
        value["voice"]
            .as_object_mut()
            .expect("voice object")
            .remove("userHotkeys");
        let loaded: ClientSettings = serde_json::from_value(value).expect("legacy settings");
        assert!(loaded.voice.user_hotkeys.is_empty());

        let saved = serde_json::to_value(loaded).expect("json");
        assert_eq!(saved["voice"]["userHotkeys"], serde_json::json!([]));
    }

    #[test]
    fn background_keyboard_is_on_by_default_and_drops_the_old_opt_in() {
        // P34: combinations work in the background without a separate opt-in.
        let defaults = ClientSettings::default();
        assert!(defaults.voice.background_keyboard);

        let mut disabled = ClientSettings::default();
        disabled.voice.background_keyboard = false;
        let json = serde_json::to_value(&disabled).expect("json");
        assert!(json["voice"].get("backgroundHotkeys").is_none());
        let restored: ClientSettings = serde_json::from_value(json).expect("round trip");
        assert!(!restored.voice.background_keyboard);

        // A settings file written before P34 has only `backgroundHotkeys`. The
        // old key is ignored on purpose: it silenced combinations alone, so a
        // stored `false` now means "capture", and the next save drops it.
        let mut old = serde_json::to_value(ClientSettings::default()).expect("json");
        let voice = old["voice"].as_object_mut().expect("voice object");
        voice.insert(
            "backgroundHotkeys".to_owned(),
            serde_json::Value::Bool(false),
        );
        voice.remove("backgroundKeyboard");
        let restored: ClientSettings = serde_json::from_value(old).expect("old settings");
        assert!(restored.voice.background_keyboard);
        let resaved = serde_json::to_value(&restored).expect("json");
        assert!(resaved["voice"].get("backgroundHotkeys").is_none());
        assert_eq!(
            resaved["voice"]["backgroundKeyboard"],
            serde_json::Value::Bool(true)
        );
    }

    #[test]
    fn settings_survive_a_restart() {
        let dir = tempfile::tempdir().expect("tempdir");
        let mut store = SettingsStore::open(dir.path());
        let mut settings = store.settings();
        settings.appearance.preset = AppearancePreset::Paper;
        settings.appearance.density = AppearanceDensity::Compact;
        settings.locale = LocalePreference::En;
        settings.close_to_tray = false;
        settings.nickname = "  Alice  ".to_owned();
        settings.voice.output_volume = 140;
        settings.voice.gate = GateSettings::PushToTalk;
        settings.self_muted = true;
        store.replace(settings).expect("save");
        store
            .set_participant("server:7", 175, true)
            .expect("participant");
        store.complete_onboarding("Alice").expect("onboarding");

        let reopened = SettingsStore::open(dir.path());
        let settings = reopened.settings();
        assert_eq!(settings.theme, ThemePreference::Light);
        assert_eq!(settings.locale, LocalePreference::En);
        assert!(settings.compact);
        assert!(!settings.close_to_tray);
        assert_eq!(settings.nickname, "Alice");
        assert_eq!(settings.voice.output_volume, 140);
        assert_eq!(settings.voice.gate, GateSettings::PushToTalk);
        assert!(settings.self_muted);
        assert!(settings.onboarding_complete);
        assert_eq!(settings.participant("server:7"), (175, true));
    }

    #[test]
    fn a_version_5_file_with_the_retired_gif_section_still_loads() {
        let dir = tempfile::tempdir().expect("tempdir");
        let mut store = SettingsStore::open(dir.path());
        let mut settings = store.settings();
        settings.nickname = "Alice".to_owned();
        settings.appearance.preset = AppearancePreset::Paper;
        store.replace(settings).expect("save");

        // A P36 file carried the local catalogue switch and its installation
        // id. P37 moved the catalogue to the server, so the section is unknown
        // now: serde ignores it and the next write drops it.
        let path = dir.path().join("settings.json");
        let mut value: Value =
            serde_json::from_slice(&std::fs::read(&path).expect("read")).expect("json");
        value["gif"] = serde_json::json!({
            "enabled": true,
            "installId": "01234567-89ab-4cde-8f01-23456789abcd",
        });
        std::fs::write(&path, serde_json::to_vec_pretty(&value).expect("json")).expect("write");

        let mut reopened = SettingsStore::open(dir.path());
        let loaded = reopened.settings();
        assert_eq!(loaded.version, SETTINGS_FORMAT_VERSION);
        assert_eq!(loaded.nickname, "Alice");
        assert_eq!(loaded.theme, ThemePreference::Light);

        reopened
            .replace(loaded.clone())
            .expect("rewrite drops the section");
        let stored: Value =
            serde_json::from_slice(&std::fs::read(&path).expect("read")).expect("json");
        assert!(stored.get("gif").is_none(), "{stored}");
        assert_eq!(stored["nickname"], Value::from("Alice"));
        assert_eq!(SettingsStore::open(dir.path()).settings(), loaded);
    }

    #[test]
    fn a_file_without_the_gif_section_loads() {
        let dir = tempfile::tempdir().expect("tempdir");
        let mut store = SettingsStore::open(dir.path());
        let mut settings = store.settings();
        settings.nickname = "Bob".to_owned();
        store.replace(settings).expect("save");

        let path = dir.path().join("settings.json");
        let stored: Value =
            serde_json::from_slice(&std::fs::read(&path).expect("read")).expect("json");
        assert!(stored.get("gif").is_none(), "{stored}");
        assert_eq!(SettingsStore::open(dir.path()).settings().nickname, "Bob");
    }

    #[test]
    fn an_old_settings_file_without_music_gets_volume_70_and_ducking_on() {
        let dir = tempfile::tempdir().expect("tempdir");
        let mut value = serde_json::to_value(ClientSettings::default()).expect("json");
        // A file written before P41 has no `voice.music` object at all.
        value["version"] = Value::from(4);
        let voice = value["voice"].as_object_mut().expect("voice object");
        assert!(voice.remove("music").is_some());
        std::fs::write(
            dir.path().join(SETTINGS_FILE),
            serde_json::to_vec(&value).expect("json"),
        )
        .expect("write");

        let settings = SettingsStore::open(dir.path()).settings();
        assert_eq!(settings.version, SETTINGS_FORMAT_VERSION);
        assert_eq!(settings.voice.music.volume, 70);
        assert!(settings.voice.music.ducking);
    }

    #[test]
    fn music_volume_is_clamped_and_ducking_is_kept() {
        let mut settings = ClientSettings::default();
        settings.voice.music = MusicSettings {
            volume: 255,
            ducking: false,
            listener_consent: MusicConsent::Declined,
        };
        let settings = settings.sanitized();
        assert_eq!(settings.voice.music.volume, 100);
        assert!(!settings.voice.music.ducking);
    }

    #[test]
    fn music_consent_defaults_to_unset_and_round_trips() {
        let dir = tempfile::tempdir().expect("tempdir");
        let mut value = serde_json::to_value(ClientSettings::default()).expect("json");
        value["voice"]["music"]
            .as_object_mut()
            .expect("music object")
            .remove("listenerConsent");
        std::fs::write(
            dir.path().join(SETTINGS_FILE),
            serde_json::to_vec(&value).expect("json"),
        )
        .expect("write");

        let settings = SettingsStore::open(dir.path()).settings();
        assert_eq!(settings.voice.music.listener_consent, MusicConsent::Unset);

        let mut store = SettingsStore::open(dir.path());
        let mut declined = store.settings();
        declined.voice.music.listener_consent = MusicConsent::Declined;
        store.replace(declined).expect("save");
        assert_eq!(
            SettingsStore::open(dir.path())
                .settings()
                .voice
                .music
                .listener_consent,
            MusicConsent::Declined
        );
    }

    #[test]
    fn a_version_6_file_is_still_reset() {
        let dir = tempfile::tempdir().expect("tempdir");
        let mut value = serde_json::to_value(ClientSettings::default()).expect("json");
        value["version"] = Value::from(SETTINGS_FORMAT_VERSION + 1);
        value["nickname"] = Value::from("From the future");
        std::fs::write(
            dir.path().join(SETTINGS_FILE),
            serde_json::to_vec(&value).expect("json"),
        )
        .expect("write");

        let settings = SettingsStore::open(dir.path()).settings();
        assert!(settings.nickname.is_empty());
        assert_eq!(settings.version, SETTINGS_FORMAT_VERSION);
        assert!(!settings.autostart);
    }

    #[test]
    fn update_source_is_trimmed_and_autostart_defaults_off() {
        let settings = ClientSettings::default();
        assert!(settings.update_source.is_none());
        assert!(!settings.autostart);

        let settings = ClientSettings {
            update_source: Some("  https://updates.example/rostalk/latest.json  ".to_owned()),
            autostart: true,
            ..ClientSettings::default()
        };
        let settings = settings.sanitized();
        assert_eq!(
            settings.update_source.as_deref(),
            Some("https://updates.example/rostalk/latest.json")
        );
        assert!(settings.autostart);

        let settings = ClientSettings {
            update_source: Some("   ".to_owned()),
            ..ClientSettings::default()
        };
        assert!(settings.sanitized().update_source.is_none());
    }

    #[test]
    fn last_update_check_round_trips_and_defaults_to_none() {
        assert!(ClientSettings::default().last_update_check.is_none());

        // A file written before P34 has no key at all; it reads as "never
        // checked" instead of failing or resetting the other settings.
        let mut value = serde_json::to_value(ClientSettings::default()).expect("json");
        assert!(value
            .as_object_mut()
            .expect("object")
            .remove("lastUpdateCheck")
            .is_some());
        let legacy: ClientSettings = serde_json::from_value(value).expect("legacy file");
        assert!(legacy.last_update_check.is_none());

        let dir = tempfile::tempdir().expect("tempdir");
        let mut store = SettingsStore::open(dir.path());
        // The shell's own path: nothing else may move the stamp.
        store.set_last_update_check(1_800_000_000).expect("stamp");
        assert_eq!(store.last_update_check(), Some(1_800_000_000));

        let reopened = SettingsStore::open(dir.path());
        assert_eq!(reopened.settings().last_update_check, Some(1_800_000_000));
    }

    #[test]
    fn pending_mandatory_round_trips_and_defaults_to_none() {
        assert!(ClientSettings::default().pending_mandatory.is_none());

        // A file written before P40 has no key at all; it reads as "nothing
        // pending" instead of failing or resetting the other settings.
        let mut value = serde_json::to_value(ClientSettings::default()).expect("json");
        assert!(value
            .as_object_mut()
            .expect("object")
            .remove("pendingMandatory")
            .is_some());
        let legacy: ClientSettings = serde_json::from_value(value).expect("legacy file");
        assert!(legacy.pending_mandatory.is_none());

        let dir = tempfile::tempdir().expect("tempdir");
        let mut store = SettingsStore::open(dir.path());
        let pending = PendingMandatory {
            version: "0.6.0".to_owned(),
            seen_at: 1_800_000_000,
        };
        // The shell's own path: nothing else may move the record.
        store
            .set_pending_mandatory(Some(pending.clone()))
            .expect("record");
        assert_eq!(store.pending_mandatory(), Some(pending.clone()));

        let reopened = SettingsStore::open(dir.path());
        assert_eq!(reopened.settings().pending_mandatory, Some(pending));

        // An empty announcement cannot become a permanent block.
        let mut store = SettingsStore::open(dir.path());
        let mut settings = store.settings();
        settings.pending_mandatory = Some(PendingMandatory {
            version: "   ".to_owned(),
            seen_at: 1_800_000_000,
        });
        let saved = store.replace(settings).expect("save");
        assert!(saved.pending_mandatory.is_none());
    }

    #[test]
    fn a_damaged_file_falls_back_to_defaults() {
        let dir = tempfile::tempdir().expect("tempdir");
        std::fs::write(dir.path().join(SETTINGS_FILE), b"{ not json").expect("write");
        let store = SettingsStore::open(dir.path());
        assert_eq!(store.settings(), ClientSettings::default());
    }

    #[test]
    fn economy_mode_defaults_on_and_clamps_its_minutes() {
        assert!(ClientSettings::default().economy_mode);
        assert_eq!(ClientSettings::default().economy_mode_idle_minutes, 5);

        let mut store = SettingsStore::in_memory();
        let mut settings = store.settings();
        settings.economy_mode = false;
        settings.economy_mode_idle_minutes = 0;
        let saved = store.replace(settings).expect("save");
        assert!(!saved.economy_mode);
        assert_eq!(saved.economy_mode_idle_minutes, 1);

        let mut settings = saved;
        settings.economy_mode_idle_minutes = 999;
        let saved = store.replace(settings).expect("save high");
        assert_eq!(saved.economy_mode_idle_minutes, 240);
    }

    #[test]
    fn the_stage_2_4_layout_without_economy_fields_gets_the_defaults() {
        let dir = tempfile::tempdir().expect("tempdir");
        let legacy = serde_json::json!({
            "version": 1,
            "theme": "dark",
            "locale": "ru",
            "compact": false,
            "closeToTray": true,
            "onboardingComplete": true,
            "nickname": "Alice",
            "defaultChannelId": null,
            "selfMuted": false,
            "selfDeafened": false,
            "voice": serde_json::to_value(VoiceSettings::default()).expect("voice"),
            "participants": []
        });
        std::fs::write(
            dir.path().join(SETTINGS_FILE),
            serde_json::to_vec(&legacy).expect("json"),
        )
        .expect("write");
        let store = SettingsStore::open(dir.path());
        let settings = store.settings();
        assert_eq!(settings.nickname, "Alice");
        assert!(settings.economy_mode);
        assert_eq!(settings.economy_mode_idle_minutes, 5);
        // The member pane did not exist before P8; a wide window shows it.
        assert!(settings.members_pane_open);
    }

    #[test]
    fn the_member_pane_visibility_survives_a_restart() {
        assert!(ClientSettings::default().members_pane_open);
        let mut store = SettingsStore::in_memory();
        let mut settings = store.settings();
        settings.members_pane_open = false;
        let saved = store.replace(settings).expect("save");
        assert!(!saved.members_pane_open);
        assert!(!store.settings().members_pane_open);
    }

    #[test]
    fn participant_volume_is_clamped_and_replaced() {
        let mut store = SettingsStore::in_memory();
        store.set_participant("a:1", 240, false).expect("first");
        let list = store.set_participant("a:1", 20, true).expect("second");
        assert_eq!(list.len(), 1);
        assert_eq!(list[0].volume, 20);
        assert!(list[0].muted);
    }

    #[test]
    fn the_stage_2_4_settings_layout_is_migrated() {
        let dir = tempfile::tempdir().expect("tempdir");
        // `defaultChannelId` is a retired key: the file still loads, the value
        // is ignored (P34 removed auto-join), and saving does not write it back.
        let legacy = serde_json::json!({
            "version": 1,
            "theme": "light",
            "locale": "en",
            "compact": true,
            "closeToTray": false,
            "onboardingComplete": true,
            "nickname": "Alice",
            "defaultChannelId": 7,
            "voice": {
                "inputDevice": "mic-1",
                "outputDevice": "spk-1",
                "gate": "voiceActivation",
                "activationThresholdDb": -37,
                "processing": {
                    "echoCancellation": true,
                    "noiseSuppression": true,
                    "automaticGain": false,
                    "highPass": true
                },
                "outputVolume": 130,
                "sounds": { "enabled": true, "volume": 50, "join": true, "leave": false, "mute": true },
                "hotkeys": []
            },
            "participants": [{ "key": "s:1", "volume": 150, "muted": false }]
        });
        let mut bytes = vec![0xEF, 0xBB, 0xBF];
        bytes.extend(serde_json::to_vec(&legacy).expect("json"));
        std::fs::write(dir.path().join(SETTINGS_FILE), bytes).expect("write");

        let settings = SettingsStore::open(dir.path()).settings();
        assert_eq!(settings.theme, ThemePreference::Light);
        assert_eq!(settings.appearance.preset, AppearancePreset::Paper);
        assert_eq!(settings.locale, LocalePreference::En);
        assert!(settings.compact);
        assert_eq!(settings.nickname, "Alice");
        assert_eq!(settings.voice.input_device.as_deref(), Some("mic-1"));
        assert_eq!(settings.voice.output_volume, 130);
        assert_eq!(
            settings.voice.gate,
            GateSettings::VoiceActivation {
                threshold_db: -37.0,
                hold_ms: 300
            }
        );
        assert_eq!(
            settings.voice.processing.noise_model,
            NoiseSuppressor::RnNoise
        );
        assert!(!settings.voice.processing.gain_control);
        assert!(settings.voice.processing.high_pass_filter);
        // Stage 2.4 cue switches become P10 groups: a disabled `leave` keeps
        // the whole channel group off, `mute` maps to the microphone group.
        assert_eq!(settings.voice.sounds.volume, 50);
        assert!(!settings.voice.sounds.channel);
        assert!(settings.voice.sounds.microphone);
        assert!(!settings.voice.sounds.push_to_talk);
        assert_eq!(settings.participant("s:1"), (150, false));

        // The retired key is not written back after a save.
        let saved = serde_json::to_value(&settings).expect("json");
        assert!(saved.get("defaultChannelId").is_none());
    }

    #[test]
    fn retired_preset_and_feed_patterns_are_migrated() {
        let mut settings = ClientSettings::default();
        settings.appearance.preset = AppearancePreset::Graphite;
        settings.appearance.chat_background = ChatBackground::Grid;
        let settings = settings.sanitized();
        assert_eq!(settings.appearance.preset, AppearancePreset::RosTalk);
        assert_eq!(settings.appearance.chat_background, ChatBackground::None);
        assert_eq!(settings.theme, ThemePreference::Dark);

        // A file written by an older build loads and is migrated on open.
        let dir = tempfile::tempdir().expect("tempdir");
        let mut store = SettingsStore::open(dir.path());
        let mut value = serde_json::to_value(store.settings()).expect("json");
        value["appearance"]["preset"] = serde_json::json!("graphite");
        value["appearance"]["chatBackground"] = serde_json::json!("dots");
        let payload: ClientSettings = serde_json::from_value(value).expect("payload");
        let saved = store.replace(payload).expect("replace");
        assert_eq!(saved.appearance.preset, AppearancePreset::RosTalk);
        assert_eq!(saved.appearance.chat_background, ChatBackground::None);
    }

    #[test]
    fn preset_saved_before_the_rename_still_loads() {
        // ADR 0033: settings.json written as "Hearth" stores the warm preset as
        // "hearth"; new files store "rostalk", which the UI expects.
        let preset: AppearancePreset = serde_json::from_str("\"hearth\"").expect("legacy");
        assert_eq!(preset, AppearancePreset::RosTalk);
        assert_eq!(
            serde_json::to_string(&AppearancePreset::RosTalk).expect("json"),
            "\"rostalk\""
        );
    }

    #[test]
    fn appearance_is_derived_and_font_scale_is_snapped() {
        let mut settings = ClientSettings::default();
        settings.appearance.preset = AppearancePreset::Paper;
        settings.appearance.density = AppearanceDensity::Compact;
        settings.appearance.font_scale = 116;
        let mut settings = settings.sanitized();
        assert_eq!(settings.theme, ThemePreference::Light);
        assert!(settings.compact);
        assert_eq!(settings.appearance.font_scale, 112);

        settings.appearance.preset = AppearancePreset::Amoled;
        settings.appearance.density = AppearanceDensity::Comfortable;
        let settings = settings.sanitized();
        assert_eq!(settings.theme, ThemePreference::Dark);
        assert!(!settings.compact);
    }

    #[test]
    fn new_presets_round_trip_and_map_to_their_theme() {
        let cases = [
            (
                AppearancePreset::Midnight,
                "midnight",
                ThemePreference::Dark,
            ),
            (AppearancePreset::Frost, "frost", ThemePreference::Light),
            (AppearancePreset::NewYear, "newyear", ThemePreference::Dark),
        ];
        for (preset, name, theme) in cases {
            let json = serde_json::to_string(&preset).expect("json");
            assert_eq!(json, format!("\"{name}\""));
            let parsed: AppearancePreset = serde_json::from_str(&json).expect("parse");
            assert_eq!(parsed, preset);
            assert_eq!(preset.theme(), theme, "{name}");
        }
    }

    #[test]
    fn an_unknown_preset_falls_back_without_losing_the_rest() {
        // A file written by a newer client selects a preset this build has no
        // tokens for. Only the preset falls back; the other settings survive.
        let mut value = serde_json::to_value(ClientSettings::default()).expect("json");
        value["appearance"]["preset"] = serde_json::json!("solar");
        value["appearance"]["accent"] = serde_json::json!("ice");
        value["appearance"]["density"] = serde_json::json!("compact");
        value["locale"] = serde_json::json!("en");
        value["nickname"] = serde_json::json!("Alice");
        let settings: ClientSettings = serde_json::from_value(value).expect("payload");
        assert_eq!(settings.appearance.preset, AppearancePreset::RosTalk);
        assert_eq!(settings.appearance.accent, AppearanceAccent::Ice);
        assert_eq!(settings.appearance.density, AppearanceDensity::Compact);
        assert_eq!(settings.locale, LocalePreference::En);
        assert_eq!(settings.nickname, "Alice");

        // The same guard keeps the file loadable through `parse_settings`.
        let dir = tempfile::tempdir().expect("tempdir");
        let mut store = SettingsStore::open(dir.path());
        let mut value = serde_json::to_value(store.settings()).expect("json");
        value["appearance"]["preset"] = serde_json::json!("solar");
        store
            .replace(serde_json::from_value(value).expect("parse the newer file"))
            .expect("save");
        assert_eq!(
            SettingsStore::open(dir.path()).settings().appearance.preset,
            AppearancePreset::RosTalk
        );
    }

    #[test]
    fn diagnostics_defaults_to_undecided_and_survives_a_restart() {
        assert_eq!(
            ClientSettings::default().diagnostics.consent,
            DiagnosticsConsent::Undecided
        );
        let dir = tempfile::tempdir().expect("tempdir");
        let mut store = SettingsStore::open(dir.path());
        let mut settings = store.settings();
        settings.diagnostics.consent = DiagnosticsConsent::Granted;
        store.replace(settings).expect("save consent");

        let reopened = SettingsStore::open(dir.path()).settings();
        assert_eq!(reopened.diagnostics.consent, DiagnosticsConsent::Granted);
        assert_eq!(reopened.version, SETTINGS_FORMAT_VERSION);
    }

    #[test]
    fn a_version_2_file_gets_undecided_diagnostics() {
        let dir = tempfile::tempdir().expect("tempdir");
        let mut value = serde_json::to_value(ClientSettings::default()).expect("json");
        let object = value.as_object_mut().expect("object");
        object.insert("version".to_owned(), Value::from(2));
        object.remove("diagnostics");
        std::fs::write(
            dir.path().join(SETTINGS_FILE),
            serde_json::to_vec(&value).expect("json"),
        )
        .expect("write");

        let settings = SettingsStore::open(dir.path()).settings();
        assert_eq!(
            settings.diagnostics.consent,
            DiagnosticsConsent::Undecided,
            "an old file must never imply consent"
        );
    }

    #[test]
    fn a_payload_without_diagnostics_keeps_the_stored_consent() {
        let dir = tempfile::tempdir().expect("tempdir");
        let mut store = SettingsStore::open(dir.path());
        let mut settings = store.settings();
        settings.diagnostics.consent = DiagnosticsConsent::Denied;
        store.replace(settings).expect("save consent");

        // An older bundle sends the whole object without the section.
        let mut value = serde_json::to_value(store.settings()).expect("json");
        value.as_object_mut().expect("object").remove("diagnostics");
        let payload: ClientSettings = serde_json::from_value(value).expect("payload");
        assert!(!payload.diagnostics_provided);
        assert_eq!(
            payload.diagnostics.consent,
            DiagnosticsConsent::Undecided,
            "the wire default alone is not a decision"
        );

        let saved = store.replace(payload).expect("replace");
        assert_eq!(saved.diagnostics.consent, DiagnosticsConsent::Denied);
        let reopened = SettingsStore::open(dir.path()).settings();
        assert_eq!(reopened.diagnostics.consent, DiagnosticsConsent::Denied);
    }

    #[test]
    fn version_3_file_migrates_to_version_4_with_new_year_absent() {
        let dir = tempfile::tempdir().expect("tempdir");
        let path = dir.path().join(SETTINGS_FILE);
        let mut legacy = serde_json::to_value(ClientSettings::default()).expect("json");
        legacy["version"] = Value::from(3);
        legacy["nickname"] = Value::from("Alex");
        legacy["diagnostics"]["consent"] = Value::from("denied");
        legacy.as_object_mut().expect("object").remove("plugins");
        std::fs::write(&path, serde_json::to_vec(&legacy).expect("json")).expect("write v3");

        let migrated = SettingsStore::open(dir.path()).settings();
        assert_eq!(migrated.version, SETTINGS_FORMAT_VERSION);
        assert_eq!(migrated.nickname, "Alex");
        assert_eq!(migrated.diagnostics.consent, DiagnosticsConsent::Denied);
        assert_eq!(migrated.plugins.new_year, NewYearPluginState::Absent);
        let persisted: ClientSettings =
            serde_json::from_slice(&std::fs::read(&path).expect("read v4")).expect("parse v4");
        assert!(persisted.plugins_provided);
        assert_eq!(persisted, migrated);
        assert_eq!(SettingsStore::open(dir.path()).settings(), migrated);
    }

    #[test]
    fn missing_plugin_section_preserves_installation_and_explicit_absent_uninstalls() {
        let dir = tempfile::tempdir().expect("tempdir");
        let mut store = SettingsStore::open(dir.path());
        for installed in [NewYearPluginState::Enabled, NewYearPluginState::Disabled] {
            let mut settings = store.settings();
            settings.plugins.new_year = installed;
            store.replace(settings).expect("save installation state");

            let mut legacy = serde_json::to_value(store.settings()).expect("json");
            legacy["version"] = Value::from(3);
            legacy.as_object_mut().expect("object").remove("plugins");
            let payload: ClientSettings = serde_json::from_value(legacy).expect("legacy payload");
            assert!(!payload.plugins_provided);
            assert_eq!(payload.plugins.new_year, NewYearPluginState::Absent);
            store.replace(payload).expect("apply older writer");
            store = SettingsStore::open(dir.path());
            assert_eq!(store.settings().plugins.new_year, installed);
        }

        let mut uninstall = serde_json::to_value(store.settings()).expect("json");
        uninstall["plugins"]["newYear"] = Value::from("absent");
        let payload: ClientSettings = serde_json::from_value(uninstall).expect("uninstall payload");
        store.replace(payload).expect("uninstall");
        assert_eq!(
            SettingsStore::open(dir.path()).settings().plugins.new_year,
            NewYearPluginState::Absent
        );
    }

    #[test]
    fn failed_plugin_save_keeps_previous_state_in_memory_and_on_disk() {
        let dir = tempfile::tempdir().expect("tempdir");
        let mut store = SettingsStore::open(dir.path());
        let mut settings = store.settings();
        settings.plugins.new_year = NewYearPluginState::Disabled;
        store.replace(settings.clone()).expect("persist disabled");
        let tmp = dir.path().join(SETTINGS_FILE).with_extension("json.tmp");
        std::fs::create_dir(tmp).expect("block temporary file");

        settings.plugins.new_year = NewYearPluginState::Enabled;
        assert!(store.replace(settings).is_err());
        assert_eq!(
            store.settings().plugins.new_year,
            NewYearPluginState::Disabled
        );
        assert_eq!(
            SettingsStore::open(dir.path()).settings().plugins.new_year,
            NewYearPluginState::Disabled
        );
    }

    #[test]
    fn a_payload_without_appearance_keeps_the_stored_section() {
        let dir = tempfile::tempdir().expect("tempdir");
        let mut store = SettingsStore::open(dir.path());
        let mut settings = store.settings();
        settings.appearance.preset = AppearancePreset::Paper;
        settings.appearance.accent = AppearanceAccent::Ice;
        settings.appearance.density = AppearanceDensity::Compact;
        settings.appearance.radius = AppearanceRadius::Round;
        store.replace(settings).expect("save appearance");

        // An older bundle sends the whole object, but it predates the section.
        let mut value = serde_json::to_value(store.settings()).expect("json");
        value.as_object_mut().expect("object").remove("appearance");
        let payload: ClientSettings = serde_json::from_value(value).expect("payload");
        assert!(!payload.appearance_provided);

        let saved = store.replace(payload).expect("replace");
        assert_eq!(saved.appearance.preset, AppearancePreset::Paper);
        assert_eq!(saved.appearance.accent, AppearanceAccent::Ice);
        assert_eq!(saved.appearance.density, AppearanceDensity::Compact);
        assert_eq!(saved.appearance.radius, AppearanceRadius::Round);
        assert_eq!(saved.appearance.chat_background, ChatBackground::None);
        // Derived fields follow the preserved section, not the legacy theme.
        assert_eq!(saved.theme, ThemePreference::Light);
        assert!(saved.compact);

        // And the file on disk kept the section too.
        let reopened = SettingsStore::open(dir.path()).settings();
        assert_eq!(reopened.appearance.preset, AppearancePreset::Paper);
        assert_eq!(reopened.appearance.accent, AppearanceAccent::Ice);
    }

    #[test]
    fn the_stage_2_3_profile_is_imported_without_losing_settings() {
        let dir = tempfile::tempdir().expect("tempdir");
        let profile = serde_json::json!({
            "version": 1,
            "nickname": "Bob",
            "selfMuted": true,
            "selfDeafened": false
        });
        std::fs::write(
            dir.path().join(LEGACY_PROFILE_FILE),
            serde_json::to_vec(&profile).expect("json"),
        )
        .expect("write");

        let mut store = SettingsStore::open(dir.path());
        assert_eq!(store.nickname(), "Bob");
        assert!(store.voice_preferences().self_muted);
        assert!(dir.path().join(SETTINGS_FILE).exists());

        // A nickname chosen in the settings window wins over the old profile.
        store.set_nickname("Carol").expect("nickname");
        let reopened = SettingsStore::open(dir.path());
        assert_eq!(reopened.nickname(), "Carol");
    }

    #[test]
    fn an_empty_nickname_is_rejected_and_not_saved() {
        let dir = tempfile::tempdir().expect("tempdir");
        let mut store = SettingsStore::open(dir.path());
        let error = store.set_nickname("   ").expect_err("empty nickname");
        assert_eq!(error.code, CoreErrorCode::InvalidRequest);
        assert!(store.nickname().is_empty());
        assert!(!dir.path().join(SETTINGS_FILE).exists());
    }

    #[test]
    fn every_cyrillic_accelerator_is_migrated_to_its_physical_key() {
        assert_eq!(YCUKEN_TO_QWERTY.len(), 33);
        for (cyrillic, latin) in YCUKEN_TO_QWERTY {
            let mut settings = ClientSettings::default();
            settings.voice.hotkeys = vec![HotkeyBinding {
                action: HotkeyAction::CommandPalette,
                accelerator: Some(format!("Ctrl+{cyrillic}")),
            }];
            let settings = settings.sanitized();
            let palette = settings
                .voice
                .hotkeys
                .iter()
                .find(|binding| binding.action == HotkeyAction::CommandPalette);
            let expected = format!("Ctrl+{latin}");
            assert_eq!(
                palette.and_then(|binding| binding.accelerator.as_deref()),
                Some(expected.as_str()),
                "Ctrl+{cyrillic} must become Ctrl+{latin}"
            );
        }
    }

    #[test]
    fn an_old_cyrillic_binding_is_rewritten_on_load() {
        let dir = tempfile::tempdir().expect("tempdir");
        let mut value = serde_json::to_value(ClientSettings::default()).expect("json");
        value
            .get_mut("voice")
            .and_then(|voice| voice.get_mut("hotkeys"))
            .and_then(Value::as_array_mut)
            .expect("hotkeys")
            .iter_mut()
            .find(|binding| binding.get("action").and_then(Value::as_str) == Some("commandPalette"))
            .expect("palette binding")
            .as_object_mut()
            .expect("binding object")
            .insert("accelerator".to_owned(), Value::from("Ctrl+Л"));
        std::fs::write(
            dir.path().join(SETTINGS_FILE),
            serde_json::to_vec(&value).expect("json"),
        )
        .expect("write");

        let store = SettingsStore::open(dir.path());
        let palette = store
            .settings()
            .voice
            .hotkeys
            .iter()
            .find(|binding| binding.action == HotkeyAction::CommandPalette)
            .and_then(|binding| binding.accelerator.clone());
        assert_eq!(palette.as_deref(), Some("Ctrl+K"));

        // The migration is written back, not repeated on every start.
        let saved: Value =
            serde_json::from_slice(&std::fs::read(dir.path().join(SETTINGS_FILE)).expect("read"))
                .expect("saved json");
        let accelerator = saved
            .get("voice")
            .and_then(|voice| voice.get("hotkeys"))
            .and_then(Value::as_array)
            .and_then(|hotkeys| {
                hotkeys
                    .iter()
                    .find(|binding| {
                        binding.get("action").and_then(Value::as_str) == Some("commandPalette")
                    })
                    .and_then(|binding| binding.get("accelerator"))
            })
            .and_then(Value::as_str);
        assert_eq!(accelerator, Some("Ctrl+K"));
    }

    #[test]
    fn custom_sounds_round_trip_and_unknown_and_duplicate_entries_are_dropped() {
        let mut settings = ClientSettings::default();
        settings.voice.custom_sounds = vec![
            CustomSound {
                event: SoundEvent::UserJoin,
                name: "  join\nclip.wav ".to_owned(),
                duration_ms: 1_250,
            },
            CustomSound {
                event: SoundEvent::Mention,
                name: "mention.wav".to_owned(),
                duration_ms: 90_000,
            },
        ];
        let settings = settings.sanitized();
        assert_eq!(settings.voice.custom_sounds.len(), 2);
        // Control characters are gone, the name is trimmed, the duration is
        // capped.
        assert_eq!(settings.voice.custom_sounds[0].name, "joinclip.wav");
        assert_eq!(settings.voice.custom_sounds[1].duration_ms, 5_000);
        // The list follows the bank order, not the order of the file.
        assert_eq!(settings.voice.custom_sounds[0].event, SoundEvent::UserJoin);
        assert_eq!(settings.voice.custom_sounds[1].event, SoundEvent::Mention);

        let json = serde_json::to_value(&settings).expect("json");
        let restored: ClientSettings = serde_json::from_value(json).expect("round trip");
        assert_eq!(restored.voice.custom_sounds, settings.voice.custom_sounds);

        // A hand-edited file: an unknown event and a duplicate of the first.
        let mut value = serde_json::to_value(ClientSettings::default()).expect("json");
        value["voice"]["customSounds"] = serde_json::json!([
            { "event": "userJoin", "name": "first.wav", "durationMs": 400 },
            { "event": "userJoin", "name": "second.wav", "durationMs": 500 },
            { "event": "notAnEvent", "name": "ignored.wav", "durationMs": 600 },
            { "event": "mention", "name": "tag.wav", "durationMs": 700 }
        ]);
        let loaded: ClientSettings = serde_json::from_value(value).expect("unknown event");
        assert_eq!(loaded.voice.custom_sounds.len(), 3);
        let sanitized = loaded.sanitized();
        assert_eq!(sanitized.voice.custom_sounds.len(), 2);
        assert_eq!(sanitized.voice.custom_sounds[0].name, "first.wav");
    }

    #[test]
    fn a_settings_file_without_custom_sounds_reads_and_keeps_them_empty() {
        let mut value = serde_json::to_value(ClientSettings::default()).expect("json");
        value["voice"]
            .as_object_mut()
            .expect("voice object")
            .remove("customSounds");
        let loaded: ClientSettings = serde_json::from_value(value).expect("old settings");
        assert!(loaded.voice.custom_sounds.is_empty());
    }

    #[test]
    fn custom_sound_entries_whose_file_is_gone_are_dropped_on_load() {
        let dir = tempfile::tempdir().expect("tempdir");
        let sounds = dir.path().join("sounds").join("custom");
        std::fs::create_dir_all(&sounds).expect("sounds dir");
        std::fs::write(sounds.join("userJoin.wav"), b"canonical").expect("file");

        let mut settings = ClientSettings::default();
        settings.voice.custom_sounds = vec![
            CustomSound {
                event: SoundEvent::UserJoin,
                name: "join.wav".to_owned(),
                duration_ms: 500,
            },
            CustomSound {
                event: SoundEvent::Mention,
                name: "tag.wav".to_owned(),
                duration_ms: 500,
            },
        ];
        std::fs::write(
            dir.path().join(SETTINGS_FILE),
            serde_json::to_vec(&settings).expect("json"),
        )
        .expect("write settings");

        let store = SettingsStore::open(dir.path());
        let stored = store.settings().voice.custom_sounds;
        assert_eq!(stored.len(), 1);
        assert_eq!(stored[0].event, SoundEvent::UserJoin);
        // The pruned record is written back, not pruned on every start.
        let saved: Value =
            serde_json::from_slice(&std::fs::read(dir.path().join(SETTINGS_FILE)).expect("read"))
                .expect("saved json");
        assert_eq!(
            saved["voice"]["customSounds"]
                .as_array()
                .expect("array")
                .len(),
            1
        );
    }

    #[test]
    fn setting_and_clearing_a_custom_sound_persists_the_list() {
        let dir = tempfile::tempdir().expect("tempdir");
        let sounds = dir.path().join("sounds").join("custom");
        std::fs::create_dir_all(&sounds).expect("sounds dir");
        std::fs::write(sounds.join("userJoin.wav"), b"canonical").expect("file");
        let mut store = SettingsStore::open(dir.path());

        let list = store
            .set_custom_sound(CustomSound {
                event: SoundEvent::UserJoin,
                name: "join.wav".to_owned(),
                duration_ms: 700,
            })
            .expect("set");
        assert_eq!(list.len(), 1);
        // Re-importing the same event replaces the entry.
        let list = store
            .set_custom_sound(CustomSound {
                event: SoundEvent::UserJoin,
                name: "again.wav".to_owned(),
                duration_ms: 800,
            })
            .expect("replace");
        assert_eq!(list.len(), 1);
        assert_eq!(list[0].name, "again.wav");

        let reopened = SettingsStore::open(dir.path());
        assert_eq!(reopened.settings().voice.custom_sounds, list);

        assert!(store
            .remove_custom_sound(SoundEvent::UserJoin)
            .expect("remove")
            .is_empty());
        assert!(store.clear_custom_sounds().expect("clear").is_empty());
    }

    #[test]
    fn a_settings_file_without_notifications_gets_the_defaults() {
        let mut value = serde_json::to_value(ClientSettings::default()).expect("json");
        assert!(value
            .as_object_mut()
            .expect("object")
            .remove("notifications")
            .is_some());
        let restored: ClientSettings =
            serde_json::from_value(value).expect("a file written before P39");
        // The feature ships off: an old file must not enable Windows toasts.
        assert!(!restored.notifications.enabled);
        assert_eq!(
            restored.notifications.scope,
            NotificationScope::DirectAndMentions
        );
        assert!(restored.notifications.show_text);
    }

    #[test]
    fn a_notification_section_without_enabled_stays_off() {
        let mut value = serde_json::to_value(ClientSettings::default()).expect("json");
        let notifications = value
            .as_object_mut()
            .expect("object")
            .get_mut("notifications")
            .and_then(serde_json::Value::as_object_mut)
            .expect("notification section");
        assert!(notifications.remove("enabled").is_some());

        let restored: ClientSettings =
            serde_json::from_value(value).expect("a section from the beta");

        assert!(!restored.notifications.enabled);
        assert!(restored.notifications.show_text);
    }
}
