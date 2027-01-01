import {
  AudioLines,
  HeadphoneOff,
  Headphones,
  Keyboard,
  LogOut,
  Mic,
  MicOff,
  VideoOff,
  MonitorOff,
  MonitorUp,
  Radio,
  SlidersHorizontal,
  Undo2,
  Volume1,
} from "lucide-react";
import type { LucideIcon } from "lucide-react";
import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { Button } from "@/components/ui/button";
import { Popover, PopoverAnchor, PopoverContent } from "@/components/ui/popover";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { coreApi } from "@/core";
import type { GateMode } from "@/core/api";
import { rawInputOwnsKey } from "@/hooks/useGlobalHotkeys";
import {
  describeAudioDeviceIssue,
  summarizeAudioDevices,
} from "@/lib/audioDevices";
import { quieter, toggleOutputPreset, useOutputPreset } from "@/lib/audioScenes";
import { leaveVoiceChannel } from "@/lib/channels";
import { formatAccelerator } from "@/lib/settings";
import { cn } from "@/lib/utils";
import { useAppStore } from "@/store/appStore";
import { runCoreAction, useCoreStore } from "@/store/coreStore";
import { useSettingsStore } from "@/store/settingsStore";
import { useStreamStore } from "@/store/streamStore";
import { useVoiceStore } from "@/store/voiceStore";

interface ControlButtonProps {
  icon: LucideIcon;
  label: string;
  /** Extra tooltip line, for example a push-to-talk hook error. */
  hint?: string | undefined;
  active?: boolean;
  disabled?: boolean;
  tone?: "neutral" | "danger" | "accent";
  /** A one-shot action that is destructive at rest, not only when active. */
  destructive?: boolean;
  onClick: () => void;
  testId?: string;
  className?: string;
}

function ControlButton({
  icon: Icon,
  label,
  hint,
  active = false,
  disabled = false,
  tone = "neutral",
  destructive = false,
  onClick,
  testId,
  className,
}: ControlButtonProps) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          type="button"
          aria-label={label}
          aria-pressed={destructive ? undefined : active}
          data-testid={testId}
          disabled={disabled}
          onClick={onClick}
          className={cn(
            "flex size-8 items-center justify-center rounded-md border transition-transform duration-150 active:scale-[0.97]",
            disabled && "cursor-not-allowed opacity-45",
            active
              ? tone === "danger"
                ? "border-danger/50 bg-danger/15 text-danger"
                : tone === "accent"
                  ? "border-accent/60 bg-accent/15 text-accent"
                  : "border-border-strong bg-active text-foreground"
              : destructive
                ? "border-transparent text-danger hover:bg-danger/15 hover:text-danger"
                : "border-transparent text-muted hover:bg-hover hover:text-foreground",
            className,
          )}
        >
          <Icon className="size-4" aria-hidden />
        </button>
      </TooltipTrigger>
      <TooltipContent>
        {hint ? `${label}: ${hint}` : label}
      </TooltipContent>
    </Tooltip>
  );
}

function SoundSettings() {
  const { t } = useTranslation();
  const openSettings = useAppStore((app) => app.openSettings);
  const voiceSettings = useSettingsStore((store) => store.settings?.voice ?? null);
  const voiceState = useVoiceStore((voice) => voice.state);
  const devices = useVoiceStore((voice) => voice.devices);
  const volume = voiceSettings?.outputVolume;
  const { restore, busy, failed } = useOutputPreset();
  const [open, setOpen] = useState(false);
  const anchor = useRef<HTMLButtonElement>(null);
  const undo = restore !== null && volume === quieter(restore);
  const next = undo ? restore : quieter(volume ?? 0);
  const ActionIcon = undo ? Undo2 : Volume1;
  const hint = t("controls.scenes.hint");
  const deviceSummary = summarizeAudioDevices(voiceSettings, voiceState, devices);
  const deviceIssue = describeAudioDeviceIssue(deviceSummary, t);
  const description = deviceIssue ? `${deviceIssue.title}. ${hint}` : hint;

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <Tooltip>
        <TooltipTrigger asChild>
          <PopoverAnchor asChild>
            <button
              ref={anchor}
              type="button"
              data-testid="control-sound-settings"
              aria-label={t("controls.soundSettings")}
              aria-description={description}
              aria-keyshortcuts="Shift+F10"
              aria-haspopup="dialog"
              aria-expanded={open}
              onClick={() => openSettings("voice")}
              onContextMenu={(event) => {
                event.preventDefault();
                event.stopPropagation();
                setOpen(true);
              }}
              onKeyDown={(event) => {
                if (event.defaultPrevented || event.nativeEvent.isComposing) return;
                if (event.key === "ContextMenu" || (event.shiftKey && event.key === "F10")) {
                  event.preventDefault();
                  if (!rawInputOwnsKey(event.nativeEvent)) setOpen(true);
                }
              }}
              className={cn(
                "relative flex size-8 items-center justify-center rounded-md border transition-transform duration-150 active:scale-[0.97]",
                undo
                  ? "border-accent/60 bg-accent/15 text-accent"
                  : deviceIssue
                    ? "border-warning/50 bg-warning/10 text-warning hover:bg-warning/15"
                    : "border-transparent text-muted hover:bg-hover hover:text-foreground",
              )}
            >
              <SlidersHorizontal className="size-4" aria-hidden />
              {deviceIssue ? (
                <span
                  aria-hidden
                  data-testid="device-status-dot"
                  className="pointer-events-none absolute right-1 top-1 size-1.5 rounded-full bg-warning"
                />
              ) : null}
            </button>
          </PopoverAnchor>
        </TooltipTrigger>
        <TooltipContent>
          {t("controls.soundSettings")}
          {deviceIssue ? (
            <span className="block text-warning">{deviceIssue.title}</span>
          ) : null}
          <span className="block text-muted">{hint}</span>
        </TooltipContent>
      </Tooltip>
      <PopoverContent
        aria-label={t("voice.outputVolume")}
        side="top"
        align="center"
        className="w-60 space-y-2 p-3"
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          if (document.activeElement === document.body) anchor.current?.focus();
        }}
      >
        <div className="flex items-center justify-between text-xs font-medium">
          {t("voice.outputVolume")}
          <span role="status" className="tabular-nums">
            {volume === undefined ? "—" : `${volume}%`}
          </span>
        </div>
        <p className="text-[11px] text-muted">{t("controls.scenes.scope")}</p>
        <Button
          variant="secondary"
          size="sm"
          className="w-full"
          aria-busy={busy}
          aria-disabled={busy || volume === undefined || volume === next}
          disabled={volume === undefined || (!busy && volume === next)}
          onClick={() => void toggleOutputPreset()}
        >
          <ActionIcon className="size-3.5" aria-hidden />
          {volume === next
            ? t("controls.scenes.minimum")
            : t(undo ? "controls.scenes.restore" : "controls.scenes.reduce", { volume: next })}
        </Button>
        {failed && <p role="alert" className="text-xs text-danger">{t("controls.scenes.error")}</p>}
      </PopoverContent>
    </Popover>
  );
}

/**
 * The single voice group of stage P26 (ADR 0038).
 *
 * Microphone, transmission mode, sound, screen sharing and sound settings
 * live together in the sidebar footer. Since P33 leaving is the last control
 * of the same row: the same size, tooltip and spacing as the others, with the
 * destructive accent at rest. It stays in place outside a voice channel and
 * while the request is in flight, disabled instead of disappearing. Leaving
 * asks the core, which knows the voice channel the user is actually connected
 * to — not the channel currently open in the centre pane (playtest-2,
 * complaints 14–15).
 */
export function VoiceControls({ className }: { className?: string }) {
  const { t } = useTranslation();
  const state = useCoreStore((core) => core.state);
  const voiceState = useVoiceStore((voice) => voice.state);
  const activationThreshold = useSettingsStore(
    (store) => store.settings?.voice.activationThresholdDb ?? -45,
  );
  const openStreamDialog = useAppStore((app) => app.openStreamDialog);
  const camera = useStreamStore((stream) => stream.local.camera);
  const streaming = useStreamStore((stream) => stream.local.streaming);
  const [gateOpen, setGateOpen] = useState(false);
  const [leaving, setLeaving] = useState(false);

  const connected = state?.connection === "connected";
  const self = state?.users.find((user) => user.id === state.selfUserId);
  const micMuted =
    self?.voice.selfMuted === true || self?.voice.serverMuted === true;
  const soundMuted =
    self?.voice.selfDeafened === true || self?.voice.serverDeafened === true;
  const presenceChannel = state?.channels.find(
    (item) => item.id === self?.channelId,
  );
  const idleChannel = presenceChannel?.afk === true;
  const engineChannelId = voiceState?.channelId ?? 0;
  const activeChannelId =
    engineChannelId > 0 ? engineChannelId : (self?.channelId ?? 0);
  const voiceChannel = state?.channels.find(
    (item) => item.id === activeChannelId,
  );
  const inVoice = activeChannelId > 0;

  const gate: GateMode = voiceState?.gate ?? {
    mode: "voiceActivation",
    threshold_db: -45,
    hold_ms: 300,
  };
  const ptt = voiceState?.pushToTalk ?? null;
  const pttMode = gate.mode === "pushToTalk";
  // "unknown" is the first few milliseconds before the shell reports the hook.
  const pttBroken =
    pttMode && (ptt?.hook === "unavailable" || ptt?.hook === "unsupported");
  const gateIcon =
    gate.mode === "pushToTalk"
      ? Keyboard
      : gate.mode === "continuous"
        ? Radio
        : AudioLines;
  const bindingLabel = formatAccelerator(
    ptt?.binding ?? "",
    t("controls.mouseSideButton"),
  );
  const gateLabel = pttMode
    ? pttBroken
      ? t("controls.pttUnavailable")
      : t("controls.pttBinding", { binding: bindingLabel })
    : t(`controls.gate.${gate.mode}`);
  const threshold = gate.mode === "voiceActivation" ? gate.threshold_db : null;
  const leaveLabel = voiceChannel
    ? t("controls.leaveHint", { channel: voiceChannel.name })
    : t("channel.leave");

  async function chooseGate(mode: GateMode["mode"]) {
    setGateOpen(false);
    const next: GateMode =
      mode === "voiceActivation"
        ? {
            mode: "voiceActivation",
            threshold_db: threshold ?? activationThreshold,
            hold_ms: 300,
          }
        : { mode };
    // Route through settingsStore so the dedicated IPC is serialized with
    // full settings writes and the mirror follows the persisted gate.
    await runCoreAction(() => useSettingsStore.getState().setGate(next));
  }

  async function leave() {
    if (!inVoice || leaving) {
      return;
    }
    setLeaving(true);
    try {
      await leaveVoiceChannel();
    } finally {
      setLeaving(false);
    }
  }

  return (
    <div
      role="group"
      aria-label={t("controls.voiceGroup")}
      data-testid="voice-controls"
      className={cn(
        "rounded-md border border-border bg-surface p-1.5",
        className,
      )}
    >
      <div
        data-testid="voice-control-row"
        className="flex items-center gap-1"
      >
        <ControlButton
          icon={micMuted ? MicOff : Mic}
          label={
            idleChannel
              ? t("controls.micIdle")
              : micMuted
                ? t("controls.micOff")
                : t("controls.micOn")
          }
          active={micMuted}
          disabled={!connected || self?.voice.serverMuted === true || idleChannel}
          tone="danger"
          onClick={() =>
            void runCoreAction(() =>
              coreApi.toggleVoiceState("mute"),
            )
          }
          testId="control-mic"
        />

        <DropdownMenu open={gateOpen} onOpenChange={setGateOpen}>
          <Tooltip>
            <TooltipTrigger asChild>
              <DropdownMenuTrigger asChild>
                <button
                  type="button"
                  aria-label={gateLabel}
                  data-testid="control-gate"
                  className={cn(
                    "flex size-8 items-center justify-center rounded-md border transition-transform duration-150 active:scale-[0.97]",
                    gate.mode !== "voiceActivation"
                      ? "border-border-strong bg-active text-foreground"
                      : "border-transparent text-muted hover:bg-hover hover:text-foreground",
                    gateOpen && "bg-active text-foreground",
                  )}
                >
                  <GateIcon icon={gateIcon} />
                </button>
              </DropdownMenuTrigger>
            </TooltipTrigger>
            <TooltipContent>
              {t("controls.gateTooltip", {
                mode: t(`controls.gate.${gate.mode}`),
                threshold:
                  threshold === null
                    ? t("controls.gateNoThreshold")
                    : `${threshold} dB`,
              })}
              {pttBroken && ptt?.error ? (
                <span className="mt-1 block text-[11px] text-danger">
                  {ptt.error}
                </span>
              ) : null}
            </TooltipContent>
          </Tooltip>
          <DropdownMenuContent
            role="menu"
            aria-label={t("voice.mode")}
            data-testid="gate-menu"
            side="top"
            align="start"
            className="w-60"
          >
            <DropdownMenuLabel>{t("voice.mode")}</DropdownMenuLabel>
            <DropdownMenuRadioGroup
              value={gate.mode}
              onValueChange={(value) => chooseGate(value as GateMode["mode"])}
            >
              {(["voiceActivation", "pushToTalk", "continuous"] as const).map(
                (mode) => (
                  <DropdownMenuRadioItem
                    key={mode}
                    value={mode}
                    data-testid={`gate-option-${mode}`}
                    className="py-1.5"
                  >
                    <span className="min-w-0 flex-1">
                      {t(`controls.gate.${mode}`)}
                    </span>
                    {mode === "voiceActivation" ? (
                      <span className="shrink-0 text-[10px] tabular-nums text-faint">
                        {threshold ?? activationThreshold} dB
                      </span>
                    ) : null}
                  </DropdownMenuRadioItem>
                ),
              )}
            </DropdownMenuRadioGroup>
          </DropdownMenuContent>
        </DropdownMenu>

        <ControlButton
          icon={soundMuted ? HeadphoneOff : Headphones}
          label={soundMuted ? t("controls.soundOff") : t("controls.soundOn")}
          hint={t("controls.soundHint")}
          active={soundMuted}
          disabled={!connected || self?.voice.serverDeafened === true}
          tone="danger"
          onClick={() =>
            void runCoreAction(() =>
              coreApi.toggleVoiceState("deafen"),
            )
          }
          testId="control-sound"
        />
        <ControlButton
          icon={camera ? VideoOff : streaming ? MonitorOff : MonitorUp}
          label={
            camera ? t("streams.stopCamera") : streaming ? t("controls.screenOn") : t("controls.screenOff")
          }
          active={streaming}
          disabled={!connected || !inVoice}
          tone="accent"
          onClick={() => {
            if (streaming) {
              void useStreamStore.getState().stop();
            } else {
              openStreamDialog();
            }
          }}
          testId="control-share"
        />
        <SoundSettings />

        <span
          aria-hidden
          data-testid="voice-divider"
          className="mx-1 h-6 w-px shrink-0 bg-border"
        />
        <ControlButton
          icon={LogOut}
          label={leaveLabel}
          destructive
          disabled={!inVoice || leaving}
          className="ml-auto"
          onClick={() => void leave()}
          testId="control-leave"
        />
      </div>
    </div>
  );
}

function GateIcon({ icon: Icon }: { icon: LucideIcon }) {
  return <Icon className="size-4" aria-hidden />;
}
