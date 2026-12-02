import { describe, expect, it } from "vitest";

import { musicPositionAt, syncMusic } from "./musicSync";

describe("musicPositionAt", () => {
  it("advances a playing track with the client clock", () => {
    expect(musicPositionAt(false, 10_000, 1_000, 3_500)).toBe(12_500);
  });

  it("keeps a paused track fixed no matter how much time passed", () => {
    expect(musicPositionAt(true, 5_000, 1_000, 2_000)).toBe(5_000);
    expect(musicPositionAt(true, 5_000, 1_000, 90_000)).toBe(5_000);
  });
});

describe("syncMusic", () => {
  const base = {
    revision: 4,
    paused: false,
    positionMs: 10_000,
    receivedAtMs: 0,
    knownRevision: 3,
    nowMs: 1_900,
  };

  it("does not seek for a drift below two seconds", () => {
    // Expected 11 900 ms; the widget is 1 900 ms behind.
    expect(syncMusic({ ...base, localPositionMs: 10_000 })).toEqual({
      action: "none",
      positionMs: 11_900,
      revision: 4,
    });
  });

  it("seeks when the drift is above two seconds", () => {
    // The widget is 2 100 ms behind the extrapolated position.
    expect(
      syncMusic({
        ...base,
        nowMs: 2_100,
        localPositionMs: 10_000,
      }),
    ).toEqual({ action: "seek", positionMs: 12_100, revision: 4 });
  });

  it("always snaps a paused track to its frozen position", () => {
    expect(
      syncMusic({
        revision: 5,
        paused: true,
        positionMs: 7_000,
        receivedAtMs: 0,
        localPositionMs: 7_100,
        knownRevision: 4,
        nowMs: 5_000,
      }),
    ).toEqual({ action: "seek", positionMs: 7_000, revision: 5 });
  });

  it("ignores a revision that is not newer", () => {
    expect(
      syncMusic({
        ...base,
        revision: 3,
        knownRevision: 3,
        localPositionMs: 0,
      }),
    ).toEqual({ action: "ignore" });
    expect(
      syncMusic({
        ...base,
        revision: 2,
        knownRevision: 3,
        localPositionMs: 0,
      }),
    ).toEqual({ action: "ignore" });
  });
});
