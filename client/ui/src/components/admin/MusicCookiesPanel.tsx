import { Loader2, Upload } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { Button } from "@/components/ui/button";
import { coreApi } from "@/core";
import {
  clearMusicCookies,
  readMusicCookies,
  writeMusicCookies,
  musicCookiesAdminErrorKey,
  type MusicCookiesView,
} from "@/lib/musicCookiesAdmin";
import { useChatStore } from "@/store/chatStore";

import { AdminCard, AdminField, AdminPending } from "./AdminCommon";

/** The server caps the upload at 512 KiB; refuse early in the browser too. */
const MAX_COOKIE_BYTES = 512 * 1024;

/**
 * The "Music cookies" admin tab (stage P45).
 *
 * The administrator signs in to the account of a source that needs a session,
 * exports a Netscape `cookies.txt` and uploads it once. The file is a
 * credential: it goes to the server, is never read back, and is sent only to
 * the local music gateway when a track starts. Every participant then hears the
 * track without their own account.
 */
export function MusicCookiesPanel() {
  const { t } = useTranslation();
  const proxy = useChatStore((store) => store.proxy);
  const [settings, setSettings] = useState<MusicCookiesView | null>(null);
  const [loading, setLoading] = useState(true);
  const [failure, setFailure] = useState<string | null>(null);
  const [contents, setContents] = useState<string | null>(null);
  const [fileName, setFileName] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [reload, setReload] = useState(0);
  const fileRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (proxy) {
      return;
    }
    let cancelled = false;
    void coreApi
      .chatProxy()
      .catch(() => null)
      .then((active) => {
        if (!cancelled && active) {
          useChatStore.getState().setProxy(active);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [proxy]);

  useEffect(() => {
    if (!proxy) {
      return;
    }
    let cancelled = false;
    void readMusicCookies(proxy)
      .then((next) => {
        if (!cancelled) {
          setSettings(next);
          setFailure(null);
        }
      })
      .catch((error: unknown) => {
        if (!cancelled) {
          setFailure(musicCookiesAdminErrorKey(error));
        }
      })
      .finally(() => {
        if (!cancelled) {
          setLoading(false);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [proxy, reload]);

  const configured = settings?.configured ?? false;
  const locked = busy;

  async function chooseFile(file: File | undefined) {
    if (!file) {
      return;
    }
    if (file.size > MAX_COOKIE_BYTES) {
      setFailure(t("admin.musicCookies.errors.tooLarge"));
      return;
    }
    try {
      const text = await file.text();
      setContents(text);
      setFileName(file.name);
      setFailure(null);
    } catch {
      setFailure(t("admin.musicCookies.errors.unavailable"));
    }
  }

  async function save() {
    if (!proxy || !contents || locked) {
      return;
    }
    setBusy(true);
    setFailure(null);
    try {
      setSettings(await writeMusicCookies(proxy, contents));
      // The credential is not kept in the form any longer than the request.
      setContents(null);
      setFileName(null);
      if (fileRef.current) {
        fileRef.current.value = "";
      }
    } catch (error) {
      setFailure(musicCookiesAdminErrorKey(error));
    } finally {
      setBusy(false);
    }
  }

  async function remove() {
    if (!proxy || locked) {
      return;
    }
    setBusy(true);
    setFailure(null);
    try {
      setSettings(await clearMusicCookies(proxy));
      setConfirming(false);
    } catch (error) {
      setFailure(musicCookiesAdminErrorKey(error));
    } finally {
      setBusy(false);
    }
  }

  return (
    <AdminCard title={t("admin.musicCookies.title")} hint={t("admin.musicCookies.hint")}>
      {loading ? <AdminPending pending /> : null}

      {!loading && !settings ? (
        <div className="space-y-2">
          <p role="alert" className="text-[11px] text-danger" data-testid="music-cookies-error">
            {t(failure ?? "admin.musicCookies.errors.unavailable")}
          </p>
          <Button
            size="sm"
            variant="secondary"
            onClick={() => {
              setLoading(true);
              setReload((value) => value + 1);
            }}
            data-testid="music-cookies-retry"
          >
            {t("chat.retry")}
          </Button>
        </div>
      ) : null}

      {settings ? (
        <div className="space-y-3">
          <p
            className={
              configured
                ? "text-[12px] text-foreground"
                : "text-[12px] text-muted"
            }
            data-testid="music-cookies-status"
          >
            {configured
              ? t("admin.musicCookies.configured")
              : t("admin.musicCookies.empty")}
          </p>

          <AdminField
            label={t("admin.musicCookies.file")}
            hint={t("admin.musicCookies.fileHint")}
          >
            <div className="flex flex-wrap items-center gap-1.5">
              <input
                ref={fileRef}
                type="file"
                accept=".txt,text/plain"
                className="sr-only"
                onChange={(event) => void chooseFile(event.target.files?.[0])}
                data-testid="music-cookies-file"
              />
              <Button
                size="sm"
                variant="secondary"
                onClick={() => fileRef.current?.click()}
                disabled={locked}
                data-testid="music-cookies-choose"
              >
                <Upload className="size-3.5" aria-hidden />
                {t("admin.musicCookies.choose")}
              </Button>
              {fileName ? (
                <span className="text-[11px] text-muted" data-testid="music-cookies-chosen">
                  {fileName}
                </span>
              ) : null}
              <Button
                size="sm"
                disabled={locked || !contents}
                onClick={() => void save()}
                data-testid="music-cookies-save"
              >
                {busy ? <Loader2 className="size-3.5 animate-spin" aria-hidden /> : null}
                {t("admin.musicCookies.save")}
              </Button>
            </div>
          </AdminField>

          {configured ? (
            confirming ? (
              <div className="flex items-center justify-end gap-2">
                <span className="text-[11px] text-muted">{t("admin.musicCookies.confirm")}</span>
                <Button
                  size="sm"
                  variant="secondary"
                  onClick={() => setConfirming(false)}
                  data-testid="music-cookies-cancel"
                >
                  {t("common.cancel")}
                </Button>
                <Button
                  size="sm"
                  variant="danger"
                  onClick={() => void remove()}
                  data-testid="music-cookies-delete-confirm"
                >
                  {t("admin.musicCookies.delete")}
                </Button>
              </div>
            ) : (
              <div className="flex items-center justify-end">
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => setConfirming(true)}
                  data-testid="music-cookies-delete"
                >
                  {t("admin.musicCookies.delete")}
                </Button>
              </div>
            )
          ) : null}

          {failure ? (
            <p role="alert" className="text-[11px] text-danger" data-testid="music-cookies-failure">
              {t(failure)}
            </p>
          ) : null}

          <div className="rounded-md bg-raised px-3 py-2 text-[11px] leading-relaxed text-muted">
            {t("admin.musicCookies.help")}
          </div>
        </div>
      ) : null}
    </AdminCard>
  );
}
