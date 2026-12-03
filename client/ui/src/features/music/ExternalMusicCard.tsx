import { Copy, Loader2, Music2, Pause, Play, Square, Volume2, VolumeX } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";

import { Button } from "@/components/ui/button";
import { Slider } from "@/components/ui/slider";
import { coreApi } from "@/core";
import { useCoreStore } from "@/store/coreStore";
import { useSettingsStore } from "@/store/settingsStore";
import { useVoiceStore } from "@/store/voiceStore";

import type { MusicCardProps } from "./MusicCard";

/** The gateway participant is the same in every room, so its volume key is fixed. */
const MUSIC_IDENTITY = "music";
/** How long the music stays ducked after the last speaker. */
const UNDUCK_DELAY_MS = 600;

/** Formats milliseconds as m:ss (or h:mm:ss above an hour). */
function formatPosition(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = total % 60;
  const two = (value: number) => String(value).padStart(2, "0");
  return hours > 0 ? `${hours}:${two(minutes)}:${two(seconds)}` : `${minutes}:${two(seconds)}`;
}

/**
 * "Now playing" card of a track an external gateway publishes into the voice
 * room (stage P45).
 *
 * There is no widget here: the audio arrives as the hidden "music" participant
 * of the media room, so the card owns the local volume (the mixer applies it to
 * that identity) and the shared transport controls. Nothing in this component
 * talks to the network; the server and its gateway resolved the link.
 */
export function ExternalMusicCard({
  channel,
  speakingUserIds,
  canStop,
}: MusicCardProps) {
  const { t } = useTranslation();
  const state = useCoreStore((store) => store.state);
  const settings = useSettingsStore((store) => store.settings);
  const voice = useVoiceStore((store) => store.state);
  const music = channel.music;
  const [muted, setMuted] = useState(false);
  const [ducked, setDucked] = useState(false);
  const [copied, setCopied] = useState(false);
  const [draftMs, setDraftMs] = useState<number | null>(null);
  // Seconds elapsed since the last server frame. The counter is keyed by the
  // frame position: a pause, resume, seek or a metadata update restarts it
  // from zero without an extra render pass, and a paused track never advances.
  const [clock, setClock] = useState({ base: music?.positionMs ?? 0, seconds: 0 });
  const seconds = clock.base === (music?.positionMs ?? 0) ? clock.seconds : 0;
  useEffect(() => {
    const base = music?.positionMs ?? 0;
    const timer = window.setInterval(
      () =>
        setClock((previous) => ({
          base,
          seconds: (previous.base === base ? previous.seconds : 0) + 1,
        })),
      1_000,
    );
    return () => window.clearInterval(timer);
  }, [music?.positionMs]);

  const selfId = state?.selfUserId ?? 0;
  const starter =
    state?.users.find((user) => user.id === music?.startedBy) ??
    state?.members.find((member) => member.id === music?.startedBy) ??
    null;
  const starterName = starter?.nickname || t("music.startedByUnknown");
  const volume = settings?.voice.music?.volume ?? 70;
  const ducking = settings?.voice.music?.ducking ?? true;
  const self = state?.users.find((user) => user.id === selfId);
  const deafened =
    voice?.deafened === true ||
    self?.voice.selfDeafened === true ||
    self?.voice.serverDeafened === true;
  // The listener's own microphone must not duck the music: with speakers it
  // picks up the music itself and the duck/unduck becomes an audible pump.
  const someoneSpeaking = [...speakingUserIds].some((id) => id !== selfId);

  // Duck while somebody speaks, restore after a short pause, like the widget.
  useEffect(() => {
    if (ducked === someoneSpeaking) {
      return;
    }
    const timer = window.setTimeout(
      () => setDucked(someoneSpeaking),
      someoneSpeaking ? 0 : UNDUCK_DELAY_MS,
    );
    return () => window.clearTimeout(timer);
  }, [someoneSpeaking, ducked]);

  const effective = deafened
    ? 0
    : muted
      ? 0
      : Math.round(volume * (ducking && ducked ? 0.4 : 1));
  useEffect(() => {
    // The gateway track can be subscribed after the card appears, and the
    // engine stores the level on the live mixer track. Re-applying a few times
    // covers that window without an engine-side preference map for a bot.
    const apply = () => {
      void coreApi
        .setVoiceParticipantVolume(MUSIC_IDENTITY, effective / 100)
        .catch(() => {});
    };
    apply();
    const timer = window.setInterval(apply, 2_000);
    return () => window.clearInterval(timer);
  }, [effective]);

  const elapsedMs =
    music === null
      ? 0
      : music.paused
        ? music.positionMs
        : music.positionMs + seconds * 1_000;
  const durationMs = music?.durationMs ?? 0;
  const positionMs =
    durationMs > 0 ? Math.min(elapsedMs, durationMs) : Math.max(0, elapsedMs);
  const shownMs = draftMs ?? positionMs;

  const changeVolume = useCallback(
    (next: number) => {
      const current = settings?.voice.music ?? {
        volume: 70,
        ducking: true,
        listenerConsent: "unset",
      };
      void useSettingsStore.getState().updateVoice({
        music: { ...current, volume: next },
      });
    },
    [settings],
  );

  function send(action: "pause" | "resume" | "stop") {
    void coreApi
      .setChannelMusic({ action, positionMs: Math.round(positionMs) })
      .catch(() => {});
  }

  function seek(position: number) {
    setDraftMs(null);
    void coreApi
      .setChannelMusic({ action: "seek", positionMs: Math.max(0, Math.round(position)) })
      .catch(() => {});
  }

  async function copyLink() {
    if (music === null) {
      return;
    }
    try {
      await navigator.clipboard.writeText(music.url);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1_500);
    } catch {
      // A refused clipboard does not affect playback.
    }
  }

  if (music === null) {
    return null;
  }

  const title = music.title || t("music.external.untitled");
  const author = music.author || t("music.external.unknownAuthor");

  return (
    <section
      data-testid="music-card"
      data-provider="external"
      aria-live="polite"
      className="motion-safe:transition-opacity motion-safe:duration-150 motion-reduce:transition-none shrink-0 border-b border-border bg-raised/40 px-4 py-2"
    >
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
        <div className="flex min-w-0 flex-1 items-center gap-2 text-[12px] text-muted">
          <Music2 className="size-3.5 shrink-0 text-faint" aria-hidden />
          <span className="min-w-0 truncate font-medium text-foreground" data-testid="music-title">
            {title}
          </span>
          <span className="min-w-0 truncate" data-testid="music-author">
            {author}
          </span>
          <span className="min-w-0 truncate" data-testid="music-started-by">
            {t("music.startedBy", { name: starterName })}
          </span>
          {music.title === "" ? (
            <Loader2
              className="size-3 shrink-0 animate-spin text-faint"
              aria-label={t("music.external.loading")}
            />
          ) : null}
        </div>

        <div className="flex shrink-0 flex-wrap items-center justify-end gap-1.5">
          {canStop ? (
            <Button
              size="icon-sm"
              variant="ghost"
              aria-label={music.paused ? t("music.resume") : t("music.pause")}
              title={music.paused ? t("music.resume") : t("music.pause")}
              onClick={() => send(music.paused ? "resume" : "pause")}
              data-testid="music-pause"
            >
              {music.paused ? (
                <Play className="size-4" aria-hidden />
              ) : (
                <Pause className="size-4" aria-hidden />
              )}
            </Button>
          ) : null}

          <Button
            size="icon-sm"
            variant="ghost"
            aria-label={muted ? t("music.unmute") : t("music.mute")}
            title={muted ? t("music.unmute") : t("music.mute")}
            aria-pressed={muted}
            onClick={() => setMuted((value) => !value)}
            data-testid="music-mute"
          >
            {muted || effective === 0 ? (
              <VolumeX className="size-4" aria-hidden />
            ) : (
              <Volume2 className="size-4" aria-hidden />
            )}
          </Button>

          <Slider
            className="w-24"
            min={0}
            max={100}
            step={5}
            value={volume}
            aria-label={t("music.volume")}
            data-testid="music-volume"
            onChange={(event) => changeVolume(Number(event.target.value))}
          />
          <span className="w-9 text-right text-[11px] tabular-nums text-muted">
            {volume}%
          </span>

          <Button
            size="icon-sm"
            variant="ghost"
            aria-label={copied ? t("music.copied") : t("music.copyLink")}
            title={copied ? t("music.copied") : t("music.copyLink")}
            onClick={() => void copyLink()}
            data-testid="music-copy"
          >
            <Copy className="size-4" aria-hidden />
          </Button>

          {canStop ? (
            <Button
              size="sm"
              variant="danger"
              onClick={() => send("stop")}
              data-testid="music-stop"
            >
              <Square className="size-3.5" aria-hidden />
              {t("music.stop")}
            </Button>
          ) : null}
        </div>
      </div>

      {durationMs > 0 ? (
        <div className="mt-1.5 flex items-center gap-2 text-[11px] tabular-nums text-muted">
          <span data-testid="music-position">{formatPosition(shownMs)}</span>
          <Slider
            className="min-w-0 flex-1"
            min={0}
            max={Math.round(durationMs / 1000)}
            step={1}
            value={Math.round(shownMs / 1000)}
            aria-label={t("music.seek")}
            data-testid="music-seek"
            disabled={!canStop}
            onChange={(event) => setDraftMs(Number(event.target.value) * 1_000)}
            onPointerUp={() => {
              if (draftMs !== null && canStop) {
                seek(draftMs);
              }
            }}
            onKeyUp={() => {
              if (draftMs !== null && canStop) {
                seek(draftMs);
              }
            }}
          />
          <span>{formatPosition(durationMs)}</span>
        </div>
      ) : (
        <p className="mt-1 text-[11px] text-faint" data-testid="music-external-hint">
          {t("music.external.serverPlayback")}
        </p>
      )}
    </section>
  );
}
