import { act, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import type { TypingView } from "@/core/api";
import { i18n } from "@/i18n";
import { fixtureState } from "@/mock/fixtures";
import { useCoreStore } from "@/store/coreStore";
import { useTypingStore } from "@/store/typingStore";

import { TypingIndicator } from "./TypingIndicator";

const target = { kind: "channel" as const, channelId: 3 };

function typing(userId: number): TypingView {
  return {
    userId,
    channelId: 3,
    peerUserId: 0,
    typing: true,
    expiresInMs: 6000,
  };
}

function apply(userId: number) {
  act(() => {
    useTypingStore.getState().applyTyping(typing(userId));
  });
}

describe("TypingIndicator", () => {
  beforeEach(() => {
    useTypingStore.getState().reset();
    useCoreStore.setState({ state: structuredClone(fixtureState) });
  });

  afterEach(async () => {
    useTypingStore.getState().reset();
    await i18n.changeLanguage("ru");
  });

  it("formats one, two, three and many typists in Russian", () => {
    render(<TypingIndicator target={target} />);
    expect(screen.queryByTestId("typing-indicator")).toBeNull();

    apply(2);
    expect(screen.getByTestId("typing-indicator")).toHaveTextContent(
      "Anya печатает…",
    );

    apply(3);
    expect(screen.getByTestId("typing-indicator")).toHaveTextContent(
      "Anya и Maxim печатают…",
    );

    apply(4);
    expect(screen.getByTestId("typing-indicator")).toHaveTextContent(
      "Anya, Maxim и ещё 1 печатают…",
    );

    apply(5);
    apply(6);
    expect(screen.getByTestId("typing-indicator")).toHaveTextContent(
      "Несколько человек печатают…",
    );
  });

  it("formats the same counts in English", async () => {
    await i18n.changeLanguage("en");
    render(<TypingIndicator target={target} />);

    apply(2);
    expect(screen.getByTestId("typing-indicator")).toHaveTextContent(
      "Anya is typing…",
    );
    apply(3);
    expect(screen.getByTestId("typing-indicator")).toHaveTextContent(
      "Anya and Maxim are typing…",
    );
    apply(4);
    expect(screen.getByTestId("typing-indicator")).toHaveTextContent(
      "Anya, Maxim and 1 more are typing…",
    );
    apply(5);
    apply(6);
    expect(screen.getByTestId("typing-indicator")).toHaveTextContent(
      "Several people are typing…",
    );
  });

  it("never shows self", () => {
    render(<TypingIndicator target={target} />);
    apply(1);
    expect(screen.queryByTestId("typing-indicator")).toBeNull();

    apply(2);
    expect(screen.getByTestId("typing-indicator")).toHaveTextContent(
      "Anya печатает…",
    );
    expect(screen.getByTestId("typing-indicator")).not.toHaveTextContent(
      "Alex",
    );
  });

  it("stays hidden when the server lacks typing", () => {
    const state = structuredClone(fixtureState);
    state.server = { ...state.server!, chatTyping: false };
    useCoreStore.setState({ state });
    render(<TypingIndicator target={target} />);
    apply(2);
    expect(screen.queryByTestId("typing-indicator")).toBeNull();
  });

  it("announces the change politely", () => {
    render(<TypingIndicator target={target} />);
    apply(2);
    const indicator = screen.getByTestId("typing-indicator");
    expect(indicator).toHaveAttribute("role", "status");
    expect(indicator).toHaveAttribute("aria-live", "polite");
    expect(indicator).toHaveAttribute("aria-atomic", "true");
  });
});
