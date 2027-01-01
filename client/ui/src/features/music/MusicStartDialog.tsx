import { Music2 } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import { useTranslation } from "react-i18next";

import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "@/components/ui/dialog";
import type { ChannelView } from "@/core/api";
import { coreApi } from "@/core";
import { canStartMusicInChannel } from "@/lib/musicAccess";
import {
  filterQueuedTracks,
  moveQueueSelection,
  queueTrackLabel,
  QUEUE_FILTER_MIN,
} from "@/lib/musicQueue";
import { hasPermission } from "@/lib/permissions";
import {
  parseSoundCloudUrl,
  type SoundCloudError,
} from "@/lib/soundcloudUrl";
import { useCoreStore, runCoreAction } from "@/store/coreStore";
import { useSettingsStore } from "@/store/settingsStore";
import { MusicSearch } from "./MusicSearch";

export interface MusicStartDialogProps {
  channel: ChannelView;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Link from a chat message, prefilled when the dialog opens from a row. */
  initialUrl?: string | null;
}

/** The heads-up about IP and speakers is shown once per installation. */
const MUSIC_NOTICE_KEY = "rostalk.music.noticeSeen";

function errorKey(error: SoundCloudError): string {
  switch (error) {
    case "shortLink":
      return "music.error.shortLink";
    case "playlist":
      return "music.error.playlist";
    case "profile":
      return "music.error.profile";
    case "notSoundCloud":
      return "music.error.notSoundCloud";
    case "private":
      return "music.error.private";
    case "empty":
    case "invalid":
      return "music.error.invalid";
  }
}

/**
 * Starts or replaces the shared track of the caller's voice channel.
 *
 * The dialog only collects a link; the core and the server own validation and
 * permissions. A second start is offered only to the starter and to a
 * moderator, and says who is already playing the track otherwise.
 *
 * The fields are mounted only while the dialog is open, so closing it drops the
 * draft and the next open starts from the link it was opened with.
 */
export function MusicStartDialog({
  channel,
  open,
  onOpenChange,
  initialUrl = null,
}: MusicStartDialogProps) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        className="max-h-[90vh] w-[min(460px,92vw)] space-y-3 overflow-y-auto p-5"
        data-testid="music-start-dialog"
      >
        {open ? (
          <MusicStartFields
            channel={channel}
            initialUrl={initialUrl}
            onOpenChange={onOpenChange}
          />
        ) : null}
      </DialogContent>
    </Dialog>
  );
}

interface MusicStartFieldsProps {
  channel: ChannelView;
  initialUrl: string | null;
  onOpenChange: (open: boolean) => void;
}

function MusicStartFields({
  channel,
  initialUrl,
  onOpenChange,
}: MusicStartFieldsProps) {
  const { t } = useTranslation();
  const state = useCoreStore((store) => store.state);
  const [url, setUrl] = useState(initialUrl?.trim() ?? "");
  const [error, setError] = useState<SoundCloudError | null>(() => {
    const initial = initialUrl?.trim() ?? "";
    if (!initial) {
      return null;
    }
    const parsed = parseSoundCloudUrl(initial);
    return parsed.ok ? null : parsed.error;
  });
  const [busy, setBusy] = useState(false);
  const [queueQuery, setQueueQuery] = useState("");
  const [filterableState, setFilterableState] = useState(false);
  const [activeQueueIndex, setActiveQueueIndex] = useState(0);
  const aliveRef = useRef(true);
  const requestSeqRef = useRef(0);
  const inFlightRef = useRef(false);
  const linkRef = useRef<HTMLInputElement>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);
  const queueFocusRef = useRef<HTMLElement | null>(null);
  const queueFilterRef = useRef<HTMLInputElement>(null);
  const queueRowRefs = useRef<Array<HTMLLIElement | null>>([]);
  useEffect(() => {
    aliveRef.current = true;
    return () => {
      aliveRef.current = false;
      requestSeqRef.current += 1;
    };
  }, []);
  const [showNotice] = useState(() => {
    try {
      const seen = window.localStorage.getItem(MUSIC_NOTICE_KEY) === "1";
      if (!seen) {
        window.localStorage.setItem(MUSIC_NOTICE_KEY, "1");
      }
      return !seen;
    } catch {
      // A locked storage only means the notice cannot be remembered.
      return true;
    }
  });

  const music = channel.music;
  const selfId = state?.selfUserId ?? 0;
  const self = state?.users.find((user) => user.id === selfId);
  const permissions =
    state?.permissions?.channels.find((entry) => entry.channelId === channel.id)
      ?.permissions ??
    state?.permissions?.server ??
    [];
  const canModerate = hasPermission(permissions, "muteMembers");
  const isStarter = music !== null && music.startedBy === selfId;
  const trackId = music?.trackId ?? 0;
  const supportsQueue = trackId > 0;
  const queue = music?.queue ?? [];
  const canReplace = music === null || isStarter || canModerate;
  // A share that publishes the unfiltered system audio would send the widget
  // back to its viewers; the server refuses the start as well (stage P41).
  const unfilteredShare = (state?.users ?? []).find(
    (user) => user.channelId === channel.id && user.streamSystemAudio,
  );
  const canUseMusic = canStartMusicInChannel(
    channel,
    self?.channelId ?? 0,
    state?.connection === "connected",
    permissions,
  );
  const canStart = canUseMusic && canReplace && unfilteredShare === undefined;
  const canEnqueue =
    canUseMusic && supportsQueue && unfilteredShare === undefined;
  const currentStarter =
    state?.users.find((user) => user.id === music?.startedBy) ??
    state?.members.find((member) => member.id === music?.startedBy) ??
    null;
  const currentName = currentStarter?.nickname || t("music.startedByUnknown");

  const queueFilterable = queue.length >= QUEUE_FILTER_MIN;
  if (filterableState !== queueFilterable) {
    setFilterableState(queueFilterable);
    if (!queueFilterable && queueQuery !== "") {
      setQueueQuery("");
    }
  }
  const visibleQueue = filterQueuedTracks(
    queue,
    queueFilterable ? queueQuery : "",
  );
  const filterActive = queueFilterable && queueQuery.trim().length > 0;
  const activeIndex =
    visibleQueue.length === 0
      ? 0
      : Math.min(activeQueueIndex, visibleQueue.length - 1);

  // Queue snapshots can arrive before or after a local reply, or from a peer.
  // Restore only a removed control, before the dialog trap falls back to its root.
  useLayoutEffect(() => {
    const previous = queueFocusRef.current;
    if (!previous || previous.isConnected) return;
    queueFocusRef.current = null;
    if (document.activeElement !== document.body) return;
    const link = linkRef.current;
    const target = queueFilterRef.current ?? queueRowRefs.current[activeIndex]
      ?? (link?.disabled ? cancelRef.current : link);
    target?.focus();
  });

  function focusQueueRow(index: number) {
    if (visibleQueue.length === 0) {
      return;
    }
    const bounded = Math.max(0, Math.min(index, visibleQueue.length - 1));
    setActiveQueueIndex(bounded);
    queueRowRefs.current[bounded]?.focus();
  }

  function onQueueFilterKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key === "ArrowDown" && visibleQueue.length > 0) {
      event.preventDefault();
      focusQueueRow(0);
    }
  }

  function onQueueRowKeyDown(
    event: KeyboardEvent<HTMLLIElement>,
    index: number,
  ) {
    if (event.target !== event.currentTarget) {
      return;
    }
    const next = moveQueueSelection(index, visibleQueue.length, event.key);
    if (next !== null) {
      event.preventDefault();
      focusQueueRow(next);
      return;
    }
    if (event.key === "Enter" || event.key === " ") {
      const remove = event.currentTarget.querySelector<HTMLButtonElement>(
        "button[data-queue-remove]",
      );
      if (remove) {
        event.preventDefault();
        remove.focus();
      }
    }
  }

  async function removeQueued(entryId: number, button: HTMLButtonElement) {
    const ok = await runCoreAction(() =>
      coreApi.setChannelMusic({ action: "removeQueued", entryId }),
    );
    if (ok && aliveRef.current && document.activeElement === button) {
      queueFilterRef.current?.focus();
    }
  }

  function submit(action: "start" | "enqueue") {
    if (inFlightRef.current || (action === "start" ? !canStart : !canEnqueue)) {
      return;
    }
    const parsed = parseSoundCloudUrl(url);
    if (!parsed.ok) {
      setError(parsed.error);
      return;
    }
    setError(null);
    setBusy(true);
    inFlightRef.current = true;
    const requestSeq = requestSeqRef.current + 1;
    requestSeqRef.current = requestSeq;
    void runCoreAction(
      () => coreApi.setChannelMusic({ action, url: parsed.url }),
      t(`music.action.${action}`),
    ).then((ok) => {
      if (ok && action === "start") {
        // Starting a track is the moment this installation agrees to load the
        // external widget; later listeners on the same install inherit it.
        const settings = useSettingsStore.getState().settings;
        if (settings) {
          void useSettingsStore.getState().updateVoice({
            music: { ...settings.voice.music, listenerConsent: "accepted" },
          });
        }
      }
      if (!aliveRef.current || requestSeq !== requestSeqRef.current) {
        return;
      }
      inFlightRef.current = false;
      setBusy(false);
      if (ok) {
        if (action === "enqueue") {
          setUrl("");
          return;
        }
        onOpenChange(false);
      }
    });
  }

  return (
    <>
      <DialogTitle className="flex items-center gap-2">
        <Music2 className="size-4" aria-hidden />
        {t(supportsQueue ? "music.queue.title" : "music.action.start")}
      </DialogTitle>
      <DialogDescription>{t("music.dialog.hint")}</DialogDescription>

      {!canReplace && !supportsQueue ? (
        <p
          role="status"
          className="rounded-md border border-border bg-raised px-3 py-2 text-[12px] text-muted"
          data-testid="music-busy"
        >
          {t("music.busy", { name: currentName })}
        </p>
      ) : null}

      {unfilteredShare !== undefined ? (
        <p
          role="status"
          className="rounded-md border border-warning/40 bg-warning/10 px-3 py-2 text-[12px] text-warning"
          data-testid="music-share-audio-blocked"
        >
          {t("music.shareAudioBlocked")}
        </p>
      ) : null}

      <label className="mt-1 block text-[12px] font-medium text-foreground">
        {t("music.dialog.linkLabel")}
        <input
          ref={linkRef}
          type="url"
          value={url}
          autoFocus
          disabled={(!canStart && !canEnqueue) || busy}
          onChange={(event) => {
            setUrl(event.target.value);
            setError(null);
          }}
          onKeyDown={(event) => {
            if (event.key === "Enter") {
              event.preventDefault();
              submit(canEnqueue ? "enqueue" : "start");
            }
          }}
          placeholder={t("music.dialog.placeholder")}
          className="mt-1 w-full rounded-md border border-border bg-background px-3 py-2 text-[13px] text-foreground outline-none placeholder:text-faint focus-visible:ring-1 focus-visible:ring-accent disabled:opacity-60"
          aria-invalid={error !== null}
          aria-describedby={error ? "music-start-error" : undefined}
          data-testid="music-start-input"
        />
      </label>

      {error ? (
        <p
          id="music-start-error"
          role="alert"
          className="text-[12px] text-danger"
          data-testid="music-start-error"
        >
          {t(errorKey(error))}
        </p>
      ) : null}

      {canStart || canEnqueue ? <MusicSearch onSelect={(link) => {
        setUrl(link);
        setError(null);
      }} /> : null}

      {showNotice ? (
        <p className="rounded-md bg-raised px-3 py-2 text-[11px] leading-relaxed text-muted">
          {t("music.notice")}
        </p>
      ) : null}

      {supportsQueue ? (
        <div
          className="space-y-2"
          onFocusCapture={(event) => { queueFocusRef.current = event.target; }}
          onBlurCapture={(event) => {
            if (event.relatedTarget) queueFocusRef.current = null;
          }}
        >
          <div className="flex items-center justify-between gap-2">
            <span id="music-queue-heading" className="text-xs text-muted">
              {queue.length === 0 ? t("music.queue.empty") : t("music.queue.next")}
            </span>
            {canReplace && queue.length > 0 ? (
              <Button size="sm" variant="ghost" disabled={busy} onClick={() => {
                void runCoreAction(() => coreApi.setChannelMusic({ action: "stop", reason: "skipped", trackId }));
              }}>{t("music.queue.skip")}</Button>
            ) : null}
          </div>
          {queueFilterable ? (
            <div className="flex items-center gap-2">
              <input
                ref={queueFilterRef}
                type="search"
                value={queueQuery}
                maxLength={100}
                placeholder={t("music.queue.filterPlaceholder")}
                aria-label={t("music.queue.filterLabel")}
                aria-controls="music-queue-list"
                className="min-w-0 flex-1 rounded-md border border-border bg-background px-2 py-1 text-sm text-foreground outline-none placeholder:text-faint focus-visible:ring-1 focus-visible:ring-accent"
                onChange={(event) => {
                  setQueueQuery(event.target.value);
                  setActiveQueueIndex(0);
                }}
                onKeyDown={onQueueFilterKeyDown}
                data-testid="music-queue-filter"
              />
              {filterActive ? (
                <span
                  role="status"
                  className="shrink-0 text-[11px] tabular-nums text-muted"
                  data-testid="music-queue-filter-count"
                >
                  {t("music.queue.filterCount", {
                    shown: visibleQueue.length,
                    total: queue.length,
                  })}
                </span>
              ) : null}
            </div>
          ) : null}
          {visibleQueue.length === 0 ? (
            queue.length > 0 ? (
              <p
                role="status"
                className="py-1 text-xs text-muted"
                data-testid="music-queue-no-matches"
              >
                {t("music.queue.noMatches")}
              </p>
            ) : null
          ) : (
            <ol
              id="music-queue-list"
              aria-labelledby="music-queue-heading"
              className="max-h-40 overflow-auto"
            >
              {visibleQueue.map((entry, index) => {
                const label = queueTrackLabel(entry.url);
                return (
                  <li
                    key={entry.id}
                    ref={(element) => {
                      queueRowRefs.current[index] = element;
                    }}
                    tabIndex={index === activeIndex ? 0 : -1}
                    onFocus={() => setActiveQueueIndex(index)}
                    onKeyDown={(event) => onQueueRowKeyDown(event, index)}
                    className="flex min-w-0 items-center gap-2 rounded-md border-t border-border py-1 outline-none focus-visible:bg-raised focus-visible:ring-inset focus-visible:ring-1 focus-visible:ring-accent"
                    data-testid={`music-queue-item-${entry.id}`}
                  >
                    <span className="min-w-0 flex-1 truncate text-sm" title={entry.url}>
                      {label}
                    </span>
                    {canReplace || entry.addedBy === selfId ? (
                      <Button
                        size="sm"
                        variant="ghost"
                        data-queue-remove
                        aria-label={t("music.queue.removeTrack", { track: label })}
                        data-testid={`music-queue-remove-${entry.id}`}
                        onClick={(event) => void removeQueued(entry.id, event.currentTarget)}
                      >
                        {t("music.queue.remove")}
                      </Button>
                    ) : null}
                  </li>
                );
              })}
            </ol>
          )}
        </div>
      ) : null}

      <div className="flex flex-wrap items-center justify-end gap-2">
        <Button
          ref={cancelRef}
          variant="secondary"
          size="sm"
          onClick={() => onOpenChange(false)}
        >
          {t("common.cancel")}
        </Button>
        <Button
          size="sm"
          disabled={busy || !canStart || url.trim().length === 0}
          onClick={() => submit("start")}
          data-testid="music-start-submit"
        >
          {t("music.action.start")}
        </Button>
        {canEnqueue ? (
          <Button size="sm" disabled={busy || url.trim().length === 0} onClick={() => submit("enqueue")}>
            {t("music.action.enqueue")}
          </Button>
        ) : null}
      </div>
    </>
  );
}
