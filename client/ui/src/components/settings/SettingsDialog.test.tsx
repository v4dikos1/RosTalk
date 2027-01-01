import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { coreApi } from "@/core";
import type {
  ClientSettings,
  CustomSound,
  GlobalInputStatus,
  HotkeyBinding,
  MediaIssue,
  PttStatus,
  UserHotkey,
} from "@/core/api";
import { TooltipProvider } from "@/components/ui/tooltip";
import { i18n } from "@/i18n";
import { fixtureSettings, fixtureState } from "@/mock/fixtures";
import { useAppStore } from "@/store/appStore";
import { useCoreStore } from "@/store/coreStore";
import { useSettingsStore } from "@/store/settingsStore";
import { useVoiceStore } from "@/store/voiceStore";

import { SettingsDialog } from "./SettingsDialog";

/** The app mounts one tooltip provider; help buttons need it in isolation. */
function renderDialog() {
  return render(
    <TooltipProvider delayDuration={0}>
      <SettingsDialog />
    </TooltipProvider>,
  );
}

/** All three scoped actions bound to chords, as in the shipped toggle defaults. */
const CHORD_HOTKEYS: HotkeyBinding[] = [  { action: "pushToTalk", accelerator: "Ctrl+Shift+P" },
  { action: "toggleMute", accelerator: "Ctrl+Shift+M" },
  { action: "toggleDeafen", accelerator: "Ctrl+Shift+D" },
  { action: "muteChannel", accelerator: null },
  { action: "commandPalette", accelerator: "Ctrl+K" },
  { action: "openSettings", accelerator: "Ctrl+Comma" },
  { action: "leaveChannel", accelerator: "Ctrl+Shift+L" },
];

interface PrepareOptions {
  backgroundKeyboard?: boolean;
  hotkeys?: HotkeyBinding[];
  userHotkeys?: UserHotkey[];
  customSounds?: CustomSound[];
  globalInput?: Partial<GlobalInputStatus>;
  pushToTalk?: PttStatus;
  /** Simulate the first render before the core's voice snapshot arrives. */
  withoutVoiceState?: boolean;
  /** Legacy `voice.error` text, shown as a device failure unless a media issue exists. */
  voiceError?: string | null;
  mediaIssue?: MediaIssue | null;
}

function prepare(
  section:
    | "profile"
    | "general"
    | "appearance"
    | "notifications"
    | "voice"
    | "hotkeys"
    | "identity"
    | "diagnostics"
    | "updates"
    | "about",
  options: PrepareOptions = {},
) {
  const settings = structuredClone(fixtureSettings);
  if (options.backgroundKeyboard !== undefined) {
    settings.voice.backgroundKeyboard = options.backgroundKeyboard;
  }
  if (options.hotkeys) {
    settings.voice.hotkeys = options.hotkeys;
  }
  if (options.userHotkeys) {
    settings.voice.userHotkeys = options.userHotkeys;
  }
  if (options.customSounds) {
    settings.voice.customSounds = options.customSounds;
  }
  useCoreStore.setState({
    state: structuredClone(fixtureState),
    hydrated: true,
    pending: [],
    actionError: null,
  });
  useSettingsStore.setState({
    settings,
    loaded: true,
    error: null,
  });
  useVoiceStore.setState({
    devices: {
      inputs: [
        {
          id: "mic-a",
          name: "Microphone A",
          isDefault: true,
          channels: 1,
          sampleRate: 48_000,
          sampleFormat: "F32",
        },
      ],
      outputs: [
        {
          id: "out-a",
          name: "Headphones A",
          isDefault: true,
          channels: 2,
          sampleRate: 48_000,
          sampleFormat: "F32",
        },
      ],
      defaultInput: "mic-a",
      defaultOutput: "out-a",
    },
    state: options.withoutVoiceState
      ? null
      : {
          media: "connected",
          publishing: true,
          publishAllowed: true,
          channelId: 3,
          selfMuted: false,
          deafened: false,
          micTest: false,
          gate: { mode: "voiceActivation", threshold_db: -45, hold_ms: 300 },
          pushToTalk: options.pushToTalk ?? {
            hook: "active",
            binding: "X1/X2",
            error: null,
          },
          globalInput: {
            registered: true,
            keyboardCaptured: false,
            pushToTalk: true,
            toggleMute: false,
            toggleDeafen: false,
            muteChannel: false,
            ...options.globalInput,
          },
          channelMute: [],
          inputDevice: null,
          outputDevice: null,
          error: options.voiceError ?? null,
          mediaIssue: options.mediaIssue ?? null,
        },
    levels: { selfLevelDb: -22, selfSpeaking: true, participants: [] },
    stats: null,
    previousStats: null,
  });
  useAppStore.setState({
    settingsOpen: true,
    settingsSection: section,
  });
}

/** Hold the first mic command while the user leaves or reopens Voice. */
function renderPendingMicTest(testing: boolean) {
  prepare("voice");
  const state = { ...useVoiceStore.getState().state!, micTest: testing };
  useVoiceStore.setState({ state });
  vi.spyOn(coreApi, "getVoiceState").mockImplementation(
    async () => useVoiceStore.getState().state!,
  );
  let resolve!: () => void;
  let reject!: (error: Error) => void;
  const pending = new Promise<void>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  const micTest = vi
    .spyOn(coreApi, "setVoiceMicTest")
    .mockReturnValueOnce(pending)
    .mockResolvedValue();
  renderDialog();
  return { micTest, resolve, reject };
}

describe("SettingsDialog", () => {
  beforeEach(async () => {
    await i18n.changeLanguage("ru");
    vi.spyOn(coreApi, "updateSettings").mockImplementation(
      async (settings: ClientSettings) => settings,
    );
  });

  it("gives the dialog one fixed outer height with an inner scroller", () => {
    prepare("profile");
    renderDialog();

    const dialog = screen.getByTestId("settings-dialog");
    expect(dialog.className).toContain(
      "h-[min(720px,calc((100vh-96px)/var(--fixed-scale)))]",
    );
    expect(dialog.className).toContain("max-h-none");
    // The removed 420 px floor used to push the body past the frame.
    const body = screen.getByTestId("settings-content");
    expect(body.className).toContain("overflow-y-auto");
    expect(body.className).not.toContain("min-h-[420px]");
  });

  it("opens the avatar editor from the profile section", async () => {
    prepare("profile");
    renderDialog();

    expect(screen.queryByTestId("avatar-dialog")).toBeNull();
    await userEvent.click(screen.getByTestId("settings-avatar-change"));
    expect(screen.getByTestId("avatar-dialog")).toBeInTheDocument();

    await userEvent.keyboard("{Escape}");
    expect(screen.queryByTestId("avatar-dialog")).toBeNull();
  });

  it("turns background keyboard capture off through the master switch", async () => {
    prepare("hotkeys");
    renderDialog();

    const master = screen.getByTestId("settings-background-keyboard");
    // Capture is on by default, so "do not capture" starts unchecked.
    expect(master).toHaveAttribute("data-state", "unchecked");

    await userEvent.click(master);

    await waitFor(() =>
      expect(
        useSettingsStore.getState().settings?.voice.backgroundKeyboard,
      ).toBe(false),
    );
    expect(coreApi.updateSettings).toHaveBeenCalledWith(
      expect.objectContaining({
        voice: expect.objectContaining({ backgroundKeyboard: false }),
      }),
    );
  });

  it("shows a PTT key as unavailable and toggles as window-only while capture is off", async () => {
    prepare("hotkeys", {
      backgroundKeyboard: false,
      hotkeys: CHORD_HOTKEYS,
      // Before the first install report the core has not registered anything.
      globalInput: {
        registered: false,
        pushToTalk: false,
        toggleMute: false,
        toggleDeafen: false,
        muteChannel: false,
      },
      pushToTalk: {
        hook: "unknown",
        binding: "Ctrl+Shift+P",
        error: null,
      },
    });
    const updateVoice = vi.spyOn(
      useSettingsStore.getState(),
      "updateVoice",
    );
    renderDialog();

    // Push-to-talk has no window fallback: without background capture the key
    // is unavailable, never "window only".
    const ptt = screen.getByTestId("hotkey-scope-pushToTalk");
    expect(ptt).toHaveAttribute("data-scope", "unavailable");
    expect(ptt).toHaveTextContent("Недоступно");
    expect(ptt).toHaveAttribute(
      "title",
      "Фоновый ввод для этого действия не установлен.",
    );

    // Mute and deafen do have a window handler, so their chords stay usable
    // while the RosTalk window is focused.
    for (const action of ["toggleMute", "toggleDeafen"]) {
      const badge = screen.getByTestId(`hotkey-scope-${action}`);
      expect(badge).toHaveAttribute("data-scope", "window");
      expect(badge).toHaveTextContent("Только в окне");
    }

    // The old one-click "enable background combinations" callout is gone: the
    // master switch is the only control.
    expect(screen.queryByTestId("hotkeys-background-callout")).toBeNull();
    expect(screen.queryByTestId("hotkeys-enable-background")).toBeNull();

    await userEvent.click(screen.getByTestId("settings-background-keyboard"));
    expect(updateVoice).toHaveBeenCalledTimes(1);
    expect(updateVoice).toHaveBeenCalledWith({ backgroundKeyboard: true });
    await waitFor(() =>
      expect(
        useSettingsStore.getState().settings?.voice.backgroundKeyboard,
      ).toBe(true),
    );
  });

  it("keeps X1/X2 push-to-talk in the background and a stale chord toggle in the window", () => {
    // The shipped defaults with a successful install on this machine. Mute and
    // deafen were not delivered, which is what the core reports when the
    // master switch is off or the binding was rejected.
    prepare("hotkeys");
    renderDialog();

    const ptt = screen.getByTestId("hotkey-scope-pushToTalk");
    expect(ptt).toHaveAttribute("data-scope", "global");
    expect(ptt).toHaveTextContent("В фоне");

    for (const action of ["toggleMute", "toggleDeafen"]) {
      const badge = screen.getByTestId(`hotkey-scope-${action}`);
      expect(badge).toHaveAttribute("data-scope", "window");
      expect(badge).toHaveTextContent("Только в окне");
    }
    expect(screen.queryByTestId("hotkeys-enable-background")).toBeNull();
  });

  it("does not blame the microphone for a media failure", async () => {
    // A legacy error with no media issue is still a device problem...
    prepare("voice", { voiceError: "the microphone did not open" });
    const state = useVoiceStore.getState().state!;
    // The section refreshes the snapshot on mount; keep the prepared state.
    vi.spyOn(coreApi, "getVoiceState").mockResolvedValue(state);
    renderDialog();
    expect(
      await screen.findByText(
        "Устройство не открылось. Возможно, его заняло другое приложение.",
      ),
    ).toBeInTheDocument();
  });

  it("names a media failure instead of the microphone device error", async () => {
    // ...but a media issue carries the real cause, so the device text is a lie.
    prepare("voice", {
      voiceError: "the voice server is unreachable",
      mediaIssue: {
        kind: "unreachable",
        attempt: 1,
        maxAttempts: 8,
        retryInMs: 8_000,
      },
    });
    const state = useVoiceStore.getState().state!;
    vi.spyOn(coreApi, "getVoiceState").mockResolvedValue(state);
    renderDialog();
    await screen.findByTestId("settings-dialog");
    await waitFor(() => expect(coreApi.getVoiceState).toHaveBeenCalled());
    expect(
      screen.queryByText(
        "Устройство не открылось. Возможно, его заняло другое приложение.",
      ),
    ).not.toBeInTheDocument();
  });

  it("keeps a PTT chord unavailable while the voice snapshot is missing", () => {
    prepare("hotkeys", {
      hotkeys: CHORD_HOTKEYS,
      withoutVoiceState: true,
    });
    renderDialog();

    const ptt = screen.getByTestId("hotkey-scope-pushToTalk");
    expect(ptt).toHaveAttribute("data-scope", "unavailable");
    expect(ptt).toHaveTextContent("Недоступно");
    expect(ptt).toHaveAttribute(
      "title",
      "Фоновый ввод для этого действия не установлен.",
    );
    // Toggles keep the window handler even before the first snapshot.
    expect(screen.getByTestId("hotkey-scope-toggleMute")).toHaveAttribute(
      "data-scope",
      "window",
    );
  });

  it("marks every installed action as background with keyboard capture on", () => {
    prepare("hotkeys", {
      backgroundKeyboard: true,
      globalInput: {
        registered: true,
        pushToTalk: true,
        toggleMute: true,
        toggleDeafen: true,
        muteChannel: false,
      },
    });
    renderDialog();

    for (const action of ["pushToTalk", "toggleMute", "toggleDeafen"]) {
      const badge = screen.getByTestId(`hotkey-scope-${action}`);
      expect(badge).toHaveAttribute("data-scope", "global");
      expect(badge).toHaveTextContent("В фоне");
    }
    expect(screen.queryByTestId("hotkeys-enable-background")).toBeNull();
    expect(screen.queryByTestId("hotkeys-window-only-warning")).toBeNull();
  });

  it("shows not-set and unavailable scopes for missing or broken bindings", () => {
    prepare("hotkeys", {
      backgroundKeyboard: true,
      hotkeys: [
        { action: "pushToTalk", accelerator: null },
        { action: "toggleMute", accelerator: "Ctrl+Shift" },
        { action: "toggleDeafen", accelerator: "Ctrl+Shift+D" },
        { action: "commandPalette", accelerator: "Ctrl+K" },
        { action: "openSettings", accelerator: "Ctrl+Comma" },
        { action: "leaveChannel", accelerator: "Ctrl+Shift+L" },
      ],
      globalInput: {
        registered: false,
        pushToTalk: false,
        toggleMute: false,
        toggleDeafen: false,
        muteChannel: false,
      },
      pushToTalk: { hook: "unknown", binding: "", error: null },
    });
    renderDialog();

    const unset = screen.getByTestId("hotkey-scope-pushToTalk");
    expect(unset).toHaveAttribute("data-scope", "unset");
    expect(unset).toHaveTextContent("Не назначено");

    const invalid = screen.getByTestId("hotkey-scope-toggleMute");
    expect(invalid).toHaveAttribute("data-scope", "unavailable");
    expect(invalid).toHaveTextContent("Недоступно");
    expect(invalid).toHaveAttribute(
      "title",
      "Нужна клавиша после модификаторов.",
    );

    expect(screen.getByTestId("hotkey-scope-toggleDeafen")).toHaveAttribute(
      "data-scope",
      "window",
    );
  });

  it("shows a PTT key as unavailable with the core reason when the install failed", () => {
    const reason =
      "C needs background keyboard capture; enable it in the keys settings";
    prepare("hotkeys", {
      backgroundKeyboard: true,
      hotkeys: CHORD_HOTKEYS,
      globalInput: {
        registered: true,
        pushToTalk: false,
        toggleMute: true,
        toggleDeafen: true,
        muteChannel: false,
      },
      pushToTalk: {
        hook: "unavailable",
        binding: "Ctrl+Shift+P",
        error: reason,
      },
    });
    renderDialog();

    // Push-to-talk has no window fallback: the badge must not claim it still
    // works while the window is focused.
    const badge = screen.getByTestId("hotkey-scope-pushToTalk");
    expect(badge).toHaveAttribute("data-scope", "unavailable");
    expect(badge).toHaveTextContent("Недоступно");
    expect(badge).toHaveAttribute("title", reason);
    expect(screen.getByTestId("hotkeys-registration-error")).toHaveTextContent(
      `Push-to-talk недоступен: ${reason}`,
    );
  });

  it("explains window-only scope, the PTT fallback and the capture trade-off in one note", () => {
    prepare("hotkeys", {
      hotkeys: CHORD_HOTKEYS,
      globalInput: {
        registered: false,
        pushToTalk: false,
        toggleMute: false,
        toggleDeafen: false,
        muteChannel: false,
      },
      pushToTalk: { hook: "unknown", binding: "Ctrl+Shift+P", error: null },
    });
    renderDialog();

    // One note for all three actions, not the old separate PTT-only alert.
    const warnings = screen.getAllByTestId("hotkeys-window-only-warning");
    expect(warnings).toHaveLength(1);
    const warning = warnings[0]!;
    expect(warning).toHaveTextContent(/пока окно RosTalk в фокусе/);
    expect(warning).toHaveTextContent(/Push-to-talk оконного режима нет/);
    expect(warning).toHaveTextContent(/не подавляет ввод/);
    expect(warning).toHaveTextContent(/другие приложения видят эти клавиши/);
    // Inline next to the editor, not a second modal.
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });

  it("does not touch the keyboard capture switch from Restore defaults", async () => {
    prepare("hotkeys", { backgroundKeyboard: true });
    const updateVoice = vi.spyOn(
      useSettingsStore.getState(),
      "updateVoice",
    );
    renderDialog();

    await userEvent.click(
      screen.getByRole("button", { name: "Вернуть по умолчанию" }),
    );

    await waitFor(() => expect(updateVoice).toHaveBeenCalledTimes(1));
    expect(updateVoice).toHaveBeenCalledWith({
      hotkeys: expect.any(Array),
    });
    expect(
      "backgroundKeyboard" in (updateVoice.mock.calls[0]?.[0] ?? {}),
    ).toBe(false);
    expect(
      useSettingsStore.getState().settings?.voice.backgroundKeyboard,
    ).toBe(true);
  });

  it("changes the preset, accent and density through the core", async () => {
    prepare("appearance");
    const update = vi.spyOn(coreApi, "updateSettings");
    renderDialog();

    await userEvent.click(screen.getByTestId("appearance-preset-paper"));
    await waitFor(() =>
      expect(useSettingsStore.getState().settings?.appearance.preset).toBe(
        "paper",
      ),
    );
    expect(useSettingsStore.getState().settings?.theme).toBe("light");
    expect(update).toHaveBeenCalledWith(
      expect.objectContaining({
        theme: "light",
        appearance: expect.objectContaining({ preset: "paper" }),
      }),
    );

    await userEvent.click(screen.getByTestId("appearance-accent-violet"));
    await waitFor(() =>
      expect(useSettingsStore.getState().settings?.appearance.accent).toBe(
        "violet",
      ),
    );

    await userEvent.click(
      screen.getByRole("button", { name: "Компактная" }),
    );
    await waitFor(() => {
      const settings = useSettingsStore.getState().settings;
      expect(settings?.appearance.density).toBe("compact");
      expect(settings?.compact).toBe(true);
    });

    // The language stays in the general section.
    await userEvent.click(screen.getByTestId("settings-tab-general"));
    await userEvent.click(screen.getByRole("button", { name: "English" }));
    await waitFor(() =>
      expect(useSettingsStore.getState().settings?.locale).toBe("en"),
    );
  });

  it("offers the P36 presets with their derived theme and pressed state", async () => {
    prepare("appearance");
    const update = vi.spyOn(coreApi, "updateSettings");
    renderDialog();

    for (const [preset, theme, label] of [
      ["midnight", "dark", "Полночь"],
      ["frost", "light", "Иней"],
      ["newyear", "dark", "Новый год"],
    ] as const) {
      const card = screen.getByTestId(`appearance-preset-${preset}`);
      expect(card).toHaveAttribute("aria-pressed", "false");
      expect(screen.getByText(label)).toBeInTheDocument();
      // The card preview is a real `[data-preset]` element, so the card and the
      // application root share the same preset -> theme mapping.
      expect(card.querySelector(`[data-preset="${preset}"]`)).toHaveAttribute(
        "data-theme",
        theme,
      );

      await userEvent.click(card);
      await waitFor(() =>
        expect(
          useSettingsStore.getState().settings?.appearance.preset,
        ).toBe(preset),
      );
      expect(useSettingsStore.getState().settings?.theme).toBe(theme);
      expect(card).toHaveAttribute("aria-pressed", "true");
      expect(update).toHaveBeenCalledWith(
        expect.objectContaining({
          theme,
          appearance: expect.objectContaining({ preset }),
        }),
      );
    }
  });

  it("keeps the server out of the client settings and offers a profile tab", () => {
    prepare("general");
    renderDialog();
    expect(screen.getByTestId("settings-tab-profile")).toBeInTheDocument();
    expect(screen.queryByTestId("settings-tab-server")).toBeNull();
  });

  it("stores the close-to-tray behaviour", async () => {
    prepare("general");
    renderDialog();

    const traySwitch = screen.getByRole("switch", {
      name: "Закрывать в трей",
    });
    await userEvent.click(traySwitch);
    await waitFor(() =>
      expect(useSettingsStore.getState().settings?.closeToTray).toBe(false),
    );
  });

  it("saves notification settings", async () => {
    prepare("notifications");
    const update = vi.spyOn(coreApi, "updateSettings");
    renderDialog();

    // The feature ships off; the note explains why and goes away once on.
    const enabled = screen.getByTestId("settings-notifications-enabled");
    expect(enabled).toHaveAttribute("data-state", "unchecked");
    expect(
      screen.getByTestId("settings-notifications-off-note"),
    ).toBeInTheDocument();
    await userEvent.click(enabled);
    await waitFor(() =>
      expect(
        useSettingsStore.getState().settings?.notifications.enabled,
      ).toBe(true),
    );
    expect(update).toHaveBeenCalledWith(
      expect.objectContaining({
        notifications: expect.objectContaining({ enabled: true }),
      }),
    );
    expect(
      screen.queryByTestId("settings-notifications-off-note"),
    ).toBeNull();

    await userEvent.click(screen.getByRole("button", { name: "Все сообщения" }));
    await waitFor(() =>
      expect(useSettingsStore.getState().settings?.notifications.scope).toBe(
        "all",
      ),
    );

    const showText = screen.getByTestId("settings-notifications-show-text");
    expect(showText).toHaveAttribute("data-state", "checked");
    await userEvent.click(showText);
    await waitFor(() =>
      expect(
        useSettingsStore.getState().settings?.notifications.showText,
      ).toBe(false),
    );
    expect(update).toHaveBeenCalledWith(
      expect.objectContaining({
        notifications: expect.objectContaining({
          enabled: true,
          scope: "all",
          showText: false,
        }),
      }),
    );
  });

  it("selects devices, runs the microphone loopback and edits the threshold", async () => {
    prepare("voice");
    const update = vi.spyOn(coreApi, "updateSettings");
    const micTest = vi.spyOn(coreApi, "setVoiceMicTest").mockResolvedValue();
    renderDialog();

    await userEvent.click(screen.getByTestId("settings-input-device"));
    await userEvent.click(
      screen.getByRole("menuitemradio", { name: "Webcam Microphone" }),
    );
    await waitFor(() =>
      expect(update).toHaveBeenCalledWith(
        expect.objectContaining({
          voice: expect.objectContaining({ inputDevice: "fixture-mic-2" }),
        }),
      ),
    );

    await userEvent.click(screen.getByTestId("settings-mic-test"));
    expect(micTest).toHaveBeenCalledWith(true);

    fireEvent.change(screen.getByTestId("settings-threshold"), {
      target: { value: "-30" },
    });
    await waitFor(() => {
      const gate = useSettingsStore.getState().settings?.voice.gate;
      expect(gate?.mode === "voiceActivation" ? gate.threshold_db : null).toBe(
        -30,
      );
    });
  });

  it("explains every voice processing row from a help button", () => {
    prepare("voice");
    renderDialog();

    for (const name of [
      "Модель шумоподавления",
      "Эхоподавление",
      "Шумоподавление",
      "Автоматическая громкость",
      "Срез низких частот",
    ]) {
      expect(
        screen.getByRole("button", { name: `Пояснение: ${name}` }),
      ).toBeInTheDocument();
    }
  });

  it("opens the processing hint when the help button takes keyboard focus", async () => {
    prepare("voice");
    render(
      <TooltipProvider delayDuration={0}>
        <SettingsDialog />
      </TooltipProvider>,
    );

    const help = screen.getByRole("button", {
      name: "Пояснение: Модель шумоподавления",
    });
    for (let step = 0; step < 40; step += 1) {
      if (document.activeElement === help) {
        break;
      }
      await userEvent.tab();
    }
    expect(document.activeElement).toBe(help);

    await waitFor(() =>
      expect(screen.getByRole("tooltip")).toHaveTextContent(
        /RNNoise убирает фоновый шум/,
      ),
    );

    // The button is the accessible name; the open hint is its description.
    const tooltip = screen.getByRole("tooltip");
    const describedBy = help.getAttribute("aria-describedby");
    expect(describedBy).toBeTruthy();
    expect(describedBy?.split(/\s+/)).toContain(tooltip.id);
  });

  it("stops the microphone loopback once when the voice tab is left", async () => {
    prepare("voice");
    const running = {
      ...useVoiceStore.getState().state!,
      micTest: true,
    };
    useVoiceStore.setState({ state: running });
    // The section refreshes the snapshot on mount; keep the loopback running
    // through that refresh so the unmount sees the real state.
    vi.spyOn(coreApi, "getVoiceState").mockResolvedValue(running);
    const micTest = vi.spyOn(coreApi, "setVoiceMicTest").mockResolvedValue();
    renderDialog();

    await userEvent.click(screen.getByTestId("settings-tab-general"));

    await waitFor(() => expect(micTest).toHaveBeenCalledWith(false));
    expect(micTest).toHaveBeenCalledTimes(1);
  });

  it("retries a late rejected stop only once after leaving Voice", async () => {
    const { micTest, reject } = renderPendingMicTest(true);
    micTest.mockRejectedValueOnce(new Error("cleanup failed"));
    await userEvent.click(screen.getByTestId("settings-mic-test"));
    await userEvent.click(screen.getByTestId("settings-tab-general"));
    expect(micTest.mock.calls).toEqual([[false]]);

    await act(async () => reject(new Error("stop failed")));

    expect(micTest.mock.calls).toEqual([[false], [false]]);
  });

  it("bounds retries when leaving Voice is itself the first stop", async () => {
    const { micTest, reject } = renderPendingMicTest(true);
    micTest.mockRejectedValueOnce(new Error("retry failed"));
    await userEvent.click(screen.getByTestId("settings-tab-general"));
    expect(micTest.mock.calls).toEqual([[false]]);

    await act(async () => reject(new Error("cleanup failed")));

    expect(micTest.mock.calls).toEqual([[false], [false]]);
  });

  it("does not duplicate a pending stop that succeeds after closing", async () => {
    const { micTest, resolve } = renderPendingMicTest(true);
    await userEvent.click(screen.getByTestId("settings-mic-test"));
    await userEvent.keyboard("{Escape}");
    expect(screen.queryByTestId("settings-mic-test")).toBeNull();

    await act(async () => resolve());

    expect(micTest.mock.calls).toEqual([[false]]);
  });

  it.each([true, false])(
    "waits for a pending start before cleanup (success: %s)",
    async (success) => {
      const { micTest, resolve, reject } = renderPendingMicTest(false);
      await userEvent.click(screen.getByTestId("settings-mic-test"));
      await userEvent.click(screen.getByTestId("settings-tab-general"));
      expect(micTest.mock.calls).toEqual([[true]]);

      await act(async () => {
        if (success) resolve();
        else reject(new Error("start failed"));
      });

      expect(micTest.mock.calls).toEqual(success ? [[true], [false]] : [[true]]);
    },
  );

  it("still cleans up a successful start if a repeat fails before the snapshot", async () => {
    const { micTest, resolve } = renderPendingMicTest(false);
    micTest.mockRejectedValueOnce(new Error("repeat failed"));
    await userEvent.click(screen.getByTestId("settings-mic-test"));
    await act(async () => resolve());
    await userEvent.click(screen.getByTestId("settings-mic-test"));
    await userEvent.click(screen.getByTestId("settings-tab-general"));

    expect(micTest.mock.calls).toEqual([[true], [true], [false]]);
  });

  it.each(["stop", "start", "cleanup"])(
    "does not stop a new test on remount when the previous %s settles late",
    async (command) => {
      const { micTest, resolve, reject } = renderPendingMicTest(command !== "start");
      if (command !== "cleanup") {
        await userEvent.click(screen.getByTestId("settings-mic-test"));
      }
      await userEvent.click(screen.getByTestId("settings-tab-general"));
      const state = { ...useVoiceStore.getState().state!, micTest: false };
      useVoiceStore.setState({ state });
      await userEvent.click(screen.getByTestId("settings-tab-voice"));
      await userEvent.click(screen.getByTestId("settings-mic-test"));

      await act(async () => {
        if (command === "start") resolve();
        else reject(new Error("old stop failed"));
      });

      expect(micTest.mock.calls).toEqual([[command === "start"], [true]]);
      await userEvent.click(screen.getByTestId("settings-tab-general"));
      expect(micTest).toHaveBeenLastCalledWith(false);
    },
  );

  it("leaves the microphone alone when the loopback is already stopped", async () => {
    prepare("voice");
    const micTest = vi.spyOn(coreApi, "setVoiceMicTest").mockResolvedValue();
    renderDialog();

    await userEvent.click(screen.getByTestId("settings-tab-general"));

    expect(micTest).not.toHaveBeenCalled();
  });

  it("previews every cue and stores the sound group switches", async () => {
    prepare("voice");
    const preview = vi.spyOn(coreApi, "previewVoiceSound").mockResolvedValue();
    renderDialog();

    await userEvent.click(screen.getByTestId("settings-sound-preview-micOn"));
    expect(preview).toHaveBeenCalledWith("micOn");

    await userEvent.click(screen.getByRole("switch", { name: "Микрофон" }));
    await waitFor(() =>
      expect(useSettingsStore.getState().settings?.voice.sounds.microphone).toBe(
        false,
      ),
    );
  });

  it("previews the tag cue and keeps its switch independent of direct messages", async () => {
    prepare("voice");
    const preview = vi.spyOn(coreApi, "previewVoiceSound").mockResolvedValue();
    renderDialog();

    await userEvent.click(screen.getByTestId("settings-sound-preview-mention"));
    expect(preview).toHaveBeenCalledWith("mention");

    await userEvent.click(screen.getByRole("switch", { name: "Теги" }));
    await waitFor(() =>
      expect(useSettingsStore.getState().settings?.voice.sounds.mentions).toBe(
        false,
      ),
    );
    // Turning tags off must not touch direct messages.
    expect(useSettingsStore.getState().settings?.voice.sounds.messages).toBe(
      true,
    );

    await userEvent.click(screen.getByRole("switch", { name: "Сообщения" }));
    await waitFor(() =>
      expect(useSettingsStore.getState().settings?.voice.sounds.messages).toBe(
        false,
      ),
    );
    expect(useSettingsStore.getState().settings?.voice.sounds.mentions).toBe(
      false,
    );
  });

  it("shows an imported sound and resets it", async () => {
    prepare("voice", {
      customSounds: [
        { event: "userJoin", name: "my clip.wav", durationMs: 1_200 },
      ],
    });
    const clear = vi.spyOn(coreApi, "clearCustomSound").mockResolvedValue([]);
    renderDialog();

    expect(screen.getByText("my clip.wav · 1.2 с")).toBeInTheDocument();
    await userEvent.click(
      screen.getByTestId("settings-custom-reset-userJoin"),
    );
    expect(clear).toHaveBeenCalledWith("userJoin");
    await waitFor(() =>
      expect(
        useSettingsStore.getState().settings?.voice.customSounds,
      ).toEqual([]),
    );
  });

  it("shows an import error under the event and keeps the built-in cue", async () => {
    prepare("voice");
    vi.spyOn(coreApi, "pickCustomSound").mockRejectedValue("tooLong");
    renderDialog();

    await userEvent.click(
      screen.getByTestId("settings-custom-choose-userJoin"),
    );
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("Звук длиннее 5 секунд");
    expect(
      useSettingsStore.getState().settings?.voice.customSounds,
    ).toEqual([]);
  });

  it("disables every import button while a file is being chosen", async () => {
    prepare("voice");
    let finish: (value: CustomSound | null) => void = () => {};
    vi.spyOn(coreApi, "pickCustomSound").mockImplementation(
      () =>
        new Promise<CustomSound | null>((resolve) => {
          finish = resolve;
        }),
    );
    renderDialog();

    const choose = screen.getByTestId("settings-custom-choose-userJoin");
    await userEvent.click(choose);
    expect(choose).toBeDisabled();
    expect(choose).toHaveAttribute("aria-busy", "true");
    expect(
      screen.getByTestId("settings-custom-choose-userLeave"),
    ).toBeDisabled();

    finish({ event: "userJoin", name: "clip.wav", durationMs: 500 });
    await waitFor(() =>
      expect(
        useSettingsStore.getState().settings?.voice.customSounds,
      ).toHaveLength(1),
    );
  });

  it("resets every imported sound at once", async () => {
    prepare("voice", {
      customSounds: [
        { event: "userJoin", name: "join.wav", durationMs: 500 },
        { event: "mention", name: "tag.wav", durationMs: 600 },
      ],
    });
    const clearAll = vi
      .spyOn(coreApi, "clearAllCustomSounds")
      .mockResolvedValue([]);
    renderDialog();

    await userEvent.click(
      screen.getByTestId("settings-custom-sounds-reset-all"),
    );
    expect(clearAll).toHaveBeenCalledTimes(1);
    await waitFor(() =>
      expect(
        useSettingsStore.getState().settings?.voice.customSounds,
      ).toEqual([]),
    );
  });

  it("captures a new push-to-talk key and resets the defaults", async () => {
    prepare("hotkeys");
    renderDialog();

    await userEvent.click(screen.getByTestId("hotkey-pushToTalk"));
    fireEvent.keyDown(window, { key: "F8" });

    await waitFor(() => {
      const binding = useSettingsStore
        .getState()
        .settings?.voice.hotkeys.find((item) => item.action === "pushToTalk");
      expect(binding?.accelerator).toBe("F8");
    });

    await userEvent.click(screen.getByText("Вернуть по умолчанию"));
    await waitFor(() => {
      const binding = useSettingsStore
        .getState()
        .settings?.voice.hotkeys.find((item) => item.action === "pushToTalk");
      expect(binding?.accelerator).toBe("X1/X2");
    });
  });

  it("records Ctrl+K from a Russian-layout key press", async () => {    prepare("hotkeys");
    renderDialog();

    await userEvent.click(screen.getByTestId("hotkey-toggleMute"));
    fireEvent.keyDown(window, { key: "л", code: "KeyK", ctrlKey: true });

    await waitFor(() => {
      const binding = useSettingsStore
        .getState()
        .settings?.voice.hotkeys.find((item) => item.action === "toggleMute");
      expect(binding?.accelerator).toBe("Ctrl+K");
    });
    // The Latin spelling is shown even though the layout produced a Cyrillic
    // character.
    expect(screen.getByTestId("hotkey-toggleMute")).toHaveTextContent("Ctrl+K");
  });

  it("shows mute-all unbound and resolves its conflict by the last edit", async () => {
    prepare("hotkeys");
    renderDialog();

    // The action exists, starts unbound and reports its scope.
    expect(screen.getByTestId("hotkey-muteChannel")).toHaveTextContent(
      "Не назначено",
    );
    expect(screen.getByTestId("hotkey-scope-muteChannel")).toHaveAttribute(
      "data-scope",
      "unset",
    );
    expect(screen.getByText("Заглушить всех в канале")).toBeInTheDocument();

    // Assigning Ctrl+K takes it from the command palette: the last edit wins.
    await userEvent.click(screen.getByTestId("hotkey-muteChannel"));
    fireEvent.keyDown(window, { key: "k", code: "KeyK", ctrlKey: true });

    await waitFor(() => {
      const hotkeys = useSettingsStore.getState().settings?.voice.hotkeys;
      expect(
        hotkeys?.find((item) => item.action === "muteChannel")?.accelerator,
      ).toBe("Ctrl+K");
      expect(
        hotkeys?.find((item) => item.action === "commandPalette")?.accelerator,
      ).toBeNull();
    });
  });

  it("lists participant keys with a background badge and removes one", async () => {
    prepare("hotkeys");
    renderDialog();

    const scope = screen.getByTestId("user-hotkeys-scope");
    // Capture is on by default: the keys ride the same registration as the
    // fixed actions and work in the background (P36).
    expect(scope).toHaveAttribute("data-scope", "global");
    expect(scope).toHaveTextContent("В фоне");
    // An offline participant keeps the nickname saved at assignment.
    expect(
      screen.getByTestId("user-hotkey-name-fixture-server:11"),
    ).toHaveTextContent("Марина");
    expect(screen.getByTestId("user-hotkey-fixture-server:3")).toHaveTextContent(
      "Ctrl+Shift+3",
    );

    await userEvent.click(
      screen.getByTestId("user-hotkey-remove-fixture-server:3"),
    );

    await waitFor(() => {
      expect(
        useSettingsStore
          .getState()
          .settings?.voice.userHotkeys.map((entry) => entry.key),
      ).toEqual(["fixture-server:11"]);
    });
  });

  it("marks participant keys window-only when capture is off", () => {
    prepare("hotkeys");
    const settings = useSettingsStore.getState().settings;
    if (settings) {
      useSettingsStore.setState({
        settings: {
          ...settings,
          voice: { ...settings.voice, backgroundKeyboard: false },
        },
      });
    }
    renderDialog();

    const scope = screen.getByTestId("user-hotkeys-scope");
    expect(scope).toHaveAttribute("data-scope", "window");
    expect(scope).toHaveTextContent("Только в окне");
  });

  it("shows an empty participant-key list", () => {
    prepare("hotkeys", { userHotkeys: [] });
    renderDialog();

    expect(screen.getByTestId("user-hotkeys-empty")).toHaveTextContent(
      "Нет назначенных клавиш",
    );
    expect(screen.queryByTestId("user-hotkey-fixture-server:3")).toBeNull();
  });

  it("gives a participant key the input of a fixed action edited later", async () => {
    prepare("hotkeys");
    renderDialog();

    await userEvent.click(screen.getByTestId("user-hotkey-fixture-server:3"));
    fireEvent.keyDown(window, {
      code: "KeyM",
      key: "m",
      ctrlKey: true,
      shiftKey: true,
    });

    await waitFor(() => {
      const settings = useSettingsStore.getState().settings;
      expect(
        settings?.voice.userHotkeys.find(
          (entry) => entry.key === "fixture-server:3",
        )?.accelerator,
      ).toBe("Ctrl+Shift+M");
      expect(
        settings?.voice.hotkeys.find((item) => item.action === "toggleMute")
          ?.accelerator,
      ).toBeNull();
    });
  });

  it("clears a participant key when a fixed action is edited later", async () => {
    prepare("hotkeys");
    renderDialog();

    await userEvent.click(screen.getByTestId("hotkey-toggleMute"));
    fireEvent.keyDown(window, {
      code: "Digit3",
      key: "3",
      ctrlKey: true,
      shiftKey: true,
    });

    await waitFor(() => {
      const settings = useSettingsStore.getState().settings;
      expect(
        settings?.voice.hotkeys.find((item) => item.action === "toggleMute")
          ?.accelerator,
      ).toBe("Ctrl+Shift+3");
      expect(
        settings?.voice.userHotkeys.some(
          (entry) => entry.key === "fixture-server:3",
        ),
      ).toBe(false);
    });
  });

  it("exports the identity through a native file picker", async () => {
    prepare("identity");
    vi.spyOn(coreApi, "pickIdentityPath").mockResolvedValue("/tmp/me.rostalkkey");
    const exportIdentity = vi
      .spyOn(coreApi, "exportIdentity")
      .mockResolvedValue();
    renderDialog();

    await userEvent.click(screen.getByRole("button", { name: /Выбрать файл/ }));
    await waitFor(() =>
      expect(screen.getByText("/tmp/me.rostalkkey")).toBeInTheDocument(),
    );
    await userEvent.type(screen.getByTestId("identity-password"), "secret");
    await userEvent.click(screen.getByTestId("identity-submit"));

    await waitFor(() =>
      expect(exportIdentity).toHaveBeenCalledWith("/tmp/me.rostalkkey", "secret"),
    );
    expect(
      await screen.findByText("Личность сохранена в файл."),
    ).toBeInTheDocument();
  });

  it("turns the local log off, exports on demand and deletes it after confirmation", async () => {
    prepare("diagnostics");
    const exportDiagnostics = vi
      .spyOn(coreApi, "exportDiagnostics")
      .mockResolvedValue("C:/Users/me/rostalk-diagnostics-20261122-120000.log");
    const clearDiagnostics = vi
      .spyOn(coreApi, "clearDiagnostics")
      .mockResolvedValue();
    renderDialog();

    const toggle = screen.getByRole("switch", { name: "Вести журнал" });
    expect(toggle).toBeChecked();
    await userEvent.click(toggle);
    await waitFor(() =>
      expect(useSettingsStore.getState().settings?.diagnostics.consent).toBe(
        "denied",
      ),
    );

    // Export works even with the log off: it is an explicit user action.
    await userEvent.click(screen.getByTestId("diagnostics-export"));
    await waitFor(() =>
      expect(exportDiagnostics).toHaveBeenCalledTimes(1),
    );
    expect(await screen.findByTestId("diagnostics-exported")).toHaveTextContent(
      "rostalk-diagnostics-20261122-120000.log",
    );
    expect(screen.getByTestId("diagnostics-exported")).toHaveClass("select-text");

    await userEvent.click(screen.getByTestId("diagnostics-clear"));
    expect(screen.getByText("Удалить журнал? Файлы сотрутся с диска.")).toBeInTheDocument();
    await userEvent.click(screen.getByTestId("diagnostics-clear-confirm"));
    await waitFor(() => expect(clearDiagnostics).toHaveBeenCalledTimes(1));
    expect(await screen.findByText("Журнал удалён.")).toBeInTheDocument();
  });

  it("shows the client version from ping, not a literal", async () => {
    prepare("about");
    vi.spyOn(coreApi, "ping").mockResolvedValue({
      message: "pong",
      protocolVersion: 1,
      clientVersion: "9.9.9",
    });
    renderDialog();

    await waitFor(() =>
      expect(screen.getByTestId("about-version")).toHaveTextContent("v9.9.9"),
    );
  });

  it("keeps Save disabled until the nickname really changes", async () => {
    prepare("profile");
    renderDialog();

    const field = screen.getByTestId("settings-nickname");
    const save = screen.getByRole("button", { name: "Сохранить" });
    expect(field).toHaveValue("Alex");
    expect(save).toBeDisabled();

    // One character is below the server's minimum.
    await userEvent.clear(field);
    await userEvent.type(field, "A");
    expect(save).toBeDisabled();

    await userEvent.type(field, "lexa");
    expect(save).toBeEnabled();

    // Whitespace around the saved value is not a change.
    await userEvent.clear(field);
    await userEvent.type(field, "  Alex  ");
    expect(save).toBeDisabled();
  });

  it("saves the trimmed nickname and disables Save again", async () => {
    prepare("profile");
    renderDialog();

    const field = screen.getByTestId("settings-nickname");
    await userEvent.clear(field);
    await userEvent.type(field, "  Sasha ");
    await userEvent.click(screen.getByRole("button", { name: "Сохранить" }));

    await waitFor(() =>
      expect(useSettingsStore.getState().settings?.nickname).toBe("Sasha"),
    );
    expect(screen.getByRole("button", { name: "Сохранить" })).toBeDisabled();
  });

  it("shows the signed-in member with the top role chip", () => {
    prepare("profile");
    renderDialog();

    expect(screen.getByTestId("settings-avatar-name")).toHaveTextContent("Alex");
    const roles = screen.getByTestId("settings-avatar-roles");
    expect(roles).toBeInTheDocument();
    expect(screen.getByTestId("settings-avatar-role-1")).toHaveTextContent(
      "Администратор",
    );
  });

  it("shows no role chips without a role or without a connection", () => {
    prepare("profile");
    const state = structuredClone(fixtureState);
    state.users = state.users.map((user) =>
      user.id === state.selfUserId ? { ...user, roleIds: [] } : user,
    );
    useCoreStore.setState({
      state,
      hydrated: true,
      pending: [],
      actionError: null,
    });
    const { unmount } = renderDialog();
    expect(screen.queryByTestId("settings-avatar-roles")).toBeNull();
    unmount();

    prepare("profile");
    useCoreStore.setState({
      state: null,
      hydrated: true,
      pending: [],
      actionError: null,
    });
    renderDialog();
    expect(screen.queryByTestId("settings-avatar-roles")).toBeNull();
  });

  for (const section of [
    "profile",
    "general",
    "voice",
    "identity",
    "updates",
    "about",
  ] as const) {
    it(`puts the ${section} section in the 620 px form column`, () => {
      prepare(section);
      renderDialog();
      expect(
        screen.getByTestId("settings-content").firstElementChild,
      ).toHaveClass("max-w-[620px]");
    });
  }

  for (const section of ["appearance", "hotkeys", "diagnostics"] as const) {
    it(`keeps the ${section} section full width`, () => {
      prepare(section);
      renderDialog();
      expect(
        screen.getByTestId("settings-content").firstElementChild,
      ).not.toHaveClass("max-w-[620px]");
    });
  }
});

describe("SettingsDialog regressions", () => {
  beforeEach(async () => {
    await i18n.changeLanguage("ru");
    vi.spyOn(coreApi, "updateSettings").mockImplementation(
      async (settings: ClientSettings) => settings,
    );
  });

  it("resets the content scroll position when switching sections", async () => {
    prepare("voice");
    renderDialog();
    const body = screen.getByTestId("settings-content");
    body.scrollTop = 240;

    await userEvent.click(screen.getByTestId("settings-tab-hotkeys"));

    await waitFor(() => expect(body.scrollTop).toBe(0));
  });

  it("stops the microphone loopback when leaving the voice tab before the snapshot updates", async () => {
    prepare("voice");
    const state = useVoiceStore.getState().state!;
    vi.spyOn(coreApi, "getVoiceState").mockResolvedValue(state);
    const micTest = vi.spyOn(coreApi, "setVoiceMicTest").mockResolvedValue();
    renderDialog();

    await userEvent.click(screen.getByTestId("settings-mic-test"));
    expect(micTest).toHaveBeenCalledWith(true);
    await userEvent.click(screen.getByTestId("settings-tab-general"));

    await waitFor(() =>
      expect(micTest.mock.calls.some(([enabled]) => enabled === false)).toBe(
        true,
      ),
    );
    expect(micTest.mock.calls.filter(([enabled]) => enabled === false)).toHaveLength(
      1,
    );
  });

  it("shows the saved trimmed nickname in the profile field", async () => {
    prepare("profile");
    renderDialog();
    const field = screen.getByTestId("settings-nickname");

    await userEvent.clear(field);
    await userEvent.type(field, "  Sasha ");
    await userEvent.click(screen.getByRole("button", { name: "Сохранить" }));

    await waitFor(() =>
      expect(useSettingsStore.getState().settings?.nickname).toBe("Sasha"),
    );
    expect(field).toHaveValue("Sasha");
  });

  it("lets the user replace the tray timeout instead of clamping each keystroke", async () => {
    prepare("general");
    renderDialog();
    const input = screen.getByTestId("settings-economy-minutes");

    await userEvent.clear(input);
    await userEvent.type(input, "15");

    await waitFor(() =>
      expect(
        useSettingsStore.getState().settings?.economyModeIdleMinutes,
      ).toBe(15),
    );
    expect(input).toHaveValue(15);
  });

  it("clears the identity password when switching between export and import", async () => {
    prepare("identity");
    renderDialog();
    const password = screen.getByTestId("identity-password");

    await userEvent.type(password, "secret");
    expect(password).toHaveValue("secret");
    await userEvent.click(screen.getByRole("button", { name: "Импорт" }));

    expect(password).toHaveValue("");
  });
});

describe("SettingsDialog search", () => {
  beforeEach(async () => {
    await i18n.changeLanguage("ru");
    vi.spyOn(coreApi, "updateSettings").mockImplementation(
      async (settings: ClientSettings) => settings,
    );
  });

  it("finds a setting across sections without mounting them and focuses its control", async () => {
    prepare("profile");
    renderDialog();
    const search = screen.getByTestId("settings-search");
    expect(screen.queryByTestId("settings-noise-model")).toBeNull();

    await userEvent.type(search, "модель шумоподавления");

    const result = screen.getByTestId("settings-search-result-voice.noiseModel");
    expect(result).toHaveTextContent("Модель шумоподавления");
    expect(result).toHaveTextContent("Голос");
    // Only the current section is mounted while the index is searched.
    expect(screen.queryByTestId("settings-noise-model")).toBeNull();
    expect(screen.queryByTestId("settings-autostart")).toBeNull();

    await userEvent.type(search, "{Enter}");

    await waitFor(() =>
      expect(screen.getByTestId("settings-noise-model")).toHaveFocus(),
    );
    expect(screen.getByTestId("settings-tab-voice")).toHaveAttribute(
      "aria-current",
      "page",
    );
    expect(screen.queryByTestId("settings-search-result-voice.noiseModel")).toBeNull();
    expect(search).toHaveValue("");
  });

  it.each([
    ["absent", "Установить"],
    ["disabled", "Включить"],
    ["enabled", "Выключить"],
  ] as const)("focuses the primary New Year action when %s", async (newYear, name) => {
    prepare("profile");
    useSettingsStore.setState({
      settings: { ...fixtureSettings, plugins: { newYear } },
    });
    renderDialog();

    await userEvent.type(screen.getByTestId("settings-search"), "новогод{Enter}");

    expect(screen.getByRole("button", { name })).toHaveFocus();
  });

  it("uses English labels and jumps to an identity field", async () => {
    await i18n.changeLanguage("en");
    prepare("profile");
    renderDialog();
    const search = screen.getByTestId("settings-search");

    await userEvent.type(search, "file password");
    const result = screen.getByTestId(
      "settings-search-result-identity.password",
    );
    expect(result).toHaveTextContent("File password");
    expect(result).toHaveTextContent("Identity");
    await userEvent.click(result);

    await waitFor(() =>
      expect(screen.getByTestId("identity-password")).toHaveFocus(),
    );
    expect(screen.getByTestId("settings-tab-identity")).toHaveAttribute(
      "aria-current",
      "page",
    );
  });

  it("navigates results with arrows and shows an empty state", async () => {
    prepare("profile");
    renderDialog();
    const search = screen.getByTestId("settings-search");

    await userEvent.type(search, "тре");
    const options = screen.getAllByRole("option");
    expect(options.length).toBeGreaterThan(1);
    expect(options[0]).toHaveAttribute("aria-selected", "true");
    await userEvent.type(search, "{ArrowDown}");
    expect(options[1]).toHaveAttribute("aria-selected", "true");
    expect(search).toHaveAttribute(
      "aria-activedescendant",
      "settings-search-option-1",
    );

    await userEvent.clear(search);
    await userEvent.type(search, "zzzz");
    expect(screen.getByTestId("settings-search-empty")).toHaveTextContent(
      "Ничего не найдено",
    );
  });

  it("clears the query on the first Escape and closes the dialog on the second", async () => {
    prepare("profile");
    renderDialog();
    const search = screen.getByTestId("settings-search");

    await userEvent.type(search, "журнал");
    expect(screen.getByTestId("settings-search-results")).toBeInTheDocument();
    await userEvent.keyboard("{Escape}");
    expect(search).toHaveValue("");
    expect(screen.getByTestId("settings-tab-general")).toBeInTheDocument();
    expect(useAppStore.getState().settingsOpen).toBe(true);

    await userEvent.keyboard("{Escape}");
    await waitFor(() =>
      expect(useAppStore.getState().settingsOpen).toBe(false),
    );
  });
});

describe("SettingsDialog voice devices", () => {
  beforeEach(async () => {
    await i18n.changeLanguage("ru");
    vi.spyOn(coreApi, "updateSettings").mockImplementation(
      async (settings: ClientSettings) => settings,
    );
  });

  it("shows an explicit unavailable label instead of a blank trigger when a saved audio device is missing", async () => {
    prepare("voice");
    const devices = useVoiceStore.getState().devices!;
    const voiceState = useVoiceStore.getState().state!;
    vi.spyOn(coreApi, "getVoiceDevices").mockResolvedValue(devices);
    vi.spyOn(coreApi, "getVoiceState").mockResolvedValue(voiceState);
    const settings = structuredClone(useSettingsStore.getState().settings!);
    settings.voice.inputDevice = "usb-headset-mic";
    settings.voice.outputDevice = "usb-headset-out";
    useSettingsStore.setState({ settings });

    renderDialog();

    const inputTrigger = screen.getByTestId("settings-input-device");
    const outputTrigger = screen.getByTestId("settings-output-device");
    await waitFor(() => {
      expect(inputTrigger.textContent?.trim()).not.toBe("");
      expect(outputTrigger.textContent?.trim()).not.toBe("");
    });
    expect(inputTrigger).toHaveTextContent("usb-headset-mic");
    expect(outputTrigger).toHaveTextContent("usb-headset-out");
    expect(inputTrigger).not.toHaveTextContent("Системное по умолчанию");
    expect(outputTrigger).not.toHaveTextContent("Системное по умолчанию");
  });

  it("keeps the microphone test stop button enabled when input devices disappear during a running test", async () => {
    prepare("voice");
    const running = {
      ...useVoiceStore.getState().state!,
      micTest: true,
    };
    const emptyDevices = {
      inputs: [],
      outputs: [],
      defaultInput: null,
      defaultOutput: null,
    };
    useVoiceStore.setState({ state: running, devices: emptyDevices });
    vi.spyOn(coreApi, "getVoiceState").mockResolvedValue(running);
    vi.spyOn(coreApi, "getVoiceDevices").mockResolvedValue(emptyDevices);
    const micTest = vi.spyOn(coreApi, "setVoiceMicTest").mockResolvedValue();

    renderDialog();

    const button = screen.getByTestId("settings-mic-test");
    expect(button).toHaveTextContent("Остановить");
    expect(button).toBeEnabled();
    await userEvent.click(button);
    expect(micTest).toHaveBeenCalledWith(false);
  });

  it("shows truthful fallback status and recovers unavailable saved devices to system default in one click", async () => {
    prepare("voice");
    const devices = useVoiceStore.getState().devices!;
    const voiceState = {
      ...useVoiceStore.getState().state!,
      inputDevice: "mic-a",
      outputDevice: "out-a",
    };
    useVoiceStore.setState({ state: voiceState, devices });
    vi.spyOn(coreApi, "getVoiceDevices").mockResolvedValue(devices);
    vi.spyOn(coreApi, "getVoiceState").mockResolvedValue(voiceState);
    const settings = structuredClone(useSettingsStore.getState().settings!);
    settings.voice.inputDevice = "usb-headset-mic";
    settings.voice.outputDevice = "out-a";
    useSettingsStore.setState({ settings });

    renderDialog();

    expect(
      await screen.findByTestId("settings-device-status-title"),
    ).toHaveTextContent("Микрофон недоступен");
    expect(screen.getByTestId("settings-device-status-detail")).toHaveTextContent(
      "Сейчас используется: Microphone A",
    );

    await userEvent.click(screen.getByTestId("settings-device-use-default"));

    await waitFor(() =>
      expect(useSettingsStore.getState().settings?.voice.inputDevice).toBeNull(),
    );
    expect(useSettingsStore.getState().settings?.voice.outputDevice).toBe("out-a");
    expect(screen.queryByTestId("settings-device-status")).toBeNull();
  });

  it("disables the device refresh button while a refresh is in flight and coalesces repeat clicks", async () => {
    prepare("voice");
    const devices = useVoiceStore.getState().devices!;
    const voiceState = useVoiceStore.getState().state!;
    let resolveDevices!: (value: typeof devices) => void;
    vi.spyOn(coreApi, "getVoiceState").mockResolvedValue(voiceState);
    const getDevices = vi.spyOn(coreApi, "getVoiceDevices").mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveDevices = resolve;
        }),
    );

    renderDialog();

    const refreshButton = screen.getByTestId("settings-devices-refresh");
    expect(refreshButton).toBeDisabled();
    expect(getDevices).toHaveBeenCalledTimes(1);

    await act(async () => resolveDevices(devices));
    expect(refreshButton).toBeEnabled();
  });

  it("shows an inline alert when toggling the microphone test fails", async () => {
    prepare("voice");
    const devices = useVoiceStore.getState().devices!;
    const voiceState = useVoiceStore.getState().state!;
    vi.spyOn(coreApi, "getVoiceDevices").mockResolvedValue(devices);
    vi.spyOn(coreApi, "getVoiceState").mockResolvedValue(voiceState);
    vi.spyOn(coreApi, "setVoiceMicTest").mockRejectedValueOnce(
      new Error("busy"),
    );

    renderDialog();

    await userEvent.click(screen.getByTestId("settings-mic-test"));
    expect(
      await screen.findByTestId("settings-mic-test-error"),
    ).toHaveAttribute("role", "alert");
  });
});
