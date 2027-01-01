import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { coreApi } from "@/core";
import type { ChannelView } from "@/core/api";
import { i18n } from "@/i18n";
import { fixtureSettings, fixtureState } from "@/mock/fixtures";
import { useAppStore } from "@/store/appStore";
import { useChatStore } from "@/store/chatStore";
import { useCoreStore } from "@/store/coreStore";
import { useMusicStore } from "@/store/music";
import { useSettingsStore } from "@/store/settingsStore";

import { MusicCard } from "./MusicCard";

function channelWithMusic(): ChannelView {
  return {
    id: 3,
    parentId: 101,
    position: 0,
    name: "Общий",
    topic: "",
    kind: "voice",
    userLimit: 0,
    passwordProtected: false,
    temporary: false,
    userCount: 2,
    voiceProfile: "voice",
    afk: false,
    music: {
      url: "https://soundcloud.com/artist/track",
      trackId: 42,
      startedBy: 2,
      paused: false,
      positionMs: 5_000,
      revision: 3,
    },
  };
}

function installStores(consent: "unset" | "accepted" | "declined") {
  const state = structuredClone(fixtureState);
  useCoreStore.setState({ state });
  const settings = structuredClone(fixtureSettings);
  settings.voice.music.listenerConsent = consent;
  useSettingsStore.setState({ settings, loaded: true });
}

function renderCard(channel: ChannelView = channelWithMusic()) {
  return render(
    <MusicCard
      channel={channel}
      speakingUserIds={new Set<number>()}
      canStop
    />,
  );
}

describe("MusicCard listener consent", () => {
  beforeEach(async () => {
    window.localStorage.clear();
    useMusicStore.getState().reset();
    await i18n.changeLanguage("ru");
  });

  afterEach(() => {
    act(() => useChatStore.getState().setProxy(null));
    vi.useRealTimers();
  });

  it("asks before the first external request and loads on listen", async () => {
    installStores("unset");
    renderCard();

    expect(screen.getByTestId("music-disclosure")).toBeInTheDocument();
    expect(screen.queryByTestId("music-widget")).toBeNull();

    await userEvent.click(screen.getByTestId("music-disclosure-listen"));

    await waitFor(() =>
      expect(
        useSettingsStore.getState().settings?.voice.music.listenerConsent,
      ).toBe("accepted"),
    );
    expect(screen.getByTestId("music-widget")).toBeInTheDocument();
    expect(screen.queryByTestId("music-disclosure")).toBeNull();
  });

  it("keeps the card hidden after declining and enables it later", async () => {
    installStores("unset");
    const first = renderCard();

    await userEvent.click(screen.getByTestId("music-disclosure-decline"));

    await waitFor(() =>
      expect(
        useSettingsStore.getState().settings?.voice.music.listenerConsent,
      ).toBe("declined"),
    );
    expect(screen.getByTestId("music-hidden")).toBeInTheDocument();
    expect(screen.queryByTestId("music-widget")).toBeNull();

    // The answer persists: a fresh mount starts hidden without asking again.
    first.unmount();
    render(
      <MusicCard
        channel={channelWithMusic()}
        speakingUserIds={new Set<number>()}
        canStop
      />,
    );
    expect(screen.getByTestId("music-hidden")).toBeInTheDocument();
    expect(screen.queryByTestId("music-widget")).toBeNull();

    // Enabling later shows the disclosure again before loading anything.
    await userEvent.click(screen.getByTestId("music-enable"));
    expect(screen.getByTestId("music-disclosure")).toBeInTheDocument();
    expect(screen.queryByTestId("music-widget")).toBeNull();

    await userEvent.click(screen.getByTestId("music-disclosure-listen"));
    await waitFor(() =>
      expect(screen.getByTestId("music-widget")).toBeInTheDocument(),
    );
  });

  it("does not show the disclosure again once accepted", async () => {
    installStores("accepted");
    await renderCard();

    expect(screen.getByTestId("music-widget")).toBeInTheDocument();
    expect(screen.queryByTestId("music-disclosure")).toBeNull();
    expect(screen.queryByTestId("music-hidden")).toBeNull();
  });

  it("ducks for another speaker but ignores the listener's own microphone", () => {
    vi.useFakeTimers();
    installStores("accepted");
    const origin = "http://127.0.0.1:38101";
    useChatStore.getState().setProxy({ baseUrl: origin, token: "fixture" });
    const self = fixtureState.selfUserId;
    const channel = channelWithMusic();
    const card = (ids: number[]) => (
      <MusicCard channel={channel} speakingUserIds={new Set(ids)} canStop />
    );
    const view = render(card([self]));
    const source = screen.getByTestId<HTMLIFrameElement>("music-widget").contentWindow!;
    const send = vi.spyOn(source, "postMessage").mockImplementation(() => {});
    for (const type of ["ready", "loaded"]) {
      act(() => window.dispatchEvent(new MessageEvent("message", { source, origin, data: { type } })));
    }
    act(() => vi.advanceTimersByTime(300));
    const volumes = () => send.mock.calls.map(([command]) => command).filter((c) => c.type === "volume");
    expect(volumes().at(-1)).toEqual({ type: "volume", value: 70 });
    view.rerender(card([self, self + 1]));
    act(() => vi.advanceTimersByTime(300));
    expect(volumes().at(-1)).toEqual({ type: "volume", value: 53 });
    view.rerender(card([self]));
    act(() => vi.advanceTimersByTime(950));
    expect(volumes().at(-1)).toEqual({ type: "volume", value: 70 });
    send.mockRestore();
  });

  it.each([
    ["starter", "timeout"],
    ["starter", "error"],
    ["listener", "timeout"],
    ["listener", "error"],
  ])("keeps the %s's %s local and reloads only that player", (role, failure) => {
    vi.useFakeTimers();
    installStores("accepted");
    const origin = "http://127.0.0.1:38101";
    useChatStore.getState().setProxy({ baseUrl: origin, token: "fixture" });
    const channel = channelWithMusic();
    if (role === "starter") channel.music!.startedBy = fixtureState.selfUserId;
    const action = vi.spyOn(coreApi, "setChannelMusic").mockResolvedValue(undefined);
    renderCard(channel);

    const first = screen.getByTestId<HTMLIFrameElement>("music-widget");
    const firstWindow = first.contentWindow!;
    const emit = (source: Window, type: string) => {
      act(() => window.dispatchEvent(new MessageEvent("message", {
        source, origin, data: type === "error" ? { type, kind: "widget" } : { type },
      })));
    };
    emit(firstWindow, "ready");
    expect(first).not.toBeVisible();
    if (failure === "timeout") {
      act(() => vi.advanceTimersByTime(12_000));
    } else {
      emit(firstWindow, "loaded");
      emit(firstWindow, "error");
    }
    expect(screen.getByTestId("music-error")).toBeVisible();
    expect(screen.getByTestId("music-stop")).toBeEnabled();
    expect(action).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "Загрузить снова" }));
    const second = screen.getByTestId<HTMLIFrameElement>("music-widget");
    expect(second).not.toBe(first);
    const secondWindow = second.contentWindow!;
    const send = vi.spyOn(secondWindow, "postMessage").mockImplementation(() => {});
    emit(secondWindow, "ready");
    emit(firstWindow, "loaded");
    expect(send.mock.calls.map(([command]) => command.type)).toEqual(["load"]);
    expect(second).not.toBeVisible();

    emit(secondWindow, "loaded");
    expect(send).toHaveBeenCalledWith(
      { type: "seek", ms: expect.any(Number) }, origin,
    );
    expect(send).toHaveBeenCalledWith({ type: "play" }, origin);
    expect(second).toBeVisible();
    expect(screen.queryByTestId("music-error")).toBeNull();
    expect(action).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId("music-stop"));
    expect(action).toHaveBeenCalledExactlyOnceWith({
      action: "stop", reason: "stopped", trackId: 42,
    });
  });

  it.each([
    { role: "starter", position: 5_000, needsSeek: true },
    { role: "listener", position: 5_000, needsSeek: true },
    { role: "starter", position: 15_000, needsSeek: false },
  ])("checks drift before delayed manual play by the $role at $position ms", ({ role, position, needsSeek }) => {
    vi.useFakeTimers();
    installStores("accepted");
    const origin = "http://127.0.0.1:38101";
    useChatStore.getState().setProxy({ baseUrl: origin, token: "fixture" });
    const channel = channelWithMusic();
    if (role === "starter") channel.music!.startedBy = fixtureState.selfUserId;
    const action = vi.spyOn(coreApi, "setChannelMusic").mockResolvedValue(undefined);
    renderCard(channel);
    const source = screen.getByTestId<HTMLIFrameElement>("music-widget").contentWindow!;
    const send = vi.spyOn(source, "postMessage").mockImplementation(() => {});
    const emit = (type: string, ms?: number) => {
      act(() => window.dispatchEvent(new MessageEvent("message", {
        source, origin, data: { type, ms },
      })));
    };
    emit("ready");
    emit("loaded");
    // No play event: autoplay was blocked while the room clock kept running.
    act(() => vi.advanceTimersByTime(12_000));
    emit("position", position);
    send.mockClear();
    fireEvent.click(screen.getByTestId("music-listen"));
    expect(send.mock.calls.map(([command]) => command)).toEqual([
      ...(needsSeek ? [{ type: "seek", ms: 17_000 }] : []),
      { type: "play" },
    ]);
    if (needsSeek) {
      emit("seek");
      emit("position", 17_000);
    }
    emit("play");
    expect(action).not.toHaveBeenCalled();
    expect(screen.queryByTestId("music-listen")).toBeNull();
  });

  it("gives a non-starter in the voice channel the shared queue", async () => {
    installStores("accepted");
    const open = vi.spyOn(useAppStore.getState(), "openMusicDialog");
    renderCard();

    await userEvent.click(screen.getByRole("button", { name: "Очередь" }));
    expect(open).toHaveBeenCalledOnce();
  });

  it("hides the queue without the stream right", () => {
    installStores("accepted");
    const state = structuredClone(useCoreStore.getState().state!);
    const channel = state.permissions!.channels.find((entry) => entry.channelId === 3)!;
    channel.permissions = channel.permissions.filter((permission) => permission !== "stream");
    useCoreStore.setState({ state });
    renderCard();

    expect(screen.queryByTestId("music-queue")).toBeNull();
  });

  it("hides the queue for a track without a queue id", () => {
    installStores("accepted");
    const channel = channelWithMusic();
    channel.music!.trackId = 0;
    renderCard(channel);

    expect(screen.queryByTestId("music-queue")).toBeNull();
  });

  it("keeps the queue entry point for the starter", () => {
    installStores("accepted");
    const channel = channelWithMusic();
    channel.music!.startedBy = fixtureState.selfUserId;
    renderCard(channel);

    expect(screen.getByRole("button", { name: "Очередь" })).toBeInTheDocument();
  });
});
