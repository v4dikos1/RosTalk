import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { TooltipProvider } from "@/components/ui/tooltip";
import { coreApi } from "@/core";
import type {
  MediaIssue,
  MediaIssueKind,
  MediaPhase,
  PttStatus,
  VoiceState,
} from "@/core/api";
import { i18n } from "@/i18n";
import { fixtureSettings, fixtureState } from "@/mock/fixtures";
import { useAppStore } from "@/store/appStore";
import { useCoreStore, useVoiceStore } from "@/store/coreStore";
import { useSettingsStore } from "@/store/settingsStore";

import { ControlBar } from "./ControlBar";

const ptt: PttStatus = { hook: "active", binding: "X1/X2", error: null };

function voiceState(
  pushToTalk: PttStatus,
  patch: Partial<VoiceState> = {},
): VoiceState {
  return {
    media: "connected",
    publishing: true,
    publishAllowed: true,
    channelId: 3,
    selfMuted: false,
    deafened: false,
    micTest: false,
    gate: { mode: "pushToTalk" },
    pushToTalk,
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
    ...patch,
  };
}

function issue(
  kind: MediaIssueKind,
  retryInMs: number | null,
  attempt = 2,
): MediaIssue {
  return { kind, attempt, maxAttempts: 8, retryInMs };
}

function renderBar(
  pushToTalk: PttStatus,
  patch: Partial<VoiceState> = {},
) {
  useVoiceStore.setState({
    state: voiceState(pushToTalk, patch),
    levels: null,
    stats: null,
    previousStats: null,
    devices: null,
  });
  return render(
    <TooltipProvider>
      <ControlBar />
    </TooltipProvider>,
  );
}

beforeEach(async () => {
  vi.restoreAllMocks();
  await i18n.changeLanguage("ru");
  useCoreStore.setState({
    state: structuredClone(fixtureState),
    hydrated: true,
    pending: [],
    actionError: null,
  });
  useAppStore.setState({ selectedChannelId: 3 });
});

describe("ControlBar push-to-talk status", () => {
  it("says the disconnected state once in the bottom bar", () => {
    useSettingsStore.setState({
      settings: structuredClone(fixtureSettings),
      loaded: true,
      error: null,
    });
    useCoreStore.setState((store) =>
      store.state
        ? {
            state: {
              ...store.state,
              connection: "disconnected",
              server: null,
              users: [],
              selfUserId: 0,
            },
          }
        : store,
    );
    renderBar({ hook: "active", binding: "X1/X2", error: null });

    // The nickname is known before connecting; the state is named once.
    expect(screen.getAllByText("Нет связи")).toHaveLength(1);
    expect(screen.queryByText("Не в канале")).not.toBeInTheDocument();
    expect(screen.queryByText("Не подключено")).not.toBeInTheDocument();
  });

  it("shows the binding when Raw Input is running", () => {
    renderBar({ hook: "active", binding: "X1/X2", error: null });

    expect(screen.getByTestId("ptt-status")).toHaveTextContent(
      "Клавиша: Боковая кнопка мыши (X1/X2)",
    );
  });

  it("shows the installation error when Raw Input is unavailable", () => {
    renderBar({
      hook: "unavailable",
      binding: "X1/X2",
      error: "RegisterRawInputDevices failed",
    });

    const status = screen.getByTestId("ptt-status");
    expect(status).toHaveTextContent("Push-to-talk недоступен");
    expect(status).toHaveAttribute("title", "RegisterRawInputDevices failed");
  });

  it("says so when the platform has no global input", () => {
    renderBar({ hook: "unsupported", binding: "X1/X2", error: null });

    expect(screen.getByTestId("ptt-status")).toHaveTextContent(
      "Push-to-talk недоступен",
    );
  });
});

const CAUSES: Array<[MediaIssueKind, string]> = [
  ["unreachable", "Сервер недоступен"],
  ["timeout", "Сервер не отвечает"],
  ["certificateChanged", "Сертификат сервера изменился"],
  ["rejected", "Сервер отклонил вход"],
  ["removed", "Сервер завершил голосовую сессию"],
  ["sessionElsewhere", "Сессия открыта на другом устройстве"],
  ["unknown", "Голосовой сервер недоступен"],
];

describe("ControlBar voice issue", () => {
  it.each(CAUSES)("names the %s cause", (kind, text) => {
    renderBar(ptt, { media: "reconnecting", mediaIssue: issue(kind, 4000) });

    expect(screen.getByTestId("voice-issue-title")).toHaveTextContent(
      "Нет связи с голосовым сервером",
    );
    expect(screen.getByTestId("voice-issue-reason")).toHaveTextContent(text);
  });

  it("counts the seconds down to the retry", () => {
    vi.useFakeTimers();
    try {
      renderBar(ptt, {
        media: "reconnecting",
        mediaIssue: issue("timeout", 8000),
      });

      expect(screen.getByTestId("voice-issue-reason")).toHaveTextContent(
        "Повтор через 8 с",
      );

      act(() => {
        vi.advanceTimersByTime(3000);
      });

      expect(screen.getByTestId("voice-issue-reason")).toHaveTextContent(
        "Повтор через 5 с",
      );
    } finally {
      vi.useRealTimers();
    }
  });

  it("offers a manual connect after the retry limit", async () => {
    const join = vi.spyOn(coreApi, "joinChannel").mockResolvedValue();
    renderBar(ptt, {
      media: "failed",
      mediaIssue: issue("unreachable", null, 8),
    });

    expect(screen.getByTestId("voice-issue-title")).toHaveTextContent(
      "Не удалось подключиться к голосу",
    );
    expect(screen.getByTestId("voice-issue-reason")).toHaveTextContent(
      "Сервер недоступен",
    );
    expect(screen.queryByText(/Повтор через/)).not.toBeInTheDocument();

    await userEvent.click(screen.getByTestId("voice-issue-connect"));

    // The click re-requests a media token through the ordinary join path.
    expect(join).toHaveBeenCalledWith(3, null);
  });

  it.each(["failed", "connecting", "reconnecting"] as MediaPhase[])(
    "does not claim a voice channel while media is %s",
    (media) => {
      renderBar(ptt, { media });

      // The channel itself is still named; only its subtitle changes.
      expect(screen.getByText("Общий")).toBeInTheDocument();
      expect(screen.queryByText("Голосовой канал")).not.toBeInTheDocument();
    },
  );

  it("renders as before when the room is connected and has no issue", () => {
    renderBar(ptt);

    expect(screen.getByText("Голосовой канал")).toBeInTheDocument();
    expect(screen.queryByTestId("voice-issue")).not.toBeInTheDocument();
    expect(screen.queryByTestId("voice-issue-connect")).not.toBeInTheDocument();
  });

  it("disables manual voice reconnect while a join request is already in flight", async () => {
    let finish!: () => void;
    const join = vi.spyOn(coreApi, "joinChannel").mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          finish = resolve;
        }),
    );
    renderBar(ptt, {
      media: "failed",
      mediaIssue: issue("unreachable", null, 8),
    });

    const button = screen.getByTestId("voice-issue-connect");
    await userEvent.click(button);

    expect(join).toHaveBeenCalledTimes(1);
    expect(button).toBeDisabled();

    await userEvent.click(button);
    expect(join).toHaveBeenCalledTimes(1);

    await act(async () => finish());
    expect(button).toBeEnabled();
  });

  it("stops the retry countdown interval once the countdown reaches zero", () => {
    vi.useFakeTimers();
    try {
      renderBar(ptt, {
        media: "reconnecting",
        mediaIssue: issue("timeout", 2000),
      });

      expect(vi.getTimerCount()).toBe(1);
      act(() => {
        vi.advanceTimersByTime(2000);
      });

      expect(screen.getByTestId("voice-issue-reason")).toHaveTextContent(
        "Подключаемся…",
      );
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("preserves elapsed time when a fresh issue object repeats the same attempt and delay", () => {
    vi.useFakeTimers();
    try {
      renderBar(ptt, {
        media: "reconnecting",
        mediaIssue: issue("timeout", 2000, 2),
      });
      act(() => {
        vi.advanceTimersByTime(1000);
      });
      expect(screen.getByTestId("voice-issue-reason")).toHaveTextContent(
        "Повтор через 1 с",
      );

      // Unrelated voice updates can clone media_issue for the same attempt.
      act(() => {
        useVoiceStore.setState({
          state: voiceState(ptt, {
            media: "reconnecting",
            mediaIssue: issue("timeout", 2000, 2),
          }),
        });
      });

      expect(screen.getByTestId("voice-issue-reason")).toHaveTextContent(
        "Повтор через 1 с",
      );
      expect(vi.getTimerCount()).toBe(1);
      act(() => {
        vi.advanceTimersByTime(1000);
      });
      expect(screen.getByTestId("voice-issue-reason")).toHaveTextContent(
        "Подключаемся…",
      );
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("restarts the countdown when a new attempt repeats the same delay", () => {
    vi.useFakeTimers();
    try {
      renderBar(ptt, {
        media: "reconnecting",
        mediaIssue: issue("timeout", 2000, 2),
      });
      act(() => {
        vi.advanceTimersByTime(1000);
      });
      expect(screen.getByTestId("voice-issue-reason")).toHaveTextContent(
        "Повтор через 1 с",
      );

      act(() => {
        useVoiceStore.setState({
          state: voiceState(ptt, {
            media: "reconnecting",
            mediaIssue: issue("timeout", 2000, 3),
          }),
        });
      });

      expect(screen.getByTestId("voice-issue-reason")).toHaveTextContent(
        "Повтор через 2 с",
      );
      expect(vi.getTimerCount()).toBe(1);
      act(() => {
        vi.advanceTimersByTime(1000);
      });
      expect(screen.getByTestId("voice-issue-reason")).toHaveTextContent(
        "Повтор через 1 с",
      );
    } finally {
      vi.useRealTimers();
    }
  });

  it("restarts the countdown when a newer attempt changes the delay", () => {
    vi.useFakeTimers();
    try {
      renderBar(ptt, {
        media: "reconnecting",
        mediaIssue: issue("timeout", 2000, 2),
      });
      act(() => {
        vi.advanceTimersByTime(2000);
      });
      expect(screen.getByTestId("voice-issue-reason")).toHaveTextContent(
        "Подключаемся…",
      );

      act(() => {
        useVoiceStore.setState({
          state: voiceState(ptt, {
            media: "reconnecting",
            mediaIssue: issue("timeout", 8000, 2),
          }),
        });
      });

      expect(screen.getByTestId("voice-issue-reason")).toHaveTextContent(
        "Повтор через 8 с",
      );
      expect(vi.getTimerCount()).toBe(1);
      act(() => {
        vi.advanceTimersByTime(3000);
      });
      expect(screen.getByTestId("voice-issue-reason")).toHaveTextContent(
        "Повтор через 5 с",
      );
    } finally {
      vi.useRealTimers();
    }
  });

  it("shows retrying without a timer for a zero delay and clears the old timer", () => {
    vi.useFakeTimers();
    try {
      renderBar(ptt, {
        media: "reconnecting",
        mediaIssue: issue("timeout", 4000, 2),
      });
      expect(vi.getTimerCount()).toBe(1);

      act(() => {
        useVoiceStore.setState({
          state: voiceState(ptt, {
            media: "reconnecting",
            mediaIssue: issue("timeout", 0, 2),
          }),
        });
      });

      expect(screen.getByTestId("voice-issue-reason")).toHaveTextContent(
        "Подключаемся…",
      );
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("clears the countdown timer on unmount", () => {
    vi.useFakeTimers();
    try {
      const { unmount } = renderBar(ptt, {
        media: "reconnecting",
        mediaIssue: issue("timeout", 4000, 2),
      });
      expect(vi.getTimerCount()).toBe(1);

      unmount();
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("offers both default recovery and saved output re-apply in a mixed state", async () => {
    const user = userEvent.setup();
    const settings = structuredClone(fixtureSettings);
    settings.voice.inputDevice = "unplugged-mic";
    settings.voice.outputDevice = "usb-out";
    useSettingsStore.setState({ settings, loaded: true, error: null });
    const update = vi
      .spyOn(coreApi, "updateSettings")
      .mockImplementation(async (next) => next);
    const setOutput = vi
      .spyOn(coreApi, "setVoiceOutputDevice")
      .mockResolvedValue();
    const devices = {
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
          id: "fixture-speakers",
          name: "Speakers",
          isDefault: true,
          channels: 2,
          sampleRate: 48_000,
          sampleFormat: "F32",
        },
        {
          id: "usb-out",
          name: "USB Headset",
          isDefault: false,
          channels: 2,
          sampleRate: 48_000,
          sampleFormat: "F32",
        },
      ],
      defaultInput: "fixture-mic",
      defaultOutput: "fixture-speakers",
    };
    vi.spyOn(coreApi, "getVoiceDevices").mockResolvedValue(devices);
    vi.spyOn(coreApi, "getVoiceState").mockResolvedValue(
      voiceState(ptt, {
        inputDevice: "fixture-mic",
        outputDevice: "usb-out",
      }),
    );
    useVoiceStore.setState({
      state: voiceState(ptt, {
        inputDevice: "fixture-mic",
        outputDevice: "fixture-speakers",
      }),
      levels: null,
      stats: null,
      previousStats: null,
      devices,
    });
    render(
      <TooltipProvider>
        <ControlBar />
      </TooltipProvider>,
    );

    const useDefault = screen.getByTestId("control-device-use-default");
    const apply = screen.getByTestId("control-device-apply");
    expect(useDefault).toBeEnabled();
    expect(apply).toBeEnabled();

    await user.click(apply);
    expect(setOutput).toHaveBeenCalledWith("usb-out");
    await waitFor(() =>
      expect(
        screen.queryByTestId("control-device-apply"),
      ).not.toBeInTheDocument(),
    );

    await user.click(useDefault);
    expect(update).toHaveBeenCalled();
    expect(useSettingsStore.getState().settings?.voice.inputDevice).toBeNull();
    // The healthy saved output selection stays intact.
    expect(useSettingsStore.getState().settings?.voice.outputDevice).toBe(
      "usb-out",
    );
  });

  it("does not claim a connected voice channel while reconnecting or attached to another room", () => {
    useCoreStore.setState((store) =>
      store.state
        ? {
            state: {
              ...store.state,
              connection: "reconnecting",
            },
          }
        : store,
    );
    renderBar(ptt, { media: "connected", channelId: 3 });

    expect(screen.queryByText("Голосовой канал")).not.toBeInTheDocument();
  });

  it("shows compact device fallback feedback and recovers unavailable devices in one click without auto-switching", async () => {
    const user = userEvent.setup();
    const settings = structuredClone(fixtureSettings);
    settings.voice.inputDevice = "unplugged-usb-mic";
    settings.voice.outputDevice = "fixture-headphones";
    useSettingsStore.setState({ settings, loaded: true, error: null });
    const update = vi
      .spyOn(coreApi, "updateSettings")
      .mockImplementation(async (next) => next);

    useVoiceStore.setState({
      state: voiceState(ptt, {
        inputDevice: "fixture-mic",
        outputDevice: "fixture-headphones",
      }),
      levels: null,
      stats: null,
      previousStats: null,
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
    render(
      <TooltipProvider>
        <ControlBar />
      </TooltipProvider>,
    );

    // No auto-switch: saved unavailable device stays intact until user acts.
    expect(update).not.toHaveBeenCalled();
    expect(screen.getByTestId("control-device-issue-title")).toHaveTextContent(
      "Микрофон недоступен",
    );
    expect(screen.getByTestId("control-device-issue-detail")).toHaveTextContent(
      "Сейчас используется: Built-in Mic",
    );

    await user.click(screen.getByTestId("control-device-use-default"));

    expect(update).toHaveBeenCalledTimes(1);
    expect(useSettingsStore.getState().settings?.voice.inputDevice).toBeNull();
    // Healthy saved output device is preserved untouched.
    expect(useSettingsStore.getState().settings?.voice.outputDevice).toBe(
      "fixture-headphones",
    );
    expect(screen.queryByTestId("control-device-issue")).toBeNull();
  });

  it("opens audio settings from the device issue banner and lets a reconnected saved device be re-applied", async () => {
    const user = userEvent.setup();
    const settings = structuredClone(fixtureSettings);
    settings.voice.inputDevice = "usb-mic";
    settings.voice.outputDevice = null;
    useSettingsStore.setState({ settings, loaded: true, error: null });
    const setInput = vi
      .spyOn(coreApi, "setVoiceInputDevice")
      .mockResolvedValue();
    const devices = {
      inputs: [
        {
          id: "fixture-mic",
          name: "Built-in Mic",
          isDefault: true,
          channels: 1,
          sampleRate: 48_000,
          sampleFormat: "F32",
        },
        {
          id: "usb-mic",
          name: "USB Mic",
          isDefault: false,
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
    };
    vi.spyOn(coreApi, "getVoiceDevices").mockResolvedValue(devices);
    vi.spyOn(coreApi, "getVoiceState").mockResolvedValue(
      voiceState(ptt, { inputDevice: "usb-mic" }),
    );
    useVoiceStore.setState({
      state: voiceState(ptt, { inputDevice: "fixture-mic" }),
      levels: null,
      stats: null,
      previousStats: null,
      devices,
    });
    render(
      <TooltipProvider>
        <ControlBar />
      </TooltipProvider>,
    );

    await user.click(screen.getByTestId("control-device-settings"));
    expect(useAppStore.getState().settingsOpen).toBe(true);
    expect(useAppStore.getState().settingsSection).toBe("voice");

    await user.click(screen.getByTestId("control-device-apply"));
    expect(setInput).toHaveBeenCalledWith("usb-mic");
  });
});
