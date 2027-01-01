import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { coreApi } from "@/core";
import type { ChannelView } from "@/core/api";
import { i18n } from "@/i18n";
import { fixtureState } from "@/mock/fixtures";
import { useCoreStore } from "@/store/coreStore";

import { MusicStartDialog } from "./MusicStartDialog";

function baseChannel(): ChannelView {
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
    music: null,
  };
}

function installState(channel: ChannelView, permissions: string[]) {
  const state = structuredClone(fixtureState);
  state.channels = state.channels.map((entry) =>
    entry.id === channel.id ? channel : entry,
  );
  state.permissions = {
    server: [],
    channels: [{ channelId: channel.id, permissions }],
  };
  useCoreStore.setState({ state });
}

function renderQueue(ids: number[]) {
  const channel = baseChannel();
  installState(channel, ["stream"]);
  const dialog = (entries: number[]) => {
    const music = {
      url: "https://soundcloud.com/artist/current",
      startedBy: fixtureState.selfUserId,
      paused: false,
      positionMs: 0,
      revision: 2,
      trackId: 42,
      queue: entries.map((id) => ({
        id, url: `https://soundcloud.com/artist/track-${id}`, addedBy: 1,
      })),
    };
    return <MusicStartDialog channel={{ ...channel, music }} open onOpenChange={() => {}} />;
  };
  const view = render(dialog(ids));
  return (entries: number[]) => view.rerender(dialog(entries));
}

describe("MusicStartDialog", () => {
  beforeEach(async () => {
    window.localStorage.clear();
    await i18n.changeLanguage("ru");
  });

  it("shows who is playing and refuses a replacement for a non-moderator", () => {
    const channel: ChannelView = {
      ...baseChannel(),
      music: {
        url: "https://soundcloud.com/artist/track",
        startedBy: 2,
        paused: false,
        positionMs: 5_000,
        revision: 3,
      },
    };
    installState(channel, ["stream"]);

    render(
      <MusicStartDialog
        channel={channel}
        open
        onOpenChange={() => {}}
      />,
    );

    expect(screen.getByTestId("music-busy")).toHaveTextContent(
      "Сейчас играет трек от Anya",
    );
    expect(screen.getByTestId("music-start-submit")).toBeDisabled();
  });

  it("blocks the start while an unfiltered screen-share audio runs", () => {
    const channel = baseChannel();
    installState(channel, ["stream"]);
    const state = useCoreStore.getState().state;
    if (!state) {
      throw new Error("the fixture state is missing");
    }
    useCoreStore.setState({
      state: {
        ...state,
        users: state.users.map((user) =>
          user.id === 2
            ? { ...user, channelId: channel.id, streamSystemAudio: true }
            : user,
        ),
      },
    });

    render(
      <MusicStartDialog
        channel={channel}
        open
        onOpenChange={() => {}}
      />,
    );

    expect(screen.getByTestId("music-share-audio-blocked")).toBeInTheDocument();
    expect(screen.getByTestId("music-start-submit")).toBeDisabled();
  });

  it("disables starting and enqueueing when the stream right is revoked", async () => {
    const channel: ChannelView = {
      ...baseChannel(),
      music: {
        url: "https://soundcloud.com/artist/track",
        startedBy: fixtureState.selfUserId,
        paused: false,
        positionMs: 0,
        revision: 2,
        trackId: 42,
        queue: [{ id: 7, url: "https://soundcloud.com/artist/next", addedBy: 2 }],
      },
    };
    installState(channel, ["stream"]);
    render(
      <MusicStartDialog channel={channel} open onOpenChange={() => {}} />,
    );

    const input = screen.getByTestId<HTMLInputElement>("music-start-input");
    await userEvent.type(input, "https://soundcloud.com/artist/next-two");
    expect(input).toBeEnabled();
    expect(screen.getByRole("button", { name: "В очередь" })).toBeEnabled();

    const state = useCoreStore.getState().state!;
    act(() => useCoreStore.setState({
      state: {
        ...state,
        permissions: {
          server: state.permissions?.server ?? [],
          channels: [{ channelId: channel.id, permissions: ["speak"] }],
        },
      },
    }));

    await waitFor(() =>
      expect(screen.getByTestId("music-start-input")).toBeDisabled(),
    );
    expect(screen.getByTestId("music-start-submit")).toBeDisabled();
    expect(screen.queryByRole("button", { name: "В очередь" })).toBeNull();
  });

  it("ignores a start response that arrives after the dialog was reopened", async () => {
    const channel = baseChannel();
    installState(channel, ["stream"]);
    let finish: () => void = () => {};
    const pending = new Promise<void>((resolve) => {
      finish = resolve;
    });
    const call = vi
      .spyOn(coreApi, "setChannelMusic")
      .mockReturnValue(pending);
    const onOpenChange = vi.fn();
    const view = render(
      <MusicStartDialog channel={channel} open onOpenChange={onOpenChange} />,
    );
    try {
      await userEvent.type(
        screen.getByTestId("music-start-input"),
        "https://soundcloud.com/artist/one",
      );
      await userEvent.click(screen.getByTestId("music-start-submit"));
      expect(call).toHaveBeenCalledTimes(1);

      view.rerender(
        <MusicStartDialog channel={channel} open={false} onOpenChange={onOpenChange} />,
      );
      view.rerender(
        <MusicStartDialog channel={channel} open onOpenChange={onOpenChange} />,
      );
      const input = screen.getByTestId<HTMLInputElement>("music-start-input");
      await userEvent.type(input, "https://soundcloud.com/artist/two");
      onOpenChange.mockClear();

      await act(async () => {
        finish();
        await new Promise((resolve) => setTimeout(resolve, 0));
      });

      expect(onOpenChange).not.toHaveBeenCalled();
      expect(screen.getByTestId("music-start-input")).toHaveValue(
        "https://soundcloud.com/artist/two",
      );
    } finally {
      call.mockRestore();
    }
  });

  it("filters the shared queue and reports the visible count", async () => {
    const channel: ChannelView = {
      ...baseChannel(),
      music: {
        url: "https://soundcloud.com/artist/current",
        startedBy: fixtureState.selfUserId,
        paused: false,
        positionMs: 0,
        revision: 2,
        trackId: 42,
        queue: [
          { id: 1, url: "https://soundcloud.com/artist/aurora", addedBy: 1 },
          { id: 2, url: "https://soundcloud.com/other/deep-bass", addedBy: 2 },
          { id: 3, url: "https://soundcloud.com/artist/canyon", addedBy: 1 },
          { id: 4, url: "https://soundcloud.com/artist/zephyr", addedBy: 2 },
        ],
      },
    };
    installState(channel, ["stream"]);
    render(
      <MusicStartDialog channel={channel} open onOpenChange={() => {}} />,
    );

    const filter = screen.getByTestId("music-queue-filter");
    expect(screen.getByTestId("music-queue-item-1")).toBeInTheDocument();
    await userEvent.type(filter, "zeph");
    expect(screen.queryByTestId("music-queue-item-1")).toBeNull();
    expect(screen.getByTestId("music-queue-item-4")).toHaveTextContent(
      "artist/zephyr",
    );
    expect(screen.getByTestId("music-queue-filter-count")).toHaveTextContent(
      "1 из 4",
    );

    await userEvent.clear(filter);
    await userEvent.type(filter, "nope");
    expect(screen.queryByTestId("music-queue-item-4")).toBeNull();
    expect(screen.getByTestId("music-queue-no-matches")).toHaveTextContent(
      "В очереди нет подходящих треков",
    );
    expect(screen.getByTestId("music-queue-filter-count")).toHaveTextContent(
      "0 из 4",
    );
  });

  it("navigates the filtered queue with the keyboard and names each remove action", async () => {
    const channel: ChannelView = {
      ...baseChannel(),
      music: {
        url: "https://soundcloud.com/artist/current",
        startedBy: fixtureState.selfUserId,
        paused: false,
        positionMs: 0,
        revision: 2,
        trackId: 42,
        queue: [
          { id: 1, url: "https://soundcloud.com/artist/aurora", addedBy: 1 },
          { id: 2, url: "https://soundcloud.com/artist/canyon", addedBy: 1 },
          { id: 3, url: "https://soundcloud.com/artist/zephyr", addedBy: 1 },
        ],
      },
    };
    installState(channel, ["stream"]);
    const remove = vi
      .spyOn(coreApi, "setChannelMusic")
      .mockResolvedValue(undefined);
    try {
      render(
        <MusicStartDialog channel={channel} open onOpenChange={() => {}} />,
      );
      expect(
        screen.getByRole("button", { name: "Убрать artist/aurora" }),
      ).toBeInTheDocument();
      expect(
        screen.getByRole("button", { name: "Убрать artist/canyon" }),
      ).toBeInTheDocument();
      expect(
        screen.getByRole("button", { name: "Убрать artist/zephyr" }),
      ).toBeInTheDocument();

      const filter = screen.getByTestId("music-queue-filter");
      await userEvent.type(filter, "zeph");
      await userEvent.keyboard("{ArrowDown}");
      const row = screen.getByTestId("music-queue-item-3");
      expect(row).toHaveFocus();
      await userEvent.keyboard("{Enter}");
      const removeButton = screen.getByTestId("music-queue-remove-3");
      expect(removeButton).toHaveFocus();
      await userEvent.keyboard("{Enter}");

      await waitFor(() =>
        expect(remove).toHaveBeenCalledWith({
          action: "removeQueued",
          entryId: 3,
        }),
      );
      await waitFor(() => expect(filter).toHaveFocus());
    } finally {
      remove.mockRestore();
    }
  });

  it("focuses the survivor when removing from a filtered pair by keyboard", async () => {
    const remove = vi.spyOn(coreApi, "setChannelMusic").mockResolvedValue(undefined);
    const update = renderQueue([1, 2]);
    await userEvent.type(screen.getByTestId("music-queue-filter"), "track-2");
    await userEvent.keyboard("{ArrowDown}{Enter}{Enter}");
    expect(remove).toHaveBeenCalledWith({ action: "removeQueued", entryId: 2 });
    update([1]);
    expect(screen.queryByTestId("music-queue-filter")).toBeNull();
    expect(screen.getByTestId("music-queue-item-1")).toHaveFocus();
  });

  it.each(["filter", "item-1", "remove-1"])(
    "recovers focus when a remote removal drops the focused %s",
    async (target) => {
      const update = renderQueue([1, 2]);
      await userEvent.click(screen.getByTestId("music-queue-filter"));
      if (target !== "filter") await userEvent.keyboard("{ArrowDown}");
      if (target === "remove-1") await userEvent.keyboard("{Enter}");
      expect(screen.getByTestId(`music-queue-${target}`)).toHaveFocus();
      update([2]);
      expect(screen.getByTestId("music-queue-item-2")).toHaveFocus();
      update([]);
      expect(screen.getByTestId("music-start-input")).toHaveFocus();
    },
  );

  it("returns to the filter when a remote removal drops its only match", async () => {
    const update = renderQueue([1, 2, 3]);
    const filter = screen.getByTestId("music-queue-filter");
    await userEvent.type(filter, "track-2");
    await userEvent.keyboard("{ArrowDown}");
    expect(screen.getByTestId("music-queue-item-2")).toHaveFocus();
    update([1, 3]);
    expect(screen.getByTestId("music-queue-no-matches")).toBeVisible();
    expect(filter).toHaveFocus();
  });

  it("keeps the user's new focus when the queue updates before the local reply", async () => {
    let finish!: () => void;
    const pending = new Promise<void>((resolve) => { finish = resolve; });
    vi.spyOn(coreApi, "setChannelMusic").mockReturnValue(pending);
    const update = renderQueue([1, 2, 3]);
    await userEvent.click(screen.getByTestId("music-queue-remove-1"));
    update([2, 3]);
    expect(screen.getByTestId("music-queue-filter")).toHaveFocus();
    await userEvent.keyboard("{ArrowDown}");
    await act(async () => { finish(); });
    expect(screen.getByTestId("music-queue-item-2")).toHaveFocus();
  });

  it("leaves focus elsewhere after a delayed removal and a queue update", async () => {
    let finish!: () => void;
    const pending = new Promise<void>((resolve) => { finish = resolve; });
    vi.spyOn(coreApi, "setChannelMusic").mockReturnValue(pending);
    const update = renderQueue([1, 2]);
    await userEvent.click(screen.getByTestId("music-queue-remove-1"));
    const input = screen.getByTestId("music-start-input");
    await userEvent.click(input);
    await act(async () => { finish(); });
    expect(input).toHaveFocus();
    update([2]);
    expect(input).toHaveFocus();
  });

  it("keeps the empty queue message without a no-match notice", () => {
    const channel: ChannelView = {
      ...baseChannel(),
      music: {
        url: "https://soundcloud.com/artist/current",
        startedBy: fixtureState.selfUserId,
        paused: false,
        positionMs: 0,
        revision: 2,
        trackId: 42,
        queue: [],
      },
    };
    installState(channel, ["stream"]);
    render(
      <MusicStartDialog channel={channel} open onOpenChange={() => {}} />,
    );

    expect(screen.getByText("Очередь пуста")).toBeInTheDocument();
    expect(screen.queryByTestId("music-queue-filter")).toBeNull();
    expect(screen.queryByTestId("music-queue-no-matches")).toBeNull();
  });

  it("keeps a single-entry queue compact without a filter field", () => {
    const channel: ChannelView = {
      ...baseChannel(),
      music: {
        url: "https://soundcloud.com/artist/current",
        startedBy: fixtureState.selfUserId,
        paused: false,
        positionMs: 0,
        revision: 2,
        trackId: 42,
        queue: [
          { id: 1, url: "https://soundcloud.com/artist/aurora", addedBy: 1 },
        ],
      },
    };
    installState(channel, ["stream"]);
    render(
      <MusicStartDialog channel={channel} open onOpenChange={() => {}} />,
    );

    expect(screen.queryByTestId("music-queue-filter")).toBeNull();
    expect(screen.getByTestId("music-queue-item-1")).toHaveTextContent(
      "artist/aurora",
    );
  });

  it("shows the privacy notice only on the first open", async () => {
    const channel = baseChannel();
    installState(channel, ["stream"]);
    const onOpenChange = vi.fn();

    const { rerender } = render(
      <MusicStartDialog
        channel={channel}
        open
        onOpenChange={onOpenChange}
      />,
    );
    expect(screen.getByText(/SoundCloud увидит ваш IP-адрес/)).toBeInTheDocument();

    rerender(
      <MusicStartDialog
        channel={channel}
        open={false}
        onOpenChange={onOpenChange}
      />,
    );
    rerender(
      <MusicStartDialog
        channel={channel}
        open
        onOpenChange={onOpenChange}
      />,
    );
    await waitFor(() =>
      expect(
        screen.queryByText(/SoundCloud увидит ваш IP-адрес/),
      ).toBeNull(),
    );
  });
});
