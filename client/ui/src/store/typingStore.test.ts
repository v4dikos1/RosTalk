import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { TypingView } from "@/core/api";

import {
  DEFAULT_TYPING_TTL_MS,
  typingConversationKey,
  useTypingStore,
} from "./typingStore";

function typing(
  userId: number,
  overrides: Partial<TypingView> = {},
): TypingView {
  return {
    userId,
    channelId: 3,
    peerUserId: 0,
    typing: true,
    expiresInMs: 6000,
    ...overrides,
  };
}

function typist(key: string, userId: number): number | undefined {
  return useTypingStore.getState().typists[key]?.[userId];
}

describe("typing store", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    useTypingStore.getState().reset();
  });

  afterEach(() => {
    useTypingStore.getState().reset();
    vi.useRealTimers();
  });

  it("expires after the server ttl", () => {
    useTypingStore.getState().applyTyping(typing(2));
    expect(typist("channel:3", 2)).toBeDefined();

    vi.advanceTimersByTime(DEFAULT_TYPING_TTL_MS - 1);
    expect(typist("channel:3", 2)).toBeDefined();

    vi.advanceTimersByTime(1);
    expect(typist("channel:3", 2)).toBeUndefined();
  });

  it("extends the expiry when a newer frame arrives", () => {
    useTypingStore.getState().applyTyping(typing(2));
    vi.advanceTimersByTime(3000);
    useTypingStore.getState().applyTyping(typing(2));

    // t+7 s: past the first expiry, before the renewed one.
    vi.advanceTimersByTime(4000);
    expect(typist("channel:3", 2)).toBeDefined();

    vi.advanceTimersByTime(2000);
    expect(typist("channel:3", 2)).toBeUndefined();
  });

  it("stops an indicator on a stop frame", () => {
    useTypingStore.getState().applyTyping(typing(2));
    useTypingStore.getState().applyTyping(typing(2, { typing: false }));
    expect(typist("channel:3", 2)).toBeUndefined();
    expect(useTypingStore.getState().typists["channel:3"]).toBeUndefined();
  });

  it("clears a typist when their message arrives", () => {
    useTypingStore.getState().applyTyping(typing(2));
    useTypingStore.getState().applyTyping(typing(4));
    useTypingStore.getState().clearTypist("channel:3", 2);

    expect(typist("channel:3", 2)).toBeUndefined();
    expect(typist("channel:3", 4)).toBeDefined();
  });

  it("clears a user in every conversation when they leave", () => {
    useTypingStore.getState().applyTyping(typing(2));
    useTypingStore
      .getState()
      .applyTyping(typing(2, { channelId: 0, peerUserId: 2 }));
    useTypingStore.getState().applyTyping(typing(4));

    useTypingStore.getState().clearUser(2);

    expect(typist("channel:3", 2)).toBeUndefined();
    expect(useTypingStore.getState().typists["dm:2"]).toBeUndefined();
    expect(typist("channel:3", 4)).toBeDefined();
  });

  it("resolves a direct frame to the typist conversation", () => {
    expect(typingConversationKey(typing(7, { peerUserId: 7 }))).toBe(
      "channel:3",
    );
    expect(
      typingConversationKey(typing(7, { channelId: 0, peerUserId: 7 })),
    ).toBe("dm:7");
  });

  it("drops every indicator on reset", () => {
    useTypingStore.getState().applyTyping(typing(2));
    useTypingStore.getState().reset();

    expect(useTypingStore.getState().typists).toEqual({});
    vi.advanceTimersByTime(DEFAULT_TYPING_TTL_MS * 2);
    expect(useTypingStore.getState().typists).toEqual({});
  });
});
