import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { TooltipProvider } from "@/components/ui/tooltip";
import { coreApi } from "@/core";
import type { PttStatus, VoiceState } from "@/core/api";
import { i18n } from "@/i18n";
import { fixtureSettings, fixtureState } from "@/mock/fixtures";
import { useAppStore } from "@/store/appStore";
import { useCoreStore, useVoiceStore } from "@/store/coreStore";
import { useSettingsStore } from "@/store/settingsStore";
import { useStreamStore } from "@/store/streamStore";

import { VoiceControls } from "./VoiceControls";

const { leaveVoiceChannel } = vi.hoisted(() => ({
  leaveVoiceChannel: vi.fn(async () => {}),
}));
vi.mock("@/lib/channels", () => ({ leaveVoiceChannel }));

function voiceState(overrides: Partial<VoiceState> = {}): VoiceState {
  return {
    media: "connected",
    publishing: true,
    publishAllowed: true,
    channelId: 3,
    selfMuted: false,
    deafened: false,
    micTest: false,
    gate: { mode: "voiceActivation", threshold_db: -45, hold_ms: 300 },
    pushToTalk: { hook: "active", binding: "X1/X2", error: null },
    globalInput: {
      registered: true,
      keyboardCaptured: false,
      pushToTalk: true,
      toggleMute: false,
      toggleDeafen: false,
      muteChannel: false,
    },
    channelMute: [],
    inputDevice: "fixture-mic",
    outputDevice: "fixture-headphones",
    error: null,
    ...overrides,
  };
}

function prepare(
  options: {
    channelId?: number;
    voice?: VoiceState;
    serverMuted?: boolean;
    serverDeafened?: boolean;
    connection?: "connected" | "reconnecting" | "disconnected";
  } = {},
) {
  const state = structuredClone(fixtureState);
  state.connection = options.connection ?? "connected";
  if (options.channelId !== undefined || options.serverMuted || options.serverDeafened) {
    state.users = state.users.map((user) =>
      user.id === state.selfUserId
        ? {
            ...user,
            channelId: options.channelId ?? user.channelId,
            voice: {
              ...user.voice,
              serverMuted: options.serverMuted ?? user.voice.serverMuted,
              serverDeafened: options.serverDeafened ?? user.voice.serverDeafened,
            },
          }
        : user,
    );
  }
  useCoreStore.setState({
    state,
    hydrated: true,
    pending: [],
    actionError: null,
  });
  useVoiceStore.setState({
    state: options.voice ?? voiceState(),
    levels: null,
    stats: null,
    previousStats: null,
    devices: null,
  });
}

function renderControls() {
  return render(
    <TooltipProvider delayDuration={0}>
      <VoiceControls />
    </TooltipProvider>,
  );
}

describe("VoiceControls", () => {
  beforeEach(async () => {
    cleanup();
    leaveVoiceChannel.mockClear();
    await i18n.changeLanguage("ru");
    useAppStore.setState({
      selectedChannelId: 1,
      streamDialogOpen: false,
      settingsOpen: false,
      settingsSection: "general",
    });
    useSettingsStore.setState({ settings: null, loaded: true, error: null });
    const stream = useStreamStore.getState();
    useStreamStore.setState({
      local: { ...stream.local, streaming: false },
      stop: vi.fn(async () => {}),
    });
  });

  afterEach(() => vi.restoreAllMocks());

  it("routes the headphones and microphone through their own serialized toggles", async () => {
    const user = userEvent.setup();
    const toggle = vi.spyOn(coreApi, "toggleVoiceState").mockResolvedValue();
    prepare();
    renderControls();

    await user.click(screen.getByTestId("control-sound"));
    await user.click(screen.getByTestId("control-mic"));

    expect(toggle.mock.calls).toEqual([["deafen"], ["mute"]]);
  });

  it("keeps microphone, mode, sound, screen, sound settings and leave in one labelled row", () => {
    prepare();
    renderControls();

    expect(screen.getByTestId("voice-controls")).toHaveAccessibleName(
      "Голосовые действия",
    );
    expect(screen.getByTestId("control-mic")).toHaveAccessibleName(
      "Выключить микрофон",
    );
    expect(screen.getByTestId("control-gate")).toHaveAccessibleName(
      "По голосу",
    );
    expect(screen.getByTestId("control-sound")).toHaveAccessibleName(
      "Выключить звук",
    );
    expect(screen.getByTestId("control-share")).toHaveAccessibleName(
      "Показать экран или включить камеру",
    );
    expect(screen.getByTestId("control-sound-settings")).toHaveAccessibleName(
      "Настройки звука",
    );
    expect(screen.queryByTestId("control-mic-test")).toBeNull();

    // P38: five 32 px controls, a divider and leave at the row's right edge.
    const row = screen.getByTestId("voice-control-row");
    expect(Array.from(row.children).map((child) => child.getAttribute("data-testid"))).toEqual([
      "control-mic",
      "control-gate",
      "control-sound",
      "control-share",
      "control-sound-settings",
      "voice-divider",
      "control-leave",
    ]);
    const leave = screen.getByTestId("control-leave");
    expect(row).toContainElement(leave);
    expect(leave).toHaveAccessibleName("Покинуть голосовой канал «Общий»");
    expect(leave).toHaveClass("size-8");
    expect(leave).toHaveClass("ml-auto");
    expect(leave).toHaveClass("text-danger");
    expect(leave).not.toHaveAttribute("aria-pressed");
  });

  it("opens sound settings on the voice section", async () => {
    prepare();
    renderControls();

    await userEvent.click(screen.getByTestId("control-sound-settings"));

    expect(useAppStore.getState().settingsOpen).toBe(true);
    expect(useAppStore.getState().settingsSection).toBe("voice");
  });

  it("opens the screen dialog from the bar", async () => {
    prepare();
    renderControls();

    await userEvent.click(screen.getByTestId("control-share"));

    expect(useAppStore.getState().streamDialogOpen).toBe(true);
  });

  it("stops an active screen share from the same button", async () => {
    const stop = vi.fn(async () => {});
    useStreamStore.setState({
      local: { ...useStreamStore.getState().local, streaming: true },
      stop,
    });
    prepare();
    renderControls();

    const share = screen.getByTestId("control-share");
    expect(share).toHaveAccessibleName("Остановить показ экрана");
    expect(share).toHaveAttribute("aria-pressed", "true");

    await userEvent.click(share);

    expect(stop).toHaveBeenCalledTimes(1);
    expect(useAppStore.getState().streamDialogOpen).toBe(false);
  });

  it("names leaving the voice channel and uses the actual channel", async () => {
    // The centre pane shows a text channel; the user is still in voice 3.
    prepare({ channelId: 3 });
    renderControls();

    const leave = screen.getByTestId("control-leave");
    expect(leave).toHaveAccessibleName("Покинуть голосовой канал «Общий»");
    expect(leave).not.toHaveTextContent("Покинуть канал");

    await userEvent.click(leave);
    expect(leaveVoiceChannel).toHaveBeenCalledTimes(1);
  });

  it("keeps the leave button disabled outside a voice channel and drops the idle hint", () => {
    prepare({ channelId: 0, voice: voiceState({ channelId: 0 }) });
    renderControls();

    const leave = screen.getByTestId("control-leave");
    expect(leave).toBeInTheDocument();
    expect(leave).toBeDisabled();
    expect(leave).toHaveAccessibleName("Покинуть канал");
    expect(screen.getByTestId("voice-divider")).toBeInTheDocument();
    expect(screen.getByTestId("control-share")).toBeDisabled();
    expect(screen.queryByTestId("voice-idle")).toBeNull();
    expect(screen.queryByText("Не в канале")).toBeNull();
  });

  it("disables the leave button while the leave request is in flight", async () => {
    let finish!: () => void;
    leaveVoiceChannel.mockImplementationOnce(
      () => new Promise<void>((resolve) => { finish = resolve; }),
    );
    prepare();
    renderControls();

    const leave = screen.getByTestId("control-leave");
    await userEvent.click(leave);

    expect(leaveVoiceChannel).toHaveBeenCalledTimes(1);
    expect(leave).toBeDisabled();

    finish();
    await waitFor(() => expect(leave).toBeEnabled());
  });

  it("keeps microphone and sound configurable without a voice channel", () => {
    prepare({ channelId: 0, voice: voiceState({ channelId: 0 }) });
    renderControls();

    // Previous bottom-bar behaviour: these are client settings, not room
    // actions, so a connected user may change them before joining.
    expect(screen.getByTestId("control-mic")).toBeEnabled();
    expect(screen.getByTestId("control-sound")).toBeEnabled();
  });

  it("disables the microphone in the AFK channel", () => {
    prepare({ channelId: 5, voice: voiceState({ channelId: 5 }) });
    renderControls();

    expect(screen.getByTestId("control-mic")).toBeDisabled();
    expect(screen.getByTestId("control-mic")).toHaveAccessibleName(
      "АФК-канал: микрофон выключает сервер",
    );
  });

  it("cannot unmute a server-muted microphone or a server-deafened sound", () => {
    prepare({ serverMuted: true, serverDeafened: true });
    renderControls();

    expect(screen.getByTestId("control-mic")).toBeDisabled();
    expect(screen.getByTestId("control-mic")).toHaveAccessibleName(
      "Включить микрофон",
    );
    expect(screen.getByTestId("control-sound")).toBeDisabled();
    expect(screen.getByTestId("control-sound")).toHaveAccessibleName(
      "Включить звук",
    );
  });

  it("keeps leaving available during a control-plane reconnect", () => {
    prepare({ connection: "reconnecting" });
    renderControls();

    expect(screen.getByTestId("control-leave")).toBeInTheDocument();
    expect(screen.getByTestId("control-mic")).toBeDisabled();
    expect(screen.getByTestId("control-sound")).toBeDisabled();
    expect(screen.getByTestId("control-share")).toBeDisabled();
  });

  it("offers three labelled transmission modes and shows the PTT binding", async () => {
    prepare({
      voice: voiceState({
        gate: { mode: "pushToTalk" },
        pushToTalk: { hook: "active", binding: "X1/X2", error: null } as PttStatus,
      }),
    });
    renderControls();

    expect(screen.getByTestId("control-gate")).toHaveAccessibleName(
      "Клавиша: Боковая кнопка мыши (X1/X2)",
    );
    await userEvent.click(screen.getByTestId("control-gate"));
    expect(screen.getByTestId("gate-option-voiceActivation")).toHaveTextContent(
      "По голосу",
    );
    expect(screen.getByTestId("gate-option-pushToTalk")).toHaveTextContent(
      "По клавише",
    );
    expect(screen.getByTestId("gate-option-continuous")).toHaveTextContent(
      "Передача всегда",
    );
  });

  it("syncs the settings store when switching transmission mode from VoiceControls so later edits do not revert it", async () => {
    const user = userEvent.setup();
    const settings = structuredClone(fixtureSettings);
    settings.voice.gate = {
      mode: "voiceActivation",
      threshold_db: -45,
      hold_ms: 300,
    };
    useSettingsStore.setState({ settings, loaded: true, error: null });
    const setGate = vi.spyOn(coreApi, "setVoiceGate").mockResolvedValue();
    const updateSettings = vi
      .spyOn(coreApi, "updateSettings")
      .mockImplementation(async (next) => next);
    prepare();
    renderControls();

    await user.click(screen.getByTestId("control-gate"));
    await user.click(screen.getByTestId("gate-option-pushToTalk"));

    await waitFor(() =>
      expect(setGate).toHaveBeenCalledWith({ mode: "pushToTalk" }),
    );
    await waitFor(() =>
      expect(useSettingsStore.getState().settings?.voice.gate).toEqual({
        mode: "pushToTalk",
      }),
    );

    await useSettingsStore.getState().updateVoice({ outputVolume: 85 });
    expect(updateSettings).toHaveBeenCalledWith(
      expect.objectContaining({
        voice: expect.objectContaining({
          gate: { mode: "pushToTalk" },
          outputVolume: 85,
        }),
      }),
    );
  });

  it("marks sound settings with a warning indicator only when an audio device issue exists", () => {
    const settings = structuredClone(fixtureSettings);
    settings.voice.inputDevice = "unplugged-headset";
    useSettingsStore.setState({ settings, loaded: true, error: null });
    prepare();
    useVoiceStore.setState({
      devices: {
        inputs: [
          {
            id: "fixture-mic",
            name: "Built-in Mic",
            isDefault: true,
            channels: 1,
            sampleRate: 48_000,
            sampleFormat: "F32",
          },
        ],
        outputs: [
          {
            id: "fixture-headphones",
            name: "Headphones",
            isDefault: true,
            channels: 2,
            sampleRate: 48_000,
            sampleFormat: "F32",
          },
        ],
        defaultInput: "fixture-mic",
        defaultOutput: "fixture-headphones",
      },
    });

    const { rerender } = renderControls();
    expect(screen.getByTestId("device-status-dot")).toBeInTheDocument();
    expect(screen.getByTestId("voice-control-row").children).toHaveLength(7);

    const healthy = structuredClone(fixtureSettings);
    healthy.voice.inputDevice = null;
    useSettingsStore.setState({ settings: healthy, loaded: true, error: null });
    rerender(
      <TooltipProvider delayDuration={0}>
        <VoiceControls />
      </TooltipProvider>,
    );
    expect(screen.queryByTestId("device-status-dot")).toBeNull();
  });
});
