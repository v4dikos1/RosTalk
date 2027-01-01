import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { useChatStore } from "@/store/chatStore";

import { ChatNotices } from "./ChatNotices";

describe("ChatNotices timing", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    useChatStore.setState({ notices: [] });
  });

  afterEach(() => {
    useChatStore.setState({ notices: [] });
    vi.useRealTimers();
  });

  it("keeps a focused notice open when the pointer passes over it and leaves", () => {
    render(<ChatNotices />);
    act(() => {
      useChatStore.getState().pushNotice({
        key: "channel:1",
        title: "#общий",
        body: "Привет",
        mention: false,
      });
    });
    const notice = screen.getByTestId("chat-notice");
    const open = screen.getByRole("button", { name: /#общий/ });
    act(() => {
      open.focus();
    });
    expect(open).toHaveFocus();

    act(() => {
      fireEvent.mouseEnter(notice);
      fireEvent.mouseLeave(notice);
    });
    act(() => {
      vi.advanceTimersByTime(6_000);
    });

    expect(screen.queryByTestId("chat-notice")).toBeInTheDocument();
  });
});
