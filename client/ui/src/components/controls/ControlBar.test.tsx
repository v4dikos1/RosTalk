import { act, render, screen } from "@testing-library/react";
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
});
