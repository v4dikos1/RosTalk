#!/bin/sh
# Fetch the pinned standalone helpers and assemble one music gateway tarball.
#
#   sh deploy/fetch-music-helpers.sh --arch amd64 --version 0.9.0 \
#       --gateway dist/gateway-amd64 --out dist
#
# deploy/release.sh calls this for linux/amd64 and linux/arm64. Downloads are
# cached in dist/helper-cache (override with CACHE); a rerun works offline when
# the cached files are present and match the pinned SHA-256 hashes. The tarball
# layout is the release contract:
#
#   bin/rostalk-music-gateway
#   bin/yt-dlp
#   bin/ffmpeg
#   VERSION
#   LICENSES/yt-dlp.txt
#   LICENSES/ffmpeg.txt
#
# Bumping a helper:
#   1. choose a new upstream release and download the file for both arches;
#   2. update the version, URL and sha256sum in the tables below (compute the
#      hashes yourself from the downloaded files, do not copy a web page);
#   3. delete the old files in dist/helper-cache;
#   4. rebuild both arches and check `tar -tzf` and `bin/* --version` on Linux.
#
# The helpers are standalone builds: no distro packages and no Python are
# needed on the server. Their licences and source URLs travel inside the
# tarball; see THIRD_PARTY_NOTICES.md.

set -eu

ROOT=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
ARCH=
VERSION=
GATEWAY=
OUT=${OUT:-"$ROOT/dist"}
CACHE=${CACHE:-"$ROOT/dist/helper-cache"}

# ------------------------------------------------------------- pinned pins ---

YTDLP_VERSION=2026.11.23
YTDLP_LICENSE_SHA256=7e12e5df4bae12cb21581ba157ced20e1986a0508dd10d0e8a4ab9a4cf94e85c
YTDLP_THIRD_PARTY_SHA256=510233b06ab5222b087d3384ac82ee3f369fde9991fb71e08175d88b72383584

FFMPEG_VERSION=7.0.2

die() {
	echo "fetch-music-helpers.sh: $*" >&2
	exit 1
}

info() {
	echo "==> $*" >&2
}

usage() {
	cat <<'EOF'
fetch-music-helpers.sh: assemble one rostalk-music-gateway tarball.

Usage: fetch-music-helpers.sh --arch amd64|arm64 --version VER --gateway PATH
                              [--out DIR]

  --arch ARCH      linux architecture: amd64 or arm64
  --version VER    release version written to VERSION and the tarball name
  --gateway PATH   prebuilt linux rostalk-music-gateway binary
  --out DIR        output directory (default: <repo>/dist)

Environment: CACHE (download cache, default <repo>/dist/helper-cache).
EOF
}

while [ $# -gt 0 ]; do
	case "$1" in
	--arch) [ $# -ge 2 ] || die "--arch needs a value"; ARCH=$2; shift 2 ;;
	--version) [ $# -ge 2 ] || die "--version needs a value"; VERSION=$2; shift 2 ;;
	--gateway) [ $# -ge 2 ] || die "--gateway needs a value"; GATEWAY=$2; shift 2 ;;
	--out) [ $# -ge 2 ] || die "--out needs a value"; OUT=$2; shift 2 ;;
	-h | --help) usage; exit 0 ;;
	*) die "unknown argument $1 (see --help)" ;;
	esac
done

[ -n "$ARCH" ] || die "--arch is required"
[ -n "$VERSION" ] || die "--version is required"
[ -n "$GATEWAY" ] || die "--gateway is required"
case "$ARCH" in
amd64 | arm64) ;;
*) die "--arch must be amd64 or arm64, got $ARCH" ;;
esac
case "$VERSION" in
'' | .* | *..* | *[!A-Za-z0-9._-]*) die "--version must look like 1.2.3, got $VERSION" ;;
esac
[ -f "$GATEWAY" ] || die "$GATEWAY does not exist"

case "$ARCH" in
amd64)
	YTDLP_URL="https://github.com/yt-dlp/yt-dlp/releases/download/$YTDLP_VERSION/yt-dlp_linux"
	YTDLP_SHA256=249ddb058234276bc449b9cd9492aad9f133bda5923c61a9e39983ae114ef17d
	FFMPEG_URL="https://johnvansickle.com/ffmpeg/releases/ffmpeg-$FFMPEG_VERSION-amd64-static.tar.xz"
	FFMPEG_SHA256=abda8d77ce8309141f83ab8edf0596834087c52467f6badf376a6a2a4c87cf67
	FFMPEG_DIR="ffmpeg-$FFMPEG_VERSION-amd64-static"
	;;
arm64)
	YTDLP_URL="https://github.com/yt-dlp/yt-dlp/releases/download/$YTDLP_VERSION/yt-dlp_linux_aarch64"
	YTDLP_SHA256=fb847a2e4a9ddc8cf5fcfb4bb7f42ba8969ecf72068def0278074f9d300bd13c
	FFMPEG_URL="https://johnvansickle.com/ffmpeg/releases/ffmpeg-$FFMPEG_VERSION-arm64-static.tar.xz"
	FFMPEG_SHA256=f4149bb2b0784e30e99bdda85471c9b5930d3402014e934a5098b41d0f7201b1
	FFMPEG_DIR="ffmpeg-$FFMPEG_VERSION-arm64-static"
	;;
esac

YTDLP_LICENSE_URL="https://raw.githubusercontent.com/yt-dlp/yt-dlp/$YTDLP_VERSION/LICENSE"
YTDLP_THIRD_PARTY_URL="https://raw.githubusercontent.com/yt-dlp/yt-dlp/$YTDLP_VERSION/THIRD_PARTY_LICENSES.txt"

sha256_of() {
	if command -v sha256sum >/dev/null 2>&1; then
		sha256sum "$1" | awk '{print $1}'
	else
		shasum -a 256 "$1" | awk '{print $1}'
	fi
}

download() { # url destination
	if command -v curl >/dev/null 2>&1; then
		curl -fsSL --retry 2 --connect-timeout 20 -o "$2" "$1"
	elif command -v wget >/dev/null 2>&1; then
		wget -q -O "$2" "$1"
	else
		die "curl or wget is required to download the pinned helpers"
	fi
}

# cached_file URL SHA-256 NAME: return a verified path in $CACHE. A mismatching
# cached file is an error, not a silent redownload: the release must use the
# pinned bytes, and the message says how to repair the cache.
cached_file() {
	url=$1
	want=$2
	name=$3
	file="$CACHE/$name"
	if [ -f "$file" ]; then
		got=$(sha256_of "$file")
		[ "$got" = "$want" ] ||
			die "$file does not match the pinned SHA-256 (got $got, want $want); delete it and rerun"
		info "using cached $name"
	else
		info "downloading $name"
		download "$url" "$file.part" || die "cannot download $url"
		got=$(sha256_of "$file.part")
		[ "$got" = "$want" ] ||
			die "SHA-256 mismatch for $url (got $got, want $want)"
		mv -f "$file.part" "$file"
	fi
	printf '%s\n' "$file"
}

mkdir -p "$CACHE" "$OUT"
CACHE=$(CDPATH= cd -- "$CACHE" && pwd)
OUT=$(CDPATH= cd -- "$OUT" && pwd)

YTDLP_FILE=$(cached_file "$YTDLP_URL" "$YTDLP_SHA256" "yt-dlp_linux_$ARCH")
FFMPEG_FILE=$(cached_file "$FFMPEG_URL" "$FFMPEG_SHA256" "ffmpeg-$FFMPEG_VERSION-$ARCH-static.tar.xz")
YTDLP_LICENSE=$(cached_file "$YTDLP_LICENSE_URL" "$YTDLP_LICENSE_SHA256" "yt-dlp-$YTDLP_VERSION-LICENSE.txt")
YTDLP_THIRD_PARTY=$(cached_file "$YTDLP_THIRD_PARTY_URL" "$YTDLP_THIRD_PARTY_SHA256" "yt-dlp-$YTDLP_VERSION-THIRD_PARTY_LICENSES.txt")

TMP=$(mktemp -d "${TMPDIR:-/tmp}/rostalk-helpers.XXXXXX")
trap 'rm -rf "$TMP"' EXIT INT TERM

STAGE="$TMP/package"
mkdir -p "$STAGE/bin" "$STAGE/LICENSES"

info "unpacking ffmpeg $FFMPEG_VERSION ($ARCH)"
tar -xJf "$FFMPEG_FILE" -C "$TMP" \
	"$FFMPEG_DIR/ffmpeg" "$FFMPEG_DIR/GPLv3.txt" "$FFMPEG_DIR/readme.txt" ||
	die "cannot unpack $FFMPEG_FILE (tar with xz support is required)"
[ -f "$TMP/$FFMPEG_DIR/ffmpeg" ] || die "$FFMPEG_FILE does not contain $FFMPEG_DIR/ffmpeg"

cp "$GATEWAY" "$STAGE/bin/rostalk-music-gateway"
cp "$YTDLP_FILE" "$STAGE/bin/yt-dlp"
cp "$TMP/$FFMPEG_DIR/ffmpeg" "$STAGE/bin/ffmpeg"
chmod 0755 "$STAGE/bin/rostalk-music-gateway" "$STAGE/bin/yt-dlp" "$STAGE/bin/ffmpeg"

{
	echo "RosTalk music gateway helper licence: yt-dlp $YTDLP_VERSION"
	echo "Source: https://github.com/yt-dlp/yt-dlp/tree/$YTDLP_VERSION"
	echo
	cat "$YTDLP_LICENSE"
	echo
	echo "================================================================"
	echo "yt-dlp third-party licences (THIRD_PARTY_LICENSES.txt)"
	echo "================================================================"
	echo
	cat "$YTDLP_THIRD_PARTY"
} >"$STAGE/LICENSES/yt-dlp.txt"

{
	echo "RosTalk music gateway helper licence: ffmpeg $FFMPEG_VERSION"
	echo "Source: https://ffmpeg.org/releases/ffmpeg-$FFMPEG_VERSION.tar.xz"
	echo "Static build: https://johnvansickle.com/ffmpeg/"
	echo
	cat "$TMP/$FFMPEG_DIR/readme.txt"
	echo
	echo "================================================================"
	echo "GNU General Public License version 3"
	echo "================================================================"
	echo
	cat "$TMP/$FFMPEG_DIR/GPLv3.txt"
} >"$STAGE/LICENSES/ffmpeg.txt"

cat >"$STAGE/VERSION" <<EOF
version=$VERSION
gateway_version=$VERSION
yt-dlp=$YTDLP_VERSION
ffmpeg=$FFMPEG_VERSION
arch=$ARCH
EOF

NAME="rostalk-music-gateway_${VERSION}_linux_${ARCH}.tar.gz"
info "writing $OUT/$NAME"
tar -czf "$OUT/$NAME" -C "$STAGE" bin VERSION LICENSES ||
	die "cannot write $OUT/$NAME"

echo
echo "$OUT/$NAME"
echo "sha256 $(sha256_of "$OUT/$NAME")"
echo "yt-dlp $YTDLP_VERSION, ffmpeg $FFMPEG_VERSION, $ARCH"
