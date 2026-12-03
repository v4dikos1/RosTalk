import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it } from "vitest";

import { ServerSwitcher } from "@/components/servers/ServerSwitcher";
import { i18n } from "@/i18n";
import { fixtureSettings, fixtureState } from "@/mock/fixtures";
import { useAppStore } from "@/store/appStore";
import { useCoreStore } from "@/store/coreStore";
import { useSettingsStore } from "@/store/settingsStore";

import { ProfileMenu } from "./ProfileMenu";

function prepare(admin = true) {
  const state = structuredClone(fixtureState);
  if (!admin) {
    state.permissions = state.permissions
      ? { ...state.permissions, server: [] }
      : null;
  }
  useCoreStore.setState({
    state,
    hydrated: true,
    pending: [],
    actionError: null,
  });
  useSettingsStore.setState({
    settings: structuredClone(fixtureSettings),
    loaded: true,
    error: null,
  });
  useAppStore.setState({
    settingsOpen: false,
    settingsSection: "general",
    serverListOpen: false,
    serverMenu: null,
  });
}

describe("ProfileMenu", () => {
  beforeEach(async () => {
    await i18n.changeLanguage("ru");
    delete window.__ROSTALK_WINDOW__;
    prepare();
  });

  it("shows the nickname and status and opens the profile settings", async () => {
    render(<ProfileMenu />);
    expect(screen.getByTestId("profile-panel")).toHaveTextContent("Alex");
    await userEvent.click(screen.getByTestId("profile-panel"));
    expect(screen.getByTestId("profile-menu")).toBeInTheDocument();
    // Stage P27: the avatar editor lives in the profile section, not here.
    expect(screen.queryByTestId("profile-menu-avatar")).toBeNull();
    await userEvent.click(screen.getByTestId("profile-menu-profile"));
    expect(useAppStore.getState().settingsOpen).toBe(true);
    expect(useAppStore.getState().settingsSection).toBe("profile");
  });

  it("opens the general settings from its own item", async () => {
    render(<ProfileMenu />);
    await userEvent.click(screen.getByTestId("profile-panel"));
    await userEvent.click(screen.getByTestId("profile-menu-settings"));
    expect(useAppStore.getState().settingsOpen).toBe(true);
    expect(useAppStore.getState().settingsSection).toBe("general");
  });

  it("offers the user's tree in the gallery and hides it before December", async () => {
    await i18n.changeLanguage("en");
    useSettingsStore.setState({ settings: { ...fixtureSettings, plugins: { newYear: "enabled" } }, persistedNewYear: "enabled" });
    useAppStore.setState({ newYearPhase: "upcoming", newYearTarget: null });
    render(<ProfileMenu />);
    await userEvent.click(screen.getByTestId("profile-panel"));
    expect(screen.queryByText("Open tree")).toBeNull();
    act(() => useAppStore.getState().setNewYearPhase("gallery"));
    await userEvent.click(screen.getByText("Open tree"));
    expect(useAppStore.getState().newYearTarget).toEqual({ kind: "self" });
  });

  it("opens the saved-server list for switching", async () => {
    render(<ProfileMenu />);
    await userEvent.click(screen.getByTestId("profile-panel"));
    await userEvent.click(screen.getByTestId("profile-menu-switch-server"));
    expect(useAppStore.getState().serverListOpen).toBe(true);
  });

  it("keeps the saved-server list open until Escape and reopens it", async () => {
    render(
      <>
        <ProfileMenu />
        <ServerSwitcher />
      </>,
    );
    await userEvent.click(screen.getByTestId("profile-panel"));
    await userEvent.click(screen.getByTestId("profile-menu-switch-server"));

    expect(await screen.findByTestId("server-menu")).toBeInTheDocument();
    // Radix restores focus from the closed menu on a 0 ms timer; the list must
    // survive that tick instead of being dismissed as a focus-outside.
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 25));
    });
    expect(useAppStore.getState().serverListOpen).toBe(true);
    expect(screen.getByTestId("server-menu")).toBeInTheDocument();
    expect(screen.queryByTestId("profile-menu")).toBeNull();
    // Focus went to the list, not back to the trigger of the closed menu.
    expect(document.activeElement).not.toBe(screen.getByTestId("profile-panel"));

    await userEvent.keyboard("{Escape}");
    await waitFor(() =>
      expect(screen.queryByTestId("server-menu")).toBeNull(),
    );
    expect(useAppStore.getState().serverListOpen).toBe(false);

    await userEvent.click(screen.getByTestId("server-switcher"));
    expect(await screen.findByTestId("server-menu")).toBeInTheDocument();
  });

  it("quits through the window API", async () => {
    render(<ProfileMenu />);
    await userEvent.click(screen.getByTestId("profile-panel"));
    await userEvent.click(screen.getByTestId("profile-menu-quit"));
    expect(window.__ROSTALK_WINDOW__?.actions).toEqual(["quit"]);
  });
});
