//! Import of a user-chosen sound file as a replacement for one event cue (P36).
//!
//! WAV (any of the PCM/float layouts `hound` reads), MP3 and Ogg Vorbis are
//! accepted. The format is chosen by the file signature, never by its
//! extension. Everything here runs off the playback thread: IPC commands call
//! it from a blocking task, the engine only ever receives finished 16-bit/48 kHz
//! mono samples. The import writes a canonical WAV file, so the startup path can
//! use the same strict [`crate::sounds::decode_wav`] parser as the embedded bank.
//!
//! The source path is used once, to read the bytes and to take a display name.
//! It is never stored, logged or returned: the settings keep only the basename.

use std::io::Cursor;
use std::path::{Path, PathBuf};
use std::sync::Arc;

use serde::{Deserialize, Serialize};
use symphonia::core::audio::SampleBuffer;
use symphonia::core::codecs::{DecoderOptions, CODEC_TYPE_MP3, CODEC_TYPE_VORBIS};
use symphonia::core::errors::Error as SymphoniaError;
use symphonia::core::formats::FormatOptions;
use symphonia::core::io::MediaSourceStream;
use symphonia::core::meta::MetadataOptions;
use symphonia::core::probe::Hint;

use crate::frame::SAMPLE_RATE;
use crate::resample::Resampler;
use crate::sounds::{decode_wav, EventSound};

/// Largest source file accepted, by metadata and by a limited read.
pub const MAX_FILE_BYTES: u64 = 2 * 1024 * 1024;
/// Longest accepted clip after decoding.
pub const MAX_DURATION_MS: u32 = 5_000;
/// Longest display name kept in the settings.
pub const MAX_NAME_CHARS: usize = 64;
/// Canonical format: 16-bit PCM, mono, 48 kHz.
const CANONICAL_BITS: u16 = 16;

/// Why a chosen file was rejected or could not be stored.
///
/// The UI maps these codes to localised text; the variant never carries a path
/// or an operating-system message.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub enum CustomSoundError {
    /// The file is larger than [`MAX_FILE_BYTES`].
    TooLarge,
    /// Not WAV PCM 8/16/24 or float 32, MP3 or Ogg Vorbis, or more than two
    /// channels at 8-192 kHz.
    UnsupportedFormat,
    /// Longer than [`MAX_DURATION_MS`] after decoding.
    TooLong,
    /// The peak is below -60 dBFS: there is nothing to hear.
    Silent,
    /// The file cannot be read, decoded or stored.
    Unreadable,
    /// Another import or reset is still running.
    Busy,
}

impl std::fmt::Display for CustomSoundError {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        let text = match self {
            Self::TooLarge => "the file is too large",
            Self::UnsupportedFormat => "unsupported audio format",
            Self::TooLong => "the clip is too long",
            Self::Silent => "the clip is silent",
            Self::Unreadable => "the file cannot be read",
            Self::Busy => "another import is running",
        };
        formatter.write_str(text)
    }
}

impl std::error::Error for CustomSoundError {}

/// Result of decoding a chosen file.
#[derive(Debug, PartialEq)]
pub struct ImportedSound {
    /// Canonical 16-bit mono 48 kHz samples.
    pub clip: Vec<i16>,
    /// Duration of the source clip in milliseconds.
    pub duration_ms: u32,
}

/// File name of one cue inside the custom-sound folder.
///
/// The name comes from the closed [`EventSound`] list and never from the chosen
/// file, so a user-supplied name cannot reach the path.
#[must_use]
pub fn file_name(event: EventSound) -> String {
    format!("{}.wav", event.id())
}

/// Display name of a chosen file: its basename without control characters, at
/// most [`MAX_NAME_CHARS`] characters. Full paths never leave this function.
#[must_use]
pub fn display_name(path: &Path) -> Option<String> {
    let raw = path.file_name()?.to_string_lossy();
    let base = raw.rsplit(['/', '\\']).next().unwrap_or(&raw);
    let cleaned: String = base
        .chars()
        .filter(|character| !character.is_control())
        .collect();
    let cleaned = cleaned.trim();
    if cleaned.is_empty() {
        return None;
    }
    Some(cleaned.chars().take(MAX_NAME_CHARS).collect())
}

/// Reads and validates one chosen file, then produces the canonical samples.
///
/// Size is checked on the metadata and again while reading, so a file that
/// grows between the two calls still cannot exceed the limit.
pub fn import(path: &Path) -> Result<ImportedSound, CustomSoundError> {
    let metadata = std::fs::metadata(path).map_err(|_| CustomSoundError::Unreadable)?;
    if metadata.len() > MAX_FILE_BYTES {
        return Err(CustomSoundError::TooLarge);
    }
    let mut bytes = Vec::new();
    {
        use std::io::Read as _;
        let file = std::fs::File::open(path).map_err(|_| CustomSoundError::Unreadable)?;
        file.take(MAX_FILE_BYTES + 1)
            .read_to_end(&mut bytes)
            .map_err(|_| CustomSoundError::Unreadable)?;
    }
    if bytes.len() as u64 > MAX_FILE_BYTES {
        return Err(CustomSoundError::TooLarge);
    }
    decode(&bytes)
}

/// Decodes, validates and normalises in-memory audio bytes.
///
/// Split from [`import`] so the format and duration rules are testable without
/// a filesystem. The container is chosen by signature; an extension or a
/// display name plays no part.
pub fn decode(bytes: &[u8]) -> Result<ImportedSound, CustomSoundError> {
    if bytes.len() as u64 > MAX_FILE_BYTES {
        return Err(CustomSoundError::TooLarge);
    }
    // Too short for any container header, and no container starts with fewer
    // bytes than this.
    if bytes.len() < 12 {
        return Err(CustomSoundError::Unreadable);
    }
    match detect(bytes)? {
        SourceFormat::Wav => decode_wav_source(bytes),
        SourceFormat::Mp3 => decode_compressed(bytes, SourceFormat::Mp3),
        SourceFormat::Ogg => decode_compressed(bytes, SourceFormat::Ogg),
    }
}

/// Container recognised by the leading bytes alone.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum SourceFormat {
    Wav,
    Mp3,
    Ogg,
}

/// Picks the decoder from the signature: `RIFF/WAVE`, `ID3` or an MPEG audio
/// sync word, and `OggS`. Everything else is [`CustomSoundError::UnsupportedFormat`].
fn detect(bytes: &[u8]) -> Result<SourceFormat, CustomSoundError> {
    if bytes.len() >= 12 && &bytes[0..4] == b"RIFF" && &bytes[8..12] == b"WAVE" {
        return Ok(SourceFormat::Wav);
    }
    if bytes.starts_with(b"OggS") {
        // The Ogg demuxer would also open Opus, Speex and FLAC-in-Ogg; only
        // Vorbis is accepted. The codec is named by the first packet of the
        // first page, so a comment tag that happens to contain "OpusHead"
        // cannot confuse the check.
        let Some(&segments) = bytes.get(26) else {
            return Err(CustomSoundError::UnsupportedFormat);
        };
        let payload = 27 + usize::from(segments);
        let Some(first_packet) = bytes.get(payload..) else {
            return Err(CustomSoundError::UnsupportedFormat);
        };
        return if first_packet.starts_with(b"OpusHead") {
            Err(CustomSoundError::UnsupportedFormat)
        } else if first_packet.starts_with(b"\x01vorbis") {
            Ok(SourceFormat::Ogg)
        } else {
            Err(CustomSoundError::UnsupportedFormat)
        };
    }
    // Most MP3 files carry an ID3 tag; a bare stream starts with an MPEG frame
    // sync (11 set bits). The probe decides whether the rest is really MP3.
    if bytes.starts_with(b"ID3") {
        return Ok(SourceFormat::Mp3);
    }
    if bytes.len() >= 2 && bytes[0] == 0xFF && bytes[1] & 0xE0 == 0xE0 {
        return Ok(SourceFormat::Mp3);
    }
    Err(CustomSoundError::UnsupportedFormat)
}

/// Decodes a WAV file with the strict `hound`-based parser (B2a).
fn decode_wav_source(bytes: &[u8]) -> Result<ImportedSound, CustomSoundError> {
    if bytes.len() < 12 {
        return Err(CustomSoundError::Unreadable);
    }
    let mut reader = hound::WavReader::new(Cursor::new(bytes)).map_err(hound_error)?;
    let spec = reader.spec();
    if spec.channels == 0 || spec.channels > 2 {
        return Err(CustomSoundError::UnsupportedFormat);
    }
    if !(8_000..=192_000).contains(&spec.sample_rate) {
        return Err(CustomSoundError::UnsupportedFormat);
    }
    let channels = usize::from(spec.channels);
    let limit = MAX_DURATION_MS as usize * spec.sample_rate as usize / 1_000;
    let (mono, frames) = match (spec.sample_format, spec.bits_per_sample) {
        (hound::SampleFormat::Int, 8) => {
            collect(reader.samples::<i8>(), channels, limit, |sample| {
                f32::from(sample) / 128.0
            })?
        }
        (hound::SampleFormat::Int, 16) => {
            collect(reader.samples::<i16>(), channels, limit, |sample| {
                f32::from(sample) / 32_768.0
            })?
        }
        (hound::SampleFormat::Int, 24) => {
            collect(reader.samples::<i32>(), channels, limit, |sample| {
                sample as f32 / 8_388_608.0
            })?
        }
        (hound::SampleFormat::Float, 32) => collect(
            reader.samples::<f32>(),
            channels,
            limit,
            std::convert::identity,
        )?,
        _ => return Err(CustomSoundError::UnsupportedFormat),
    };
    finish(mono, frames, spec.sample_rate)
}

/// Decodes MP3 or Ogg Vorbis as a stream with the same size and duration rules
/// as WAV. Frames are counted as they arrive, so neither a huge `data` header
/// nor a stream that claims to be hours long can make the decoder work past the
/// limit; the first frame beyond it aborts with [`CustomSoundError::TooLong`].
///
/// Errors come back as `Result` only: a corrupt stream is
/// [`CustomSoundError::Unreadable`], an unsupported codec or layout is
/// [`CustomSoundError::UnsupportedFormat`]. No panic handler is involved.
fn decode_compressed(
    bytes: &[u8],
    format: SourceFormat,
) -> Result<ImportedSound, CustomSoundError> {
    // `MediaSourceStream` needs an owned source: the reader may outlive the
    // borrowed slice. The buffer is at most `MAX_FILE_BYTES`.
    let source = MediaSourceStream::new(Box::new(Cursor::new(bytes.to_vec())), Default::default());
    let mut hint = Hint::new();
    hint.with_extension(match format {
        SourceFormat::Mp3 => "mp3",
        SourceFormat::Ogg => "ogg",
        SourceFormat::Wav => "wav",
    });
    let probed = symphonia::default::get_probe()
        .format(
            &hint,
            source,
            &FormatOptions::default(),
            &MetadataOptions::default(),
        )
        .map_err(|_| CustomSoundError::UnsupportedFormat)?;
    let mut reader = probed.format;
    let track = reader
        .default_track()
        .ok_or(CustomSoundError::UnsupportedFormat)?;
    let track_id = track.id;
    let params = track.codec_params.clone();
    let codec_matches = matches!(
        (format, params.codec),
        (SourceFormat::Mp3, CODEC_TYPE_MP3) | (SourceFormat::Ogg, CODEC_TYPE_VORBIS)
    );
    if !codec_matches {
        return Err(CustomSoundError::UnsupportedFormat);
    }
    if let Some(channels) = params.channels {
        if !(1..=2).contains(&channels.count()) {
            return Err(CustomSoundError::UnsupportedFormat);
        }
    }
    if let Some(rate) = params.sample_rate {
        if !(8_000..=192_000).contains(&rate) {
            return Err(CustomSoundError::UnsupportedFormat);
        }
    }
    let mut decoder = symphonia::default::get_codecs()
        .make(&params, &DecoderOptions::default())
        .map_err(|_| CustomSoundError::UnsupportedFormat)?;

    let mut mono = Vec::new();
    let mut frames = 0usize;
    let mut rate = params.sample_rate.unwrap_or(0);
    loop {
        let packet = match reader.next_packet() {
            Ok(packet) => packet,
            // A clean end of stream, and the truncated tail of a file that was
            // cut mid-frame, both surface as an unexpected EOF here only when
            // the demuxer cannot produce a packet at all.
            Err(SymphoniaError::IoError(error))
                if error.kind() == std::io::ErrorKind::UnexpectedEof =>
            {
                break
            }
            Err(_) => return Err(CustomSoundError::Unreadable),
        };
        if packet.track_id() != track_id {
            continue;
        }
        let decoded = decoder
            .decode(&packet)
            .map_err(|_| CustomSoundError::Unreadable)?;
        let spec = *decoded.spec();
        let channels = spec.channels.count();
        if !(1..=2).contains(&channels) || !(8_000..=192_000).contains(&spec.rate) {
            return Err(CustomSoundError::UnsupportedFormat);
        }
        if rate == 0 {
            rate = spec.rate;
        } else if spec.rate != rate {
            return Err(CustomSoundError::UnsupportedFormat);
        }
        let limit = MAX_DURATION_MS as usize * rate as usize / 1_000;
        let mut buffer = SampleBuffer::<f32>::new(decoded.frames() as u64, spec);
        buffer.copy_interleaved_ref(decoded);
        for frame in buffer.samples().chunks_exact(channels) {
            let sum: f32 = frame.iter().sum();
            mono.push(sum / channels as f32);
            frames += 1;
            if frames > limit {
                return Err(CustomSoundError::TooLong);
            }
        }
    }
    // A stream that yielded no audio at all is a broken file, not silence.
    if frames == 0 {
        return Err(CustomSoundError::Unreadable);
    }
    // The container states how many frames the file should hold (Xing/Info for
    // MP3, the granule position for Ogg). A stream cut in half still decodes a
    // clean prefix, so compare against that figure instead of trusting EOF.
    if let Some(expected) = params.n_frames {
        if expected > 0 && frames as u64 * 100 < expected * 95 {
            return Err(CustomSoundError::Unreadable);
        }
    }
    finish(mono, frames, rate)
}

/// Shared last stage: silence and peak checks, resampling to 48 kHz, loudness
/// normalisation, edge fades and conversion to 16-bit.
fn finish(mono: Vec<f32>, frames: usize, rate: u32) -> Result<ImportedSound, CustomSoundError> {
    if frames == 0 {
        return Err(CustomSoundError::Silent);
    }
    let peak = mono
        .iter()
        .fold(0.0f32, |loudest, sample| loudest.max(sample.abs()));
    if peak < db_to_amplitude(-60.0) {
        return Err(CustomSoundError::Silent);
    }

    let mut samples = resample(&mono, rate);
    // The anti-alias filter is flushed with silence to keep its state clean;
    // the promise is the length of the source clip, so drop the tail. Then the
    // hard 5 s ceiling.
    let expected = (frames as u64 * u64::from(SAMPLE_RATE) / u64::from(rate)) as usize;
    samples.truncate(expected);
    samples.truncate(MAX_DURATION_MS as usize * SAMPLE_RATE as usize / 1_000);
    normalise(&mut samples);
    fade_edges(&mut samples);
    let clip = samples
        .iter()
        .map(|sample| {
            let value = sample.clamp(-1.0, 1.0);
            (value * f32::from(i16::MAX)).round() as i16
        })
        .collect();
    let duration_ms = u32::try_from(frames as u64 * 1_000 / u64::from(rate)).unwrap_or(u32::MAX);
    Ok(ImportedSound { clip, duration_ms })
}

/// Reads all samples, averages the channels into mono and stops after
/// `limit + 1` frames: a `data` header that promises gigabytes cannot make the
/// decoder allocate or work for that size.
fn collect<S, F>(
    samples: impl Iterator<Item = Result<S, hound::Error>>,
    channels: usize,
    limit: usize,
    scale: F,
) -> Result<(Vec<f32>, usize), CustomSoundError>
where
    F: Fn(S) -> f32,
{
    let mut mono = Vec::with_capacity(limit.min(1_000_000));
    let mut frame = 0.0f32;
    let mut in_frame = 0usize;
    let mut frames = 0usize;
    for sample in samples {
        let value = scale(sample.map_err(hound_error)?);
        frame += value;
        in_frame += 1;
        if in_frame == channels {
            mono.push(frame / channels as f32);
            frame = 0.0;
            in_frame = 0;
            frames += 1;
            if frames > limit {
                return Err(CustomSoundError::TooLong);
            }
        }
    }
    // A file that ends in the middle of a sample frame is truncated.
    if in_frame != 0 {
        return Err(CustomSoundError::Unreadable);
    }
    Ok((mono, frames))
}

fn hound_error(error: hound::Error) -> CustomSoundError {
    match error {
        hound::Error::IoError(_) => CustomSoundError::Unreadable,
        _ => CustomSoundError::UnsupportedFormat,
    }
}

/// Converts the mono stream to 48 kHz with the same windowed-sinc resampler the
/// devices use.
fn resample(samples: &[f32], rate: u32) -> Vec<f32> {
    if rate == SAMPLE_RATE {
        return samples.to_vec();
    }
    let mut resampler = Resampler::new_with_rates(rate, SAMPLE_RATE);
    let mut output =
        Vec::with_capacity(samples.len() * SAMPLE_RATE as usize / rate.max(1) as usize + 512);
    let mut scratch = vec![0.0f32; 4_096];
    for chunk in samples.chunks(1_024) {
        for sample in chunk {
            resampler.push(*sample);
        }
        drain(&mut resampler, &mut output, &mut scratch);
    }
    // Flush the filter lookahead, then the tail of the filter itself.
    for _ in 0..512 {
        resampler.push(0.0);
    }
    drain(&mut resampler, &mut output, &mut scratch);
    output
}

fn drain(resampler: &mut Resampler, output: &mut Vec<f32>, scratch: &mut [f32]) {
    loop {
        let written = resampler.produce(scratch);
        if written == 0 {
            break;
        }
        output.extend_from_slice(&scratch[..written]);
    }
}

fn db_to_amplitude(db: f32) -> f32 {
    10f32.powf(db / 20.0)
}

/// RMS of the loud part of the clip: samples below -40 dB relative to the peak
/// are treated as silence, so leading and trailing quiet does not pull the
/// loudness down.
fn active_rms(samples: &[f32], peak: f32) -> f32 {
    let floor = peak * 0.01;
    let mut sum = 0.0f64;
    let mut count = 0usize;
    for sample in samples {
        if sample.abs() >= floor {
            sum += f64::from(*sample) * f64::from(*sample);
            count += 1;
        }
    }
    if count == 0 {
        return 0.0;
    }
    (sum / count as f64).sqrt() as f32
}

/// Brings the loudness of the clip to the level of the embedded bank (-20
/// dBFS), with a bounded gain, then keeps the peak under -1 dBFS.
fn normalise(samples: &mut [f32]) {
    if samples.is_empty() {
        return;
    }
    let peak = samples
        .iter()
        .fold(0.0f32, |loudest, sample| loudest.max(sample.abs()));
    let rms = active_rms(samples, peak);
    if rms > 0.0 {
        let gain =
            (db_to_amplitude(-20.0) / rms).clamp(db_to_amplitude(-24.0), db_to_amplitude(12.0));
        for sample in samples.iter_mut() {
            *sample *= gain;
        }
    }
    let peak = samples
        .iter()
        .fold(0.0f32, |loudest, sample| loudest.max(sample.abs()));
    let ceiling = db_to_amplitude(-1.0);
    if peak > ceiling {
        let limiter = ceiling / peak;
        for sample in samples.iter_mut() {
            *sample *= limiter;
        }
    }
}

/// 5 ms linear fades so a clip never starts or ends with a click.
fn fade_edges(samples: &mut [f32]) {
    let fade = (SAMPLE_RATE as usize * 5 / 1_000).min(samples.len() / 2);
    if fade == 0 {
        if let Some(first) = samples.first_mut() {
            *first = 0.0;
        }
        return;
    }
    for index in 0..fade {
        let gain = index as f32 / fade as f32;
        samples[index] *= gain;
        let last = samples.len() - 1 - index;
        samples[last] *= gain;
    }
}

/// Writes the canonical clip atomically: a sibling `.tmp` file is finalized and
/// then renamed over the target, so a crash never leaves a half-written cue.
pub fn store(path: &Path, clip: &[i16]) -> Result<(), CustomSoundError> {
    let spec = hound::WavSpec {
        channels: 1,
        sample_rate: SAMPLE_RATE,
        bits_per_sample: CANONICAL_BITS,
        sample_format: hound::SampleFormat::Int,
    };
    let temporary = temporary_path(path);
    let result = (|| -> Result<(), CustomSoundError> {
        let mut writer =
            hound::WavWriter::create(&temporary, spec).map_err(|_| CustomSoundError::Unreadable)?;
        for sample in clip {
            writer
                .write_sample(*sample)
                .map_err(|_| CustomSoundError::Unreadable)?;
        }
        writer
            .finalize()
            .map_err(|_| CustomSoundError::Unreadable)?;
        std::fs::rename(&temporary, path).map_err(|_| CustomSoundError::Unreadable)
    })();
    if result.is_err() {
        let _ = std::fs::remove_file(&temporary);
    }
    result
}

fn temporary_path(path: &Path) -> PathBuf {
    let mut name = path.as_os_str().to_owned();
    name.push(".tmp");
    PathBuf::from(name)
}

/// Reads a canonical custom file at startup. A missing or broken file returns
/// `None`; the caller drops the settings entry and the embedded cue plays.
#[must_use]
pub fn load(path: &Path) -> Option<Arc<[i16]>> {
    let bytes = std::fs::read(path).ok()?;
    if bytes.len() as u64 > MAX_FILE_BYTES {
        return None;
    }
    decode_wav(&bytes).ok().map(Arc::from)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Tiny CC0 fixtures made with ffmpeg; see the README next to them.
    const VALID_MP3: &[u8] = include_bytes!("../tests/fixtures/sounds/valid.mp3");
    const VALID_ID3_MP3: &[u8] = include_bytes!("../tests/fixtures/sounds/valid_id3.mp3");
    const VALID_OGG: &[u8] = include_bytes!("../tests/fixtures/sounds/valid.ogg");
    const TRUNCATED_MP3: &[u8] = include_bytes!("../tests/fixtures/sounds/truncated.mp3");
    const TOO_LONG_MP3: &[u8] = include_bytes!("../tests/fixtures/sounds/too_long.mp3");
    const OPUS_OGG: &[u8] = include_bytes!("../tests/fixtures/sounds/opus.ogg");

    /// Builds a RIFF/WAVE file with one `fmt ` and one `data` chunk.
    fn wav(format: u16, channels: u16, rate: u32, bits: u16, data: &[u8]) -> Vec<u8> {
        let block_align = channels * bits / 8;
        let mut bytes = Vec::with_capacity(44 + data.len());
        bytes.extend_from_slice(b"RIFF");
        bytes.extend_from_slice(&(36 + data.len() as u32).to_le_bytes());
        bytes.extend_from_slice(b"WAVE");
        bytes.extend_from_slice(b"fmt ");
        bytes.extend_from_slice(&16u32.to_le_bytes());
        bytes.extend_from_slice(&format.to_le_bytes());
        bytes.extend_from_slice(&channels.to_le_bytes());
        bytes.extend_from_slice(&rate.to_le_bytes());
        bytes.extend_from_slice(&(rate * u32::from(block_align)).to_le_bytes());
        bytes.extend_from_slice(&block_align.to_le_bytes());
        bytes.extend_from_slice(&bits.to_le_bytes());
        bytes.extend_from_slice(b"data");
        bytes.extend_from_slice(&(data.len() as u32).to_le_bytes());
        bytes.extend_from_slice(data);
        bytes
    }

    fn pcm16(samples: &[f32]) -> Vec<u8> {
        samples
            .iter()
            .flat_map(|sample| ((sample.clamp(-1.0, 1.0) * 32_767.0).round() as i16).to_le_bytes())
            .collect()
    }

    fn pcm24(samples: &[f32]) -> Vec<u8> {
        samples
            .iter()
            .flat_map(|sample| {
                let value = (sample.clamp(-1.0, 1.0) * 8_388_607.0).round() as i32;
                let bytes = value.to_le_bytes();
                [bytes[0], bytes[1], bytes[2]]
            })
            .collect()
    }

    fn pcm8(samples: &[f32]) -> Vec<u8> {
        samples
            .iter()
            .map(|sample| ((sample.clamp(-1.0, 1.0) * 127.0).round() as i16 + 128) as u8)
            .collect()
    }

    fn float32(samples: &[f32]) -> Vec<u8> {
        samples
            .iter()
            .flat_map(|sample| sample.to_le_bytes())
            .collect()
    }

    /// 440 Hz sine with the given amplitude.
    fn sine(rate: u32, ms: u32, amplitude: f32) -> Vec<f32> {
        let frames = rate as usize * ms as usize / 1_000;
        (0..frames)
            .map(|index| {
                (2.0 * std::f32::consts::PI * 440.0 * index as f32 / rate as f32).sin() * amplitude
            })
            .collect()
    }

    fn stereo(left: &[f32], right: &[f32]) -> Vec<f32> {
        left.iter()
            .zip(right.iter())
            .flat_map(|(left, right)| [*left, *right])
            .collect()
    }

    fn rms_db(clip: &[i16]) -> f32 {
        let sum: f64 = clip
            .iter()
            .map(|sample| f64::from(*sample) * f64::from(*sample))
            .sum();
        let rms = (sum / clip.len().max(1) as f64).sqrt() / f64::from(i16::MAX);
        20.0 * (rms as f32).log10()
    }

    fn peak(clip: &[i16]) -> i32 {
        clip.iter()
            .map(|sample| i32::from(*sample).abs())
            .max()
            .unwrap_or(0)
    }

    #[test]
    fn a_stereo_44k_file_becomes_mono_48k_at_a_comparable_loudness() {
        let signal = sine(44_100, 250, 0.5);
        let stereo_signal = stereo(&signal, &signal);
        let bytes = wav(1, 2, 44_100, 16, &pcm16(&stereo_signal));
        let imported = decode(&bytes).expect("valid wav");
        // 0.25 s at 48 kHz, plus the resampler tail that is truncated.
        assert!(
            (imported.clip.len() as i64 - 12_000).abs() <= 8,
            "unexpected length {}",
            imported.clip.len()
        );
        let loudness = rms_db(&imported.clip);
        assert!(
            (-22.0..=-18.0).contains(&loudness),
            "RMS {loudness} dB is not within 2 dB of -20 dBFS"
        );
        // -1 dBFS is 29 205 in i16.
        assert!(peak(&imported.clip) <= 29_205, "peak above -1 dBFS");
        assert_eq!(imported.duration_ms, 250);
        // The fades start and end at zero.
        assert_eq!(imported.clip[0], 0);
        assert_eq!(imported.clip[imported.clip.len() - 1], 0);
    }

    #[test]
    fn eight_bit_twenty_four_bit_and_float_files_are_accepted() {
        let signal = sine(48_000, 100, 0.5);
        let eight = wav(1, 1, 48_000, 8, &pcm8(&signal));
        let twenty_four = wav(1, 1, 48_000, 24, &pcm24(&signal));
        let float = wav(3, 1, 48_000, 32, &float32(&signal));
        for bytes in [eight, twenty_four, float] {
            let imported = decode(&bytes).expect("supported format");
            assert!(!imported.clip.is_empty());
            assert!(peak(&imported.clip) <= 29_205);
            let loudness = rms_db(&imported.clip);
            assert!(
                (-22.5..=-17.5).contains(&loudness),
                "RMS {loudness} dB is not near -20 dBFS"
            );
        }
    }

    #[test]
    fn an_oversized_file_is_rejected() {
        let oversized = vec![0u8; MAX_FILE_BYTES as usize + 1];
        assert_eq!(decode(&oversized), Err(CustomSoundError::TooLarge));
    }

    #[test]
    fn a_clip_longer_than_five_seconds_is_rejected() {
        let bytes = wav(1, 1, 48_000, 16, &pcm16(&sine(48_000, 6_000, 0.5)));
        assert_eq!(decode(&bytes), Err(CustomSoundError::TooLong));
    }

    #[test]
    fn a_lying_data_header_still_stops_at_the_duration_limit() {
        // The `data` chunk claims a gigabyte while the file carries six seconds.
        // The sample counter, not the header, ends the decode.
        let mut bytes = wav(1, 1, 48_000, 16, &pcm16(&sine(48_000, 6_000, 0.5)));
        let data_size = 1_000_000_000u32.to_le_bytes();
        bytes[40..44].copy_from_slice(&data_size);
        assert_eq!(decode(&bytes), Err(CustomSoundError::TooLong));
    }

    #[test]
    fn silence_is_rejected() {
        let bytes = wav(1, 1, 48_000, 16, &pcm16(&vec![0.0; 4_800]));
        assert_eq!(decode(&bytes), Err(CustomSoundError::Silent));
    }

    #[test]
    fn a_truncated_file_is_unreadable() {
        let mut bytes = wav(1, 1, 48_000, 16, &pcm16(&sine(48_000, 10, 0.5)));
        bytes.pop();
        assert_eq!(decode(&bytes), Err(CustomSoundError::Unreadable));
        assert_eq!(decode(b"RIFF"), Err(CustomSoundError::Unreadable));
    }

    #[test]
    fn mp3_bytes_with_a_wav_name_are_decoded_by_content() {
        // Detection never looks at the extension: the bytes are MP3, so the
        // MP3 decoder handles them whatever the file is called.
        let imported = decode(VALID_MP3).expect("mp3 by signature");
        assert!(!imported.clip.is_empty());
        assert!(imported.duration_ms > 0);
    }

    #[test]
    fn an_mp3_file_imports_through_the_same_canonical_pipeline() {
        let imported = decode(VALID_MP3).expect("valid mp3");
        // 0.35 s at 48 kHz, with MP3 frame padding at both ends.
        assert!(
            (14_000..=20_000).contains(&imported.clip.len()),
            "unexpected length {}",
            imported.clip.len()
        );
        assert!(
            (300..=450).contains(&imported.duration_ms),
            "unexpected duration {} ms",
            imported.duration_ms
        );
        let loudness = rms_db(&imported.clip);
        assert!(
            (-22.5..=-17.5).contains(&loudness),
            "RMS {loudness} dB is not near -20 dBFS"
        );
        assert!(peak(&imported.clip) <= 29_205, "peak above -1 dBFS");
        assert_eq!(imported.clip[0], 0);
        assert_eq!(imported.clip[imported.clip.len() - 1], 0);
    }

    #[test]
    fn an_id3_tagged_mp3_is_recognised_by_its_tag() {
        let imported = decode(VALID_ID3_MP3).expect("id3 mp3");
        assert!(!imported.clip.is_empty());
        assert!((300..=450).contains(&imported.duration_ms));
    }

    #[test]
    fn an_ogg_vorbis_file_imports_through_the_same_canonical_pipeline() {
        let imported = decode(VALID_OGG).expect("valid ogg");
        assert!(
            (15_000..=18_000).contains(&imported.clip.len()),
            "unexpected length {}",
            imported.clip.len()
        );
        assert!(
            (300..=450).contains(&imported.duration_ms),
            "unexpected duration {} ms",
            imported.duration_ms
        );
        let loudness = rms_db(&imported.clip);
        assert!(
            (-22.5..=-17.5).contains(&loudness),
            "RMS {loudness} dB is not near -20 dBFS"
        );
        assert!(peak(&imported.clip) <= 29_205, "peak above -1 dBFS");
        assert_eq!(imported.clip[0], 0);
        assert_eq!(imported.clip[imported.clip.len() - 1], 0);
    }

    #[test]
    fn a_truncated_mp3_is_unreadable() {
        assert_eq!(decode(TRUNCATED_MP3), Err(CustomSoundError::Unreadable));
    }

    #[test]
    fn an_mp3_longer_than_five_seconds_is_rejected() {
        assert_eq!(decode(TOO_LONG_MP3), Err(CustomSoundError::TooLong));
    }

    #[test]
    fn ogg_opus_is_an_unsupported_format() {
        assert_eq!(decode(OPUS_OGG), Err(CustomSoundError::UnsupportedFormat));
    }

    #[test]
    fn garbage_with_an_audio_signature_is_an_error_and_not_a_panic() {
        let mut id3 = b"ID3\x04\x00\x00\x00\x00\x00\x00".to_vec();
        id3.resize(1_024, 0);
        let mut ogg = b"OggS\x00\x00\x00\x00\x00\x00\x00\x00".to_vec();
        ogg.resize(1_024, 0xFF);
        let mut sync = vec![0xFF, 0xFB, 0x90, 0x64];
        sync.resize(1_024, 0x00);
        for bytes in [id3, ogg, sync] {
            assert!(decode(&bytes).is_err(), "garbage must not decode");
        }
    }

    #[test]
    fn an_unsupported_rate_or_channel_count_is_rejected() {
        let signal = sine(48_000, 10, 0.5);
        let too_low = wav(1, 1, 4_000, 16, &pcm16(&signal));
        assert_eq!(decode(&too_low), Err(CustomSoundError::UnsupportedFormat));
        let three_channels = wav(1, 3, 48_000, 16, &pcm16(&signal));
        assert_eq!(
            decode(&three_channels),
            Err(CustomSoundError::UnsupportedFormat)
        );
        let float_64 = wav(3, 1, 48_000, 64, &float32(&signal));
        assert_eq!(decode(&float_64), Err(CustomSoundError::UnsupportedFormat));
        // PCM 32 is outside the accepted set; only 8/16/24 and float 32 are.
        let pcm_32 = wav(1, 1, 48_000, 32, &vec![0u8; 400]);
        assert_eq!(decode(&pcm_32), Err(CustomSoundError::UnsupportedFormat));
    }

    #[test]
    fn a_file_is_stored_atomically_and_replaced() {
        let dir = tempfile::tempdir().expect("tempdir");
        let path = dir.path().join(file_name(EventSound::UserJoin));
        assert_eq!(
            path.file_name().and_then(|name| name.to_str()),
            Some("userJoin.wav")
        );
        let first = decode(&wav(1, 1, 48_000, 16, &pcm16(&sine(48_000, 10, 0.5))))
            .expect("first")
            .clip;
        store(&path, &first).expect("store");
        let loaded = load(&path).expect("load");
        assert_eq!(&*loaded, first.as_slice());
        assert!(!dir.path().join("userJoin.wav.tmp").exists());

        let second = decode(&wav(1, 1, 48_000, 16, &pcm16(&sine(48_000, 20, 0.4))))
            .expect("second")
            .clip;
        store(&path, &second).expect("replace");
        let loaded = load(&path).expect("load replaced");
        assert_eq!(&*loaded, second.as_slice());
        assert!(!dir.path().join("userJoin.wav.tmp").exists());

        std::fs::remove_file(&path).expect("reset");
        assert!(load(&path).is_none());
    }

    #[test]
    fn the_display_name_is_a_basename_and_never_a_path() {
        // The destination is always `<event id>.wav`, whatever the source was
        // called; only the display name keeps the basename.
        let name = display_name(Path::new(r"..\..\evil.wav")).expect("name");
        assert_eq!(name, "evil.wav");
        let name = display_name(Path::new("../../etc/secret.mp3")).expect("name");
        assert_eq!(name, "secret.mp3");
        assert_eq!(file_name(EventSound::SoundOff), "soundOff.wav");
        let long = format!("{}.wav", "x".repeat(90));
        assert_eq!(
            display_name(Path::new(&long))
                .expect("name")
                .chars()
                .count(),
            MAX_NAME_CHARS
        );
    }
}
