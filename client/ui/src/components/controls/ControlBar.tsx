import { AlertTriangle, LogIn, RefreshCw, SlidersHorizontal } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { VoiceControls } from "./VoiceControls";
import { QualityIndicator } from "@/components/common/QualityIndicator";
import { ProfileMenu } from "@/components/layout/ProfileMenu";
import { Button } from "@/components/ui/button";
import { coreApi } from "@/core";
import type { MediaIssue, MediaIssueKind } from "@/core/api";
import {
  describeAudioDeviceIssue,
  summarizeAudioDevices,
  type AudioDeviceSummary,
} from "@/lib/audioDevices";
import { joinVoiceChannel } from "@/lib/channels";
import { qualityFor } from "@/lib/quality";
import { useAppStore } from "@/store/appStore";
import { runCoreAction, useCoreStore } from "@/store/coreStore";
import { useSettingsStore } from "@/store/settingsStore";
import { useVoiceStore } from "@/store/voiceStore";

const ISSUE_REASON: Record<MediaIssueKind, string> = {
  unreachable: "controls.voiceIssueKind.unreachable",
  timeout: "controls.voiceIssueKind.timeout",
  certificateChanged: "controls.voiceIssueKind.certificateChanged",
  rejected: "controls.voiceIssueKind.rejected",
  removed: "controls.voiceIssueKind.removed",
  sessionElsewhere: "controls.voiceIssueKind.sessionElsewhere",
  unknown: "controls.voiceIssueKind.unknown",
};

/**
 * Seconds left before the engine retries, counted down locally: the engine
 * reports the delay once per attempt, not every second.
 */
function IssueCountdown({ retryInMs }: { retryInMs: number }) {
  const { t } = useTranslation();
  const [remaining, setRemaining] = useState(() =>
    retryInMs <= 0 ? 0 : Math.ceil(retryInMs / 1000),
  );

  useEffect(() => {
    if (retryInMs <= 0) {
      return;
    }
    const timer = window.setInterval(() => {
      setRemaining((current) => {
        if (current <= 1) {
          window.clearInterval(timer);
          return 0;
        }
        return current - 1;
      });
    }, 1000);
    return () => window.clearInterval(timer);
  }, [retryInMs]);

  return (
    <span className="tabular-nums">
      {remaining > 0
        ? t("controls.voiceIssueRetryIn", { seconds: remaining })
        : t("controls.voiceIssueRetrying")}
    </span>
  );
}

/**
 * The media problem in the middle of the bar: the cause, the countdown and,
 * once the engine has used every attempt, a manual connect.
 *
 * The click goes through `joinVoiceChannel` on the own channel: the core turns
 * a join of the channel the user already sits in into a media credential
 * request, so there is no separate IPC for "reconnect" (P40 A5).
 */
function VoiceIssue({
  issue,
  channelId,
}: {
  issue: MediaIssue;
  channelId: number;
}) {
  const { t } = useTranslation();
  const gaveUp = issue.retryInMs == null;
  const [reconnecting, setReconnecting] = useState(false);
  const reconnectingRef = useRef(false);

  async function reconnect() {
    if (reconnectingRef.current || channelId <= 0) {
      return;
    }
    reconnectingRef.current = true;
    setReconnecting(true);
    try {
      await joinVoiceChannel(channelId);
    } finally {
      reconnectingRef.current = false;
      setReconnecting(false);
    }
  }

  return (
    <div
      data-testid="voice-issue"
      className="flex min-w-0 max-w-full items-center gap-2 rounded-md border border-warning/30 bg-warning/10 px-2.5 py-1"
    >
      <AlertTriangle className="size-3.5 shrink-0 text-warning" aria-hidden />
      <div className="min-w-0">
        <p
          role="status"
          data-testid="voice-issue-title"
          className="truncate text-[12px] font-medium text-foreground"
        >
          {t(
            gaveUp ? "controls.voiceIssueGaveUp" : "controls.voiceIssueTitle",
          )}
        </p>
        <p
          data-testid="voice-issue-reason"
          className="truncate text-[11px] text-muted"
        >
          {t(ISSUE_REASON[issue.kind])}
          {issue.retryInMs == null ? null : (
            <>
              <span aria-hidden> · </span>
              <IssueCountdown
                key={`${issue.kind}-${issue.attempt}-${issue.retryInMs}`}
                retryInMs={issue.retryInMs}
              />
            </>
          )}
        </p>
      </div>
      {gaveUp && channelId > 0 ? (
        <Button
          variant="secondary"
          size="xs"
          disabled={reconnecting}
          aria-busy={reconnecting}
          onClick={() => void reconnect()}
          data-testid="voice-issue-connect"
        >
          <RefreshCw className="size-3" aria-hidden />
          {t("controls.voiceConnect")}
        </Button>
      ) : null}
    </div>
  );
}

/**
 * Compact audio device availability and fallback feedback in the centre of the
 * bottom bar, with manual one-click recovery via existing controls.
 */
function DeviceIssue({ summary }: { summary: AudioDeviceSummary }) {
  const { t } = useTranslation();
  const openSettings = useAppStore((app) => app.openSettings);
  const updateVoice = useSettingsStore((store) => store.updateVoice);
  const refreshing = useVoiceStore((voice) => voice.refreshing);
  const [recovering, setRecovering] = useState(false);
  const recoveringRef = useRef(false);
  const message = describeAudioDeviceIssue(summary, t);

  if (!message) {
    return null;
  }

  async function switchToSystemDefault() {
    if (recoveringRef.current || summary.recoverableToDefault.length === 0) {
      return;
    }
    recoveringRef.current = true;
    setRecovering(true);
    try {
      const patch: { inputDevice?: null; outputDevice?: null } = {};
      if (summary.recoverableToDefault.includes("input")) {
        patch.inputDevice = null;
      }
      if (summary.recoverableToDefault.includes("output")) {
        patch.outputDevice = null;
      }
      await updateVoice(patch);
    } finally {
      recoveringRef.current = false;
      setRecovering(false);
    }
  }

  async function reapplySaved() {
    if (recoveringRef.current || summary.reapplyable.length === 0) {
      return;
    }
    recoveringRef.current = true;
    setRecovering(true);
    try {
      if (summary.reapplyable.includes("input") && summary.input.savedId) {
        await runCoreAction(() =>
          coreApi.setVoiceInputDevice(summary.input.savedId),
        );
      }
      if (summary.reapplyable.includes("output") && summary.output.savedId) {
        await runCoreAction(() =>
          coreApi.setVoiceOutputDevice(summary.output.savedId),
        );
      }
      await useVoiceStore.getState().refresh();
    } finally {
      recoveringRef.current = false;
      setRecovering(false);
    }
  }

  return (
    <div
      data-testid="control-device-issue"
      className="flex min-w-0 max-w-full items-center gap-2 rounded-md border border-warning/30 bg-warning/10 px-2.5 py-1"
    >
      <AlertTriangle className="size-3.5 shrink-0 text-warning" aria-hidden />
      <div className="min-w-0">
        <p
          role="status"
          data-testid="control-device-issue-title"
          className="truncate text-[12px] font-medium text-foreground"
        >
          {message.title}
        </p>
        <p
          data-testid="control-device-issue-detail"
          className="truncate text-[11px] text-muted"
        >
          {message.detail}
        </p>
      </div>
      <div className="flex shrink-0 items-center gap-1">
        {summary.recoverableToDefault.length > 0 ? (
          <Button
            variant="secondary"
            size="xs"
            disabled={recovering}
            aria-busy={recovering}
            onClick={() => void switchToSystemDefault()}
            data-testid="control-device-use-default"
          >
            {t("voice.deviceStatus.useDefault")}
          </Button>
        ) : null}
        {summary.reapplyable.length > 0 ? (
          <Button
            variant="secondary"
            size="xs"
            disabled={recovering}
            aria-busy={recovering}
            onClick={() => void reapplySaved()}
            data-testid="control-device-apply"
          >
            {t("voice.deviceStatus.applySelected")}
          </Button>
        ) : null}
        {summary.recoverableToDefault.length === 0 &&
        summary.reapplyable.length === 0 ? (
          <Button
            variant="secondary"
            size="xs"
            disabled={refreshing}
            aria-busy={refreshing}
            onClick={() => void useVoiceStore.getState().refresh()}
            data-testid="control-device-refresh"
          >
            <RefreshCw className="size-3" aria-hidden />
            {t("voice.refresh")}
          </Button>
        ) : null}
        <Button
          variant="ghost"
          size="xs"
          onClick={() => openSettings("voice")}
          data-testid="control-device-settings"
        >
          <SlidersHorizontal className="size-3" aria-hidden />
          {t("voice.deviceStatus.openSettings")}
        </Button>
      </div>
    </div>
  );
}

/**
 * The bottom bar: profile, connection quality and the current voice channel.
 *
 * The voice buttons used to live here too. Stage P26 (ADR 0038) moved them
 * into one group in the sidebar footer, next to the list the user watches;
 * this bar keeps the identity and status and does not repeat the controls.
 *
 * The channel line is only "voice channel" while the media room is really up.
 * A failed, opening or reconnecting room names the phase instead, and a media
 * issue adds its cause and countdown in the middle of the bar (P40 A5).
 */
export function ControlBar({ docked = false }: { docked?: boolean }) {
  const { t } = useTranslation();
  const state = useCoreStore((core) => core.state);
  const openConnect = useAppStore((app) => app.openConnect);
  const voiceState = useVoiceStore((voice) => voice.state);
  const devices = useVoiceStore((voice) => voice.devices);
  const stats = useVoiceStore((voice) => voice.stats);
  const previousStats = useVoiceStore((voice) => voice.previousStats);
  const voiceSettings = useSettingsStore((store) => store.settings?.voice ?? null);

  const connected = state?.connection === "connected";
  const self = state?.users.find((user) => user.id === state.selfUserId);
  const channel = state?.channels.find((item) => item.id === self?.channelId);
  const media = voiceState?.media ?? null;
  const voiceChannelId = voiceState?.channelId ?? 0;
  const liveVoice = connected && voiceChannelId !== 0 && media === "connected";
  const channelMediaConnected =
    connected &&
    media === "connected" &&
    channel != null &&
    voiceChannelId === channel.id;
  const issue = voiceState?.mediaIssue ?? null;
  const deviceSummary = summarizeAudioDevices(voiceSettings, voiceState, devices);
  const issueChannelId = voiceChannelId || channel?.id || 0;
  const connection = qualityFor({
    connection: state?.connection ?? null,
    media,
    voiceChannelId,
    stats,
    previous: previousStats,
  });
  const qualityLabel = !connected
    ? state?.connection === "reconnecting"
      ? t("quality.reconnecting")
      : t("quality.offline")
    : media === "failed"
      ? t("quality.offline")
      : media === "reconnecting"
        ? t("quality.reconnecting")
        : media === "connecting" || (media === "idle" && voiceChannelId !== 0)
          ? t("quality.connecting")
          : t("quality.online");

  return (
    <footer
      data-testid="control-bar"
      className="flex min-h-14 shrink-0 items-end gap-x-3 bg-chrome px-3"
    >
      <div className="flex min-h-14 w-[236px] min-w-0 items-center gap-2.5">
        <ProfileMenu />
      </div>

      <div className="flex min-h-14 min-w-0 flex-1 flex-col items-center justify-center gap-1">
        {docked && connected && <VoiceControls />}
        {!connected ? (
          <Button
            variant="secondary"
            size="sm"
            onClick={() => openConnect()}
            data-testid="control-connect"
          >
            <LogIn className="size-3.5" aria-hidden />
            {t("main.connect")}
          </Button>
        ) : issue ? (
          <VoiceIssue issue={issue} channelId={issueChannelId} />
        ) : deviceSummary.hasIssue ? (
          <DeviceIssue summary={deviceSummary} />
        ) : null}
      </div>

      <div className="flex min-h-14 w-[260px] items-center justify-end gap-3">
        <div className="flex items-center gap-1.5 text-[11px] text-muted">
          <QualityIndicator quality={connection} />
          <span className="tabular-nums">
            {liveVoice && stats?.pingMs != null
              ? t("quality.latency", { ms: Math.round(stats.pingMs) })
              : qualityLabel}
          </span>
        </div>
        <span aria-hidden className="h-6 w-px bg-border" />
        <div className="min-w-0 text-right">
          {channel ? (
            <>
              <p className="truncate text-[12px] font-medium text-foreground">
                {channel.name}
              </p>
              <p className="truncate text-[10px] text-faint">
                {!connected
                  ? state?.connection === "reconnecting"
                    ? t("quality.reconnecting")
                    : t("quality.offline")
                  : channelMediaConnected
                    ? t("controls.connected")
                    : media === "failed"
                      ? t("controls.voiceDown")
                      : media === "reconnecting"
                        ? t("quality.reconnecting")
                        : t("quality.connecting")}
              </p>
            </>
          ) : null}
        </div>
      </div>
    </footer>
  );
}
