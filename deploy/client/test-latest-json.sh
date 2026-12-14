#!/bin/sh
# Checks that deploy/client/latest-json.sh writes a manifest the client can
# read: valid JSON, the required fields, the notes escaped into one string, the
# signature without line breaks, and the mandatory flag both ways (P40).
#
# Runs without a build or a Windows machine: `make release-json-test`, part of
# `make check`. Needs node (already required for the UI builds).
set -eu

ROOT=$(CDPATH= cd -- "$(dirname -- "$0")/../.." && pwd)
GEN="$ROOT/deploy/client/latest-json.sh"
TMP=$(mktemp -d "${TMPDIR:-/tmp}/rostalk-latest-json.XXXXXX")
trap 'rm -rf "$TMP"' EXIT HUP INT TERM

fail() {
	echo "test-latest-json.sh: $*" >&2
	exit 1
}

URL="https://github.com/owner/repo/releases/download/v0.6.0/RosTalk-Setup-0.6.0.exe"
NOTES_LINE='- кавычки "и" обратный \ слэш'
printf '%s\n' 'RosTalk 0.6.0' '' "$NOTES_LINE" >"$TMP/notes.md"
printf '%s\n' 'trusted-comment' 'dW50cnVzdGVk' >"$TMP/installer.sig"

# manifest <expected mandatory> [extra args...]
manifest() {
	want_mandatory=$1
	shift
	sh "$GEN" --version 0.6.0 --notes-file "$TMP/notes.md" \
		--signature-file "$TMP/installer.sig" --url "$URL" "$@" >"$TMP/latest.json" ||
		fail "latest-json.sh failed for mandatory=$want_mandatory"
	node -e '
		const fs = require("fs");
		const m = JSON.parse(fs.readFileSync(process.argv[1], "utf8"));
		const want = process.argv[2] === "true";
		const line = process.argv[3];
		const url = process.argv[4];
		const problems = [];
		if (m.version !== "0.6.0") problems.push("version " + m.version);
		if (m.mandatory !== want) problems.push("mandatory " + m.mandatory);
		if (typeof m.notes !== "string" || !m.notes.includes(line)) {
			problems.push("notes " + JSON.stringify(m.notes));
		}
		if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/.test(m.pub_date)) {
			problems.push("pub_date " + m.pub_date);
		}
		const win = m.platforms && m.platforms["windows-x86_64"];
		if (!win) problems.push("platforms");
		else {
			if (win.signature !== "trusted-commentdW50cnVzdGVk") {
				problems.push("signature " + win.signature);
			}
			if (win.url !== url) problems.push("url " + win.url);
		}
		if (problems.length) {
			console.error("test-latest-json.sh: " + problems.join("; "));
			process.exit(1);
		}
	' "$TMP/latest.json" "$want_mandatory" "$NOTES_LINE" "$URL" ||
		fail "manifest is wrong for mandatory=$want_mandatory"
}

manifest true --mandatory true
manifest false --mandatory false
# The flag defaults to false: a manifest without it keeps the update optional.
manifest false

if sh "$GEN" --version 0.6.0 --notes-file "$TMP/notes.md" \
	--signature-file "$TMP/installer.sig" --url "$URL" --mandatory maybe >/dev/null 2>&1; then
	fail "an unknown --mandatory value must fail"
fi

: >"$TMP/empty.sig"
if sh "$GEN" --version 0.6.0 --notes-file "$TMP/notes.md" \
	--signature-file "$TMP/empty.sig" --url "$URL" --mandatory true >/dev/null 2>&1; then
	fail "an empty signature file must fail"
fi

echo "latest-json.sh: OK — mandatory true/false/default, notes escaping, signature and url"
