import { act, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { TooltipProvider } from "@/components/ui/tooltip";
import { coreApi } from "@/core";
import type { UnreadView } from "@/core/api";
import { i18n } from "@/i18n";
import { fixtureSettings, fixtureState } from "@/mock/fixtures";
import { useAppStore } from "@/store/appStore";
import { useCoreStore, useVoiceStore } from "@/store/coreStore";
import { useSettingsStore } from "@/store/settingsStore";

import { Sidebar } from "./Sidebar";

function counter(channelId: number, peerUserId = 0, mentions = 0): UnreadView {
  return {
    channelId, peerUserId, mentions, unread: 1, peerNickname: "",
    lastReadMessageId: 0, lastMessageId: 1,
  };
}

function renderSidebar() {
  render(
    <TooltipProvider delayDuration={0}>
      <Sidebar />
    </TooltipProvider>,
  );
}

describe("Sidebar", () => {
  beforeEach(async () => {
    await i18n.changeLanguage("ru");
    useCoreStore.setState({
      state: structuredClone(fixtureState),
      hydrated: true,
      pending: [],
      actionError: null,
    });
    useSettingsStore.setState({
      settings: structuredClone(fixtureSettings),
      loaded: true,
      error: null,
    });
    useVoiceStore.setState({
      state: {
        media: "connected",
        publishing: true,
        publishAllowed: true,
        channelId: 3,
        selfMuted: false,
        deafened: false,
        micTest: false,
        gate: { mode: "voiceActivation", threshold_db: -45, hold_ms: 300 },
        pushToTalk: { hook: "active", binding: "X1/X2", error: null },
        globalInput: {
          registered: true,
          keyboardCaptured: false,
          pushToTalk: true,
          toggleMute: false,
          toggleDeafen: false,
          muteChannel: false,
        },
        channelMute: [],
        inputDevice: null,
        outputDevice: null,
        error: null,
      },
      levels: null,
      stats: null,
      previousStats: null,
      devices: null,
    });
    useAppStore.setState({ selectedChannelId: 3, dmPeerId: null, view: "chat" });
  });

  it("does not carry collapsed groups across servers with matching channel ids", async () => {
    await act(async () => renderSidebar());
    fireEvent.click(screen.getByTestId("channel-toggle-100"));
    expect(screen.queryByTestId("channel-2")).toBeNull();

    const state = structuredClone(fixtureState);
    if (state.server) state.server.id = "another-server";
    act(() => useCoreStore.setState({ state }));
    expect(screen.getByTestId("channel-100")).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByTestId("channel-2")).toBeInTheDocument();
  });

  it("keeps a renamed DM peer recognizable after they go offline", async () => {
    const peer = fixtureState.users.find((user) => user.id === 2);
    if (!peer) throw new Error("Missing fixture peer");
    await act(async () => renderSidebar());
    const { delta } = useCoreStore.getState();
    act(() => delta({ type: "userUpdated", payload: { ...peer, nickname: "Nova" } }));
    expect(screen.getByTestId("dm-2")).toHaveTextContent("Nova");
    act(() => delta({ type: "userLeft", payload: { userId: peer.id } }));
    expect(screen.getByTestId("dm-2")).toHaveTextContent("Nova");
  });

  it("reveals a nested voice chat with Enter without joining or sending receipts", async () => {
    const user = userEvent.setup();
    const join = vi.spyOn(coreApi, "joinChannel").mockResolvedValue();
    const mark = vi.spyOn(coreApi, "markRead").mockResolvedValue();
    const state = structuredClone(fixtureState);
    state.channels = state.channels.map((channel) =>
      channel.id === 4 ? { ...channel, parentId: 3 } : channel,
    );
    state.unread = [counter(4, 0, 1), counter(0, 11)];
    useCoreStore.setState({ state });
    useAppStore.setState({ view: "streams" });
    await act(async () => renderSidebar());
    for (const id of [3, 101, 100]) {
      fireEvent.click(screen.getByTestId(`channel-toggle-${id}`));
    }
    expect(screen.queryByTestId("channel-4")).toBeNull();
    const next = screen.getByTestId("next-unread");
    expect(next).toHaveAccessibleName(/К непрочитанным.*1 упоминание.*2 непрочитанных/);
    next.focus();
    await user.keyboard("{Enter}");
    expect(screen.getByTestId("channel-4")).toHaveFocus();
    expect(screen.getByTestId("channel-4")).toHaveAttribute("tabindex", "0");
    expect(screen.getByTestId("channel-100")).toHaveAttribute("aria-expanded", "false");
    expect(useAppStore.getState()).toMatchObject({ selectedChannelId: 4, view: "chat" });
    fireEvent.keyDown(screen.getByTestId("channel-4"), { key: "Enter", repeat: true });
    await user.keyboard("{Alt>}{ArrowDown}{/Alt}");
    expect(screen.getByTestId("dm-11")).toHaveFocus();
    expect(useAppStore.getState().dmPeerId).toBe(11);
    await user.keyboard("{Alt>}{ArrowDown}{/Alt}");
    expect(screen.getByTestId("channel-4")).toHaveFocus();
    expect(join).not.toHaveBeenCalled();
    expect(mark).not.toHaveBeenCalled();
  });

  it("keeps the keyboard action scoped and cycles past offline DM mentions", async () => {
    const state = structuredClone(fixtureState);
    state.unread = [counter(2), { ...counter(0, 11, 1), unread: 0 }];
    useCoreStore.setState({ state });
    await act(async () => renderSidebar());
    const shortcut = { key: "ArrowDown", altKey: true };
    fireEvent.keyDown(document.body, shortcut);
    expect(useAppStore.getState().dmPeerId).toBeNull();
    fireEvent.keyDown(screen.getByTestId("channel-3"), shortcut);
    expect(screen.getByTestId("dm-11")).toHaveFocus();
    expect(screen.getByTestId("dm-11")).toHaveAccessibleName(/Марина.*1 упоминание/);
    fireEvent.keyDown(screen.getByTestId("dm-11"), shortcut);
    expect(screen.getByTestId("channel-2")).toHaveFocus();
  });

  it("prioritizes a new mention while cycling through ordinary unread chats", async () => {
    const state = structuredClone(fixtureState);
    state.unread = [counter(2), counter(4), counter(0, 11)];
    useCoreStore.setState({ state });
    await act(async () => renderSidebar());
    const next = screen.getByTestId("next-unread");
    fireEvent.click(next);
    expect(screen.getByTestId("channel-2")).toHaveFocus();
    act(() => useCoreStore.getState().delta({
      type: "unreadUpdated", payload: counter(0, 11, 1),
    }));
    fireEvent.click(next);
    expect(screen.getByTestId("dm-11")).toHaveFocus();
    fireEvent.click(next);
    expect(screen.getByTestId("channel-2")).toHaveFocus();
    fireEvent.click(next);
    expect(screen.getByTestId("channel-4")).toHaveFocus();
  });

  it("drops removed and revoked targets and stops on disconnect", async () => {
    const state = structuredClone(fixtureState);
    state.unread = [counter(2, 0, 1), counter(4), counter(0, 11)];
    useCoreStore.setState({ state });
    await act(async () => renderSidebar());
    const { delta } = useCoreStore.getState();
    act(() => {
      delta({ type: "channelDeleted", payload: { channelId: 2 } });
      delta({
        type: "permissionsUpdated",
        payload: { server: [], channels: [{ channelId: 4, permissions: [] }] },
      });
    });
    fireEvent.click(screen.getByTestId("next-unread"));
    expect(screen.getByTestId("dm-11")).toHaveFocus();
    act(() => delta({ type: "unreadUpdated", payload: { ...counter(0, 11), unread: 0 } }));
    expect(screen.queryByTestId("next-unread")).toBeNull();
    act(() => useCoreStore.setState({ state: { ...state, connection: "reconnecting" } }));
    expect(screen.queryByTestId("next-unread")).toBeNull();
  });

  it("starts again with mentions after switching servers mid-cycle", async () => {
    const state = structuredClone(fixtureState);
    state.unread = [counter(4), counter(0, 11)];
    useCoreStore.setState({ state });
    await act(async () => renderSidebar());
    fireEvent.click(screen.getByTestId("next-unread"));
    expect(screen.getByTestId("channel-4")).toHaveFocus();

    const other = structuredClone(state);
    if (other.server) other.server.id = "other";
    other.unread.push(counter(2, 0, 1));
    act(() => useCoreStore.setState({ state: other }));
    fireEvent.click(screen.getByTestId("next-unread"));
    expect(screen.getByTestId("channel-2")).toHaveFocus();
  });

  it("keeps the active server and the online count in its own header", () => {
    renderSidebar();

    expect(screen.getByTestId("server-name")).toHaveTextContent("Очаг друзей");
    expect(screen.getByTestId("server-name")).toHaveTextContent("7 в сети");
    expect(screen.getByTestId("server-switcher")).toBeInTheDocument();
    expect(screen.getAllByTestId("quality-indicator").length).toBeGreaterThan(0);
  });

  it("shows a long server name in one truncated line with the full title", () => {
    const state = structuredClone(fixtureState);
    const longName =
      "Сервер друзей и очень длинное название, которое не должно ломать шапку";
    if (state.server) {
      state.server.name = longName;
    }
    useCoreStore.setState({ state, hydrated: true, pending: [], actionError: null });
    renderSidebar();

    expect(screen.getByTestId("server-name")).toHaveTextContent(longName);
    expect(screen.getByTestId("server-name")).toHaveAttribute(
      "title",
      `${longName} · 7 в сети`,
    );
  });

  it("puts the voice group in the footer and moves invite to the server menu", () => {
    renderSidebar();

    expect(screen.getByTestId("voice-controls")).toBeInTheDocument();
    expect(screen.getByTestId("control-mic")).toBeInTheDocument();
    expect(screen.getByTestId("control-share")).toBeInTheDocument();
    expect(screen.getByTestId("control-sound-settings")).toBeInTheDocument();
    expect(screen.queryByTestId("control-mic-test")).toBeNull();
    expect(screen.getByTestId("control-leave")).toBeInTheDocument();
    expect(screen.queryByTestId("invite-open")).toBeNull();
    expect(screen.getByTestId("open-palette")).toBeInTheDocument();
  });

  it("keeps the identity and a quiet voice state without a connection", () => {
    useVoiceStore.setState({
      state: {
        media: "idle",
        publishing: false,
        publishAllowed: false,
        channelId: 0,
        selfMuted: false,
        deafened: false,
        micTest: false,
        gate: { mode: "voiceActivation", threshold_db: -45, hold_ms: 300 },
        pushToTalk: { hook: "active", binding: "X1/X2", error: null },
        globalInput: {
          registered: true,
          keyboardCaptured: false,
          pushToTalk: true,
          toggleMute: false,
          toggleDeafen: false,
          muteChannel: false,
        },
        channelMute: [],
        inputDevice: null,
        outputDevice: null,
        error: null,
      },
    });
    const state = structuredClone(fixtureState);
    state.connection = "disconnected";
    state.server = null;
    state.users = [];
    state.selfUserId = 0;
    useCoreStore.setState({ state, hydrated: true, pending: [], actionError: null });
    renderSidebar();

    expect(screen.getByTestId("server-name")).toHaveTextContent("Очаг друзей");
    expect(screen.getByTestId("server-name")).toHaveTextContent(
      "192.168.0.13:7443",
    );
    expect(screen.queryByTestId("voice-idle")).toBeNull();
    expect(screen.getByTestId("control-leave")).toBeDisabled();
  });
});
