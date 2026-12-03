import { Music2 } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";

import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "@/components/ui/dialog";
import type { ChannelView, MusicProviderView } from "@/core/api";
import { coreApi } from "@/core";
import {
  parseSoundCloudUrl,
  type SoundCloudError,
} from "@/lib/soundcloudUrl";
import { hasPermission } from "@/lib/permissions";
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

/**
 * A plain https link is offered to the external gateway. The server decides
 * whether such a source is configured; the dialog only avoids sending an
 * obvious typo to SoundCloud validation.
 */
function isExternalCandidate(raw: string): boolean {
  try {
    const link = new URL(raw.trim());
    return link.protocol === "https:" && link.hostname.length > 0;
  } catch {
    return false;
  }
}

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
    if (!parsed.ok && parsed.error === "notSoundCloud" && isExternalCandidate(initial)) {
      return null;
    }
    return parsed.ok ? null : parsed.error;
  });
  const [busy, setBusy] = useState(false);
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
  const parsed = parseSoundCloudUrl(url);
  const externalCandidate = !parsed.ok && parsed.error === "notSoundCloud" && isExternalCandidate(url);
  const canStart =
    canReplace && (externalCandidate || unfilteredShare === undefined);
  // The shared queue holds SoundCloud links: the server resolves an external
  // link through the gateway only when it starts the track itself.
  const canEnqueue =
    supportsQueue && !externalCandidate && unfilteredShare === undefined;
  const currentStarter =
    state?.users.find((user) => user.id === music?.startedBy) ??
    state?.members.find((member) => member.id === music?.startedBy) ??
    null;
  const currentName = currentStarter?.nickname || t("music.startedByUnknown");

  function submit(action: "start" | "enqueue") {
    if (busy || (action === "start" ? !canStart : !canEnqueue)) {
      return;
    }
    let provider: MusicProviderView = "soundcloud";
    let link = "";
    if (parsed.ok) {
      link = parsed.url;
    } else if (externalCandidate) {
      provider = "external";
      link = url.trim();
    } else {
      setError(parsed.error);
      return;
    }
    setError(null);
    setBusy(true);
    void runCoreAction(
      () =>
        coreApi.setChannelMusic(
          action === "enqueue"
            ? { action, url: link }
            : { action: "start", url: link, provider },
        ),
      t(`music.action.${action}`),
    ).then((ok) => {
      setBusy(false);
      if (ok) {
        if (action === "enqueue") {
          setUrl("");
          return;
        }
        // Starting a SoundCloud track is the moment this installation agrees
        // to load the external widget; later listeners inherit it. An external
        // gateway track needs no widget and no consent.
        if (provider === "soundcloud") {
          const settings = useSettingsStore.getState().settings;
          if (settings) {
            void useSettingsStore.getState().updateVoice({
              music: { ...settings.voice.music, listenerConsent: "accepted" },
            });
          }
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
        <div className="space-y-2">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs text-muted">
              {queue.length === 0 ? t("music.queue.empty") : t("music.queue.next")}
            </span>
            {canReplace && queue.length > 0 ? (
              <Button size="sm" variant="ghost" disabled={busy} onClick={() => {
                void runCoreAction(() => coreApi.setChannelMusic({ action: "stop", reason: "skipped", trackId }));
              }}>{t("music.queue.skip")}</Button>
            ) : null}
          </div>
          <ol className="max-h-40 overflow-auto">
            {queue.map((entry) => (
              <li key={entry.id} className="flex min-w-0 items-center gap-2 border-t border-border py-1">
                <span className="min-w-0 flex-1 truncate text-sm" title={entry.url}>
                  {entry.url.replace("https://soundcloud.com/", "")}
                </span>
                {canReplace || entry.addedBy === selfId ? (
                  <Button size="sm" variant="ghost" onClick={() => {
                    void runCoreAction(() => coreApi.setChannelMusic({ action: "removeQueued", entryId: entry.id }));
                  }}>{t("music.queue.remove")}</Button>
                ) : null}
              </li>
            ))}
          </ol>
        </div>
      ) : null}

      <div className="flex flex-wrap items-center justify-end gap-2">
        <Button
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
