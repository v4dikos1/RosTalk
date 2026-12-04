import {
  Copy,
  ListMusic,
  Loader2,
  Music2,
  Play,
  Square,
  Volume2,
  VolumeX,
} from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { Button } from "@/components/ui/button";
import { Slider } from "@/components/ui/slider";
import { coreApi } from "@/core";
import type { ChannelMusicView, ChannelView, MusicConsent } from "@/core/api";
import { canStartMusicInChannel } from "@/lib/musicAccess";
import { MUSIC_SEEK_THRESHOLD_MS, musicPositionAt, syncMusic } from "@/lib/musicSync";
import { useAppStore } from "@/store/appStore";
import { useCoreStore } from "@/store/coreStore";
import {
  useMusicStore,
  widgetVolume,
  type MusicErrorKind,
  type MusicWidgetEvent,
} from "@/store/music";
import { useSettingsStore } from "@/store/settingsStore";
import { useVoiceStore } from "@/store/voiceStore";

import { ExternalMusicCard } from "./ExternalMusicCard";
import { useMusicWidget } from "./useMusicWidget";

/** Time the widget gets to start playback before the listener gets a button. */
const AUTOPLAY_CHECK_MS = 4_000;
const PLAYER_LOAD_TIMEOUT_MS = 12_000;
const RESYNC_INTERVAL_MS = 10_000;
/** Ignore widget events caused by our own command for this long. */
const COMMAND_ECHO_MS = 800;
/** The widget command whose echo is currently expected. */
type MusicCommandEcho = "play" | "pause";
/** No animation while reduced motion is requested: the class pair does it. */
const CARD_MOTION =
  "motion-safe:transition-opacity motion-safe:duration-150 motion-reduce:transition-none";

export interface MusicCardProps {
  channel: ChannelView;
  /** Users the voice engine currently reports as speaking in this channel. */
  speakingUserIds: ReadonlySet<number>;
  /** The caller started the track or may moderate it. */
  canStop: boolean;
}

function errorKey(kind: MusicErrorKind): string {
  switch (kind) {
    case "network":
      return "music.card.network";
    case "widget":
      return "music.card.widget";
    case "unavailable":
      return "music.card.unavailable";
  }
}

/**
 * "Now playing" card of the shared track (stage P41).
 *
 * The SoundCloud widget is the visible attribution: this component never draws
 * its own title, author or logo. It only adds the starter's name and local
 * controls (volume, mute, copy, stop). The iframe is 166 px tall and stays in
 * normal flow so the widget is never overlapped or made transparent.
 */
function SoundCloudMusicCard({
  channel,
  speakingUserIds,
  canStop,
}: MusicCardProps) {
  const { t } = useTranslation();
  const state = useCoreStore((store) => store.state);
  const settings = useSettingsStore((store) => store.settings);
  const voice = useVoiceStore((store) => store.state);
  const error = useMusicStore((store) => store.error);
  const needsClick = useMusicStore((store) => store.needsClick);
  const localMuted = useMusicStore((store) => store.localMuted);
  const localPositionMs = useMusicStore((store) => store.localPositionMs);
  const permalink = useMusicStore((store) => store.permalink);

  const [ducked, setDucked] = useState(false);
  const [copied, setCopied] = useState(false);
  const [attempt, setAttempt] = useState(0);
  // The disclosure is shown before the first external request; a declined
  // answer keeps the card hidden behind an explicit enable button (stage P41).
  const [asking, setAsking] = useState(false);
  const consent: MusicConsent =
    settings?.voice.music?.listenerConsent ?? "unset";
  const mayLoad = consent === "accepted";
  const showDisclosure = !mayLoad && (consent === "unset" || asking);
  const showHidden = !mayLoad && !showDisclosure;

  const music = channel.music;
  const trackUrl = music?.url ?? null;
  const trackId = music?.trackId ?? 0;
  const frameKey = JSON.stringify([channel.id, trackUrl, trackId, attempt]);
  const selfId = state?.selfUserId ?? 0;
  const starter =
    state?.users.find((user) => user.id === music?.startedBy) ??
    state?.members.find((member) => member.id === music?.startedBy) ??
    null;
  const starterName = starter?.nickname || t("music.startedByUnknown");
  const isStarter = music !== null && music.startedBy === selfId;
  const volume = settings?.voice.music?.volume ?? 70;
  const ducking = settings?.voice.music?.ducking ?? true;
  const self = state?.users.find((user) => user.id === selfId);
  const channelPermissions =
    state?.permissions?.channels.find((entry) => entry.channelId === channel.id)
      ?.permissions ??
    state?.permissions?.server ??
    [];
  // The queue belongs to the room, not to the starter: anyone in the voice
  // channel with the stream right gets the same entry point (stage P47).
  const canQueue =
    trackId > 0 &&
    canStartMusicInChannel(
      channel,
      self?.channelId ?? 0,
      state?.connection === "connected",
      channelPermissions,
    );
  const deafened =
    voice?.deafened === true ||
    self?.voice.selfDeafened === true ||
    self?.voice.serverDeafened === true;
  // The listener's own microphone must not duck the music: with speakers it
  // picks up the music itself and the duck/unduck becomes an audible pump.
  const someoneSpeaking = [...speakingUserIds].some((id) => id !== selfId);

  const musicRef = useRef<ChannelMusicView | null>(null);
  const positionRef = useRef(localPositionMs);
  const receivedAt = useRef(0);
  useEffect(() => {
    const previous = musicRef.current;
    if (previous?.revision !== music?.revision || previous?.positionMs !== music?.positionMs) {
      receivedAt.current = performance.now();
    }
    musicRef.current = music;
  }, [music]);
  useEffect(() => {
    positionRef.current = localPositionMs;
  }, [localPositionMs]);
  const lastSyncRevision = useRef(0);
  const loadedUrl = useRef<string | null>(null);
  const suppressedEcho = useRef<{ action: MusicCommandEcho; until: number }>({
    action: "play",
    until: 0,
  });
  const pendingSeek = useRef(false);
  // The position we last asked the widget to seek to, so its own echo of that
  // seek is not sent back to the server; a different position is a user seek.
  const commandedSeek = useRef<{ ms: number; until: number } | null>(null);
  const playTimer = useRef<number | null>(null);
  const lastPlaybackKey = useRef("");

  const clearPlayTimer = useCallback(() => {
    if (playTimer.current !== null) {
      window.clearTimeout(playTimer.current);
      playTimer.current = null;
    }
  }, []);

  const armAutoplayCheck = useCallback(() => {
    clearPlayTimer();
    playTimer.current = window.setTimeout(() => {
      playTimer.current = null;
      const current = musicRef.current;
      if (
        current !== null &&
        !current.paused &&
        !useMusicStore.getState().localMuted
      ) {
        useMusicStore.getState().setNeedsClick(true);
      }
    }, AUTOPLAY_CHECK_MS);
  }, [clearPlayTimer]);

  useEffect(() => clearPlayTimer, [clearPlayTimer]);
  useEffect(() => () => useMusicStore.getState().reset(), []);

  // Only the echo of the command we just sent is ignored: a real pause right
  // after a start still reaches the server.
  const suppressEcho = useCallback((action: MusicCommandEcho) => {
    suppressedEcho.current = {
      action,
      until: Date.now() + COMMAND_ECHO_MS,
    };
  }, []);

  const isEcho = useCallback((action: MusicCommandEcho) => {
    const current = suppressedEcho.current;
    return current.action === action && Date.now() < current.until;
  }, []);

  const onWidgetEvent = useCallback(
    (event: MusicWidgetEvent) => {
      const store = useMusicStore.getState();
      switch (event.type) {
        case "ready":
          store.ready();
          return;
        case "loaded":
          store.loaded();
          return;
        case "sound":
          store.widgetEvent(event);
          return;
        case "position": {
          store.position(event.ms);
          positionRef.current = event.ms;
          const echo = commandedSeek.current;
          const seekEcho =
            echo !== null && Date.now() < echo.until &&
            Math.abs(event.ms - echo.ms) < 250;
          const userSeek = pendingSeek.current && !seekEcho;
          pendingSeek.current = false;
          if (
            userSeek &&
            musicRef.current !== null &&
            musicRef.current.startedBy === selfId
          ) {
            void coreApi
              .setChannelMusic({ action: "seek", positionMs: event.ms })
              .catch(() => {});
          }
          return;
        }
        case "play":
          store.play();
          clearPlayTimer();
          if (
            musicRef.current !== null &&
            musicRef.current.startedBy === selfId &&
            musicRef.current.paused &&
            !useMusicStore.getState().localMuted &&
            !isEcho("play")
          ) {
            void coreApi
              .setChannelMusic({
                action: "resume",
                positionMs: positionRef.current,
              })
              .catch(() => {});
          }
          return;
        case "pause":
          store.pause();
          clearPlayTimer();
          if (
            musicRef.current !== null &&
            musicRef.current.startedBy === selfId &&
            !musicRef.current.paused &&
            !useMusicStore.getState().localMuted &&
            !isEcho("pause")
          ) {
            void coreApi
              .setChannelMusic({
                action: "pause",
                positionMs: positionRef.current,
              })
              .catch(() => {});
          }
          return;
        case "seek":
          if (
            musicRef.current !== null &&
            musicRef.current.startedBy === selfId
          ) {
            // The bridge publishes a position event right after SEEK; the
            // server action waits for that position instead of guessing.
            pendingSeek.current = true;
          }
          return;
        case "finish":
          clearPlayTimer();
          if (isStarter) {
            void coreApi
              .setChannelMusic({
                action: "stop",
                reason: "finished",
                ...(trackId ? { trackId } : {}),
              })
              .catch(() => {});
          }
          return;
        case "error":
          store.widgetEvent(event);
          clearPlayTimer();
          return;
      }
    },
    [clearPlayTimer, isEcho, isStarter, selfId, trackId],
  );

  // Without consent the bridge never gets a host URL, so no request leaves the
  // device; the disclosure describes exactly what a "listen" enables.
  const { iframeRef, hostUrl, ready, loaded: trackLoaded, send } = useMusicWidget(
    music !== null && mayLoad,
    frameKey,
    onWidgetEvent,
  );

  // The core mirrors the same track for all listeners; this card only follows.
  useEffect(() => {
    useMusicStore.getState().applyRoom(music);
  }, [music]);

  useEffect(() => {
    lastPlaybackKey.current = "";
    lastSyncRevision.current = 0;
    positionRef.current = 0;
    pendingSeek.current = false;
    commandedSeek.current = null;
    clearPlayTimer();
  }, [hostUrl, frameKey, clearPlayTimer]);

  useEffect(() => {
    const requestKey = JSON.stringify([hostUrl, frameKey]);
    if (!ready || trackUrl === null || loadedUrl.current === requestKey) {
      return;
    }
    loadedUrl.current = requestKey;
    send({ type: "load", url: trackUrl });
  }, [frameKey, hostUrl, ready, trackUrl, send]);

  useEffect(() => {
    if (!mayLoad || trackUrl === null || trackLoaded || error) {
      return;
    }
    const timer = window.setTimeout(
      () => useMusicStore.getState().setError("network"),
      PLAYER_LOAD_TIMEOUT_MS,
    );
    return () => window.clearTimeout(timer);
  }, [frameKey, error, hostUrl, mayLoad, trackLoaded, trackUrl]);

  useEffect(() => {
    if (!ready || !trackLoaded || music === null || error) {
      return;
    }
    const now = performance.now();
    const decision = syncMusic({
      revision: music.revision,
      paused: music.paused,
      positionMs: music.positionMs,
      receivedAtMs: receivedAt.current,
      localPositionMs: positionRef.current,
      knownRevision: lastSyncRevision.current,
      nowMs: now,
    });
    if (decision.action === "ignore") {
      return;
    }
    lastSyncRevision.current = decision.revision;
    if (decision.action === "seek") {
      commandedSeek.current = {
        ms: decision.positionMs,
        until: Date.now() + COMMAND_ECHO_MS,
      };
      send({ type: "seek", ms: decision.positionMs });
    }
  }, [ready, trackLoaded, music, error, send]);

  const followPlayingTrack =
    ready && trackLoaded && music !== null && !music.paused &&
    !isStarter && !localMuted && !needsClick && !error;
  useEffect(() => {
    if (!followPlayingTrack) return;
    const timer = window.setInterval(() => {
      const current = musicRef.current;
      if (!current || current.paused) return;
      const target = musicPositionAt(false, current.positionMs, receivedAt.current, performance.now());
      if (Math.abs(positionRef.current - target) > MUSIC_SEEK_THRESHOLD_MS) {
        send({ type: "seek", ms: target });
      }
    }, RESYNC_INTERVAL_MS);
    return () => window.clearInterval(timer);
  }, [followPlayingTrack, send]);

  // Ignore brief noise and keep the level steady through pauses between words.
  useEffect(() => {
    if (ducked === someoneSpeaking) {
      return;
    }
    const timer = window.setTimeout(
      () => setDucked(someoneSpeaking),
      someoneSpeaking ? 250 : 900,
    );
    return () => window.clearTimeout(timer);
  }, [someoneSpeaking, ducked]);

  const targetVolume = localMuted
    ? 0
    : widgetVolume(volume, ducking, deafened, ducked);
  useEffect(() => {
    if (!ready || !trackLoaded || error) {
      return;
    }
    send({ type: "volume", value: targetVolume });
  }, [ready, trackLoaded, error, targetVolume, send]);

  const shouldPause = music?.paused === true || localMuted;
  const playbackKey = shouldPause ? "paused" : "playing";
  useEffect(() => {
    if (
      !ready ||
      music === null ||
      !trackLoaded ||
      error ||
      (needsClick && !shouldPause) ||
      lastPlaybackKey.current === playbackKey
    ) {
      return;
    }
    lastPlaybackKey.current = playbackKey;
    suppressEcho(shouldPause ? "pause" : "play");
    if (shouldPause) {
      clearPlayTimer();
      send({ type: "pause" });
      return;
    }
    send({ type: "play" });
    armAutoplayCheck();
  }, [
    ready,
    music,
    trackLoaded,
    error,
    needsClick,
    playbackKey,
    shouldPause,
    send,
    clearPlayTimer,
    armAutoplayCheck,
    suppressEcho,
  ]);

  function retry() {
    useMusicStore.getState().setError(null);
    setAttempt((current) => current + 1);
  }

  function listen() {
    suppressEcho("play");
    useMusicStore.getState().setNeedsClick(false);
    send({ type: "play" });
    armAutoplayCheck();
  }

  function toggleMute() {
    const next = !localMuted;
    useMusicStore.getState().setMuted(next);
    suppressEcho(next ? "pause" : "play");
    if (next) {
      clearPlayTimer();
      send({ type: "pause" });
      return;
    }
    if (!needsClick && ready && trackLoaded && !error && music && !music.paused) {
      send({ type: "play" });
      armAutoplayCheck();
    }
  }

  function stop() {
    clearPlayTimer();
    void coreApi
      .setChannelMusic({ action: "stop", reason: "stopped", ...(trackId ? { trackId } : {}) })
      .catch(() => {});
  }

  async function copyLink() {
    if (!music) {
      return;
    }
    try {
      await navigator.clipboard.writeText(permalink || music.url);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1_500);
    } catch {
      // A refused clipboard is not a playback failure; the button simply does
      // not change its label.
    }
  }

  function changeVolume(next: number) {
    const current = settings?.voice.music ?? {
      volume: 70,
      ducking: true,
      listenerConsent: "unset",
    };
    void useSettingsStore.getState().updateVoice({
      music: { ...current, volume: next },
    });
  }

  function answerConsent(next: MusicConsent) {
    setAsking(false);
    const current = settings?.voice.music ?? {
      volume: 70,
      ducking: true,
      listenerConsent: "unset",
    };
    void useSettingsStore.getState().updateVoice({
      music: { ...current, listenerConsent: next },
    });
  }

  if (music === null) {
    return null;
  }

  return (
    <section
      data-testid="music-card"
      aria-live="polite"
      className={`shrink-0 rounded-lg border border-border bg-raised/40 px-3 py-2 ${CARD_MOTION}`}
    >
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
        <div className="flex min-w-0 flex-1 items-center gap-2 text-[12px] text-muted">
          <Music2 className="size-3.5 shrink-0 text-faint" aria-hidden />
          <span className="min-w-0 truncate" data-testid="music-started-by">
            {t("music.startedBy", { name: starterName })}
          </span>
          {mayLoad && !error && (!trackLoaded || !ready) ? (
            <Loader2
              className="size-3 shrink-0 animate-spin text-faint"
              aria-label={t("music.card.loading")}
            />
          ) : null}
        </div>

        <div className="flex shrink-0 flex-wrap items-center justify-end gap-1.5">
          {needsClick && !music.paused && trackLoaded && !error ? (
            <Button
              size="sm"
              variant="secondary"
              onClick={listen}
              data-testid="music-listen"
            >
              <Play className="size-3.5" aria-hidden />
              {t("music.card.needsClick")}
            </Button>
          ) : null}

          {mayLoad ? (
            <>
              <Button
                size="icon-sm"
                variant="ghost"
                aria-label={localMuted ? t("music.unmute") : t("music.mute")}
                title={localMuted ? t("music.unmute") : t("music.mute")}
                aria-pressed={localMuted}
                onClick={toggleMute}
                data-testid="music-mute"
              >
                {localMuted ? (
                  <VolumeX className="size-4" aria-hidden />
                ) : (
                  <Volume2 className="size-4" aria-hidden />
                )}
              </Button>

              <Slider
                className="w-24"
                min={0}
                max={100}
                step={1}
                value={volume}
                aria-label={t("music.volume")}
                data-testid="music-volume"
                onChange={(event) => changeVolume(Number(event.target.value))}
              />
              <span className="w-9 text-right text-[11px] tabular-nums text-muted">
                {volume}%
              </span>
            </>
          ) : null}

          {canQueue ? (
            <Button
              size="sm"
              variant="secondary"
              onClick={() => useAppStore.getState().openMusicDialog()}
              data-testid="music-queue"
            >
              <ListMusic className="size-3.5" aria-hidden />
              {t("music.queue.open")}
            </Button>
          ) : null}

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
              onClick={stop}
              data-testid="music-stop"
            >
              <Square className="size-3.5" aria-hidden />
              {t("music.stop")}
            </Button>
          ) : null}
        </div>
      </div>

      {error ? (
        <div className="mt-2 flex items-center justify-between gap-2">
          <p role="alert" className="text-[12px] text-danger" data-testid="music-error">
            {t(errorKey(error))}
          </p>
          <Button size="sm" variant="secondary" onClick={retry}>
            {t("music.card.retry")}
          </Button>
        </div>
      ) : null}

      {mayLoad ? (
        <div
          hidden={!trackLoaded || !ready || error !== null}
          className="mt-2 w-full overflow-hidden rounded-lg border border-border bg-background"
        >
          <iframe
            key={JSON.stringify([hostUrl, frameKey])}
            ref={iframeRef}
            title={t("music.widgetTitle")}
            allow="autoplay"
            referrerPolicy="no-referrer"
            className="block h-[166px] w-full border-0"
            data-testid="music-widget"
          />
        </div>
      ) : showDisclosure ? (
        <div
          className="mt-2 rounded-lg border border-border bg-background px-3 py-2.5 text-[12px] text-muted"
          data-testid="music-disclosure"
        >
          <p className="font-medium text-foreground">{t("music.disclosureTitle")}</p>
          <p className="mt-1 leading-relaxed">{t("music.disclosureText")}</p>
          <div className="mt-2 flex items-center justify-end gap-2">
            <Button
              size="sm"
              variant="secondary"
              onClick={() => answerConsent("declined")}
              data-testid="music-disclosure-decline"
            >
              {t("music.disclosureDecline")}
            </Button>
            <Button
              size="sm"
              onClick={() => answerConsent("accepted")}
              data-testid="music-disclosure-listen"
            >
              {t("music.disclosureListen")}
            </Button>
          </div>
        </div>
      ) : showHidden ? (
        <div
          className="mt-2 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-background px-3 py-2 text-[12px] text-muted"
          data-testid="music-hidden"
        >
          <p className="min-w-0 flex-1 leading-relaxed">{t("music.hidden")}</p>
          <Button
            size="sm"
            variant="secondary"
            onClick={() => setAsking(true)}
            data-testid="music-enable"
          >
            {t("music.enable")}
          </Button>
        </div>
      ) : null}
    </section>
  );
}

/**
 * Dispatches the shared-track card by who plays it (stage P45): a SoundCloud
 * track keeps the per-listener widget, while an external track is already one
 * Opus stream in the voice room and needs no widget or consent.
 */
export function MusicCard(props: MusicCardProps) {
  if (props.channel.music?.provider === "external") {
    // Remount on a new track so the local mute and the elapsed clock reset.
    return <ExternalMusicCard key={props.channel.music.url} {...props} />;
  }
  return <SoundCloudMusicCard {...props} />;
}
