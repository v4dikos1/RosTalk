import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it } from "vitest";

import type { ChannelView } from "@/core/api";
import { i18n } from "@/i18n";
import { fixtureSettings, fixtureState } from "@/mock/fixtures";
import { useCoreStore } from "@/store/coreStore";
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

function renderCard() {
  return render(
    <MusicCard
      channel={channelWithMusic()}
      speakingUserIds={new Set<number>()}
      canStop
    />,
  );
}

describe("MusicCard listener consent", () => {
  beforeEach(async () => {
    window.localStorage.clear();
    await i18n.changeLanguage("ru");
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
});
