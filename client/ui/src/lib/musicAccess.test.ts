import { describe, expect, it } from "vitest";

import type { ChannelView } from "@/core/api";

import { canStartMusicInChannel } from "./musicAccess";

function channel(overrides: Partial<ChannelView> = {}): ChannelView {
  return {
    id: 3,
    parentId: 0,
    position: 0,
    name: "General",
    topic: "",
    kind: "voice",
    userLimit: 0,
    passwordProtected: false,
    temporary: false,
    userCount: 2,
    voiceProfile: "voice",
    afk: false,
    music: null,
    ...overrides,
  };
}

describe("canStartMusicInChannel", () => {
  it("allows a member in a non-AFK voice channel with the stream right", () => {
    expect(canStartMusicInChannel(channel(), 3, true, ["stream"])).toBe(true);
    expect(canStartMusicInChannel(channel(), 3, true, ["manageServer"])).toBe(
      true,
    );
  });

  it("hides the action without the right, outside the channel, in AFK or in text", () => {
    expect(canStartMusicInChannel(channel(), 3, true, ["speak"])).toBe(false);
    expect(canStartMusicInChannel(channel(), 3, true, null)).toBe(false);
    expect(canStartMusicInChannel(channel(), 4, true, ["stream"])).toBe(false);
    expect(canStartMusicInChannel(channel(), 3, false, ["stream"])).toBe(false);
    expect(
      canStartMusicInChannel(channel({ afk: true }), 3, true, ["stream"]),
    ).toBe(false);
    expect(
      canStartMusicInChannel(
        channel({ kind: "text" }),
        3,
        true,
        ["stream"],
      ),
    ).toBe(false);
    expect(canStartMusicInChannel(undefined, 3, true, ["stream"])).toBe(false);
  });
});
