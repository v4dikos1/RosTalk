import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from "vitest";

import { coreApi, type ChatTarget } from "@/core";
import { fixtureState } from "@/mock/fixtures";
import { useCoreStore } from "@/store/coreStore";

import {
  TYPING_SIGNAL_INTERVAL_MS,
  useTypingSignal,
} from "./useTypingSignal";

const target = { kind: "channel" as const, channelId: 3 };

function seedServer(chatTyping: boolean) {
  const state = structuredClone(fixtureState);
  state.server = { ...state.server!, chatTyping };
  useCoreStore.setState({ state, hydrated: true, pending: [] });
}

describe("useTypingSignal", () => {
  let setTyping: Mock<(target: ChatTarget, typing: boolean) => Promise<void>>;

  beforeEach(() => {
    vi.useFakeTimers();
    setTyping = vi.fn().mockResolvedValue(undefined);
    vi.spyOn(coreApi, "setTyping").mockImplementation(setTyping);
    seedServer(true);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("throttles the outgoing signal to one per three seconds", () => {
    const { result } = renderHook(() => useTypingSignal(target));

    act(() => result.current.onChange("h"));
    act(() => result.current.onChange("he"));
    act(() => result.current.onChange("hel"));

    expect(setTyping).toHaveBeenCalledTimes(1);
    expect(setTyping).toHaveBeenLastCalledWith(target, true);

    act(() => {
      vi.advanceTimersByTime(TYPING_SIGNAL_INTERVAL_MS);
    });
    act(() => result.current.onChange("hell"));
    expect(setTyping).toHaveBeenCalledTimes(2);
    expect(setTyping).toHaveBeenLastCalledWith(target, true);
  });

  it("sends stop on send and on unmount", () => {
    const first = renderHook(() => useTypingSignal(target));
    act(() => first.result.current.onChange("hello"));
    act(() => first.result.current.stop());
    expect(setTyping).toHaveBeenLastCalledWith(target, false);

    first.unmount();
    const stops = setTyping.mock.calls.filter(([, typing]) => typing === false);
    expect(stops).toHaveLength(1);

    setTyping.mockClear();
    const second = renderHook(() => useTypingSignal(target));
    act(() => second.result.current.onChange("hello"));
    second.unmount();
    expect(setTyping).toHaveBeenCalledWith(target, false);
  });

  it("stops when the draft is cleared", () => {
    const { result } = renderHook(() => useTypingSignal(target));
    act(() => result.current.onChange("hello"));
    act(() => result.current.onChange("   "));
    expect(setTyping).toHaveBeenLastCalledWith(target, false);
    expect(setTyping).toHaveBeenCalledTimes(2);
  });

  it("sends nothing when the server lacks typing", () => {
    seedServer(false);
    const { result } = renderHook(() => useTypingSignal(target));

    act(() => result.current.onChange("hello"));
    act(() => result.current.stop());
    expect(setTyping).not.toHaveBeenCalled();
  });
});
