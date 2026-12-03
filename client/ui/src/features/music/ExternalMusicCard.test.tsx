import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { coreApi } from "@/core";
import type { ChannelView } from "@/core/api";
import { i18n } from "@/i18n";
import { fixtureSettings, fixtureState } from "@/mock/fixtures";
import { useCoreStore } from "@/store/coreStore";
import { useSettingsStore } from "@/store/settingsStore";

import { MusicCard } from "./MusicCard";

function externalChannel(): ChannelView {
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
      url: "https://example.test/track",
      startedBy: 2,
      paused: false,
      positionMs: 5_000,
      revision: 3,
      provider: "external",
      title: "Song",
      author: "Artist",
      durationMs: 200_000,
    },
  };
}

function installStores() {
  useCoreStore.setState({ state: structuredClone(fixtureState) });
  const settings = structuredClone(fixtureSettings);
  settings.voice.music.listenerConsent = "declined";
  useSettingsStore.setState({ settings, loaded: true });
}

describe("the external music card", () => {
  beforeEach(async () => {
    window.localStorage.clear();
    await i18n.changeLanguage("ru");
    vi.restoreAllMocks();
    installStores();
  });

  it("draws the gateway track without a widget or a consent prompt", () => {
    render(
      <MusicCard
        channel={externalChannel()}
        speakingUserIds={new Set<number>()}
        canStop
      />,
    );

    expect(screen.getByTestId("music-title")).toHaveTextContent("Song");
    expect(screen.getByTestId("music-author")).toHaveTextContent("Artist");
    expect(screen.queryByTestId("music-widget")).toBeNull();
    expect(screen.queryByTestId("music-disclosure")).toBeNull();
    expect(screen.getByTestId("music-card")).toHaveAttribute(
      "data-provider",
      "external",
    );
  });

  it("applies the local volume to the music participant", async () => {
    const volume = vi
      .spyOn(coreApi, "setVoiceParticipantVolume")
      .mockResolvedValue(undefined);
    render(
      <MusicCard
        channel={externalChannel()}
        speakingUserIds={new Set<number>()}
        canStop
      />,
    );

    expect(volume).toHaveBeenCalledWith("music", 0.7);
    await userEvent.click(screen.getByTestId("music-mute"));
    expect(volume).toHaveBeenLastCalledWith("music", 0);
  });

  it("does not duck the music for the listener's own microphone", () => {
    const volume = vi
      .spyOn(coreApi, "setVoiceParticipantVolume")
      .mockResolvedValue(undefined);
    const self = useCoreStore.getState().state?.selfUserId ?? 0;
    render(
      <MusicCard
        channel={externalChannel()}
        speakingUserIds={new Set([self])}
        canStop
      />,
    );
    expect(volume).toHaveBeenCalledWith("music", 0.7);
  });

  it("pauses and stops through the shared state", async () => {
    const request = vi.spyOn(coreApi, "setChannelMusic").mockResolvedValue(undefined);
    render(
      <MusicCard
        channel={externalChannel()}
        speakingUserIds={new Set<number>()}
        canStop
      />,
    );

    await userEvent.click(screen.getByTestId("music-pause"));
    expect(request).toHaveBeenCalledWith({
      action: "pause",
      positionMs: expect.any(Number),
    });

    await userEvent.click(screen.getByTestId("music-stop"));
    expect(request).toHaveBeenCalledWith({
      action: "stop",
      positionMs: expect.any(Number),
    });
  });

  it("hides the transport controls from a listener", () => {
    render(
      <MusicCard
        channel={externalChannel()}
        speakingUserIds={new Set<number>()}
        canStop={false}
      />,
    );
    expect(screen.queryByTestId("music-pause")).toBeNull();
    expect(screen.queryByTestId("music-stop")).toBeNull();
  });
});
