import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import type { StreamEngineSnapshot } from "@/features/streams/engine";
import { i18n } from "@/i18n";
import { fixtureState } from "@/mock/fixtures";
import { TooltipProvider } from "@/components/ui/tooltip";
import { useCoreStore } from "@/store/coreStore";
import { streamEngine, useStreamStore } from "@/store/streamStore";

import { StreamsPanel } from "./StreamsPanel";

const { watchStreamInChannel } = vi.hoisted(() => ({
  watchStreamInChannel: vi.fn(async () => {}),
}));
vi.mock("@/lib/streams", () => ({ watchStreamInChannel }));

const channel = fixtureState.channels.find((entry) => entry.id === 4);
if (!channel) {
  throw new Error("fixture channel 4 is missing");
}

function baseSnapshot(): Partial<StreamEngineSnapshot> {
  return {
    room: "connected",
    watching: [6],
    streams: [
      {
        userId: 6,
        identity: "6:stream",
        hasVideo: true,
        hasAudio: true,
        subscribed: true,
        videoReady: true,
        audioReady: true,
        quality: "high",
        stats: null,
      },
    ],
    error: null,
  };
}

function setStreaming(id: number, streaming: boolean) {
  const state = useCoreStore.getState().state!;
  useCoreStore.setState({
    state: {
      ...state,
      users: state.users.map((user) => user.id === id ? { ...user, streaming } : user),
    },
  });
}

function renderPanel() {
  return render(
    <TooltipProvider delayDuration={0}>
      <StreamsPanel channel={channel!} />
    </TooltipProvider>,
  );
}

describe("StreamsPanel states", () => {
  beforeEach(async () => {
    cleanup();
    watchStreamInChannel.mockClear();
    await i18n.changeLanguage("ru");
    useCoreStore.setState({
      state: structuredClone(fixtureState),
      hydrated: true,
      pending: [],
      actionError: null,
    });
    useStreamStore.setState(baseSnapshot());
  });

  it("moves keyboard focus to the same stream when Watch disappears", async () => {
    useStreamStore.setState({ watching: [], streams: [] });
    watchStreamInChannel.mockImplementationOnce(async () => {
      useStreamStore.setState(baseSnapshot());
    });
    renderPanel();
    screen.getByTestId("watch-6").focus();
    await userEvent.keyboard("{Enter}");

    expect(screen.getByTestId("unwatch-6")).toHaveFocus();
  });

  it("does not label an ended stream as live", () => {
    setStreaming(6, false);
    renderPanel();
    const tile = within(screen.getByTestId("stream-6"));
    expect(tile.getByTestId("close-6")).toBeVisible();
    expect(tile.queryByTestId("live-badge")).toBeNull();
  });

  it("keeps a muted subscription quiet across publisher restarts", async () => {
    const mute = vi.spyOn(streamEngine, "setMuted");
    renderPanel();
    fireEvent.change(screen.getByRole("slider"), { target: { value: "35" } });
    await userEvent.click(screen.getByRole("button", { name: "Выключить звук стрима" }));
    expect(mute).toHaveBeenLastCalledWith(6, true);
    mute.mockClear();

    act(() => setStreaming(6, false));
    act(() => setStreaming(6, true));

    expect(mute).not.toHaveBeenCalledWith(6, false);
    expect(screen.getByRole("slider")).toHaveValue("35");
    expect(screen.getByRole("button", { name: "Включить звук стрима" })).toBeVisible();
  });

  it("does not overwrite data saver when a remote publication disappears", () => {
    const quality = vi.spyOn(streamEngine, "setQuality");
    useStreamStore.setState({
      streams: baseSnapshot().streams!.map((stream) => ({ ...stream, quality: "low" })),
    });
    renderPanel();
    const selector = screen.getByTestId("stream-quality-6");
    expect(selector).toHaveTextContent("Экономия трафика");
    quality.mockClear();

    act(() => useStreamStore.setState({ streams: [], room: "reconnecting" }));

    expect(quality).not.toHaveBeenCalledWith(6, "high");
    expect(selector).toHaveTextContent("Экономия трафика");
  });

  it("keeps both players mounted and restores keyboard focus after theater", async () => {
    setStreaming(7, true);
    const first = baseSnapshot().streams![0]!;
    const unwatch = vi.fn();
    useStreamStore.setState({
      watching: [6, 7],
      streams: [first, { ...first, userId: 7, identity: "7:stream" }],
      unwatch,
    });
    const attach = vi.spyOn(streamEngine, "attachVideo");
    const audio = vi.spyOn(streamEngine, "attachAudio");
    renderPanel();
    const other = screen.getByTestId("stream-7");
    const otherVideo = other.querySelector("video");
    expect(otherVideo).toBeVisible();
    fireEvent.change(within(other).getByRole("slider"), { target: { value: "40" } });
    const toggle = screen.getByTestId("theater-6");
    expect(toggle).toHaveAccessibleName(/Kirill/);
    attach.mockClear();
    audio.mockClear();
    toggle.focus();
    await userEvent.keyboard("{Enter}");
    expect(toggle).toHaveAttribute("aria-pressed", "true");
    expect(other).not.toBeVisible();
    expect(otherVideo).toBeInTheDocument();

    await userEvent.click(screen.getByTestId("stream-quality-6"));
    await userEvent.keyboard("{Escape}");
    expect(toggle).toHaveAttribute("aria-pressed", "true");
    expect(screen.queryByRole("menu")).toBeNull();
    within(screen.getByTestId("stream-6")).getByRole("slider").focus();
    await userEvent.keyboard("{Escape}");

    expect(toggle).toHaveFocus();
    expect(toggle).toHaveAttribute("aria-pressed", "false");
    expect(otherVideo).toBeVisible();
    expect(within(other).getByRole("slider")).toHaveValue("40");
    expect(attach).not.toHaveBeenCalled();
    expect(audio).not.toHaveBeenCalled();
    expect(watchStreamInChannel).not.toHaveBeenCalled();
    expect(unwatch).not.toHaveBeenCalled();
    expect(useStreamStore.getState().watching).toEqual([6, 7]);
  });

  it("leaves theater on stream end and does not reopen on restart", async () => {
    setStreaming(7, true);
    renderPanel();
    expect(screen.queryByTestId("theater-7")).toBeNull();
    await userEvent.click(screen.getByTestId("theater-6"));
    act(() => setStreaming(6, false));
    expect(screen.getByTestId("close-6")).toHaveFocus();
    expect(screen.getByTestId("watch-7")).toBeVisible();
    expect(screen.queryByTestId("theater-6")).toBeNull();
    act(() => setStreaming(6, true));
    expect(screen.getByTestId("theater-6")).toHaveAttribute("aria-pressed", "false");
  });

  it("returns to Watch on unwatch and drops theater across server changes", async () => {
    useStreamStore.setState({
      unwatch: () => useStreamStore.setState({ watching: [] }),
    });
    renderPanel();
    await userEvent.click(screen.getByTestId("theater-6"));
    await userEvent.click(screen.getByTestId("unwatch-6"));
    expect(screen.getByTestId("watch-6")).toHaveFocus();
    expect(screen.queryByTestId("theater-6")).toBeNull();
    act(() => useStreamStore.setState(baseSnapshot()));
    await userEvent.click(screen.getByTestId("theater-6"));
    const state = useCoreStore.getState().state!;
    act(() => useCoreStore.setState({
      state: { ...state, server: { ...state.server!, id: "second" } },
    }));
    expect(screen.getByTestId("theater-6")).toHaveAttribute("aria-pressed", "false");
  });

  it("returns focus to a remaining stream when the focused publisher leaves", async () => {
    setStreaming(7, true);
    renderPanel();
    await userEvent.click(screen.getByTestId("theater-6"));
    const state = useCoreStore.getState().state!;
    act(() => useCoreStore.setState({
      state: { ...state, users: state.users.filter((user) => user.id !== 6) },
    }));
    expect(screen.getByTestId("watch-7")).toHaveFocus();
  });

  it("shows a retry action when the stream connection failed", async () => {
    useStreamStore.setState({
      room: "failed",
      streams: [],
      error: { code: "disconnected", message: "closed" },
    });
    renderPanel();

    expect(screen.getByTestId("stream-state-6")).toHaveTextContent(
      "Не удалось подключиться",
    );

    await userEvent.click(screen.getByTestId("retry-6"));
    expect(watchStreamInChannel).toHaveBeenCalledWith(4, 6);
  });

  it("shows connecting, waiting for the picture and reconnecting", () => {
    useStreamStore.setState({ streams: [] });
    renderPanel();
    expect(screen.getByTestId("stream-state-6")).toHaveTextContent(
      "Подключаемся…",
    );
    cleanup();

    useStreamStore.setState({
      streams: [
        {
          userId: 6,
          identity: "6:stream",
          hasVideo: true,
          hasAudio: true,
          subscribed: true,
          videoReady: false,
          audioReady: false,
          quality: "high",
          stats: null,
        },
      ],
    });
    renderPanel();
    expect(screen.getByTestId("stream-state-6")).toHaveTextContent(
      "Ждём картинку от Kirill",
    );
    cleanup();

    useStreamStore.setState({ room: "reconnecting", streams: [] });
    renderPanel();
    expect(screen.getByTestId("stream-state-6")).toHaveTextContent(
      "Переподключаемся…",
    );
  });

  it("stops only the chosen watched stream from its tile", async () => {
    const unwatch = vi.fn();
    const second = {
      userId: 7,
      identity: "7:stream",
      hasVideo: true,
      hasAudio: true,
      subscribed: true,
      videoReady: true,
      audioReady: true,
      quality: "high" as const,
      stats: null,
    };
    const state = structuredClone(fixtureState);
    state.users = state.users.map((user) =>
      user.id === 7 ? { ...user, streaming: true } : user,
    );
    useCoreStore.setState({
      state,
      hydrated: true,
      pending: [],
      actionError: null,
    });
    useStreamStore.setState({
      ...baseSnapshot(),
      watching: [6, 7],
      streams: [
        ...(baseSnapshot().streams ?? []),
        second,
      ],
      unwatch,
    });
    renderPanel();

    const button = screen.getByTestId("unwatch-6");
    expect(button).toHaveTextContent("Перестать смотреть");
    expect(button).toHaveAccessibleName(
      "Перестать смотреть стрим Kirill и выключить его звук",
    );
    await userEvent.click(button);
    expect(unwatch).toHaveBeenCalledTimes(1);
    expect(unwatch).toHaveBeenCalledWith(6);
    // The second watched stream keeps its own tile and controls.
    expect(screen.getByTestId("unwatch-7")).toBeInTheDocument();
  });

  it("keeps a watched tile when the stream ends", async () => {
    const unwatch = vi.fn();
    const state = structuredClone(fixtureState);
    state.users = state.users.map((user) =>
      user.id === 6 ? { ...user, streaming: false } : user,
    );
    useCoreStore.setState({
      state,
      hydrated: true,
      pending: [],
      actionError: null,
    });
    useStreamStore.setState({ streams: [], watching: [6], unwatch });
    renderPanel();

    expect(screen.getByTestId("stream-state-6")).toHaveTextContent(
      "Стрим закончился",
    );
    await userEvent.click(screen.getByTestId("close-6"));
    expect(unwatch).toHaveBeenCalledWith(6);
  });

  it("never shows the capture-source text for a remote stream", () => {
    useStreamStore.setState({ streams: [], watching: [6] });
    renderPanel();
    expect(screen.queryByText(/Источник экрана недоступен/)).toBeNull();
  });

  it("shows the audience of a stream and lists it on hover", async () => {
    renderPanel();

    const badge = screen.getByTestId("stream-viewers-6");
    expect(badge).toHaveAttribute("data-count", "2");
    expect(badge).toHaveTextContent("Смотрят: 2");

    await userEvent.hover(badge);
    expect(
      await screen.findByText("Кто смотрит: Dima, Lena"),
    ).toBeInTheDocument();
  });

  it("keeps the audience badge off the tile when nobody watches", () => {
    const state = structuredClone(fixtureState);
    state.users = state.users.map((user) => ({
      ...user,
      watchingUserIds: [],
    }));
    useCoreStore.setState({
      state,
      hydrated: true,
      pending: [],
      actionError: null,
    });
    renderPanel();
    expect(screen.queryByTestId("stream-viewers-6")).toBeNull();
  });

  it("publishes the audience again when a watched stream restarts", () => {
    const refresh = vi.spyOn(streamEngine, "refreshWatching");
    const state = structuredClone(fixtureState);
    state.users = state.users.map((user) =>
      user.id === 6 ? { ...user, streaming: false } : user,
    );
    useCoreStore.setState({
      state,
      hydrated: true,
      pending: [],
      actionError: null,
    });
    renderPanel();
    refresh.mockClear();

    // The streamer goes live again: the server cleared the list when the
    // previous share ended, so the open tile has to report itself again.
    act(() => {
      useCoreStore.setState({ state: structuredClone(fixtureState) });
    });
    expect(refresh).toHaveBeenCalled();
    refresh.mockRestore();
  });

  it("requests the top layer by default and lets the viewer pick another", async () => {
    const setQuality = vi.spyOn(streamEngine, "setQuality");
    renderPanel();

    const select = screen.getByRole("button", {
      name: /^Качество картинки/,
    });
    expect(select).toHaveTextContent("Высокое");
    expect(setQuality).toHaveBeenCalledWith(6, "high");

    await userEvent.click(select);
    await userEvent.click(
      screen.getByRole("menuitemradio", { name: "Экономия трафика" }),
    );
    expect(setQuality).toHaveBeenLastCalledWith(6, "low");

    await userEvent.click(select);
    await userEvent.click(screen.getByRole("menuitemradio", { name: "Авто" }));
    expect(setQuality).toHaveBeenCalledWith(6, "auto");
    setQuality.mockRestore();
  });
});

describe("StreamsPanel fullscreen", () => {
  const fullscreenElement = { current: null as Element | null };

  beforeAll(() => {
    Object.defineProperty(document, "fullscreenElement", {
      configurable: true,
      get: () => fullscreenElement.current,
    });
    Object.defineProperty(HTMLElement.prototype, "requestFullscreen", {
      configurable: true,
      value: async function (this: HTMLElement) {
        fullscreenElement.current = this;
        document.dispatchEvent(new Event("fullscreenchange"));
      },
    });
    Object.defineProperty(document, "exitFullscreen", {
      configurable: true,
      value: async () => {
        fullscreenElement.current = null;
        document.dispatchEvent(new Event("fullscreenchange"));
      },
    });
  });

  afterAll(() => {
    fullscreenElement.current = null;
    delete (HTMLElement.prototype as Partial<HTMLElement>).requestFullscreen;
    delete (document as Partial<Document>).exitFullscreen;
  });

  beforeEach(async () => {
    cleanup();
    await i18n.changeLanguage("ru");
    useCoreStore.setState({
      state: structuredClone(fixtureState),
      hydrated: true,
      pending: [],
      actionError: null,
    });
    useStreamStore.setState(baseSnapshot());
  });

  it("only double clicking the video enters fullscreen, never its controls", async () => {
    renderPanel();
    const tile = screen.getByTestId("stream-6");
    await userEvent.dblClick(within(tile).getByRole("slider"));
    expect(document.fullscreenElement).toBeNull();
    await userEvent.dblClick(within(tile).getByRole("button", { name: "Статистика" }));
    expect(document.fullscreenElement).toBeNull();
    await userEvent.dblClick(tile.querySelector("video")!);
    expect(document.fullscreenElement).toBe(tile);
    await act(() => document.exitFullscreen());
  });

  it("toggles the button and the icon between enter and exit", async () => {
    renderPanel();
    const enter = screen.getByRole("button", { name: "Во весь экран" });
    fireEvent.click(enter);

    await waitFor(() => {
      expect(
        screen.getByRole("button", {
          name: "Выйти из полноэкранного режима",
        }),
      ).toBeInTheDocument();
    });

    fireEvent.click(
      screen.getByRole("button", { name: "Выйти из полноэкранного режима" }),
    );
    await waitFor(() => {
      expect(
        screen.getByRole("button", { name: "Во весь экран" }),
      ).toBeInTheDocument();
    });
  });

  it("leaves fullscreen, unwatches only the chosen tile and restores focus", async () => {
    const unwatch = vi.fn((userId: number) => {
      // The real engine removes just this id and keeps reporting the rest.
      useStreamStore.setState({ watching: [7] });
      void userId;
    });
    const state = structuredClone(fixtureState);
    state.users = state.users.map((user) =>
      user.id === 7 ? { ...user, streaming: true } : user,
    );
    useCoreStore.setState({
      state,
      hydrated: true,
      pending: [],
      actionError: null,
    });
    const localBefore = structuredClone(useStreamStore.getState().local);
    useStreamStore.setState({
      ...baseSnapshot(),
      watching: [6, 7],
      streams: [
        ...(baseSnapshot().streams ?? []),
        {
          userId: 7,
          identity: "7:stream",
          hasVideo: true,
          hasAudio: true,
          subscribed: true,
          videoReady: true,
          audioReady: true,
          quality: "high",
          stats: null,
        },
      ],
      unwatch,
    });
    renderPanel();

    const tile = screen.getByTestId("stream-6");
    fireEvent.click(within(tile).getByRole("button", { name: "Во весь экран" }));
    await waitFor(() => expect(document.fullscreenElement).toBe(tile));

    const stop = within(tile).getByTestId("unwatch-6");
    stop.focus();
    await userEvent.keyboard("{Enter}");

    await waitFor(() => expect(document.fullscreenElement).toBeNull());
    expect(tile).not.toHaveAttribute("data-fullscreen");
    expect(unwatch).toHaveBeenCalledTimes(1);
    expect(unwatch).toHaveBeenCalledWith(6);
    await waitFor(() => expect(within(tile).getByTestId("watch-6")).toHaveFocus());
    expect(screen.getByTestId("stream-7")).toHaveAttribute("data-state", "live");
    expect(screen.getByTestId("unwatch-7")).toBeInTheDocument();
    expect(useStreamStore.getState().local).toEqual(localBefore);
  });

  it("drops fullscreen and focuses the panel when the ended tile disappears", async () => {
    const unwatch = vi.fn(() => useStreamStore.setState({ watching: [] }));
    const state = structuredClone(fixtureState);
    state.users = state.users.map((user) =>
      user.id === 6 ? { ...user, streaming: false } : user,
    );
    useCoreStore.setState({
      state,
      hydrated: true,
      pending: [],
      actionError: null,
    });
    useStreamStore.setState({ ...baseSnapshot(), streams: [], watching: [6], unwatch });
    renderPanel();

    const tile = screen.getByTestId("stream-6");
    fireEvent.click(within(tile).getByRole("button", { name: "Во весь экран" }));
    await waitFor(() => expect(document.fullscreenElement).toBe(tile));

    fireEvent.click(within(tile).getByTestId("close-6"));
    await waitFor(() => expect(document.fullscreenElement).toBeNull());
    expect(screen.queryByTestId("stream-6")).toBeNull();
    await waitFor(() =>
      expect(screen.getByTestId("streams-panel")).toHaveFocus(),
    );
    expect(unwatch).toHaveBeenCalledWith(6);
  });

  it("exits fullscreen again after stop, rewatch and unmount", async () => {
    const unwatch = vi.fn(() => useStreamStore.setState({ watching: [] }));
    useStreamStore.setState({ ...baseSnapshot(), unwatch });
    watchStreamInChannel.mockImplementationOnce(async () => {
      useStreamStore.setState({ watching: [6] });
    });
    renderPanel();

    const tile = screen.getByTestId("stream-6");
    fireEvent.click(within(tile).getByRole("button", { name: "Во весь экран" }));
    await waitFor(() => expect(document.fullscreenElement).toBe(tile));

    await userEvent.click(within(tile).getByTestId("unwatch-6"));
    await waitFor(() => expect(document.fullscreenElement).toBeNull());
    await userEvent.click(within(tile).getByTestId("watch-6"));
    await waitFor(() => expect(within(tile).getByTestId("unwatch-6")).toBeVisible());

    fireEvent.click(within(tile).getByRole("button", { name: "Во весь экран" }));
    await waitFor(() => expect(tile).toHaveAttribute("data-fullscreen", "true"));

    // The tile saw a stop earlier; a later fullscreen must still be left when
    // the tile disappears (the old single `stopped` flag skipped this).
    cleanup();
    await waitFor(() => expect(document.fullscreenElement).toBeNull());
  });
});
