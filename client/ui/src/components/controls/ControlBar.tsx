import { AlertTriangle, LogIn, RefreshCw } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";

import { QualityIndicator } from "@/components/common/QualityIndicator";
import { ProfileMenu } from "@/components/layout/ProfileMenu";
import { Button } from "@/components/ui/button";
import type { MediaIssue, MediaIssueKind } from "@/core/api";
import { joinVoiceChannel } from "@/lib/channels";
import { qualityFor } from "@/lib/quality";
import { cn } from "@/lib/utils";
import { useAppStore } from "@/store/appStore";
import { useCoreStore } from "@/store/coreStore";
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
    Math.max(1, Math.ceil(retryInMs / 1000)),
  );

  useEffect(() => {
    const timer = window.setInterval(() => {
      setRemaining((current) => (current > 0 ? current - 1 : 0));
    }, 1000);
    return () => window.clearInterval(timer);
  }, []);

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
          onClick={() => void joinVoiceChannel(channelId)}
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
export function ControlBar({ musicPlayer }: { musicPlayer?: ReactNode }) {
  const { t } = useTranslation();
  const state = useCoreStore((core) => core.state);
  const openConnect = useAppStore((app) => app.openConnect);
  const voiceState = useVoiceStore((voice) => voice.state);
  const stats = useVoiceStore((voice) => voice.stats);
  const previousStats = useVoiceStore((voice) => voice.previousStats);

  const connected = state?.connection === "connected";
  const self = state?.users.find((user) => user.id === state.selfUserId);
  const channel = state?.channels.find((item) => item.id === self?.channelId);
  const media = voiceState?.media ?? null;
  const voiceChannelId = voiceState?.channelId ?? 0;
  const liveVoice = connected && voiceChannelId !== 0 && media === "connected";
  const issue = voiceState?.mediaIssue ?? null;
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
      className={cn(
        "flex min-h-14 shrink-0 items-end gap-x-3 bg-chrome px-3",
        musicPlayer && "max-[760px]:grid max-[760px]:grid-cols-2",
      )}
    >
      <div className={cn("flex min-h-14 w-[236px] min-w-0 items-center gap-2.5", musicPlayer && "max-[760px]:w-auto")}>
        <ProfileMenu />
      </div>

      <div className={cn(
        "flex min-h-14 min-w-0 flex-1 flex-col items-center justify-center gap-1",
        musicPlayer && "max-[760px]:col-span-2 max-[760px]:row-start-1",
      )}>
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
        ) : null}
        {musicPlayer}
      </div>

      <div className={cn("flex min-h-14 w-[260px] items-center justify-end gap-3", musicPlayer && "max-[760px]:w-auto")}>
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
                {media === "connected"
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
