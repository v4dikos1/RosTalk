import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { ChatNotices } from "@/components/chat/ChatNotices";
import { coreApi } from "@/core";
import { i18n } from "@/i18n";
import { fixtureSettings, fixtureState } from "@/mock/fixtures";
import { useAppStore } from "@/store/appStore";
import { useChatStore } from "@/store/chatStore";
import { useCoreStore } from "@/store/coreStore";
import { useSettingsStore } from "@/store/settingsStore";

import { UserContextMenu } from "./UserContextMenu";

function prepare() {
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
  useAppStore.setState({ userMenu: { userId: 2, x: 120, y: 80 } });
}

describe("UserContextMenu", () => {
  beforeEach(async () => {
    vi.restoreAllMocks();
    await i18n.changeLanguage("ru");
    prepare();
    useChatStore.setState({ notices: [] });
  });

  it("shows the saved local volume and mutes for the current user only", async () => {
    const spy = vi
      .spyOn(coreApi, "setParticipantPreference")
      .mockResolvedValue([
        { key: "fixture-server:2", volume: 150, muted: true },
      ]);

    render(<UserContextMenu />);

    // The fixture stores 130 % for this user.
    expect(screen.getByTestId("user-menu-volume")).toHaveTextContent("130%");
    const slider = screen.getByTestId("user-menu-slider");
    fireEvent.change(slider, { target: { value: "150" } });
    expect(screen.getByTestId("user-menu-volume")).toHaveTextContent("150%");

    fireEvent.click(screen.getByTestId("user-menu-mute"));

    await vi.waitFor(() => {
      expect(spy).toHaveBeenCalledWith("fixture-server:2", 150, true);
    });
    expect(useSettingsStore.getState().settings?.participants).toContainEqual({
      key: "fixture-server:2",
      volume: 150,
      muted: true,
    });
  });

  it("does not write the saved state back just because it opened", async () => {
    const spy = vi
      .spyOn(coreApi, "setParticipantPreference")
      .mockResolvedValue([]);
    render(<UserContextMenu />);

    await new Promise((resolve) => setTimeout(resolve, 250));

    // The saved mute reaches the running track through the core (P36, C1); a
    // mount-time write would only risk reverting a newer value.
    expect(spy).not.toHaveBeenCalled();
  });

  it("does not revert a mute made by a global key", async () => {
    const spy = vi
      .spyOn(coreApi, "setParticipantPreference")
      .mockResolvedValue([
        { key: "fixture-server:2", volume: 130, muted: true },
      ]);
    // The global key toggled the mute in Rust and the core told the mirror;
    // the menu was opened afterwards (P36 H1 regression).
    useSettingsStore.getState().applyParticipants(
      fixtureSettings.participants.map((entry) =>
        entry.key === "fixture-server:2"
          ? { ...entry, muted: true }
          : entry,
      ),
    );
    render(<UserContextMenu />);

    expect(screen.getByTestId("user-menu-mute")).toHaveAttribute(
      "aria-checked",
      "true",
    );

    await new Promise((resolve) => setTimeout(resolve, 250));

    // Opening the menu must not write the old, unmuted value back.
    expect(spy).not.toHaveBeenCalled();
  });

  it("follows a mute toggled while the menu is open", async () => {
    const spy = vi
      .spyOn(coreApi, "setParticipantPreference")
      .mockResolvedValue([
        { key: "fixture-server:2", volume: 130, muted: true },
      ]);
    render(<UserContextMenu />);
    expect(screen.getByTestId("user-menu-mute")).toHaveAttribute(
      "aria-checked",
      "false",
    );

    // The global key fires behind the open menu and the core tells the mirror.
    useSettingsStore.getState().applyParticipants(
      fixtureSettings.participants.map((entry) =>
        entry.key === "fixture-server:2"
          ? { ...entry, muted: true }
          : entry,
      ),
    );

    await vi.waitFor(() =>
      expect(screen.getByTestId("user-menu-mute")).toHaveAttribute(
        "aria-checked",
        "true",
      ),
    );
    await new Promise((resolve) => setTimeout(resolve, 250));

    // The menu follows the new state instead of writing the old one back.
    expect(spy).not.toHaveBeenCalled();
  });

  it("resets to 100 % and unmuted", async () => {
    const spy = vi
      .spyOn(coreApi, "setParticipantPreference")
      .mockResolvedValue([
        { key: "fixture-server:2", volume: 100, muted: false },
      ]);
    render(<UserContextMenu />);

    fireEvent.click(screen.getByText("Громкость по умолчанию"));
    await vi.waitFor(() => {
      expect(spy).toHaveBeenCalledWith("fixture-server:2", 100, false);
    });
  });

  it("sends an unmute that lets the shell drop the mute-all overlay", async () => {
    // User 3 is stored as locally muted in the fixture settings.
    const spy = vi
      .spyOn(coreApi, "setParticipantPreference")
      .mockResolvedValue([]);
    useAppStore.setState({ userMenu: { userId: 3, x: 120, y: 80 } });
    render(<UserContextMenu />);

    const mute = screen.getByTestId("user-menu-mute");
    expect(mute).toHaveTextContent("Слышать снова");
    fireEvent.click(mute);

    await vi.waitFor(() => {
      expect(spy).toHaveBeenCalledWith("fixture-server:3", 100, false);
    });
  });

  it("shows your own row without volume, mute or reset", async () => {
    // User 1 is the fixture self.
    useAppStore.setState({ userMenu: { userId: 1, x: 120, y: 80 } });
    render(<UserContextMenu />);

    expect(screen.getByText("Alex")).toBeInTheDocument();
    expect(screen.queryByText("Вы")).toBeNull();
    expect(screen.queryByTestId("user-menu-volume")).not.toBeInTheDocument();
    expect(screen.queryByTestId("user-menu-slider")).not.toBeInTheDocument();
    expect(screen.queryByTestId("user-menu-mute")).not.toBeInTheDocument();
    expect(
      screen.queryByText("Громкость по умолчанию"),
    ).not.toBeInTheDocument();
    expect(screen.queryByTestId("user-menu-dm")).not.toBeInTheDocument();
    expect(screen.queryByTestId("user-menu-kick")).not.toBeInTheDocument();

    fireEvent.click(screen.getByTestId("user-menu-audio-settings"));
    expect(useAppStore.getState().settingsOpen).toBe(true);
    expect(useAppStore.getState().settingsSection).toBe("voice");
    expect(useAppStore.getState().userMenu).toBeNull();
  });

  it("uses switches for the ban scope instead of native checkboxes", async () => {
    const user = userEvent.setup();
    render(<UserContextMenu />);

    await user.click(screen.getByTestId("user-menu-ban"));

    const byKey = screen.getByTestId("user-menu-by-key");
    expect(byKey).toHaveAttribute("role", "switch");
    expect(byKey).toHaveAccessibleName("По ключу");
    expect(byKey).toBeChecked();
    expect(screen.queryByRole("checkbox")).not.toBeInTheDocument();

    await user.click(byKey);
    expect(byKey).not.toBeChecked();
    // The scope must not become empty: the confirm button disables itself.
    await user.click(screen.getByTestId("user-menu-by-ip"));
    expect(screen.getByTestId("user-menu-confirm")).toBeEnabled();
  });

  it("keeps the popover open while the ban duration menu is used", async () => {
    const user = userEvent.setup();
    render(<UserContextMenu />);

    await user.click(screen.getByTestId("user-menu-ban"));
    const duration = screen.getByRole("button", { name: /^Срок/ });
    await user.click(duration);
    expect(screen.getByRole("menu")).toBeInTheDocument();

    // The menu is portalled outside the popover content. Pointer-down inside
    // it must not count as an outside click.
    await user.click(screen.getByRole("menuitemradio", { name: "На час" }));

    expect(screen.queryByRole("menu")).toBeNull();
    expect(screen.getByTestId("user-menu")).toBeInTheDocument();
    expect(duration).toHaveTextContent("На час");
  });

  it("closes on Escape", () => {
    render(<UserContextMenu />);
    fireEvent.keyDown(window, { key: "Escape" });
    expect(useAppStore.getState().userMenu).toBeNull();
  });

  it("offers to join the voice channel of another user", () => {
    useAppStore.setState({ userMenu: { userId: 5, x: 120, y: 80 } });
    render(<UserContextMenu />);

    const item = screen.getByTestId("user-menu-join");
    expect(item).toHaveTextContent("Войти в «Игры»");
    expect(item).toHaveAttribute(
      "aria-label",
      "Войти в «Игры»",
    );
  });

  it("does not offer a join when the user is in your own channel", () => {
    // Anya sits in channel 3 together with the self user.
    render(<UserContextMenu />);
    expect(screen.queryByTestId("user-menu-join")).not.toBeInTheDocument();
  });

  it("does not offer a join into a text channel", () => {
    const state = structuredClone(fixtureState);
    const user = state.users.find((item) => item.id === 5);
    if (user) {
      user.channelId = 1; // "Правила", a text channel
    }
    useCoreStore.setState({ state, hydrated: true });
    useAppStore.setState({ userMenu: { userId: 5, x: 120, y: 80 } });

    render(<UserContextMenu />);
    expect(screen.queryByTestId("user-menu-join")).not.toBeInTheDocument();
  });

  it("hides the join when the channel rights deny joinChannel", () => {
    const state = structuredClone(fixtureState);
    const channel = state.permissions?.channels.find(
      (entry) => entry.channelId === 4,
    );
    if (channel) {
      channel.permissions = channel.permissions.filter(
        (name) => name !== "joinChannel",
      );
    }
    useCoreStore.setState({ state, hydrated: true });
    useAppStore.setState({ userMenu: { userId: 5, x: 120, y: 80 } });

    render(<UserContextMenu />);
    expect(screen.queryByTestId("user-menu-join")).not.toBeInTheDocument();
  });

  it("has no foreign avatar reset, even for an administrator", () => {
    const state = structuredClone(fixtureState);
    const anya = state.users.find((user) => user.id === 2);
    if (anya) {
      anya.avatarHash = "a".repeat(64);
    }
    useCoreStore.setState({ state, hydrated: true });

    render(<UserContextMenu />);
    expect(screen.queryByTestId("user-menu-reset-avatar")).toBeNull();
    expect(screen.queryByText("Сбросить аватар")).toBeNull();
  });

  it("assigns a participant key from the menu", async () => {
    vi.spyOn(coreApi, "updateSettings").mockImplementation(
      async (settings) => settings,
    );
    render(<UserContextMenu />);

    const capture = screen.getByTestId("user-menu-hotkey");
    expect(capture).toHaveTextContent("Не назначено");
    fireEvent.click(capture);
    expect(capture).toHaveTextContent("Нажмите клавиши…");

    fireEvent.keyDown(window, {
      code: "KeyJ",
      key: "j",
      ctrlKey: true,
      shiftKey: true,
    });

    await vi.waitFor(() => {
      expect(
        useSettingsStore.getState().settings?.voice.userHotkeys,
      ).toContainEqual({
        key: "fixture-server:2",
        accelerator: "Ctrl+Shift+J",
        name: "Anya",
      });
    });
    expect(screen.getByTestId("user-menu-hotkey")).toHaveTextContent(
      "Ctrl+Shift+J",
    );
  });

  it("clears a participant key from the menu", async () => {
    vi.spyOn(coreApi, "updateSettings").mockImplementation(
      async (settings) => settings,
    );
    // User 3 keeps the fixture's Ctrl+Shift+3.
    useAppStore.setState({ userMenu: { userId: 3, x: 120, y: 80 } });
    render(<UserContextMenu />);

    expect(screen.getByTestId("user-menu-hotkey")).toHaveTextContent(
      "Ctrl+Shift+3",
    );
    fireEvent.click(screen.getByTestId("user-menu-hotkey-clear"));

    await vi.waitFor(() => {
      expect(
        useSettingsStore
          .getState()
          .settings?.voice.userHotkeys.some(
            (entry) => entry.key === "fixture-server:3",
          ),
      ).toBe(false);
    });
  });

  it("joins the friend's channel and reports the move", async () => {
    const join = vi.spyOn(coreApi, "joinChannel").mockResolvedValue();
    vi.spyOn(coreApi, "updateSettings").mockImplementation(
      async (settings) => settings,
    );
    useAppStore.setState({ userMenu: { userId: 5, x: 120, y: 80 } });

    render(<UserContextMenu />);
    fireEvent.click(screen.getByTestId("user-menu-join"));

    await vi.waitFor(() => {
      expect(join).toHaveBeenCalledWith(4, null);
    });
    await vi.waitFor(() => {
      expect(useChatStore.getState().notices).toHaveLength(1);
    });
    const notice = useChatStore.getState().notices[0];
    expect(notice?.title).toBe("Вы в «Игры»");
    expect(notice?.body).toBe("Перешли из «Общий» в «Игры»");
    expect(notice?.voice).toBe(true);
    expect(useAppStore.getState().userMenu).toBeNull();

    render(<ChatNotices />);
    expect(screen.getByTestId("chat-notice")).toHaveTextContent(
      "Перешли из «Общий» в «Игры»",
    );
  });
});
