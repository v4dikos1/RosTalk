import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { ChatPanel } from "@/components/chat/ChatPanel";
import { VoiceControls } from "@/components/controls/VoiceControls";
import { TooltipProvider } from "@/components/ui/tooltip";
import { coreApi } from "@/core";
import type { VoiceState } from "@/core/api";
import { i18n } from "@/i18n";
import { fixtureMessages } from "@/mock/chatFixtures";
import { fixtureSettings, fixtureState } from "@/mock/fixtures";
import { useAppStore } from "@/store/appStore";
import { useChatStore } from "@/store/chatStore";
import { useCoreStore } from "@/store/coreStore";
import { useSettingsStore } from "@/store/settingsStore";
import { useVoiceStore } from "@/store/voiceStore";

import { useGlobalHotkeys } from "./useGlobalHotkeys";

/** The hook has no markup; the stores are the observable result. */
function Harness() {
  useGlobalHotkeys();
  return null;
}

function press(init: KeyboardEventInit) {
  fireEvent.keyDown(window, init);
}

function bind(action: string, accelerator: string | null) {
  const settings = structuredClone(fixtureSettings);
  settings.voice.hotkeys = settings.voice.hotkeys.map((binding) =>
    binding.action === action ? { ...binding, accelerator } : binding,
  );
  useSettingsStore.setState({ settings, loaded: true, error: null });
}

/** Replaces the participant keys with one assignment. */
function bindUser(participant: string, accelerator: string) {
  const settings = structuredClone(fixtureSettings);
  settings.voice.userHotkeys = [
    { key: participant, accelerator, name: "Anya" },
  ];
  useSettingsStore.setState({ settings, loaded: true, error: null });
}

function voiceWithHook(
  hook: VoiceState["pushToTalk"]["hook"],
  global?: Partial<VoiceState["globalInput"]>,
) {
  const registered = hook === "active";
  useVoiceStore.setState({
    state: {
      media: "idle",
      publishing: false,
      publishAllowed: false,
      channelId: 0,
      selfMuted: false,
      deafened: false,
      micTest: false,
      gate: { mode: "voiceActivation", threshold_db: -45, hold_ms: 300 },
      pushToTalk: { hook, binding: "X1/X2", error: null },
      globalInput: {
        registered,
        keyboardCaptured: false,
        pushToTalk: registered,
        toggleMute: registered,
        toggleDeafen: registered,
        muteChannel: registered,
        ...global,
      },
      channelMute: [],
      inputDevice: null,
      outputDevice: null,
      error: null,
    },
    levels: null,
    stats: null,
    previousStats: null,
    devices: null,
  });
}

describe("useGlobalHotkeys", () => {
  beforeEach(async () => {
    await i18n.changeLanguage("ru");
    useSettingsStore.setState({
      settings: structuredClone(fixtureSettings),
      loaded: true,
      error: null,
    });
    useCoreStore.setState({ state: structuredClone(fixtureState) });
    voiceWithHook("active");
    useAppStore.setState({
      paletteOpen: false,
      settingsOpen: false,
      wizardOpen: false,
      userMenu: null,
      connectOpen: false,
      hostingOpen: false,
      serverSettingsOpen: false,
      serverListOpen: false,
      inviteOpen: false,
      avatarViewerOpen: false,
      channelPasswordId: null,
    });
    vi.restoreAllMocks();
  });

  function focusedFeed() {
    const target = { kind: "channel", channelId: 1 } as const;
    useChatStore.setState({
      conversations: {
        "channel:1": {
          key: "channel:1", target, messages: fixtureMessages.slice(0, 1), loaded: true, loading: false,
          error: null, stale: false, hasMore: false, nextCursor: "",
        },
      },
    });
    render(<><Harness /><ChatPanel target={target} /></>, { wrapper: TooltipProvider });
    const feed = screen.getByTestId("message-list");
    act(() => feed.focus());
    return feed;
  }

  const find = { code: "KeyF", key: "а", ctrlKey: true };
  const volume = { code: "F10", key: "F10", shiftKey: true };

  it("lets the feed own Ctrl+F and leaves the window binding available elsewhere", () => {
    bind("leaveChannel", "Ctrl+F");
    const leave = vi.spyOn(coreApi, "leaveChannel").mockResolvedValue();
    const feed = focusedFeed();
    fireEvent.keyDown(feed, find);
    expect(screen.getByRole("search")).toBeInTheDocument();
    expect(leave).not.toHaveBeenCalled();
    fireEvent.keyUp(feed, find);
    press(find);
    expect(leave).toHaveBeenCalledTimes(1);
  });

  it("opens volume with Shift+F10 without also leaving the channel", () => {
    bind("leaveChannel", "Shift+F10");
    const leave = vi.spyOn(coreApi, "leaveChannel").mockResolvedValue();
    render(<><Harness /><VoiceControls /></>, { wrapper: TooltipProvider });
    const trigger = screen.getByTestId("control-sound-settings");
    act(() => trigger.focus());
    fireEvent.keyDown(trigger, volume);
    expect(trigger).toHaveAttribute("aria-expanded", "true");
    expect(leave).not.toHaveBeenCalled();
  });

  it.each(["pushToTalk", "toggleMute", "toggleDeafen", "muteChannel", "participant"])(
    "leaves Ctrl+F to Raw Input for %s without also starting find",
    (action) => {
      if (action === "participant") bindUser("fixture-server:2", "Ctrl+F");
      else bind(action, "Ctrl+F");
      voiceWithHook("active", { keyboardCaptured: true });
      const toggle = vi.spyOn(coreApi, "toggleVoiceState").mockResolvedValue();
      const feed = focusedFeed();
      expect(fireEvent.keyDown(feed, find)).toBe(false);
      expect(screen.queryByRole("search")).toBeNull();
      expect(toggle).not.toHaveBeenCalled();
    },
  );

  it.each([
    ["pushToTalk", false],
    ["toggleMute", true],
  ] as const)("matches extra modifiers according to the native %s rule", (action, opens) => {
    bind(action, "F");
    voiceWithHook("active", { keyboardCaptured: true });
    fireEvent.keyDown(focusedFeed(), find);
    expect(!!screen.queryByRole("search")).toBe(opens);
  });

  it("keeps find when Raw Input registered another action only", () => {
    bind("toggleMute", "Ctrl+F");
    voiceWithHook("active", { keyboardCaptured: true, toggleMute: false });
    const toggle = vi.spyOn(coreApi, "toggleVoiceState").mockResolvedValue();
    fireEvent.keyDown(focusedFeed(), find);
    expect(screen.getByRole("search")).toBeInTheDocument();
    expect(toggle).not.toHaveBeenCalled();
  });

  it("leaves Shift+F10 to a registered voice shortcut", () => {
    bind("toggleMute", "Shift+F10");
    voiceWithHook("active", { keyboardCaptured: true });
    render(<><Harness /><VoiceControls /></>, { wrapper: TooltipProvider });
    const trigger = screen.getByTestId("control-sound-settings");
    act(() => trigger.focus());
    expect(fireEvent.keyDown(trigger, volume)).toBe(false);
    expect(trigger).toHaveAttribute("aria-expanded", "false");
  });

  it("opens the palette with Ctrl+K in the Russian layout", () => {
    render(<Harness />);

    // Windows reports the physical key in `code` and the Cyrillic character in
    // `key`; playtest-1 showed the shortcut ignoring the second one.
    press({ code: "KeyK", key: "л", ctrlKey: true });

    expect(useAppStore.getState().paletteOpen).toBe(true);
  });

  it("opens the palette with Ctrl+K in the English layout", () => {
    render(<Harness />);

    press({ code: "KeyK", key: "k", ctrlKey: true });

    expect(useAppStore.getState().paletteOpen).toBe(true);
  });

  it("still ignores an unbound key", () => {
    render(<Harness />);

    press({ code: "KeyJ", key: "о", ctrlKey: true });

    expect(useAppStore.getState().paletteOpen).toBe(false);
  });

  it("opens the settings window with Ctrl+Comma in the Russian layout", () => {
    render(<Harness />);

    press({ code: "Comma", key: "б", ctrlKey: true });

    expect(useAppStore.getState().settingsOpen).toBe(true);
  });

  it("toggles a window-local chord once per press, not on every auto-repeat", () => {
    const toggleVoiceState = vi
      .spyOn(coreApi, "toggleVoiceState")
      .mockResolvedValue(undefined);
    bind("toggleMute", "Ctrl+F8");
    // A combination without the background opt-in is delivered here.
    voiceWithHook("active", {
      registered: true,
      toggleMute: false,
      toggleDeafen: false,
      muteChannel: false,
    });
    render(<Harness />);

    press({ code: "F8", key: "F8", ctrlKey: true });
    press({ code: "F8", key: "F8", ctrlKey: true, repeat: true });
    press({ code: "F8", key: "F8", ctrlKey: true, repeat: true });

    expect(toggleVoiceState).toHaveBeenCalledTimes(1);
    expect(toggleVoiceState).toHaveBeenCalledWith("mute");
  });

  it("leaves a globally delivered key to the Raw Input layer", () => {
    const toggleVoiceState = vi
      .spyOn(coreApi, "toggleVoiceState")
      .mockResolvedValue(undefined);
    bind("toggleMute", "F8");
    voiceWithHook("active");
    render(<Harness />);

    press({ code: "F8", key: "F8" });

    // The Rust router toggles it; a local toggle here would undo it.
    expect(toggleVoiceState).not.toHaveBeenCalled();
  });

  it("keeps mute global when push-to-talk alone failed", () => {
    const toggleVoiceState = vi
      .spyOn(coreApi, "toggleVoiceState")
      .mockResolvedValue(undefined);
    bind("toggleMute", "F8");
    // The PTT binding is invalid (hook unavailable) but the toggles were
    // registered independently; the window must not toggle a second time.
    voiceWithHook("unavailable", {
      registered: true,
      pushToTalk: false,
      toggleMute: true,
      toggleDeafen: true,
      muteChannel: false,
    });
    render(<Harness />);

    press({ code: "F8", key: "F8" });

    expect(toggleVoiceState).not.toHaveBeenCalled();
  });

  it("falls back to the window handler when Raw Input is unavailable", () => {
    const toggleVoiceState = vi
      .spyOn(coreApi, "toggleVoiceState")
      .mockResolvedValue(undefined);
    bind("toggleMute", "F8");
    voiceWithHook("unavailable");
    render(<Harness />);

    press({ code: "F8", key: "F8" });

    expect(toggleVoiceState).toHaveBeenCalledTimes(1);
  });

  it("returns mute to the window when the install did not register", () => {
    const toggleVoiceState = vi
      .spyOn(coreApi, "toggleVoiceState")
      .mockResolvedValue(undefined);
    bind("toggleMute", "F8");
    // A stale per-action flag must not hide a failed registration: without a
    // running hook the window is the only layer that can handle the key.
    voiceWithHook("active", { registered: false, toggleMute: true });
    render(<Harness />);

    press({ code: "F8", key: "F8" });

    expect(toggleVoiceState).toHaveBeenCalledTimes(1);
    expect(toggleVoiceState).toHaveBeenCalledWith("mute");
  });

  it("ignores a local mute while the server mutes the user", () => {
    const state = structuredClone(fixtureState);
    const self = state.users.find((user) => user.id === state.selfUserId);
    if (!self) {
      throw new Error("fixture self");
    }
    self.voice.serverMuted = true;
    useCoreStore.setState({ state });
    const toggleVoiceState = vi
      .spyOn(coreApi, "toggleVoiceState")
      .mockResolvedValue(undefined);
    bind("toggleMute", "Ctrl+F8");
    voiceWithHook("active", {
      registered: true,
      toggleMute: false,
      toggleDeafen: false,
      muteChannel: false,
    });
    render(<Harness />);

    press({ code: "F8", key: "F8", ctrlKey: true });

    expect(toggleVoiceState).not.toHaveBeenCalled();
  });

  it("matches a mouse side button while the window is focused when Raw Input is off", () => {
    const toggleVoiceState = vi
      .spyOn(coreApi, "toggleVoiceState")
      .mockResolvedValue(undefined);
    bind("toggleDeafen", "Mouse4");
    voiceWithHook("unavailable");
    render(<Harness />);

    fireEvent.mouseDown(window, { button: 3 });

    expect(toggleVoiceState).toHaveBeenCalledTimes(1);
    expect(toggleVoiceState).toHaveBeenCalledWith("deafen");
  });

  it("toggles the channel mute once per window press", () => {
    const toggleChannelMute = vi
      .spyOn(coreApi, "toggleChannelMute")
      .mockResolvedValue(true);
    bind("muteChannel", "Ctrl+F9");
    voiceWithHook("active", {
      registered: true,
      muteChannel: false,
    });
    render(<Harness />);

    press({ code: "F9", key: "F9", ctrlKey: true });
    press({ code: "F9", key: "F9", ctrlKey: true, repeat: true });
    press({ code: "F9", key: "F9", ctrlKey: true, repeat: true });

    expect(toggleChannelMute).toHaveBeenCalledTimes(1);
  });

  it("does not run the channel mute while typing in a field", () => {
    const toggleChannelMute = vi
      .spyOn(coreApi, "toggleChannelMute")
      .mockResolvedValue(true);
    bind("muteChannel", "Ctrl+F9");
    voiceWithHook("active", {
      registered: true,
      muteChannel: false,
    });
    render(
      <>
        <Harness />
        <input data-testid="typing" />
      </>,
    );

    fireEvent.keyDown(screen.getByTestId("typing"), {
      code: "F9",
      key: "F9",
      ctrlKey: true,
    });

    expect(toggleChannelMute).not.toHaveBeenCalled();
  });

  it("leaves the channel mute to Raw Input when it is delivered globally", () => {
    const toggleChannelMute = vi
      .spyOn(coreApi, "toggleChannelMute")
      .mockResolvedValue(true);
    bind("muteChannel", "F9");
    voiceWithHook("active");
    render(<Harness />);

    press({ code: "F9", key: "F9" });

    expect(toggleChannelMute).not.toHaveBeenCalled();
  });

  it("toggles one participant's manual mute once per press", async () => {
    const setPreference = vi
      .spyOn(coreApi, "setParticipantPreference")
      .mockResolvedValue([]);
    const setMuted = vi
      .spyOn(coreApi, "setVoiceParticipantMuted")
      .mockResolvedValue(undefined);
    bindUser("fixture-server:2", "Ctrl+F7");
    // Raw Input is not running here, so the focused window keeps the key, as
    // it does for the fixed toggles (P36). The repeat cases below belong to
    // this handler.
    voiceWithHook("unavailable");
    render(<Harness />);

    press({ code: "F7", key: "F7", ctrlKey: true });
    press({ code: "F7", key: "F7", ctrlKey: true, repeat: true });
    press({ code: "F7", key: "F7", ctrlKey: true, repeat: true });

    await waitFor(() => expect(setPreference).toHaveBeenCalledTimes(1));
    // User 2 is stored at 130 % and unmuted in the fixture.
    expect(setPreference).toHaveBeenCalledWith("fixture-server:2", 130, true);
    expect(setMuted).toHaveBeenCalledWith("2:voice", true);
  });

  it("leaves a globally delivered participant key to the Raw Input layer", () => {
    const setPreference = vi
      .spyOn(coreApi, "setParticipantPreference")
      .mockResolvedValue([]);
    bindUser("fixture-server:2", "Ctrl+F7");
    // Capture on and Raw Input registered: the router toggles it in the
    // background; a second local toggle would undo the press.
    voiceWithHook("active", { keyboardCaptured: true });
    render(<Harness />);

    press({ code: "F7", key: "F7", ctrlKey: true });

    expect(setPreference).not.toHaveBeenCalled();
  });

  it("keeps a participant key window-only when the master switch is off", async () => {
    const setPreference = vi
      .spyOn(coreApi, "setParticipantPreference")
      .mockResolvedValue([]);
    bindUser("fixture-server:2", "Ctrl+F7");
    voiceWithHook("active", { keyboardCaptured: true });
    const settings = useSettingsStore.getState().settings;
    if (settings) {
      useSettingsStore.setState({
        settings: {
          ...settings,
          voice: { ...settings.voice, backgroundKeyboard: false },
        },
      });
    }
    render(<Harness />);

    press({ code: "F7", key: "F7", ctrlKey: true });

    await waitFor(() => expect(setPreference).toHaveBeenCalledTimes(1));
  });

  it("does nothing for an offline participant, the local user or another server", () => {
    const setPreference = vi
      .spyOn(coreApi, "setParticipantPreference")
      .mockResolvedValue([]);
    voiceWithHook("unavailable");
    render(<Harness />);
    for (const key of [
      // Марина is in the directory but not online.
      "fixture-server:11",
      // The local user.
      "fixture-server:1",
      // The same user id on another server must not inherit the key.
      "other-server:2",
    ]) {
      bindUser(key, "Ctrl+F7");
      press({ code: "F7", key: "F7", ctrlKey: true });
    }
    expect(setPreference).not.toHaveBeenCalled();
  });

  it("does not run a participant key while typing in a field", () => {
    const setPreference = vi
      .spyOn(coreApi, "setParticipantPreference")
      .mockResolvedValue([]);
    bindUser("fixture-server:2", "Ctrl+F7");
    voiceWithHook("unavailable");
    render(
      <>
        <Harness />
        <input data-testid="typing" />
      </>,
    );

    fireEvent.keyDown(screen.getByTestId("typing"), {
      code: "F7",
      key: "F7",
      ctrlKey: true,
    });

    expect(setPreference).not.toHaveBeenCalled();
  });

  it("does not run a participant key while a dialog or its own menu is open", () => {
    const setPreference = vi
      .spyOn(coreApi, "setParticipantPreference")
      .mockResolvedValue([]);
    bindUser("fixture-server:2", "Ctrl+F7");
    voiceWithHook("unavailable");
    render(<Harness />);

    useAppStore.setState({ settingsOpen: true });
    press({ code: "F7", key: "F7", ctrlKey: true });
    fireEvent.keyUp(window, { code: "F7", key: "F7" });

    useAppStore.setState({
      settingsOpen: false,
      userMenu: { userId: 2, x: 120, y: 80 },
    });
    press({ code: "F7", key: "F7", ctrlKey: true });

    expect(setPreference).not.toHaveBeenCalled();
  });

  it("does not run a participant key behind an open dialog", () => {
    const setPreference = vi
      .spyOn(coreApi, "setParticipantPreference")
      .mockResolvedValue([]);
    bindUser("fixture-server:2", "Ctrl+F7");
    voiceWithHook("unavailable");
    render(<Harness />);

    const closed = {
      paletteOpen: false,
      settingsOpen: false,
      wizardOpen: false,
      connectOpen: false,
      hostingOpen: false,
      serverSettingsOpen: false,
      serverListOpen: false,
      inviteOpen: false,
      avatarViewerOpen: false,
      channelPasswordId: null,
      userMenu: null,
    };
    // A member profile (P36 A) sets `avatarViewerOpen`; the other dialogs use
    // their own flags. None of them may let a participant key through.
    for (const open of [
      { avatarViewerOpen: true },
      { connectOpen: true },
      { hostingOpen: true },
      { serverSettingsOpen: true },
      { serverListOpen: true },
      { inviteOpen: true },
      { channelPasswordId: 3 },
    ]) {
      useAppStore.setState({ ...closed, ...open });
      press({ code: "F7", key: "F7", ctrlKey: true });
      fireEvent.keyUp(window, { code: "F7", key: "F7" });
    }

    expect(setPreference).not.toHaveBeenCalled();
  });

  it("matches a participant key on a mouse side button", async () => {
    const setPreference = vi
      .spyOn(coreApi, "setParticipantPreference")
      .mockResolvedValue([]);
    bindUser("fixture-server:2", "Mouse4");
    voiceWithHook("unavailable");
    render(<Harness />);

    fireEvent.mouseDown(window, { button: 3 });

    await waitFor(() => expect(setPreference).toHaveBeenCalledTimes(1));
    expect(setPreference).toHaveBeenCalledWith("fixture-server:2", 130, true);
  });
});
