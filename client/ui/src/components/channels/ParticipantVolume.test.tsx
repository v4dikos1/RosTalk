import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { coreApi } from "@/core";
import { i18n } from "@/i18n";
import { withParticipant } from "@/lib/settings";
import { fixtureSettings, fixtureState } from "@/mock/fixtures";
import { useAppStore } from "@/store/appStore";
import { useCoreStore, useVoiceStore } from "@/store/coreStore";
import { useSettingsStore } from "@/store/settingsStore";

import { UserContextMenu } from "./UserContextMenu";

const key = "fixture-server:2";

function changeVolume(volume: number) {
  fireEvent.change(screen.getByTestId("user-menu-slider"), {
    target: { value: String(volume) },
  });
}

async function settle() {
  await act(() => vi.advanceTimersByTimeAsync(250));
}

describe("participant volume", () => {
  beforeEach(async () => {
    await i18n.changeLanguage("en");
    useCoreStore.setState({ state: structuredClone(fixtureState), actionError: null });
    useSettingsStore.setState({
      settings: structuredClone(fixtureSettings),
      loaded: true,
      error: null,
    });
    useAppStore.setState({ userMenu: { userId: 2, x: 100, y: 80 } });
    useVoiceStore.setState({ state: await coreApi.getVoiceState() });
    vi.spyOn(coreApi, "setParticipantPreference").mockImplementation(
      async (id, volume, muted) =>
        withParticipant(useSettingsStore.getState().settings ?? fixtureSettings, id, volume, muted),
    );
    vi.spyOn(coreApi, "setVoiceParticipantVolume").mockResolvedValue();
    vi.spyOn(coreApi, "setVoiceParticipantMuted").mockResolvedValue();
    vi.useFakeTimers();
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("saves the last slider position once when Escape closes the menu immediately", async () => {
    render(<UserContextMenu />);
    changeVolume(90);
    changeVolume(65);
    fireEvent.keyDown(window, { key: "Escape" });
    await settle();
    expect(coreApi.setParticipantPreference).toHaveBeenCalledExactlyOnceWith(key, 65, false);
  });

  it("keeps a pending drag when a hotkey mutes a different participant", async () => {
    render(<UserContextMenu />);
    changeVolume(75);
    act(() => useSettingsStore.getState().applyParticipants(
      withParticipant(fixtureSettings, "fixture-server:4", 100, true),
    ));
    await settle();
    expect(coreApi.setParticipantPreference).toHaveBeenCalledWith(key, 75, false);
    expect(screen.getByTestId("user-menu-volume")).toHaveTextContent("75%");
    expect(useSettingsStore.getState().settings?.participants).toContainEqual({
      key: "fixture-server:4", volume: 100, muted: true,
    });
  });

  it("resets volume without clearing an individual mute", async () => {
    useSettingsStore.getState().applyParticipants(withParticipant(fixtureSettings, key, 45, true));
    render(<UserContextMenu />);
    fireEvent.click(screen.getByText(i18n.t("userMenu.reset")));
    await settle();
    expect(coreApi.setParticipantPreference).toHaveBeenCalledWith(key, 100, true);
    expect(screen.getByTestId("user-menu-mute")).toBeChecked();
  });

  it("does not remove a new mute-all overlay when a drag settles", async () => {
    render(<UserContextMenu />);
    changeVolume(95);
    act(() => useVoiceStore.setState(({ state }) => ({
      state: state && { ...state, channelMute: [2, 3] },
    })));
    await settle();
    // Saving muted=false asks the shell to remove the user from mute-all.
    expect(coreApi.setParticipantPreference).not.toHaveBeenCalled();
    expect(screen.getByTestId("user-menu-mute")).toBeChecked();
    expect(screen.getByTestId("user-menu-slider")).toBeDisabled();
    expect(screen.getByTestId("user-menu-volume")).toHaveTextContent("130%");
    fireEvent.click(screen.getByTestId("user-menu-mute"));
    await settle();
    expect(coreApi.setParticipantPreference).toHaveBeenCalledExactlyOnceWith(key, 130, false);
  });

  it("never applies a late mute to the same numeric id on a different server", async () => {
    let finish!: () => void;
    vi.mocked(coreApi.setParticipantPreference).mockReturnValueOnce(
      new Promise((resolve) => {
        finish = () => resolve(withParticipant(fixtureSettings, key, 130, true));
      }),
    );
    render(<UserContextMenu />);
    fireEvent.click(screen.getByTestId("user-menu-mute"));
    expect(coreApi.setParticipantPreference).toHaveBeenCalledWith(key, 130, true);
    const next = structuredClone(fixtureState);
    if (next.server) next.server.id = "other-server";
    act(() => useCoreStore.getState().snapshot(next));
    finish();
    await settle();
    expect(coreApi.setVoiceParticipantMuted).not.toHaveBeenCalled();
    expect(coreApi.setParticipantPreference).toHaveBeenCalledTimes(1);
  });

  it("drops a pending change during reconnect", async () => {
    render(<UserContextMenu />);
    changeVolume(90);
    act(() => useCoreStore.getState().snapshot({ ...fixtureState, connection: "reconnecting" }));
    await settle();
    expect(screen.queryByTestId("user-menu")).toBeNull();
    expect(coreApi.setParticipantPreference).not.toHaveBeenCalled();
  });

  it("preserves a newer hotkey mute when an older volume response arrives", async () => {
    let finish!: () => void;
    vi.mocked(coreApi.setParticipantPreference).mockReturnValueOnce(
      new Promise((resolve) => {
        finish = () => resolve(withParticipant(fixtureSettings, key, 75, false));
      }),
    );
    render(<UserContextMenu />);
    changeVolume(75);
    await settle();
    act(() => useSettingsStore.getState().applyParticipants(
      withParticipant(fixtureSettings, key, 75, true),
    ));
    finish();
    await settle();
    expect(screen.getByTestId("user-menu-mute")).toBeChecked();
  });

  it("rolls back a rejected mute and reports the failure", async () => {
    vi.mocked(coreApi.setParticipantPreference).mockRejectedValueOnce(new Error());
    render(<UserContextMenu />);
    fireEvent.click(screen.getByTestId("user-menu-mute"));
    await settle();
    expect(screen.getByTestId("user-menu-mute")).not.toBeChecked();
    expect(useCoreStore.getState().actionError).not.toBeNull();
  });
});
