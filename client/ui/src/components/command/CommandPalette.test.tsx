import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { coreApi } from "@/core";
import { i18n } from "@/i18n";
import { fixtureSettings, fixtureState } from "@/mock/fixtures";
import { useAppStore } from "@/store/appStore";
import { useCoreStore } from "@/store/coreStore";
import { useSettingsStore } from "@/store/settingsStore";
import { useVoiceStore } from "@/store/voiceStore";

import { CommandPalette } from "./CommandPalette";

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
  useVoiceStore.setState({ state: null });
  useAppStore.setState({
    ...useAppStore.getInitialState(),
    paletteOpen: true,
  });
}

describe("CommandPalette", () => {
  beforeEach(async () => {
    await i18n.changeLanguage("ru");
    prepare();
    // jsdom does not implement scrolling.
    HTMLElement.prototype.scrollIntoView = vi.fn();
  });

  afterEach(() => {
    Reflect.deleteProperty(HTMLElement.prototype, "scrollIntoView");
  });

  it("filters channels and joins the highlighted one with Enter", async () => {
    const user = userEvent.setup();
    const join = vi.spyOn(coreApi, "joinChannel").mockResolvedValue();
    vi.spyOn(coreApi, "updateSettings").mockResolvedValue(fixtureSettings);

    render(<CommandPalette />);
    const input = screen.getByTestId("palette-input");
    await user.type(input, "Общий");

    const option = await screen.findByRole("option", { name: /Общий/ });
    expect(option).toHaveAttribute("aria-selected", "true");
    await user.keyboard("{Enter}");

    await waitFor(() => expect(join).toHaveBeenCalledWith(3, null));
    expect(useAppStore.getState().paletteOpen).toBe(false);
  });

  it("navigates with the arrow keys and runs settings actions", async () => {
    const user = userEvent.setup();
    render(<CommandPalette />);
    const input = screen.getByTestId("palette-input");
    await user.type(input, "клавиш");
    await user.keyboard("{ArrowDown}{ArrowUp}{Enter}");

    expect(useAppStore.getState().settingsOpen).toBe(true);
    expect(useAppStore.getState().settingsSection).toBe("hotkeys");
  });

  it("shows the keyboard hints as keycaps", () => {
    render(<CommandPalette />);

    for (const key of ["↑↓", "↵"]) {
      expect(screen.getByText(key).tagName).toBe("KBD");
    }
    expect(screen.getAllByText("Esc").map((node) => node.tagName)).toEqual([
      "KBD",
      "KBD",
    ]);
    // The hints stay readable next to the caps.
    expect(screen.getByText("Выбрать")).toBeInTheDocument();
    expect(screen.getByText("Открыть")).toBeInTheDocument();
  });

  it("works from the keyboard shortcut and shows an empty state", async () => {
    const user = userEvent.setup();
    render(<CommandPalette />);
    await user.type(screen.getByTestId("palette-input"), "zzzzz");
    expect(screen.getByText("Ничего не найдено")).toBeInTheDocument();
  });

  it("returns from streams to the selected live room's chat without rejoining", async () => {
    useAppStore.setState({ selectedChannelId: 3, view: "streams" });
    useVoiceStore.setState({ state: await coreApi.getVoiceState() });
    const join = vi.spyOn(coreApi, "joinChannel").mockResolvedValue();
    render(<CommandPalette />);
    const user = userEvent.setup();
    await user.type(screen.getByRole("combobox"), "#Общий{Enter}");
    expect(useAppStore.getState()).toMatchObject({
      selectedChannelId: 3, view: "chat", paletteOpen: false,
    });
    expect(join).not.toHaveBeenCalled();
  });

  it("does not rejoin a live room when opening its chat", async () => {
    useVoiceStore.setState({ state: await coreApi.getVoiceState() });
    const join = vi.spyOn(coreApi, "joinChannel").mockResolvedValue();
    render(<CommandPalette />);
    await userEvent.click(screen.getByRole("option", { name: /^Общий/ }));
    expect(useAppStore.getState().selectedChannelId).toBe(3);
    expect(join).not.toHaveBeenCalled();
  });

  it("opens the password prompt for a challenged join", async () => {
    vi.spyOn(coreApi, "joinChannel").mockRejectedValue({
      code: "serverError",
      message: "channel password required",
      serverCode: "channelPasswordRequired",
      retryable: true,
      actionUrl: null,
    });
    render(<CommandPalette />);
    await userEvent.click(screen.getByRole("option", { name: /^Игры/ }));
    expect(useAppStore.getState().channelPasswordId).toBe(4);
    expect(useCoreStore.getState().actionError).toBeNull();
  });

  it("keeps Enter on the highlighted channel after a live insertion", async () => {
    const user = userEvent.setup();
    render(<CommandPalette />);
    await user.keyboard("{ArrowDown}{ArrowDown}");
    expect(screen.getByRole("option", { selected: true })).toHaveTextContent("Объявления");
    const state = structuredClone(fixtureState);
    state.channels.push({
      ...state.channels[0]!, id: 300, position: -1, name: "New",
    });
    act(() => useCoreStore.setState({ state }));
    await user.keyboard("{Enter}");
    expect(useAppStore.getState().selectedChannelId).toBe(2);
  });

  it("does not execute a command when Enter confirms IME composition", async () => {
    const toggle = vi.spyOn(coreApi, "toggleVoiceState").mockResolvedValue();
    render(<CommandPalette />);
    const input = screen.getByRole("combobox");
    await userEvent.type(input, "Выключить микрофон");
    fireEvent.keyDown(input, { key: "Enter", isComposing: true });
    expect(toggle).not.toHaveBeenCalled();
    expect(input).toHaveFocus();
  });

  it("prevents changing voice flags locked by moderation", async () => {
    const state = structuredClone(fixtureState);
    const self = state.users.find((user) => user.id === state.selfUserId)!;
    self.voice.serverMuted = true;
    self.voice.serverDeafened = true;
    useCoreStore.setState({ state });
    const toggle = vi.spyOn(coreApi, "toggleVoiceState").mockResolvedValue();
    render(<CommandPalette />);
    expect.soft(screen.queryByRole("option", { name: /Выключить звук/ })).toBeNull();
    await userEvent.type(screen.getByRole("combobox"), "Выключить микрофон{Enter}");
    expect(toggle).not.toHaveBeenCalled();
  });

  it("returns focus to the invoking control on Escape", async () => {
    useAppStore.setState({ paletteOpen: false });
    render(
      <>
        <button onClick={useAppStore.getState().openPalette}>Open</button>
        <CommandPalette />
      </>,
    );
    const trigger = screen.getByRole("button");
    await userEvent.click(trigger);
    expect(screen.getByRole("combobox")).toHaveFocus();
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(trigger).toHaveFocus());
  });

  it("distinguishes same-name search results by their parent channels", async () => {
    const state = structuredClone(fixtureState);
    const room = state.channels.find((channel) => channel.id === 3)!;
    state.channels.push({ ...room, id: 300, parentId: 102 });
    useCoreStore.setState({ state });
    render(<CommandPalette />);
    await userEvent.type(screen.getByRole("combobox"), "Общий");
    const options = screen.getAllByRole("option");
    expect(options).toHaveLength(2);
    expect(options[0]).toHaveTextContent("Голосовые");
    expect(options[1]).toHaveTextContent("Стримы");
  });

  it("opens an offline DM without rewriting a wrong-layout query or joining voice", async () => {
    const user = userEvent.setup();
    const join = vi.spyOn(coreApi, "joinChannel");
    render(<CommandPalette />);
    const input = screen.getByRole("combobox");
    await user.type(input, "@vfhbyf");
    expect(input).toHaveValue("@vfhbyf");
    expect(screen.getByRole("option", { selected: true })).toHaveTextContent("Марина");
    expect(screen.getByRole("status")).toHaveTextContent("марина");
    await user.keyboard("{Enter}");
    expect(useAppStore.getState()).toMatchObject({ paletteOpen: false, dmPeerId: 11 });
    expect(join).not.toHaveBeenCalled();
  });

  it("names the English direct-message and keyboard-layout hints", async () => {
    await i18n.changeLanguage("en");
    try {
      render(<CommandPalette />);
      const input = screen.getByRole("combobox");
      await userEvent.type(input, "@");
      expect(screen.getByText(/Open direct message/)).toBeInTheDocument();
      await userEvent.clear(input);
      await userEvent.type(input, "@vfhbyf");
      expect(screen.getByRole("status")).toHaveTextContent(
        "Other keyboard layout — марина",
      );
    } finally {
      await i18n.changeLanguage("ru");
    }
  });

  it("switches scope without losing the query or keyboard focus", async () => {
    const user = userEvent.setup();
    render(<CommandPalette />);
    const input = screen.getByRole("combobox");
    await user.type(input, "#Anya");
    expect(screen.queryByRole("option")).toBeNull();
    await user.click(screen.getByRole("button", { name: /Участники/ }));
    expect(input).toHaveValue("@Anya");
    expect(input).toHaveFocus();
    expect(screen.getByRole("option")).toHaveTextContent("Anya");
    await user.keyboard("{Enter}");
    expect(useAppStore.getState().dmPeerId).toBe(2);
  });

  it("clears selection when a peer disappears and never offers self", async () => {
    const user = userEvent.setup();
    render(<CommandPalette />);
    const input = screen.getByRole("combobox");
    await user.type(input, "@");
    expect(screen.queryByRole("option", { name: /Alex/ })).toBeNull();
    expect(input).toHaveAttribute("aria-activedescendant", "peer-2");
    const state = structuredClone(fixtureState);
    state.members = state.members.filter((member) => member.id !== 2);
    state.users = state.users.filter((person) => person.id !== 2);
    act(() => useCoreStore.setState({ state }));
    await user.keyboard("{Enter}");
    expect(input).not.toHaveAttribute("aria-activedescendant");
    expect(useAppStore.getState().dmPeerId).toBeNull();
    await user.keyboard("{ArrowDown}{Enter}");
    expect(useAppStore.getState().dmPeerId).toBe(3);
  });

  it("drops revoked administration commands and closes on a server switch", async () => {
    const user = userEvent.setup();
    render(<CommandPalette />);
    const input = screen.getByRole("combobox");
    await user.type(input, ">" + i18n.t("serverMenu.settings"));
    expect(input).toHaveAttribute("aria-activedescendant", "action-server-settings");
    const state = structuredClone(fixtureState);
    state.permissions = null;
    act(() => useCoreStore.setState({ state }));
    await user.keyboard("{Enter}");
    expect(screen.queryByRole("option")).toBeNull();
    expect(useAppStore.getState().serverSettingsOpen).toBe(false);
    const server = { ...state.server!, id: "another" };
    act(() => useCoreStore.setState({ state: { ...state, server } }));
    expect(useAppStore.getState().paletteOpen).toBe(false);
  });

  it("distinguishes duplicate nicknames and opens the chosen peer", async () => {
    const user = userEvent.setup();
    const state = structuredClone(fixtureState);
    state.members.find((member) => member.id === 11)!.nickname = "Anya";
    useCoreStore.setState({ state });
    render(<CommandPalette />);
    await user.type(screen.getByRole("combobox"), "@Anya");
    expect(screen.getAllByRole("option")).toHaveLength(2);
    expect(screen.getByRole("option", { name: /Anya #2 / })).toBeVisible();
    await user.click(screen.getByRole("option", { name: /Anya #11 / }));
    expect(useAppStore.getState().dmPeerId).toBe(11);
  });
});
