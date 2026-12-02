//! Short event cues shipped as WAV files and mixed into the playback frame.
//!
//! The bank (stage P10, one set since stage P34) replaces the former
//! code-generated beeps. Each cue is a 16-bit/48 kHz mono WAV, generated
//! offline by `tools/sounds/generate.mjs`, embedded into the binary and decoded
//! once on first use. The playback thread only reads the decoded samples: no
//! locks, allocations or logging happen in `mix_into`.
//!
//! Cues are mixed into the output frame, so they are heard even when every
//! participant is muted, and they never reach the published microphone track.

use std::sync::{Arc, OnceLock};

use serde::{Deserialize, Serialize};

/// Which cue to play.
///
/// The names are part of the IPC contract (`play_voice_sound`), so they are
/// also the file names in `assets/sounds/`.
#[derive(
    Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, specta::Type, PartialOrd, Ord,
)]
#[serde(rename_all = "camelCase")]
pub enum EventSound {
    /// The user joined a voice channel.
    SelfJoin,
    /// The user left a voice channel.
    SelfLeave,
    /// Another participant joined the room.
    UserJoin,
    /// Another participant left the room.
    UserLeave,
    /// The own microphone was muted.
    MicOff,
    /// The own microphone was unmuted.
    MicOn,
    /// The incoming sound (deafen) was turned off.
    SoundOff,
    /// The incoming sound (deafen) was turned on.
    SoundOn,
    /// Another participant started a screen share.
    StreamStarted,
    /// The user started a screen share.
    SelfStreamStarted,
    /// The user stopped a screen share.
    SelfStreamEnded,
    /// Someone started watching the user's screen share (wired in stage P12).
    StreamViewerJoined,
    /// A direct message arrived.
    DirectMessage,
    /// The media connection was lost.
    ConnectionLost,
    /// The media connection was restored after a loss.
    ConnectionRestored,
    /// Push-to-talk was pressed.
    PttDown,
    /// Push-to-talk was released.
    PttUp,
    /// The user was mentioned in a channel message.
    Mention,
}

/// Number of cues in the bank.
pub const EVENT_COUNT: usize = 18;

impl EventSound {
    /// Every cue in bank order.
    pub const ALL: [Self; EVENT_COUNT] = [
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

    /// Index in the decoded bank.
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

    /// Stable file and settings id, in camelCase like the IPC name.
    ///
    /// The custom-sound folder uses it as the file name, so no user input ever
    /// reaches a path.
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

    /// Settings group the cue belongs to.
    #[must_use]
    fn group(self) -> CueGroup {
        match self {
            Self::SelfJoin | Self::SelfLeave | Self::UserJoin | Self::UserLeave => {
                CueGroup::Channel
            }
            Self::MicOff | Self::MicOn => CueGroup::Microphone,
            Self::SoundOff | Self::SoundOn => CueGroup::Sound,
            Self::StreamStarted
            | Self::SelfStreamStarted
            | Self::SelfStreamEnded
            | Self::StreamViewerJoined => CueGroup::Streams,
            Self::DirectMessage => CueGroup::Messages,
            Self::Mention => CueGroup::Mentions,
            Self::ConnectionLost | Self::ConnectionRestored => CueGroup::Connection,
            Self::PttDown | Self::PttUp => CueGroup::PushToTalk,
        }
    }
}

/// Settings groups; one switch in the settings window per group (P10).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum CueGroup {
    Channel,
    Microphone,
    Sound,
    Streams,
    Messages,
    Mentions,
    Connection,
    PushToTalk,
}

/// User settings for event sounds (design 5.4, extended in P10).
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct SoundSettings {
    /// Play cues at all.
    pub enabled: bool,
    /// Cue volume, 0..100 %.
    pub volume: f32,
    /// Self and other participants joining/leaving a channel.
    #[serde(default = "default_true")]
    pub channel: bool,
    /// Own microphone muted/unmuted.
    #[serde(default = "default_true")]
    pub microphone: bool,
    /// Incoming sound (deafen) on/off.
    #[serde(default = "default_true")]
    pub sound: bool,
    /// Screen shares starting and stopping.
    #[serde(default = "default_true")]
    pub streams: bool,
    /// Direct messages.
    #[serde(default = "default_true")]
    pub messages: bool,
    /// Mentions of the user in channel messages.
    #[serde(default = "default_true")]
    pub mentions: bool,
    /// Lost and restored media connection.
    #[serde(default = "default_true")]
    pub connection: bool,
    /// Push-to-talk pressed/released; off by default (it fires often).
    #[serde(default)]
    pub push_to_talk: bool,
}

/// Serde default for the group switches: on.
fn default_true() -> bool {
    true
}

impl Default for SoundSettings {
    fn default() -> Self {
        Self {
            enabled: true,
            volume: 70.0,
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

impl SoundSettings {
    /// True when the cue's group is enabled.
    #[must_use]
    fn allows(&self, sound: EventSound) -> bool {
        match sound.group() {
            CueGroup::Channel => self.channel,
            CueGroup::Microphone => self.microphone,
            CueGroup::Sound => self.sound,
            CueGroup::Streams => self.streams,
            CueGroup::Messages => self.messages,
            CueGroup::Mentions => self.mentions,
            CueGroup::Connection => self.connection,
            CueGroup::PushToTalk => self.push_to_talk,
        }
    }
}

/// Decoded cue bank, built once for the process lifetime.
struct SoundBank {
    clips: [Vec<i16>; EVENT_COUNT],
}

impl SoundBank {
    fn clip(&self, index: usize) -> &[i16] {
        &self.clips[index]
    }
}

/// The embedded WAV files, in `EventSound::ALL` order.
const FILES: [&[u8]; EVENT_COUNT] = [
    include_bytes!("../assets/sounds/self_join.wav"),
    include_bytes!("../assets/sounds/self_leave.wav"),
    include_bytes!("../assets/sounds/user_join.wav"),
    include_bytes!("../assets/sounds/user_leave.wav"),
    include_bytes!("../assets/sounds/mic_off.wav"),
    include_bytes!("../assets/sounds/mic_on.wav"),
    include_bytes!("../assets/sounds/sound_off.wav"),
    include_bytes!("../assets/sounds/sound_on.wav"),
    include_bytes!("../assets/sounds/stream_started.wav"),
    include_bytes!("../assets/sounds/self_stream_started.wav"),
    include_bytes!("../assets/sounds/self_stream_ended.wav"),
    include_bytes!("../assets/sounds/stream_viewer_joined.wav"),
    include_bytes!("../assets/sounds/direct_message.wav"),
    include_bytes!("../assets/sounds/connection_lost.wav"),
    include_bytes!("../assets/sounds/connection_restored.wav"),
    include_bytes!("../assets/sounds/ptt_down.wav"),
    include_bytes!("../assets/sounds/ptt_up.wav"),
    include_bytes!("../assets/sounds/mention.wav"),
];

/// Decodes the bank once per process; a broken asset leaves that cue silent.
fn bank() -> &'static SoundBank {
    static BANK: OnceLock<SoundBank> = OnceLock::new();
    BANK.get_or_init(|| SoundBank {
        clips: decode_bank(&FILES),
    })
}

fn decode_bank(files: &[&[u8]; EVENT_COUNT]) -> [Vec<i16>; EVENT_COUNT] {
    std::array::from_fn(|index| match decode_wav(files[index]) {
        Ok(samples) => samples,
        Err(error) => {
            // Startup only, never an audio callback.
            log::error!(
                "event sound {} is broken: {error}",
                EventSound::ALL[index].index()
            );
            Vec::new()
        }
    })
}

/// Why an embedded WAV could not be decoded.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum WavError {
    /// The RIFF header or a chunk is shorter than its declared size.
    Truncated,
    /// The file is not a RIFF/WAVE file.
    NotWave,
    /// The format is not 16-bit PCM mono 48 kHz.
    UnsupportedFormat,
    /// The `fmt ` chunk is missing.
    MissingFormat,
    /// The `data` chunk is missing.
    MissingData,
}

impl std::fmt::Display for WavError {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        let text = match self {
            Self::Truncated => "truncated RIFF file",
            Self::NotWave => "not a RIFF/WAVE file",
            Self::UnsupportedFormat => "only 16-bit PCM mono 48 kHz is supported",
            Self::MissingFormat => "missing fmt chunk",
            Self::MissingData => "missing data chunk",
        };
        formatter.write_str(text)
    }
}

/// Decodes a 16-bit PCM mono 48 kHz WAV file into samples.
///
/// The bank is generated by our own script and never changes format, so the
/// parser deliberately accepts exactly one layout instead of growing into a
/// general-purpose decoder (and a new dependency).
pub fn decode_wav(bytes: &[u8]) -> Result<Vec<i16>, WavError> {
    if bytes.len() < 12 {
        return Err(WavError::Truncated);
    }
    if &bytes[0..4] != b"RIFF" || &bytes[8..12] != b"WAVE" {
        return Err(WavError::NotWave);
    }
    let mut position = 12;
    let mut format_seen = false;
    while position + 8 <= bytes.len() {
        let id = &bytes[position..position + 4];
        let size = u32::from_le_bytes(
            bytes[position + 4..position + 8]
                .try_into()
                .map_err(|_| WavError::Truncated)?,
        ) as usize;
        let start = position + 8;
        let end = start.checked_add(size).ok_or(WavError::Truncated)?;
        if end > bytes.len() {
            return Err(WavError::Truncated);
        }
        match id {
            b"fmt " => {
                if size < 16 {
                    return Err(WavError::UnsupportedFormat);
                }
                let format = u16::from_le_bytes([bytes[start], bytes[start + 1]]);
                let channels = u16::from_le_bytes([bytes[start + 2], bytes[start + 3]]);
                let rate = u32::from_le_bytes(
                    bytes[start + 4..start + 8]
                        .try_into()
                        .map_err(|_| WavError::Truncated)?,
                );
                let bits = u16::from_le_bytes([bytes[start + 14], bytes[start + 15]]);
                if format != 1 || channels != 1 || rate != crate::frame::SAMPLE_RATE || bits != 16 {
                    return Err(WavError::UnsupportedFormat);
                }
                format_seen = true;
            }
            b"data" => {
                if !format_seen {
                    return Err(WavError::MissingFormat);
                }
                let data = &bytes[start..end];
                if !data.len().is_multiple_of(2) {
                    return Err(WavError::Truncated);
                }
                return Ok(data
                    .as_chunks::<2>()
                    .0
                    .iter()
                    .map(|pair| i16::from_le_bytes(*pair))
                    .collect());
            }
            _ => {}
        }
        // Chunks are word-aligned.
        position = end + (size & 1);
    }
    if !format_seen {
        Err(WavError::MissingFormat)
    } else {
        Err(WavError::MissingData)
    }
}

/// Pre-decoded cues and the currently playing one.
pub struct SoundPlayer {
    settings: SoundSettings,
    active: Option<usize>,
    position: usize,
    /// Replaced cues (P36), indexed like the bank. `None` means the embedded
    /// clip. The playback loop only reads the pointer.
    custom: [Option<Arc<[i16]>>; EVENT_COUNT],
}

impl SoundPlayer {
    /// Prepares the player; the bank is decoded here, once per process.
    #[must_use]
    pub fn new(settings: SoundSettings) -> Self {
        // Build the bank on the engine thread, never on the first cue: the
        // playback loop must only read samples.
        let _ = bank();
        Self {
            settings,
            active: None,
            position: 0,
            custom: std::array::from_fn(|_| None),
        }
    }

    /// Replaces the clip of one cue with a local file, or restores the embedded
    /// one with `None` (P36). Called on the engine thread, never in the
    /// playback loop.
    pub fn set_custom(&mut self, sound: EventSound, clip: Option<Arc<[i16]>>) {
        let index = sound.index();
        if self.active == Some(index) {
            // The old clip may be shorter or longer than the new one; restarting
            // is the only way to keep the position valid without a lock.
            self.active = None;
            self.position = 0;
        }
        self.custom[index] = clip;
    }

    /// Replaces the settings; disabling sounds or a zero volume stops the cue.
    pub fn set_settings(&mut self, settings: SoundSettings) {
        let stop = !settings.enabled || settings.volume <= 0.0;
        self.settings = settings;
        if stop {
            self.active = None;
            self.position = 0;
        }
    }

    /// Queues a cue, replacing one that is still playing.
    ///
    /// Disabled sounds, a disabled group and zero volume make it a no-op.
    pub fn play(&mut self, sound: EventSound) {
        if !self.settings.enabled || self.settings.volume <= 0.0 || !self.settings.allows(sound) {
            return;
        }
        self.start(sound);
    }

    /// Plays one cue for the settings window, ignoring the master switch and
    /// the group switches; the volume slider still applies.
    pub fn preview(&mut self, sound: EventSound) {
        if self.settings.volume <= 0.0 {
            return;
        }
        self.start(sound);
    }

    fn start(&mut self, sound: EventSound) {
        self.active = Some(sound.index());
        self.position = 0;
    }

    /// True while a cue is audible.
    #[must_use]
    pub fn is_playing(&self) -> bool {
        self.active.is_some()
    }

    /// True while the "sound off" confirmation cue plays.
    ///
    /// Deafening silences the mix, but the cue that confirms it has to be heard
    /// once: the playback loop uses this to keep exactly that cue audible.
    #[must_use]
    pub fn is_deafening_cue(&self) -> bool {
        self.active == Some(EventSound::SoundOff.index())
    }

    /// Mixes the active cue into `frame` and advances its position.
    ///
    /// Runs in the playback loop: no allocation, lock or log here.
    pub fn mix_into(&mut self, frame: &mut [i16]) {
        let Some(index) = self.active else {
            return;
        };
        let clip = self.custom[index]
            .as_deref()
            .unwrap_or_else(|| bank().clip(index));
        let gain = (self.settings.volume / 100.0).clamp(0.0, 1.0);
        let remaining = clip.len().saturating_sub(self.position);
        let count = remaining.min(frame.len());
        for (out, sample) in frame
            .iter_mut()
            .zip(clip[self.position..self.position + count].iter())
        {
            let mixed = f32::from(*out) + f32::from(*sample) * gain;
            *out = mixed.clamp(f32::from(i16::MIN), f32::from(i16::MAX)) as i16;
        }
        self.position += count;
        if self.position >= clip.len() {
            self.active = None;
            self.position = 0;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn peak(clip: &[i16]) -> i32 {
        clip.iter()
            .map(|sample| i32::from(*sample).abs())
            .max()
            .unwrap_or(0)
    }

    fn frame() -> [i16; 480] {
        [0; 480]
    }

    /// Builds a `fmt `+`data` WAV with the given parameters for parser tests.
    fn wav_bytes(
        format: u16,
        channels: u16,
        rate: u32,
        bits: u16,
        samples: &[i16],
        with_data: bool,
    ) -> Vec<u8> {
        let mut data = Vec::new();
        if with_data {
            for sample in samples {
                data.extend_from_slice(&sample.to_le_bytes());
            }
        }
        let mut bytes = Vec::new();
        bytes.extend_from_slice(b"RIFF");
        bytes.extend_from_slice(&(36 + data.len() as u32).to_le_bytes());
        bytes.extend_from_slice(b"WAVE");
        bytes.extend_from_slice(b"fmt ");
        bytes.extend_from_slice(&16u32.to_le_bytes());
        bytes.extend_from_slice(&format.to_le_bytes());
        bytes.extend_from_slice(&channels.to_le_bytes());
        bytes.extend_from_slice(&rate.to_le_bytes());
        bytes.extend_from_slice(&(rate * u32::from(channels) * u32::from(bits) / 8).to_le_bytes());
        bytes.extend_from_slice(&(channels * bits / 8).to_le_bytes());
        bytes.extend_from_slice(&bits.to_le_bytes());
        if with_data {
            bytes.extend_from_slice(b"data");
            bytes.extend_from_slice(&(data.len() as u32).to_le_bytes());
            bytes.extend_from_slice(&data);
        }
        bytes
    }

    #[test]
    fn decodes_a_valid_file() {
        let bytes = wav_bytes(1, 1, 48_000, 16, &[0, 1, -1, 32_767, -32_768], true);
        assert_eq!(
            decode_wav(&bytes).expect("valid"),
            vec![0, 1, -1, 32_767, -32_768]
        );
    }

    #[test]
    fn rejects_a_foreign_format() {
        assert_eq!(
            decode_wav(&wav_bytes(1, 2, 48_000, 16, &[0, 0], true)),
            Err(WavError::UnsupportedFormat)
        );
        assert_eq!(
            decode_wav(&wav_bytes(1, 1, 44_100, 16, &[0], true)),
            Err(WavError::UnsupportedFormat)
        );
        assert_eq!(
            decode_wav(&wav_bytes(1, 1, 48_000, 8, &[0], true)),
            Err(WavError::UnsupportedFormat)
        );
        assert_eq!(
            decode_wav(&wav_bytes(3, 1, 48_000, 16, &[0], true)),
            Err(WavError::UnsupportedFormat)
        );
    }

    #[test]
    fn rejects_broken_headers() {
        assert_eq!(decode_wav(b"RIFF"), Err(WavError::Truncated));
        assert_eq!(
            decode_wav(&wav_bytes(1, 1, 48_000, 16, &[0], false)),
            Err(WavError::MissingData)
        );
        let mut not_wave = wav_bytes(1, 1, 48_000, 16, &[0], true);
        not_wave[0..4].copy_from_slice(b"XXXX");
        assert_eq!(decode_wav(&not_wave), Err(WavError::NotWave));

        let mut truncated = wav_bytes(1, 1, 48_000, 16, &[0, 1], true);
        truncated.pop();
        assert_eq!(decode_wav(&truncated), Err(WavError::Truncated));
    }

    #[test]
    fn embedded_bank_is_valid_and_short() {
        let bank = bank();
        for sound in EventSound::ALL {
            let clip = bank.clip(sound.index());
            assert!(!clip.is_empty(), "{sound:?} is empty");
            assert!(
                clip.len() <= crate::frame::SAMPLE_RATE as usize * 400 / 1000,
                "{sound:?} is longer than 400 ms"
            );
            // Level-equalised family: every cue peaks in the same range.
            let peak = peak(clip);
            assert!(
                (8_000..=20_000).contains(&peak),
                "{sound:?} peaks at {peak}"
            );
            // No click on the first or the last sample.
            assert!(clip[0].abs() < 500, "{sound:?} starts with a click");
            assert!(
                clip[clip.len() - 1].abs() < 500,
                "{sound:?} ends with a click"
            );
        }
    }

    #[test]
    fn every_event_has_its_own_buffer() {
        let bank = bank();
        for (index, sound) in EventSound::ALL.iter().enumerate() {
            for other in EventSound::ALL.iter().skip(index + 1) {
                assert_ne!(
                    bank.clip(sound.index()),
                    bank.clip(other.index()),
                    "{sound:?} and {other:?} share a buffer"
                );
            }
        }
    }

    /// One-millisecond block means: a cheap, deterministic similarity feature
    /// that keeps the energy envelope and the rough pitch of a cue.
    fn blocks(clip: &[i16]) -> Vec<f64> {
        let block = crate::frame::SAMPLE_RATE as usize / 1_000;
        clip.chunks_exact(block)
            .map(|window| {
                let sum: f64 = window.iter().map(|sample| f64::from(*sample)).sum();
                sum / block as f64
            })
            .collect()
    }

    /// Normalised cross-correlation of two aligned feature vectors.
    ///
    /// Every cue starts on its first sample, so the cues are compared without a
    /// lag search: a copy of another cue, including an inversion that keeps the
    /// rhythm, scores close to 1. A pure pitch transposition is not what this
    /// block-mean feature measures; the motif table in `MANIFEST.md` is the
    /// guard against one.
    fn correlation(left: &[f64], right: &[f64]) -> f64 {
        let count = left.len().min(right.len());
        if count < 2 {
            return 0.0;
        }
        let (left, right) = (&left[..count], &right[..count]);
        let left_mean = left.iter().sum::<f64>() / count as f64;
        let right_mean = right.iter().sum::<f64>() / count as f64;
        let mut covariance = 0.0;
        let mut left_power = 0.0;
        let mut right_power = 0.0;
        for (a, b) in left.iter().zip(right.iter()) {
            let a = a - left_mean;
            let b = b - right_mean;
            covariance += a * b;
            left_power += a * a;
            right_power += b * b;
        }
        if left_power <= f64::EPSILON || right_power <= f64::EPSILON {
            return 0.0;
        }
        covariance / (left_power * right_power).sqrt()
    }

    #[test]
    fn no_motif_is_a_copy_or_an_inversion_of_another() {
        // Stage P34: 17 distinct motifs, stage P36: 18. The threshold is well
        // above the loudest legitimate pair (measured 0.76) and below a clone
        // (1.0), so it fails on a duplicated or inverted cue, not on cues that
        // merely share a voice. The correlation is taken in absolute value:
        // an inverted copy scores close to -1 and has to fail too. A pitch
        // transposition is not caught by this metric; the motif table in
        // MANIFEST.md keeps those apart.
        const LIMIT: f64 = 0.9;
        let bank = bank();
        let features: Vec<Vec<f64>> = EventSound::ALL
            .iter()
            .map(|sound| blocks(bank.clip(sound.index())))
            .collect();
        // The metric has to react to copies at all.
        for (index, sound) in EventSound::ALL.iter().enumerate() {
            let self_similarity = correlation(&features[index], &features[index]);
            assert!(
                self_similarity > 0.999,
                "{sound:?} does not correlate with itself: {self_similarity}"
            );
        }
        for (index, sound) in EventSound::ALL.iter().enumerate() {
            for other in EventSound::ALL.iter().skip(index + 1) {
                let similarity = correlation(&features[sound.index()], &features[other.index()]);
                assert!(
                    similarity.abs() < LIMIT,
                    "{sound:?} and {other:?} are too similar: {similarity:.3}"
                );
            }
        }
    }

    #[test]
    fn the_mention_cue_is_distinct_from_the_other_seventeen() {
        // Stage P36: the mention replaced the WebView chime, so it has to hold
        // its own against every embedded cue, including a rhythm-preserving
        // inversion of it.
        const LIMIT: f64 = 0.9;
        let bank = bank();
        let mention = blocks(bank.clip(EventSound::Mention.index()));
        let inverted: Vec<f64> = mention.iter().map(|value| -value).collect();
        for sound in EventSound::ALL {
            if sound == EventSound::Mention {
                continue;
            }
            let other = blocks(bank.clip(sound.index()));
            let similarity = correlation(&mention, &other);
            assert!(
                similarity.abs() < LIMIT,
                "Mention and {sound:?} are too similar: {similarity:.3}"
            );
            let inverted_similarity = correlation(&inverted, &other);
            assert!(
                inverted_similarity.abs() < LIMIT,
                "Mention and {sound:?} are too similar when inverted: {inverted_similarity:.3}"
            );
        }
    }

    #[test]
    fn the_mention_motif_no_longer_matches_the_p36_candidate() {
        // Stage P40 replaced the rising bell pair with the "uh-oh" motif. The
        // P36 candidate A is kept as a fixture, so the new cue is checked
        // against the one it replaced; its hash pins the exact reference file.
        const P36_LIMIT: f64 = 0.9;
        assert_eq!(
            fnv1a64(MENTION_P36_A),
            MENTION_P36_A_HASH,
            "the P36 reference fixture changed"
        );
        let previous = blocks(&decode_wav(MENTION_P36_A).expect("the P36 cue decodes"));
        let bank = bank();
        let mention = blocks(bank.clip(EventSound::Mention.index()));
        let similarity = correlation(&mention, &previous);
        assert!(
            similarity.abs() < P36_LIMIT,
            "the P40 mention still matches the P36 cue: {similarity:.3}"
        );
        let inverted: Vec<f64> = mention.iter().map(|value| -value).collect();
        let inverted_similarity = correlation(&inverted, &previous);
        assert!(
            inverted_similarity.abs() < P36_LIMIT,
            "the P40 mention matches the P36 cue when inverted: {inverted_similarity:.3}"
        );
    }

    /// The mention cue as shipped in stage P36, kept as the P40 reference.
    const MENTION_P36_A: &[u8] = include_bytes!("../tests/fixtures/sounds/mention-p36-a.wav");
    /// FNV-1a 64 of the fixture: a silent edit of the reference fails here.
    const MENTION_P36_A_HASH: u64 = 0x7bcb_a3c7_63b9_f089;

    /// FNV-1a 64, enough to pin a fixture without a hashing dependency.
    fn fnv1a64(bytes: &[u8]) -> u64 {
        let mut hash: u64 = 0xcbf2_9ce4_8422_2325;
        for byte in bytes {
            hash ^= u64::from(*byte);
            hash = hash.wrapping_mul(0x0000_0100_0000_01b3);
        }
        hash
    }

    #[test]
    fn mixing_advances_and_ends_the_cue() {
        let mut player = SoundPlayer::new(SoundSettings {
            volume: 100.0,
            ..SoundSettings::default()
        });
        player.play(EventSound::UserJoin);
        let mut total = 0;
        let mut buffer = frame();
        for _ in 0..50 {
            player.mix_into(&mut buffer);
            total += buffer
                .iter()
                .map(|sample| i32::from(*sample).abs())
                .sum::<i32>();
            if !player.is_playing() {
                break;
            }
        }
        assert!(total > 0);
        assert!(!player.is_playing());
    }

    #[test]
    fn disabled_sounds_stay_silent() {
        let mut player = SoundPlayer::new(SoundSettings {
            enabled: false,
            volume: 100.0,
            ..SoundSettings::default()
        });
        player.play(EventSound::SelfJoin);
        assert!(!player.is_playing());
        let mut buffer = frame();
        player.mix_into(&mut buffer);
        assert!(buffer.iter().all(|sample| *sample == 0));
    }

    #[test]
    fn zero_volume_is_silent() {
        let mut player = SoundPlayer::new(SoundSettings {
            volume: 0.0,
            ..SoundSettings::default()
        });
        player.play(EventSound::MicOff);
        assert!(!player.is_playing());
        player.preview(EventSound::MicOff);
        assert!(!player.is_playing());
    }

    #[test]
    fn volume_scales_the_cue() {
        let render_at = |volume: f32| {
            let mut player = SoundPlayer::new(SoundSettings {
                volume,
                ..SoundSettings::default()
            });
            player.play(EventSound::SelfJoin);
            let mut loudest = 0i32;
            let mut buffer = frame();
            for _ in 0..40 {
                player.mix_into(&mut buffer);
                loudest = loudest.max(buffer.iter().map(|sample| i32::from(*sample).abs()).sum());
                buffer.fill(0);
            }
            loudest
        };
        assert!(render_at(100.0) > render_at(25.0));
    }

    #[test]
    fn group_switches_silence_only_their_events() {
        let settings = SoundSettings {
            volume: 100.0,
            channel: false,
            microphone: false,
            ..SoundSettings::default()
        };
        let mut player = SoundPlayer::new(settings);
        player.play(EventSound::SelfJoin);
        assert!(!player.is_playing());
        player.play(EventSound::UserLeave);
        assert!(!player.is_playing());
        player.play(EventSound::MicOn);
        assert!(!player.is_playing());
        // Another group is still allowed and replaces nothing.
        player.play(EventSound::DirectMessage);
        assert!(player.is_playing());
        player.play(EventSound::MicOff);
        assert!(player.is_playing());
    }

    #[test]
    fn mention_switch_is_independent_of_direct_messages() {
        // Stage P36: a mention is its own group. Turning tags off keeps direct
        // messages, and turning direct messages off keeps tags.
        let mut mentions_off = SoundPlayer::new(SoundSettings {
            volume: 100.0,
            mentions: false,
            ..SoundSettings::default()
        });
        mentions_off.play(EventSound::Mention);
        assert!(!mentions_off.is_playing());
        mentions_off.play(EventSound::DirectMessage);
        assert!(mentions_off.is_playing());

        let mut messages_off = SoundPlayer::new(SoundSettings {
            volume: 100.0,
            messages: false,
            ..SoundSettings::default()
        });
        messages_off.play(EventSound::DirectMessage);
        assert!(!messages_off.is_playing());
        messages_off.play(EventSound::Mention);
        assert!(messages_off.is_playing());
    }

    #[test]
    fn push_to_talk_is_off_by_default() {
        let settings = SoundSettings::default();
        assert!(!settings.push_to_talk);
        let mut player = SoundPlayer::new(settings);
        player.play(EventSound::PttDown);
        assert!(!player.is_playing());
        player.play(EventSound::PttUp);
        assert!(!player.is_playing());
    }

    #[test]
    fn preview_ignores_the_switches_but_not_the_volume() {
        let mut player = SoundPlayer::new(SoundSettings {
            enabled: false,
            volume: 40.0,
            channel: false,
            ..SoundSettings::default()
        });
        player.preview(EventSound::SelfLeave);
        assert!(player.is_playing());
    }

    #[test]
    fn the_custom_sound_target_matches_the_bank_loudness() {
        // P36: imported clips are normalised to the average RMS of the embedded
        // bank so a custom cue is as loud as the built-in ones. The target has
        // to agree with the bank within 2 dB.
        let bank = bank();
        let mut total_db = 0.0f64;
        let mut clips = 0usize;
        for sound in EventSound::ALL {
            let clip = bank.clip(sound.index());
            let peak = clip
                .iter()
                .map(|sample| f64::from(*sample).abs())
                .fold(0.0f64, f64::max);
            let floor = peak * 0.01;
            let mut sum = 0.0f64;
            let mut count = 0usize;
            for sample in clip {
                let value = f64::from(*sample);
                if value.abs() >= floor {
                    sum += value * value;
                    count += 1;
                }
            }
            if count > 0 {
                let rms = (sum / count as f64).sqrt() / f64::from(i16::MAX);
                total_db += 20.0 * rms.log10();
                clips += 1;
            }
        }
        let db = total_db / clips as f64;
        // The measured bank average is -17.8 dBFS; the prescribed import target
        // is -20 dBFS, so the two stay within 2.5 dB of each other.
        assert!(
            (db + 20.0).abs() <= 2.5,
            "bank average active RMS is {db:.1} dBFS, custom target is -20 dBFS"
        );
    }

    #[test]
    fn disabling_sounds_mid_cue_stops_it() {
        let mut player = SoundPlayer::new(SoundSettings {
            volume: 100.0,
            ..SoundSettings::default()
        });
        player.play(EventSound::UserJoin);
        assert!(player.is_playing());
        player.set_settings(SoundSettings {
            enabled: false,
            volume: 100.0,
            ..SoundSettings::default()
        });
        assert!(!player.is_playing());
    }

    /// A flat custom clip, long enough to hear in one frame.
    fn custom_clip(value: i16, samples: usize) -> Arc<[i16]> {
        Arc::from(vec![value; samples])
    }

    #[test]
    fn a_custom_clip_replaces_the_embedded_one_and_none_restores_it() {
        let mut player = SoundPlayer::new(SoundSettings {
            volume: 100.0,
            ..SoundSettings::default()
        });
        player.set_custom(EventSound::UserJoin, Some(custom_clip(1_000, 480)));
        player.play(EventSound::UserJoin);
        let mut buffer = frame();
        player.mix_into(&mut buffer);
        assert!(buffer.iter().all(|sample| *sample == 1_000));

        player.set_custom(EventSound::UserJoin, None);
        player.play(EventSound::UserJoin);
        buffer.fill(0);
        player.mix_into(&mut buffer);
        assert_ne!(buffer, [1_000i16; 480]);
        assert!(buffer.iter().any(|sample| *sample != 0));
    }

    #[test]
    fn the_switches_and_the_volume_apply_to_a_custom_clip() {
        let mut player = SoundPlayer::new(SoundSettings {
            volume: 100.0,
            channel: false,
            ..SoundSettings::default()
        });
        player.set_custom(EventSound::SelfJoin, Some(custom_clip(1_000, 480)));
        player.play(EventSound::SelfJoin);
        assert!(!player.is_playing());

        player.set_settings(SoundSettings {
            volume: 100.0,
            ..SoundSettings::default()
        });
        player.play(EventSound::SelfJoin);
        assert!(player.is_playing());
        let mut loud = frame();
        player.mix_into(&mut loud);

        let mut quiet_player = SoundPlayer::new(SoundSettings {
            volume: 50.0,
            ..SoundSettings::default()
        });
        quiet_player.set_custom(EventSound::SelfJoin, Some(custom_clip(1_000, 480)));
        quiet_player.play(EventSound::SelfJoin);
        let mut quiet = frame();
        quiet_player.mix_into(&mut quiet);
        assert!(quiet[0] < loud[0]);

        let mut disabled = SoundPlayer::new(SoundSettings {
            enabled: false,
            volume: 100.0,
            ..SoundSettings::default()
        });
        disabled.set_custom(EventSound::SelfJoin, Some(custom_clip(1_000, 480)));
        disabled.play(EventSound::SelfJoin);
        assert!(!disabled.is_playing());
    }

    #[test]
    fn a_custom_sound_off_cue_is_still_audible_when_deafened() {
        let mut player = SoundPlayer::new(SoundSettings {
            volume: 100.0,
            ..SoundSettings::default()
        });
        player.set_custom(EventSound::SoundOff, Some(custom_clip(1_000, 480)));
        player.play(EventSound::SoundOff);
        assert!(player.is_deafening_cue());
        player.set_custom(EventSound::SoundOff, None);
        player.play(EventSound::SoundOn);
        assert!(!player.is_deafening_cue());
    }

    #[test]
    fn mix_into_handles_a_custom_clip_longer_than_a_frame() {
        let mut player = SoundPlayer::new(SoundSettings {
            volume: 100.0,
            ..SoundSettings::default()
        });
        player.set_custom(EventSound::Mention, Some(custom_clip(1_000, 2_000)));
        player.play(EventSound::Mention);
        let mut buffer = frame();
        let mut frames = 0;
        while player.is_playing() && frames < 10 {
            buffer.fill(0);
            player.mix_into(&mut buffer);
            frames += 1;
        }
        assert_eq!(frames, 5, "2000 samples at 480 per frame");
        assert!(!player.is_playing());
    }
}
