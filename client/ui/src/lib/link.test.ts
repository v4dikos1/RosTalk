import { describe, expect, it } from "vitest";

import { isLoopbackHost, parseInviteLink, shortFingerprint } from "./link";

const fingerprint = "ab".repeat(32);

describe("parseInviteLink", () => {
  it.each([
    ["host", "h%6fst", "other.example"],
    ["fp", "%66p", "cd".repeat(32)],
    ["invite", "inv%69te", "second"],
    ["password", "pass%77ord", "second"],
  ])("rejects repeated %s even when encoded or empty", (key, encoded, value) => {
    const link = `rostalk://join?host=voice.example&fp=${fingerprint}&invite=first&password=first`;
    for (const repeat of [`${key}=${value}`, `${encoded}=${value}`, `${key}=`, encoded]) {
      expect(parseInviteLink(`${link}&${repeat}`)).toEqual({
        ok: false,
        error: "invalidLink",
      });
    }
  });

  it("rejects an empty first occurrence and identical repeats", () => {
    const link = `hearth://join?host=voice.example&fp=${fingerprint}`;
    for (const repeat of ["invite=&invite=second", "password&password", "host=voice.example"]) {
      expect(parseInviteLink(`${link}&${repeat}`).ok).toBe(false);
    }
  });

  it("preserves unique decoded fields and repeated future parameters", () => {
    const raw = `rostalk://join/?h%6fst=[2001:db8::1]:8443&%66p=${fingerprint}&future=x&future=y&invite=a%26invite%3Db`;
    expect(parseInviteLink(raw)).toMatchObject({
      ok: true,
      link: { host: "[2001:db8::1]:8443", fingerprint, invite: "a&invite=b", raw },
    });
  });

  it.each(["user@join", ":example@join", "join/path"])(
    "rejects malformed join targets (%s)",
    (target) => {
      expect(parseInviteLink(`rostalk://${target}?host=voice.example&fp=${fingerprint}`).ok).toBe(false);
    },
  );

  it.each([
    "user%40voice.example", "voice.example/path", "voice..example", "-bad.example",
    "voice.example:0", "voice.example:65536", "voice.example:abc",
    "2001:db8::1", "[2001:db8::1]x", "[:::]",
  ])("rejects malformed server addresses (%s)", (host) => {
    expect(parseInviteLink(`rostalk://join?host=${host}&fp=${fingerprint}`).ok).toBe(false);
  });

  it("keeps the host and fingerprint exactly as given", () => {
    const result = parseInviteLink(
      `rostalk://join?host=192.168.0.13:7443&fp=${fingerprint}&invite=token`,
    );
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.link.host).toBe("192.168.0.13:7443");
      expect(result.link.fingerprint).toBe(fingerprint);
      expect(result.link.invite).toBe("token");
      expect(result.link.password).toBeNull();
    }
  });

  it("trims the host and the fingerprint and keeps an empty invite as null", () => {
    const result = parseInviteLink(
      `rostalk://join?host=%20192.168.0.13:7443%20&fp=%20${fingerprint}%20&invite=`,
    );
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.link.host).toBe("192.168.0.13:7443");
      expect(result.link.fingerprint).toBe(fingerprint);
      expect(result.link.invite).toBeNull();
    }
  });

  it("carries a password when the server uses password login", () => {
    const result = parseInviteLink(
      `rostalk://join?host=rostalk.example&fp=${fingerprint}&password=s3cret`,
    );
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.link.password).toBe("s3cret");
      expect(result.link.invite).toBeNull();
    }
  });

  it("rejects a non-rostalk URL even when the rest looks like an invite", () => {
    // The protocol check must run on its own: a URL with a valid join host,
    // host and fingerprint would otherwise be accepted.
    expect(
      parseInviteLink(
        `https://join?host=192.168.0.13:7443&fp=${fingerprint}`,
      ),
    ).toEqual({ ok: false, error: "invalidLink" });
  });

  it("accepts a hearth:// link printed before the rename", () => {
    // ADR 0033: invites already sent in messengers keep working.
    const result = parseInviteLink(
      `hearth://join?host=192.168.0.13:7443&fp=${fingerprint}&invite=token`,
    );
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.link.host).toBe("192.168.0.13:7443");
      expect(result.link.invite).toBe("token");
    }
    expect(
      parseInviteLink(`hearth://other?host=192.168.0.13:7443&fp=${fingerprint}`),
    ).toEqual({ ok: false, error: "invalidLink" });
  });

  it("rejects a rostalk link for another action", () => {
    expect(
      parseInviteLink(
        `rostalk://other?host=192.168.0.13:7443&fp=${fingerprint}`,
      ),
    ).toEqual({ ok: false, error: "invalidLink" });
  });

  it("never rewrites localhost", () => {
    const result = parseInviteLink(
      `rostalk://join?host=localhost:7443&fp=${fingerprint}`,
    );
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.link.host).toBe("localhost:7443");
    }
  });

  it("accepts the Windows form without slashes", () => {
    const result = parseInviteLink(
      `rostalk:join?host=rostalk.example&fp=${fingerprint}`,
    );
    expect(result.ok).toBe(true);
  });

  it("rejects a non-rostalk link", () => {
    expect(parseInviteLink("https://example.com")).toEqual({
      ok: false,
      error: "invalidLink",
    });
  });

  it("rejects a missing or malformed fingerprint", () => {
    expect(parseInviteLink("rostalk://join?host=host:7443")).toEqual({
      ok: false,
      error: "invalidFingerprint",
    });
    expect(
      parseInviteLink("rostalk://join?host=host:7443&fp=abcd"),
    ).toEqual({ ok: false, error: "invalidFingerprint" });
    // The anchors matter: 64 hex characters inside a longer string are not a
    // SHA-256 digest.
    for (const value of [`a${fingerprint}`, `${fingerprint}a`, `x${fingerprint}x`]) {
      expect(
        parseInviteLink(`rostalk://join?host=host:7443&fp=${value}`),
      ).toEqual({ ok: false, error: "invalidFingerprint" });
    }
  });

  it("rejects a missing host", () => {
    expect(
      parseInviteLink(`rostalk://join?fp=${fingerprint}`),
    ).toEqual({ ok: false, error: "missingHost" });
  });
});

describe("link helpers", () => {
  it("detects loopback hosts", () => {
    expect(isLoopbackHost("localhost:7443")).toBe(true);
    expect(isLoopbackHost("127.0.0.1:7443")).toBe(true);
    expect(isLoopbackHost("[::1]")).toBe(true);
    expect(isLoopbackHost("[::1]:7443")).toBe(true);
    expect(isLoopbackHost("LOCALHOST:7443")).toBe(true);
    expect(isLoopbackHost("192.168.0.13:7443")).toBe(false);
    expect(isLoopbackHost("rostalk.example")).toBe(false);
  });

  it("shortens a fingerprint without losing the ends", () => {
    expect(shortFingerprint(fingerprint)).toBe("abababab…abababab");
    // Up to 20 characters the value is shown whole; the 21st starts the chip.
    expect(shortFingerprint("a".repeat(20))).toBe("a".repeat(20));
    expect(shortFingerprint("a".repeat(21))).toBe(
      `${"a".repeat(8)}…${"a".repeat(8)}`,
    );
  });
});
