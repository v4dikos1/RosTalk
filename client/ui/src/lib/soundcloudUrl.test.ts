import { describe, expect, it } from "vitest";

import {
  findSoundCloudLink,
  findSoundCloudTrack,
  MAX_SOUNDCLOUD_URL_BYTES,
  parseSoundCloudUrl,
} from "./soundcloudUrl";

// The table is copied verbatim from server/internal/music/url_test.go so the
// client and the server accept exactly the same track links (P41 A2).
const accepted = [
  {
    name: "plain track",
    raw: "https://soundcloud.com/artist/track",
    want: "https://soundcloud.com/artist/track",
  },
  {
    name: "query and fragment are dropped",
    raw: "https://soundcloud.com/artist/track?si=abc123#t=30",
    want: "https://soundcloud.com/artist/track",
  },
  {
    name: "mobile host is normalised",
    raw: "https://m.soundcloud.com/artist/track",
    want: "https://soundcloud.com/artist/track",
  },
  {
    name: "www host is normalised",
    raw: "https://www.soundcloud.com/artist/track",
    want: "https://soundcloud.com/artist/track",
  },
  {
    name: "uppercase scheme and host are normalised",
    raw: "HTTPS://SOUNDCLOUD.COM/Artist/Track_2",
    want: "https://soundcloud.com/Artist/Track_2",
  },

  {
    name: "surrounding spaces are ignored",
    raw: "  https://soundcloud.com/artist/track  ",
    want: "https://soundcloud.com/artist/track",
  },
];

const rejected = [
  { name: "empty", raw: "" },
  { name: "spaces", raw: "   " },
  { name: "short link", raw: "https://on.soundcloud.com/abc123" },
  { name: "http", raw: "http://soundcloud.com/artist/track" },
  { name: "profile", raw: "https://soundcloud.com/artist" },
  { name: "profile trailing slash", raw: "https://soundcloud.com/artist/" },
  { name: "set", raw: "https://soundcloud.com/artist/sets/my-set" },
  { name: "sets tab", raw: "https://soundcloud.com/artist/sets" },
  {
    name: "foreign lookalike host",
    raw: "https://soundcloud.com.evil.tld/artist/track",
  },
  {
    name: "foreign prefix host",
    raw: "https://evilsoundcloud.com/artist/track",
  },
  {
    name: "userinfo trick",
    raw: "https://soundcloud.com@example.com/artist/track",
  },
  { name: "explicit port", raw: "https://soundcloud.com:443/artist/track" },
  { name: "trailing dot host", raw: "https://soundcloud.com./artist/track" },
  { name: "unicode host", raw: "https://ѕoundcloud.com/artist/track" },
  {
    name: "punycode host",
    raw: "https://xn--soundcloud-8ve.com/artist/track",
  },
  {
    name: "too long",
    raw: `https://soundcloud.com/artist/${"a".repeat(
      MAX_SOUNDCLOUD_URL_BYTES,
    )}`,
  },
  { name: "javascript", raw: "javascript:alert(1)" },
  {
    name: "encoded slash",
    raw: "https://soundcloud.com/artist/track%2Fsecret",
  },
  {
    name: "third segment is not a secret",
    raw: "https://soundcloud.com/artist/track/extra",
  },

  {
    name: "four segments",
    raw: "https://soundcloud.com/artist/track/s-abc/extra",
  },
  { name: "double slash", raw: "https://soundcloud.com/artist//track" },
  { name: "dot segment", raw: "https://soundcloud.com/artist/.." },
  { name: "dot in slug", raw: "https://soundcloud.com/artist/track.mp3" },
  {
    name: "backslash",
    raw: "https://soundcloud.com\\@evil.tld/artist/track",
  },
  {
    name: "control character",
    raw: "https://soundcloud.com/artist/track\x00",
  },
  { name: "no scheme", raw: "soundcloud.com/artist/track" },
  { name: "scheme relative", raw: "//soundcloud.com/artist/track" },
  { name: "localhost", raw: "https://localhost/artist/track" },
];

describe("parseSoundCloudUrl", () => {
  it.each(accepted)("$name", ({ raw, want }) => {
    expect(parseSoundCloudUrl(raw)).toEqual({ ok: true, url: want });
  });

  it.each(rejected)("$name is rejected", ({ raw }) => {
    expect(parseSoundCloudUrl(raw).ok).toBe(false);
  });

  it("rejects dot segments that WHATWG URL normalisation would hide", () => {
    for (const raw of [
      "https://soundcloud.com/artist/./track",
      "https://soundcloud.com/artist/../other/track",
      "https://soundcloud.com/artist/%2e/track",
      "https://soundcloud.com/artist/%2E%2E/other/track",
    ]) {
      expect(parseSoundCloudUrl(raw), raw).toEqual({
        ok: false,
        error: "invalid",
      });
    }
  });

  it("names the parser errors the dialog explains", () => {
    expect(parseSoundCloudUrl("https://on.soundcloud.com/abc")).toEqual({
      ok: false,
      error: "shortLink",
    });
    expect(
      parseSoundCloudUrl("https://soundcloud.com/artist/sets/my-set"),
    ).toEqual({ ok: false, error: "playlist" });
    expect(parseSoundCloudUrl("https://soundcloud.com/artist")).toEqual({
      ok: false,
      error: "profile",
    });
    expect(parseSoundCloudUrl("https://example.com/artist/track")).toEqual({
      ok: false,
      error: "notSoundCloud",
    });
  });

  // An unlisted track carries a secret in the path; the server broadcasts the
  // URL to every viewer of the channel, so both parsers refuse it.
  it.each([
    "https://soundcloud.com/artist/track/s-AbC123",
    "https://soundcloud.com/artist/track/s-",
    "https://m.soundcloud.com/artist/track/s-xyz",
  ])("rejects a private link %s", (raw) => {
    expect(parseSoundCloudUrl(raw)).toEqual({ ok: false, error: "private" });
    expect(findSoundCloudTrack(`вот ${raw}`)).toBeNull();
  });
});

describe("findSoundCloudTrack", () => {
  it("finds a link surrounded by chat text and punctuation", () => {
    expect(
      findSoundCloudTrack(
        "слушаем https://soundcloud.com/artist/track, всем заходить",
      ),
    ).toBe("https://soundcloud.com/artist/track");
    expect(findSoundCloudTrack("без ссылок")).toBeNull();
    expect(
      findSoundCloudTrack("короткая https://on.soundcloud.com/abc"),
    ).toBeNull();
  });
});

describe("findSoundCloudLink", () => {
  it("keeps short links so the dialog can explain them", () => {
    expect(
      findSoundCloudLink("вот https://on.soundcloud.com/abc123"),
    ).toBe("https://on.soundcloud.com/abc123");
    expect(findSoundCloudLink("https://example.com/artist/track")).toBeNull();
    expect(
      findSoundCloudLink("https://soundcloud.com.evil.tld/artist/track"),
    ).toBeNull();
  });
});
