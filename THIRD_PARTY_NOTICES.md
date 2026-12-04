# Third-party notices

RosTalk is distributed under the [MIT License](LICENSE). The binaries also
contain third-party software under its own licenses. The full dependency
graph is pinned in `client/src-tauri/Cargo.lock`, `client/ui/package-lock.json`
and the `go.sum` files; every crate, npm package and Go module ships its
license text in its source distribution.

All dependencies are under permissive licenses (MIT, Apache-2.0, BSD, ISC,
Zlib, Unicode-3.0 and similar) except the components listed below. RosTalk
itself links no GPL, LGPL or AGPL code. The optional music gateway bundle ships
a separate GPLv3 ffmpeg executable and a yt-dlp executable; they run as
separate programs and are not linked into RosTalk.

## Notable components

| Component | Used in | License |
|---|---|---|
| [LiveKit Server](https://github.com/livekit/livekit-server) | server (embedded SFU) | Apache-2.0 |
| [Pion WebRTC](https://github.com/pion/webrtc) | server | MIT |
| [modernc.org/sqlite](https://gitlab.com/cznic/sqlite) | server | BSD-3-Clause |
| [LiveKit Rust SDK](https://github.com/livekit/rust-sdks) (`livekit`, `libwebrtc`, `webrtc-sys`) | client voice engine | Apache-2.0 |
| [WebRTC](https://webrtc.googlesource.com/src) (prebuilt `libwebrtc`, audio processing) | client voice engine | BSD-3-Clause |
| [Tauri](https://github.com/tauri-apps/tauri) | client shell | Apache-2.0 OR MIT |
| [cpal](https://github.com/RustAudio/cpal) | client audio I/O | Apache-2.0 |
| [nnnoiseless](https://github.com/jneem/nnnoiseless) (RNNoise port) | client noise suppression | BSD-3-Clause |
| [dfn3_rs](https://github.com/TanixLu/dfn3_rs) with the [DeepFilterNet](https://github.com/Rikorose/DeepFilterNet) model | client noise suppression | MIT OR Apache-2.0 |
| [russh](https://github.com/warp-tech/russh) | server setup wizard (SSH) | Apache-2.0 |
| [React](https://react.dev), [Radix UI](https://www.radix-ui.com), [Tailwind CSS](https://tailwindcss.com) | client interface | MIT |
| [Golos Text](https://github.com/googlefonts/golos-text) | client interface font | SIL Open Font License 1.1 (`client/ui/src/assets/fonts/golos-text/OFL.txt`) |
| [Noto Color Emoji](https://github.com/googlefonts/noto-emoji) | client emoji font | SIL Open Font License 1.1 (`client/ui/src/assets/fonts/noto-emoji/OFL.txt`) |
| [arrayvec](https://github.com/bluss/arrayvec) | client (transitive through Symphonia) | MIT OR Apache-2.0 |
| [core_detect](https://crates.io/crates/core_detect) | client (transitive through Symphonia) | MIT/Apache-2.0 |
| [encoding_rs](https://github.com/hsivonen/encoding_rs) | client (transitive through Symphonia) | (Apache-2.0 OR MIT) AND BSD-3-Clause |
| [extended](https://crates.io/crates/extended) | client (transitive through Symphonia) | MIT |
| [multiversion_no_op](https://github.com/calebzulawski/multiversion) | client (transitive through Symphonia) | Apache-2.0 OR MIT |
| [yt-dlp](https://github.com/yt-dlp/yt-dlp) 2026.11.23 | music gateway helper (standalone Linux binary) | Unlicense; bundled third-party licences in `LICENSES/yt-dlp.txt` |
| [FFmpeg](https://ffmpeg.org) 7.0.2 static build | music gateway helper (`ffmpeg`; includes libopus, x264, x265 and other libraries) | GPL-3.0-or-later; text in `LICENSES/ffmpeg.txt` |

## File-level copyleft (MPL-2.0)

These libraries are used unmodified. Their source code is available from the
linked repositories and from the Go module proxy or crates.io.

| Component | Used in |
|---|---|
| [hashicorp/go-cleanhttp](https://github.com/hashicorp/go-cleanhttp), [go-retryablehttp](https://github.com/hashicorp/go-retryablehttp), [go-version](https://github.com/hashicorp/go-version), [golang-lru](https://github.com/hashicorp/golang-lru) | server (through LiveKit) |
| [cssparser](https://github.com/servo/rust-cssparser), [selectors](https://github.com/servo/stylo), [dtoa-short](https://github.com/upsuper/dtoa-short) | client (through Tauri) |
| [option-ext](https://github.com/soc/option-ext) | client (through `dirs`) |
| [Symphonia](https://github.com/pdeljanov/Symphonia) (`symphonia` and its `symphonia-core`, `symphonia-format-ogg`, `symphonia-bundle-mp3`, `symphonia-codec-vorbis`, `symphonia-format-riff`, `symphonia-codec-pcm`, `symphonia-metadata`, `symphonia-utils-xiph` crates) | client (MP3 and Ogg Vorbis custom sounds) |

## Music gateway helper bundle

The optional `rostalk-music-gateway_<version>_linux_<arch>.tar.gz` release asset
contains two pinned standalone programs. Their versions and SHA-256 hashes are
recorded in `deploy/fetch-music-helpers.sh`; their licence texts travel in
`LICENSES/` inside the archive.

| Program | Version | License | Source |
|---|---|---|---|
| yt-dlp (standalone Linux build) | 2026.11.23 | Unlicense, plus the third-party licences in its `THIRD_PARTY_LICENSES.txt` | <https://github.com/yt-dlp/yt-dlp/tree/2026.11.23> |
| FFmpeg (static Linux build by johnvansickle.com) | 7.0.2 | GPL-3.0-or-later | <https://ffmpeg.org/releases/ffmpeg-7.0.2.tar.xz> |

**Source offer for the GPLv3 FFmpeg binary.** The complete corresponding source
of FFmpeg 7.0.2 is available at the URL above. The static build recipe and build
information are published at <https://johnvansickle.com/ffmpeg/>. The archive
includes the GPLv3 text and the build's `readme.txt` with the library versions.
This offer applies to the FFmpeg binary distributed with RosTalk; the source is
not modified by the RosTalk project.

## Assets made for RosTalk

The notification sounds in `client/src-tauri/crates/voice/assets/sounds/` are
synthesized by `tools/sounds/generate.mjs` and dedicated to the public domain
under CC0-1.0 (see the `LICENSE.md` next to them).
