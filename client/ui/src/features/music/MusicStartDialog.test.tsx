import { render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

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
