import { describe, expect, it } from "vitest";

import {
  GifHttpError,
  gifErrorCode,
  gifErrorKey,
  gifErrorRetryable,
  gifFileName,
  gifMediaUrl,
  gifPagePath,
} from "./gifs";

const proxy = { baseUrl: "http://127.0.0.1:51234", token: "a b/c" };

describe("gifMediaUrl", () => {
  it("assembles the loopback media route with the proxy token", () => {
    expect(gifMediaUrl(proxy, "abc123")).toBe(
      "http://127.0.0.1:51234/gifs/media/abc123?pt=a%20b%2Fc",
    );
  });

  it("encodes an id so it cannot introduce a path segment", () => {
    expect(
      gifMediaUrl({ baseUrl: "http://127.0.0.1:1", token: "t" }, "../x?y"),
    ).toBe("http://127.0.0.1:1/gifs/media/..%2Fx%3Fy?pt=t");
  });

  it("stays inside the fixture adapter", () => {
    expect(
      gifMediaUrl({ baseUrl: "fixture://chat", token: "fixture" }, "p3"),
    ).toContain("data:image/svg+xml");
  });
});

describe("gifPagePath", () => {
  it("sends the locale and the opaque cursor with trending", () => {
    expect(gifPagePath("trending", { cursor: "next page", locale: "ru" })).toBe(
      "/gifs/trending?cursor=next+page&locale=ru",
    );
    expect(gifPagePath("trending")).toBe("/gifs/trending?locale=en");
  });

  it("trims the query and keeps only the documented parameters", () => {
    expect(
      gifPagePath("search", { q: "  кот  ", cursor: null, locale: "ru" }),
    ).toBe("/gifs/search?q=%D0%BA%D0%BE%D1%82&locale=ru");
  });

  it("does not add an empty query to a search page", () => {
    expect(gifPagePath("search", { q: "   ", locale: "en" })).toBe(
      "/gifs/search?locale=en",
    );
  });
});

describe("gifFileName", () => {
  it("turns a title into a safe attachment name", () => {
    expect(gifFileName("Funny Cat (2024)")).toBe("funny-cat-2024.gif");
    expect(gifFileName("Happy   dance.gif")).toBe("happy-dance.gif");
    expect(gifFileName("Café  break")).toBe("cafe-break.gif");
  });

  it("keeps the letters of the interface language", () => {
    expect(gifFileName("Кот танцует")).toBe("кот-танцует.gif");
  });

  it("drops path separators, dots and other unsafe characters", () => {
    expect(gifFileName("../../evil/../x")).toBe("evil-x.gif");
    expect(gifFileName('a<b>c:d"e|f?g*h')).toBe("a-b-c-d-e-f-g-h.gif");
  });

  it("falls back when nothing safe remains", () => {
    expect(gifFileName("✨✨")).toBe("gif.gif");
    expect(gifFileName("")).toBe("gif.gif");
  });

  it("keeps the name short", () => {
    const name = gifFileName("a".repeat(200));
    expect(name.length).toBeLessThanOrEqual(52);
    expect(name.endsWith(".gif")).toBe(true);
  });
});

describe("gif failures", () => {
  it("maps the HTTP contract of the server", () => {
    expect(gifErrorCode(new GifHttpError(429, "rate_limited", "x"))).toBe(
      "rateLimited",
    );
    expect(gifErrorCode(new GifHttpError(504, "gif_timeout", "x"))).toBe(
      "timeout",
    );
    expect(gifErrorCode(new GifHttpError(502, "gif_bad_media", "x"))).toBe(
      "badMedia",
    );
    expect(gifErrorCode(new GifHttpError(400, "key_rejected", "x"))).toBe(
      "keyRejected",
    );
    expect(gifErrorCode(new GifHttpError(409, "gif_not_configured", "x"))).toBe(
      "notConfigured",
    );
    // A participant never sees a rejected key: the server hides it.
    expect(gifErrorCode(new GifHttpError(502, "gif_unavailable", "x"))).toBe(
      "unavailable",
    );
    expect(gifErrorCode(new GifHttpError(404, "not_found", "x"))).toBe(
      "unavailable",
    );
    expect(gifErrorCode(new GifHttpError(400, "invalid_request", "x"))).toBe(
      "unavailable",
    );
  });

  it("treats a transport failure as a retryable network error", () => {
    expect(gifErrorCode(new GifHttpError(0, "network", "offline"))).toBe(
      "network",
    );
  });

  it("recognises the closed set of codes from older callers", () => {
    expect(gifErrorCode("keyRejected")).toBe("keyRejected");
    expect(gifErrorCode("rateLimited")).toBe("rateLimited");
    expect(gifErrorCode({ code: "network" })).toBe("network");
    // An unknown rejection is not a transport failure worth repeating.
    expect(gifErrorCode("boom")).toBe("unavailable");
    expect(gifErrorCode(new Error("fetch failed"))).toBe("unavailable");
    expect(gifErrorCode(null)).toBe("unavailable");
  });

  it("maps every code to a localised message", () => {
    expect(gifErrorKey("keyRejected")).toBe("gif.errors.keyRejected");
    expect(gifErrorKey("rateLimited")).toBe("gif.errors.rateLimited");
    expect(gifErrorKey("network")).toBe("gif.errors.network");
    expect(gifErrorKey("timeout")).toBe("gif.errors.timeout");
    expect(gifErrorKey("badMedia")).toBe("gif.errors.media");
    expect(gifErrorKey("notConfigured")).toBe("gif.errors.notConfigured");
    expect(gifErrorKey("unavailable")).toBe("gif.errors.unavailable");
  });

  it("offers a retry only for the network and a timeout", () => {
    expect(gifErrorRetryable("network")).toBe(true);
    expect(gifErrorRetryable("timeout")).toBe(true);
    expect(gifErrorRetryable("keyRejected")).toBe(false);
    expect(gifErrorRetryable("rateLimited")).toBe(false);
    expect(gifErrorRetryable("unavailable")).toBe(false);
    expect(gifErrorRetryable("badMedia")).toBe(false);
  });
});
