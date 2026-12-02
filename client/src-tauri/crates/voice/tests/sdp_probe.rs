//! P40 SDP probe: the A1 regression against the shipped options, and the A0
//! measurement matrix that produced them.
//!
//! This test does not touch the engine. It talks to the pinned `livekit` 0.12.0
//! room directly, publishes the same tracks with the same publish options the
//! engine uses (read from the engine's own factories through the `test-audio`
//! accessors), and lets the SDK log the generated SDP. It needs a running
//! RosTalk server (Docker Desktop on Windows) and invites from
//! `ROSTALK_TEST_INVITE_CMD`, exactly like `media_integration.rs`.
//!
//! `shipped_options_produce_no_codec_collision` is the regression: it fails when
//! the microphone and the stream audio no longer share their Opus parameters or
//! when the room falls back to a single peer connection.
//!
//! ```text
//! # Set CARGO_TARGET_DIR to a short path if the build hits MAX_PATH.
//! $env:ROSTALK_TEST_LINK='rostalk://join?...'
//! $env:ROSTALK_TEST_INVITE_CMD='docker exec <container> rostalk-server admin invite create --role member --data=/data'
//! cargo test -p rostalk-voice --features "test-audio test-hooks" --test sdp_probe \
//!   shipped_options_produce_no_codec_collision -- --ignored --test-threads=1 --nocapture
//! ```
//!
//! SDP in this log has ICE credentials and local addresses. Keep the log
//! outside the repository; only counts and redacted excerpts go into the report.

#![cfg(feature = "test-audio")]

use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};

use livekit::options::{
    AudioEncoding, DegradationPreference, TrackPublishOptions, VideoCodec, VideoEncoderBackend,
    VideoEncoding, VideoPreset,
};
use livekit::prelude::{
    LocalAudioTrack, LocalTrack, LocalVideoTrack, Room, RoomEvent, RoomOptions, TrackSource,
};
use livekit::webrtc::audio_source::native::NativeAudioSource;
use livekit::webrtc::prelude::{AudioSourceOptions, RtcAudioSource, RtcVideoSource};
use livekit::webrtc::video_source::native::NativeVideoSource;
use livekit::webrtc::video_source::VideoResolution;
use rostalk_core::CoreHandle;
use rostalk_platform::{IdentityVault, MemoryStore};
use rostalk_voice::signalling::SignallingProxy;

const SAMPLE_RATE: u32 = 48_000;
const MIC_BITRATE: u64 = 64_000;
const STREAM_BITRATE: u64 = 128_000;

static COLLISIONS: AtomicU32 = AtomicU32::new(0);
static SEND_DIRECTION_ERRORS: AtomicU32 = AtomicU32::new(0);

struct ProbeLogger;

impl log::Log for ProbeLogger {
    fn enabled(&self, metadata: &log::Metadata<'_>) -> bool {
        let target = metadata.target();
        target.starts_with("livekit::rtc_engine")
            || target == "livekit::room"
            || target == "libwebrtc"
            || target.starts_with("rostalk_voice")
    }

    fn log(&self, record: &log::Record<'_>) {
        if !self.enabled(record.metadata()) {
            return;
        }
        let text = format!("{}", record.args());
        if text.contains("sdp_offer_answer.cc:575") {
            COLLISIONS.fetch_add(1, Ordering::Relaxed);
        }
        if text.contains("Incompatible send direction") {
            SEND_DIRECTION_ERRORS.fetch_add(1, Ordering::Relaxed);
        }
        eprintln!("[{} {}] {}", record.level(), record.target(), text);
    }

    fn flush(&self) {}
}

fn init_logging() {
    static LOGGER: ProbeLogger = ProbeLogger;
    let _ = log::set_logger(&LOGGER);
    log::set_max_level(log::LevelFilter::Trace);
}

fn invite() -> Option<String> {
    if let Ok(command) = std::env::var("ROSTALK_TEST_INVITE_CMD") {
        if !command.is_empty() {
            let output = if cfg!(windows) {
                std::process::Command::new("powershell")
                    .arg("-NoProfile")
                    .arg("-Command")
                    .arg(command)
                    .output()
                    .ok()?
            } else {
                std::process::Command::new("sh")
                    .arg("-c")
                    .arg(command)
                    .output()
                    .ok()?
            };
            let stdout = String::from_utf8_lossy(&output.stdout);
            return stdout
                .lines()
                .find(|line| line.trim_start().starts_with("rostalk://"))
                .map(|line| line.trim().to_owned());
        }
    }
    std::env::var("ROSTALK_TEST_LINK")
        .ok()
        .filter(|value| !value.is_empty())
}

struct Credentials {
    url: String,
    token: String,
    room: String,
    channel: String,
    tls_fingerprint: String,
}

async fn media_credentials(link: &str) -> Option<(CoreHandle, tempfile::TempDir, Credentials)> {
    let dir = tempfile::tempdir().expect("tempdir");
    let vault = IdentityVault::new("test", MemoryStore::new());
    let core =
        CoreHandle::new(Arc::new(vault), dir.path(), Arc::new(|_| {}), "sdp-probe").expect("core");
    let (tx, rx) = std::sync::mpsc::channel();
    core.set_media_sink(Arc::new(move |value| {
        if let Some(value) = value {
            let _ = tx.send(Credentials {
                url: value.url,
                token: value.token,
                room: value.room,
                channel: String::new(),
                tls_fingerprint: value.tls_fingerprint,
            });
        }
    }));
    let state = core
        .connect(rostalk_core::ConnectRequest {
            target: rostalk_core::ConnectTarget::Link {
                link: link.to_owned(),
            },
            nickname: "sdp-probe".to_owned(),
            password: None,
            accept_new_certificate: false,
        })
        .await
        .ok()?;
    let channel = state
        .channels
        .iter()
        .find(|channel| channel.kind == rostalk_core::ChannelKindView::Voice)?;
    let channel_name = channel.name.clone();
    core.join_channel(channel.id, None).await.ok()?;
    let mut credentials =
        tokio::task::spawn_blocking(move || rx.recv_timeout(Duration::from_secs(20)))
            .await
            .ok()?
            .ok()?;
    credentials.channel = channel_name;
    Some((core, dir, credentials))
}

async fn publish_audio(
    room: &Room,
    name: &str,
    channels: u32,
    options: TrackPublishOptions,
) -> Option<String> {
    let native = NativeAudioSource::new(
        AudioSourceOptions {
            echo_cancellation: false,
            noise_suppression: false,
            auto_gain_control: false,
        },
        SAMPLE_RATE,
        channels,
        0,
    );
    let track = LocalAudioTrack::create_audio_track(name, RtcAudioSource::Native(native));
    match room
        .local_participant()
        .publish_track(LocalTrack::Audio(track), options)
        .await
    {
        Ok(publication) => {
            eprintln!("P40 publish {name}: sid={}", publication.sid());
            Some(publication.sid().to_string())
        }
        Err(error) => {
            eprintln!("P40 publish {name} FAILED: {error}");
            None
        }
    }
}

/// Options of the A0 matrix cells: the same shape the engine used before P40.
fn matrix_options(bitrate: u64, dtx: bool, source: TrackSource) -> TrackPublishOptions {
    TrackPublishOptions {
        audio_encoding: Some(AudioEncoding {
            max_bitrate: bitrate,
        }),
        dtx,
        red: true,
        source,
        ..Default::default()
    }
}

struct Bot {
    child: std::process::Child,
    _identity_dir: tempfile::TempDir,
}

impl Bot {
    /// Starts `rostalkctl bot` in the given channel with its own invite. The
    /// bot has no readiness handshake we need here; a short sleep is enough for
    /// it to join before the probe room appears in the same channel.
    fn start(channel: &str) -> Option<Self> {
        let binary = std::env::var("ROSTALK_HCTL_BIN")
            .ok()
            .filter(|value| !value.is_empty())?;
        let link = invite()?;
        let identity_dir = tempfile::tempdir().expect("bot identity dir");
        let child = std::process::Command::new(binary)
            .arg("bot")
            .arg(link)
            .arg("--channel")
            .arg(channel)
            .arg("--tone")
            .arg("--freq")
            .arg("330")
            .arg("--duration")
            .arg("20s")
            .arg("--identity")
            .arg(identity_dir.path().join("bot.key"))
            .arg("--nick")
            .arg("sdp-probe-bot")
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .spawn()
            .expect("start rostalkctl bot");
        std::thread::sleep(Duration::from_secs(3));
        Some(Self {
            child,
            _identity_dir: identity_dir,
        })
    }
}

impl Drop for Bot {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

struct Variant {
    name: &'static str,
    single_pc: bool,
    auto_subscribe: bool,
    bot: bool,
    mic: Option<(u32, bool)>,
    stream: Option<(u32, bool)>,
}

async fn publish_video(room: &Room) {
    let native = NativeVideoSource::new(
        VideoResolution {
            width: 1280,
            height: 720,
        },
        false,
    );
    let track = LocalVideoTrack::create_video_track("screen", RtcVideoSource::Native(native));
    let options = TrackPublishOptions {
        video_encoding: Some(VideoEncoding {
            max_bitrate: 2_500_000,
            max_framerate: 30.0,
        }),
        video_codec: VideoCodec::VP8,
        simulcast: true,
        simulcast_layers: Some(vec![
            VideoPreset {
                width: 320,
                height: 180,
                encoding: VideoEncoding {
                    max_bitrate: 150_000,
                    max_framerate: 30.0,
                },
            },
            VideoPreset {
                width: 640,
                height: 360,
                encoding: VideoEncoding {
                    max_bitrate: 500_000,
                    max_framerate: 30.0,
                },
            },
            VideoPreset {
                width: 1280,
                height: 720,
                encoding: VideoEncoding {
                    max_bitrate: 2_500_000,
                    max_framerate: 30.0,
                },
            },
        ]),
        source: TrackSource::Screenshare,
        video_encoder: VideoEncoderBackend::Software,
        degradation_preference: Some(DegradationPreference::MaintainResolution),
        ..Default::default()
    };
    match room
        .local_participant()
        .publish_track(LocalTrack::Video(track), options)
        .await
    {
        Ok(publication) => eprintln!("P40 publish screen video: sid={}", publication.sid()),
        Err(error) => eprintln!("P40 publish screen video FAILED: {error}"),
    }
}

async fn run_variant(variant: &Variant, video: bool) {
    let Some(link) = invite() else {
        eprintln!("P40 skip {}: no invite", variant.name);
        return;
    };
    let Some((core, _dir, credentials)) = media_credentials(&link).await else {
        eprintln!("P40 skip {}: no credentials", variant.name);
        return;
    };
    eprintln!(
        "P40-VARIANT-BEGIN {} single_pc={} auto_subscribe={} bot={} video={} mic={:?} stream={:?} room={} channel={}",
        variant.name,
        variant.single_pc,
        variant.auto_subscribe,
        variant.bot,
        video,
        variant.mic,
        variant.stream,
        credentials.room,
        credentials.channel
    );
    COLLISIONS.store(0, Ordering::Relaxed);

    let _bot = if variant.bot {
        Bot::start(&credentials.channel)
    } else {
        None
    };
    if variant.bot && _bot.is_none() {
        eprintln!(
            "P40-VARIANT-SKIP {}: ROSTALK_HCTL_BIN or invite command missing",
            variant.name
        );
        core.disconnect().await.ok();
        return;
    }

    let proxy = match SignallingProxy::start(&credentials.url, &credentials.tls_fingerprint).await {
        Ok(proxy) => proxy,
        Err(error) => {
            eprintln!("P40-VARIANT-END {} proxy failed: {error}", variant.name);
            return;
        }
    };
    let mut options = RoomOptions::default();
    options.auto_subscribe = variant.auto_subscribe;
    options.single_peer_connection = variant.single_pc;
    let (room, mut events) =
        match Room::connect(proxy.local_url(), &credentials.token, options).await {
            Ok(value) => value,
            Err(error) => {
                eprintln!("P40-VARIANT-END {} connect failed: {error}", variant.name);
                return;
            }
        };
    eprintln!("P40-VARIANT-CONNECTED {}", variant.name);

    if let Some((channels, dtx)) = variant.mic {
        publish_audio(
            &room,
            "microphone",
            channels,
            matrix_options(MIC_BITRATE, dtx, TrackSource::Microphone),
        )
        .await;
        tokio::time::sleep(Duration::from_millis(1500)).await;
    }
    if let Some((channels, dtx)) = variant.stream {
        publish_audio(
            &room,
            "screen-audio",
            channels,
            matrix_options(STREAM_BITRATE, dtx, TrackSource::ScreenshareAudio),
        )
        .await;
        tokio::time::sleep(Duration::from_millis(1500)).await;
    }
    if video {
        publish_video(&room).await;
        tokio::time::sleep(Duration::from_millis(1500)).await;
    }

    // Give the SDK a moment to deliver any late answer / collision lines.
    tokio::time::sleep(Duration::from_secs(2)).await;
    let collisions = COLLISIONS.load(Ordering::Relaxed);
    eprintln!("P40-VARIANT-COLLISIONS {} {collisions}", variant.name);

    let drain_until = Instant::now() + Duration::from_millis(500);
    while Instant::now() < drain_until {
        if let Ok(Some(RoomEvent::Disconnected { reason })) =
            tokio::time::timeout(Duration::from_millis(100), events.recv()).await
        {
            eprintln!("P40-VARIANT-DISCONNECTED {} {reason:?}", variant.name);
        }
    }
    let _ = room.close().await;
    drop(proxy);
    core.disconnect().await.ok();
    eprintln!("P40-VARIANT-END {}", variant.name);
}

/// P40 A1 regression: the shipped options produce no Opus collision.
///
/// The room options and the two publish options come from the engine itself
/// (`probe_room_options`, `probe_voice_publish_options`,
/// `probe_stream_publish_options`), so a change back to single-PC mode or to a
/// different microphone DTX fails here with a collision count instead of
/// silently returning to the owner's `Incompatible send direction` failure.
///
/// A bot is in the room: the engine subscribes to remote microphones
/// explicitly, so the probe uses the SDK's auto-subscribe for the same receive
/// m-lines. Only that flag is overridden; `single_peer_connection` stays as it
/// ships.
#[tokio::test(flavor = "multi_thread")]
#[ignore = "needs a live RosTalk server and the rostalkctl bot"]
async fn shipped_options_produce_no_codec_collision() {
    init_logging();
    let shipped = rostalk_voice::engine::probe_room_options();
    assert!(
        !shipped.single_peer_connection,
        "P40 A1: the engine must open a publisher and a subscriber connection"
    );
    assert!(
        !shipped.auto_subscribe,
        "P40 A1: the engine subscribes explicitly and must not pull screen-share audio"
    );
    let Some(link) = invite() else {
        panic!("no invite: set ROSTALK_TEST_LINK or ROSTALK_TEST_INVITE_CMD");
    };
    let Some((core, _dir, credentials)) = media_credentials(&link).await else {
        panic!("the core returned no media credentials");
    };
    let _bot = Bot::start(&credentials.channel)
        .expect("ROSTALK_HCTL_BIN must point to rostalkctl, with an invite command set");
    COLLISIONS.store(0, Ordering::Relaxed);
    SEND_DIRECTION_ERRORS.store(0, Ordering::Relaxed);

    let proxy = SignallingProxy::start(&credentials.url, &credentials.tls_fingerprint)
        .await
        .expect("signalling proxy");
    let mut options = shipped;
    options.auto_subscribe = true;
    let (room, _events) = Room::connect(proxy.local_url(), &credentials.token, options)
        .await
        .expect("room");
    publish_audio(
        &room,
        "microphone",
        1,
        rostalk_voice::engine::probe_voice_publish_options(MIC_BITRATE),
    )
    .await
    .expect("publish the microphone");
    tokio::time::sleep(Duration::from_millis(1500)).await;
    publish_audio(
        &room,
        "screen-audio",
        rostalk_voice::loopback::STREAM_CHANNELS as u32,
        rostalk_voice::engine::probe_stream_publish_options(),
    )
    .await
    .expect("publish the stream audio");
    // The answering negotiation is where libwebrtc compares the bundled
    // m-lines, so give it more than the publish round trip.
    tokio::time::sleep(Duration::from_secs(3)).await;
    let collisions = COLLISIONS.load(Ordering::Relaxed);
    let send_direction = SEND_DIRECTION_ERRORS.load(Ordering::Relaxed);
    eprintln!("P40-SHIPPED-COLLISIONS {collisions}");
    eprintln!("P40-SHIPPED-SEND-DIRECTION {send_direction}");
    let _ = room.close().await;
    core.disconnect().await.ok();
    assert_eq!(
        collisions, 0,
        "libwebrtc reported bundled payload-type collisions for the shipped options"
    );
    assert_eq!(
        send_direction, 0,
        "the shipped options applied an SDP with an incompatible send direction"
    );
}

#[tokio::test(flavor = "multi_thread")]
#[ignore = "needs a live RosTalk server and P40_TEST_RESTART_CMD"]
async fn server_restart_has_no_send_direction_error() {
    init_logging();
    let restart_command = match std::env::var("P40_TEST_RESTART_CMD") {
        Ok(command) if !command.is_empty() => command,
        _ => {
            eprintln!("P40 skip restart test: P40_TEST_RESTART_CMD is not set");
            return;
        }
    };
    let Some(link) = invite() else {
        panic!("no invite: set ROSTALK_TEST_LINK or ROSTALK_TEST_INVITE_CMD");
    };
    let Some((core, _dir, credentials)) = media_credentials(&link).await else {
        panic!("the core returned no media credentials");
    };
    let _bot = Bot::start(&credentials.channel)
        .expect("ROSTALK_HCTL_BIN must point to rostalkctl, with an invite command set");
    let proxy = SignallingProxy::start(&credentials.url, &credentials.tls_fingerprint)
        .await
        .expect("signalling proxy");
    let mut options = rostalk_voice::engine::probe_room_options();
    options.auto_subscribe = true;
    let (room, mut events) = Room::connect(proxy.local_url(), &credentials.token, options)
        .await
        .expect("room");
    publish_audio(
        &room,
        "microphone",
        1,
        rostalk_voice::engine::probe_voice_publish_options(MIC_BITRATE),
    )
    .await
    .expect("publish the microphone");
    tokio::time::sleep(Duration::from_millis(1500)).await;
    publish_audio(
        &room,
        "screen-audio",
        rostalk_voice::loopback::STREAM_CHANNELS as u32,
        rostalk_voice::engine::probe_stream_publish_options(),
    )
    .await
    .expect("publish the stream audio");
    tokio::time::sleep(Duration::from_secs(2)).await;

    COLLISIONS.store(0, Ordering::Relaxed);
    SEND_DIRECTION_ERRORS.store(0, Ordering::Relaxed);
    eprintln!("P40-RESUME-CMD {restart_command}");
    let status = std::process::Command::new("powershell")
        .arg("-NoProfile")
        .arg("-Command")
        .arg(&restart_command)
        .status();
    eprintln!("P40-RESUME-STATUS {status:?}");

    let mut reconnected = false;
    let deadline = Instant::now() + Duration::from_secs(90);
    while Instant::now() < deadline {
        match tokio::time::timeout(Duration::from_millis(500), events.recv()).await {
            Ok(Some(RoomEvent::Reconnected)) => {
                reconnected = true;
                eprintln!("P40-RESUME-EVENT Reconnected");
            }
            Ok(Some(RoomEvent::Reconnecting)) => eprintln!("P40-RESUME-EVENT Reconnecting"),
            Ok(Some(RoomEvent::LocalTrackRepublished {
                previous_sid,
                publication,
                ..
            })) => {
                eprintln!(
                    "P40-RESUME-EVENT LocalTrackRepublished previous={previous_sid} new={}",
                    publication.sid()
                );
            }
            Ok(Some(RoomEvent::Disconnected { reason })) => {
                eprintln!("P40-RESUME-EVENT Disconnected {reason:?}");
                break;
            }
            Ok(Some(_)) => {}
            Ok(None) => break,
            Err(_) => {
                if reconnected {
                    // One quiet second after the reconnect is enough for the
                    // applied SDP to be reported by libwebrtc.
                    break;
                }
            }
        }
    }
    let collisions = COLLISIONS.load(Ordering::Relaxed);
    let send_direction = SEND_DIRECTION_ERRORS.load(Ordering::Relaxed);
    eprintln!("P40-RESUME-COLLISIONS {collisions}");
    eprintln!("P40-RESUME-SEND-DIRECTION {send_direction}");
    let _ = room.close().await;
    core.disconnect().await.ok();
    assert!(
        reconnected,
        "the room never reported Reconnected, so the restart did not exercise the resume path"
    );
    assert_eq!(
        collisions, 0,
        "libwebrtc reported bundled payload-type collisions after the restart"
    );
    assert_eq!(
        send_direction, 0,
        "the resume applied an SDP with an incompatible send direction"
    );
}

#[tokio::test(flavor = "multi_thread")]
#[ignore = "needs a live RosTalk server; the measurement spike of P40 A0"]
async fn sdp_collision_matrix() {
    init_logging();
    let variants = [
        // No remote subscriber: does the collision need a receive m-line?
        Variant {
            name: "mic_only_no_remote",
            single_pc: true,
            auto_subscribe: false,
            bot: false,
            mic: Some((1, true)),
            stream: None,
        },
        // A bot in the same room, subscribed: the recv m-line appears.
        Variant {
            name: "mic_only_with_remote",
            single_pc: true,
            auto_subscribe: true,
            bot: true,
            mic: Some((1, true)),
            stream: None,
        },
        Variant {
            name: "stream_only_stereo",
            single_pc: true,
            auto_subscribe: true,
            bot: true,
            mic: None,
            stream: Some((2, false)),
        },
        Variant {
            name: "stream_only_mono",
            single_pc: true,
            auto_subscribe: true,
            bot: true,
            mic: None,
            stream: Some((1, false)),
        },
        Variant {
            name: "both_current",
            single_pc: true,
            auto_subscribe: true,
            bot: true,
            mic: Some((1, true)),
            stream: Some((2, false)),
        },
        Variant {
            name: "both_mic_dtx_off",
            single_pc: true,
            auto_subscribe: true,
            bot: true,
            mic: Some((1, false)),
            stream: Some((2, false)),
        },
        Variant {
            name: "both_stream_dtx_on",
            single_pc: true,
            auto_subscribe: true,
            bot: true,
            mic: Some((1, true)),
            stream: Some((2, true)),
        },
        Variant {
            name: "both_stream_mono",
            single_pc: true,
            auto_subscribe: true,
            bot: true,
            mic: Some((1, true)),
            stream: Some((1, false)),
        },
        Variant {
            name: "both_dual_pc",
            single_pc: false,
            auto_subscribe: true,
            bot: true,
            mic: Some((1, true)),
            stream: Some((2, false)),
        },
        Variant {
            name: "mic_only_dual_pc",
            single_pc: false,
            auto_subscribe: true,
            bot: true,
            mic: Some((1, true)),
            stream: None,
        },
        // Dual PC has no receive m-lines on the publisher PC. Both send
        // m-lines must still agree with each other: same dtx gives the same
        // Opus fmtp, a different dtx does not.
        Variant {
            name: "both_dual_pc_mic_dtx_off",
            single_pc: false,
            auto_subscribe: true,
            bot: true,
            mic: Some((1, false)),
            stream: Some((2, false)),
        },
        Variant {
            name: "both_dual_pc_stream_dtx_on",
            single_pc: false,
            auto_subscribe: true,
            bot: true,
            mic: Some((1, true)),
            stream: Some((2, true)),
        },
        Variant {
            name: "both_dual_pc_stream_mono",
            single_pc: false,
            auto_subscribe: true,
            bot: true,
            mic: Some((1, true)),
            stream: Some((1, false)),
        },
    ];
    for variant in &variants {
        run_variant(variant, false).await;
        tokio::time::sleep(Duration::from_secs(1)).await;
    }
}

/// VP8 with `x-google-start-bitrate` on the native screen track: the same
/// single-PC munge, a different codec. One bot so the receive m-lines exist.
#[tokio::test(flavor = "multi_thread")]
#[ignore = "needs a live RosTalk server; the measurement spike of P40 A0"]
async fn sdp_vp8_probe() {
    init_logging();
    let variants = [
        Variant {
            name: "video_single_pc",
            single_pc: true,
            auto_subscribe: true,
            bot: true,
            mic: Some((1, true)),
            stream: None,
        },
        Variant {
            name: "video_dual_pc",
            single_pc: false,
            auto_subscribe: true,
            bot: true,
            mic: Some((1, true)),
            stream: None,
        },
    ];
    for variant in &variants {
        run_variant(variant, true).await;
        tokio::time::sleep(Duration::from_secs(1)).await;
    }
}

/// Full SDK restart (`handle_restarted`) is the only place that emits
/// `LocalTrackRepublished`. A server restart makes the resume fail, and the SDK
/// falls back to a fresh connection, which should show the new sids here.
#[tokio::test(flavor = "multi_thread")]
#[ignore = "needs a live RosTalk server and P40_TEST_RESTART_CMD"]
async fn local_track_republished_after_server_restart() {
    init_logging();
    let restart_command = match std::env::var("P40_TEST_RESTART_CMD") {
        Ok(command) if !command.is_empty() => command,
        _ => {
            eprintln!("P40 skip restart test: P40_TEST_RESTART_CMD is not set");
            return;
        }
    };
    let Some(link) = invite() else {
        eprintln!("P40 skip restart test: no invite");
        return;
    };
    let Some((core, _dir, credentials)) = media_credentials(&link).await else {
        eprintln!("P40 skip restart test: no credentials");
        return;
    };
    let proxy = SignallingProxy::start(&credentials.url, &credentials.tls_fingerprint)
        .await
        .expect("proxy");
    let mut options = RoomOptions::default();
    options.auto_subscribe = false;
    options.single_peer_connection = true;
    let (room, mut events) = Room::connect(proxy.local_url(), &credentials.token, options)
        .await
        .expect("room");
    let mic_sid = publish_audio(
        &room,
        "microphone",
        1,
        matrix_options(MIC_BITRATE, true, TrackSource::Microphone),
    )
    .await;
    tokio::time::sleep(Duration::from_secs(2)).await;
    let stream_sid = publish_audio(
        &room,
        "screen-audio",
        2,
        matrix_options(STREAM_BITRATE, false, TrackSource::ScreenshareAudio),
    )
    .await;
    tokio::time::sleep(Duration::from_secs(2)).await;
    eprintln!("P40-RESTART-BEFORE mic={mic_sid:?} stream={stream_sid:?}");

    eprintln!("P40-RESTART-CMD {restart_command}");
    let status = std::process::Command::new("powershell")
        .arg("-NoProfile")
        .arg("-Command")
        .arg(&restart_command)
        .status();
    eprintln!("P40-RESTART-STATUS {status:?}");

    let deadline = Instant::now() + Duration::from_secs(60);
    while Instant::now() < deadline {
        match tokio::time::timeout(Duration::from_millis(500), events.recv()).await {
            Ok(Some(event)) => match event {
                RoomEvent::Reconnecting => eprintln!("P40-RESTART-EVENT Reconnecting"),
                RoomEvent::Reconnected => eprintln!("P40-RESTART-EVENT Reconnected"),
                RoomEvent::Disconnected { reason } => {
                    eprintln!("P40-RESTART-EVENT Disconnected {reason:?}")
                }
                RoomEvent::LocalTrackRepublished {
                    previous_sid,
                    publication,
                    ..
                } => eprintln!(
                    "P40-RESTART-EVENT LocalTrackRepublished previous={previous_sid} new={}",
                    publication.sid()
                ),
                RoomEvent::LocalTrackPublished { publication, .. } => {
                    eprintln!(
                        "P40-RESTART-EVENT LocalTrackPublished {}",
                        publication.sid()
                    )
                }
                _ => {}
            },
            Ok(None) => break,
            Err(_) => {}
        }
    }
    let sids: Vec<String> = room
        .local_participant()
        .track_publications()
        .into_keys()
        .map(|sid| sid.to_string())
        .collect();
    eprintln!("P40-RESTART-AFTER sids={sids:?}");
    let _ = room.close().await;
    core.disconnect().await.ok();
}
