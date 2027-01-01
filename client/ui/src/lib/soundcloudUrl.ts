/**
 * The strict SoundCloud track-link parser used by the music dialog and the
 * chat action (stage P41).
 *
 * It mirrors `server/internal/music/url.go` (see `url_test.go` for the table
 * copied by the unit test): only canonical `https://soundcloud.com/<user>/
 * <track>` links are accepted. Short links, playlists, profiles, query strings
 * and foreign hosts are rejected instead of being expanded over the network.
 *
 * Unlisted tracks (`/<user>/<track>/s-<secret>`) are rejected too: the server
 * broadcasts `Channel.music` to everyone who can view the channel, and the
 * secret must never leave the room that may play the track.
 */

export const MAX_SOUNDCLOUD_URL_BYTES = 512;

export type SoundCloudError =
  | "empty"
  | "shortLink"
  | "playlist"
  | "profile"
  | "notSoundCloud"
  | "private"
  | "invalid";

export type SoundCloudResult =
  | { ok: true; url: string }
  | { ok: false; error: SoundCloudError };

const SOUNDCLOUD_HOSTS = new Set([
  "soundcloud.com",
  "www.soundcloud.com",
  "m.soundcloud.com",
]);

/** SoundCloud permalinks are plain ASCII: letters, digits, `-` and `_`. */
function validSlug(segment: string): boolean {
  return segment.length > 0 && /^[A-Za-z0-9_-]+$/.test(segment);
}

function tooLong(link: string): boolean {
  if (typeof TextEncoder === "undefined") {
    return link.length > MAX_SOUNDCLOUD_URL_BYTES;
  }
  return (
    new TextEncoder().encode(link).length > MAX_SOUNDCLOUD_URL_BYTES
  );
}

/**
 * Validates one raw value and returns its canonical form or a user-facing
 * error kind. The error never contains the input, so it is safe to log.
 */
export function parseSoundCloudUrl(raw: string): SoundCloudResult {
  const link = raw.trim();
  if (link.length === 0) {
    return { ok: false, error: "empty" };
  }
  if (tooLong(link) || link.includes("\\")) {
    return { ok: false, error: "invalid" };
  }
  for (const character of link) {
    const code = character.charCodeAt(0);
    if (code < 0x20 || code === 0x7f) {
      return { ok: false, error: "invalid" };
    }
  }

  // WHATWG URL drops an explicit default port (`:443`), while the Go parser
  // rejects it. Check the raw authority before parsing so both sides agree.
  const scheme = /^https:\/\//i.exec(link);
  if (scheme === null) {
    return {
      ok: false,
      error: link.toLowerCase().startsWith("http://")
        ? "notSoundCloud"
        : "invalid",
    };
  }
  const authority = link.slice(scheme[0].length).split(/[/?#]/, 1)[0] ?? "";
  if (authority.includes(":")) {
    return { ok: false, error: "invalid" };
  }
  // WHATWG URL normalises `.` and `..` segments (including `%2e`) before
  // pathname validation, while the server's Go parser rejects them. Check the
  // raw path first so both sides accept exactly the same links.
  const rawPath =
    link.slice(scheme[0].length + authority.length).split(/[?#]/, 1)[0] ?? "";
  if (rawPath.includes("%")) {
    return { ok: false, error: "invalid" };
  }
  for (const segment of rawPath.split("/")) {
    if (segment === "." || segment === "..") {
      return { ok: false, error: "invalid" };
    }
  }

  let parsed: URL;
  try {
    parsed = new URL(link);
  } catch {
    return { ok: false, error: "notSoundCloud" };
  }
  if (parsed.protocol !== "https:" || parsed.username || parsed.password) {
    return { ok: false, error: "notSoundCloud" };
  }
  const host = parsed.hostname.toLowerCase();
  if (!SOUNDCLOUD_HOSTS.has(host)) {
    return {
      ok: false,
      error: host === "on.soundcloud.com" ? "shortLink" : "notSoundCloud",
    };
  }
  if (parsed.pathname.includes("%")) {
    return { ok: false, error: "invalid" };
  }

  const segments = parsed.pathname.replace(/^\//, "").split("/");
  // `/artist` and `/artist/` are profiles, not tracks.
  if (
    (segments.length === 1 && validSlug(segments[0] ?? "")) ||
    (segments.length === 2 &&
      segments[1] === "" &&
      validSlug(segments[0] ?? ""))
  ) {
    return { ok: false, error: "profile" };
  }
  if (segments.length < 2 || segments.length > 3) {
    return { ok: false, error: "invalid" };
  }
  for (const segment of segments) {
    if (!validSlug(segment)) {
      return { ok: false, error: "invalid" };
    }
  }
  // `/<user>/sets/<name>` and `/<user>/sets` are playlists.
  if (segments[1] === "sets") {
    return { ok: false, error: "playlist" };
  }
  if (segments.length === 3) {
    // `/<user>/<track>/s-<secret>` is an unlisted track. Its secret may not be
    // broadcast to viewers who cannot join the room, so it is refused here.
    if (segments[2]?.startsWith("s-")) {
      return { ok: false, error: "private" };
    }
    return { ok: false, error: "invalid" };
  }

  const url = `https://soundcloud.com/${segments.join("/")}`;
  if (tooLong(url)) {
    return { ok: false, error: "invalid" };
  }
  return { ok: true, url };
}

/**
 * Finds the first SoundCloud-looking link in a message body.
 *
 * Unlike `findSoundCloudTrack` this also returns short links, playlists and
 * profiles: the chat action opens the dialog with the hint instead of silently
 * hiding the action.
 */
export function findSoundCloudLink(text: string): string | null {
  const candidates = text.match(/https?:\/\/[^\s<>"'`]+/gi) ?? [];
  for (const candidate of candidates) {
    const trimmed = candidate.replace(/[.,;!?)\]}'"]+$/, "");
    let parsed: URL;
    try {
      parsed = new URL(trimmed);
    } catch {
      continue;
    }
    const host = parsed.hostname.toLowerCase();
    if (host === "soundcloud.com" || host.endsWith(".soundcloud.com")) {
      return trimmed;
    }
  }
  return null;
}

/**
 * Finds the first valid SoundCloud track link in a message body.
 *
 * Chat markup renders only http(s) links, so the same textual candidates are
 * enough here. Trailing punctuation is dropped before validation.
 */
export function findSoundCloudTrack(text: string): string | null {
  const candidates = text.match(/https?:\/\/[^\s<>"'`]+/gi) ?? [];
  for (const candidate of candidates) {
    const trimmed = candidate.replace(/[.,;!?)\]}'"]+$/, "");
    const result = parseSoundCloudUrl(trimmed);
    if (result.ok) {
      return result.url;
    }
  }
  return null;
}
