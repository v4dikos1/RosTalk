#!/bin/sh
# Writes the Tauri updater manifest (`latest.json`) for a release to stdout.
#
# Split out of deploy/release-all.sh (P40): the manifest can then be checked by
# deploy/client/test-latest-json.sh without a Windows build (`make
# release-json-test`, part of `make check`).
#
#   sh deploy/client/latest-json.sh \
#     --version 0.6.0 \
#     --notes-file dist/notes-0.6.0.md \
#     --signature-file RosTalk-Setup-0.6.0.exe.sig \
#     --url https://github.com/OWNER/REPO/releases/download/v0.6.0/RosTalk-Setup-0.6.0.exe \
#     --mandatory true > latest.json
#
# `--mandatory true` makes the client block the main window until the update is
# installed (P40); `false` (the default) keeps the update optional. The release
# pipeline reads the flag from ROSTALK_RELEASE_MANDATORY, default true.
#
# The notes keep their line breaks as \n inside the single JSON string, and the
# signature is copied from the .sig file without line breaks.
set -eu

die() {
	echo "latest-json.sh: $*" >&2
	exit 1
}

version=
notes_file=
signature_file=
url=
mandatory=false

while [ $# -gt 0 ]; do
	case $1 in
	--version | --notes-file | --signature-file | --url | --mandatory)
		[ $# -ge 2 ] || die "$1 needs a value"
		case $1 in
		--version) version=$2 ;;
		--notes-file) notes_file=$2 ;;
		--signature-file) signature_file=$2 ;;
		--url) url=$2 ;;
		--mandatory) mandatory=$2 ;;
		esac
		shift 2
		;;
	*) die "unknown argument: $1" ;;
	esac
done

[ -n "$version" ] || die "--version is required"
[ -n "$notes_file" ] || die "--notes-file is required"
[ -n "$signature_file" ] || die "--signature-file is required"
[ -n "$url" ] || die "--url is required"
case $mandatory in
true | false) ;;
*) die "--mandatory must be true or false, got $mandatory" ;;
esac

[ -f "$notes_file" ] || die "notes file not found: $notes_file"
[ -f "$signature_file" ] || die "signature file not found: $signature_file"

signature=$(tr -d '\r\n' <"$signature_file")
[ -n "$signature" ] || die "the signature file is empty: $signature_file"

notes_json=$(printf '%s' "$(cat "$notes_file")" | sed -e 's/\\/\\\\/g' -e 's/"/\\"/g' -e 's/\t/\\t/g' | awk 'BEGIN { ORS = "" } NR > 1 { print "\\n" } { print }')

cat <<EOF
{
  "version": "$version",
  "notes": "$notes_json",
  "pub_date": "$(date -u +%Y-%m-%dT%H:%M:%SZ)",
  "mandatory": $mandatory,
  "platforms": {
    "windows-x86_64": {
      "signature": "$signature",
      "url": "$url"
    }
  }
}
EOF
