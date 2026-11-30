import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { coreApi } from "@/core";
import {
  deleteGifKey,
  gifAdminErrorKey,
  gifRouteMissing,
  readGifSettings,
  writeGifEnabled,
  writeGifKey,
} from "@/lib/gifAdmin";
import type { GifSettingsView } from "@/lib/gifs";
import { useChatStore } from "@/store/chatStore";

import { AdminCard, AdminField, AdminPending } from "./AdminCommon";

/**
 * The "GIF" admin tab (P37, ADR 0044).
 *
 * The key is a server secret: it goes to the server once, is never read back
 * and is cleared from the field after saving. While `ROSTALK_GIF_API_KEY` is
 * set, the field and the delete button are locked, because the file is not the
 * source of truth anymore. The switch keeps working in both cases.
 */
export function GifPanel() {
  const { t } = useTranslation();
  const proxy = useChatStore((store) => store.proxy);
  const [settings, setSettings] = useState<GifSettingsView | null>(null);
  const [loading, setLoading] = useState(true);
  const [unsupported, setUnsupported] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const [key, setKey] = useState("");
  const [busy, setBusy] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [reload, setReload] = useState(0);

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
    void readGifSettings(proxy)
      .then((next) => {
        if (!cancelled) {
          setSettings(next);
          setUnsupported(false);
          setFailure(null);
        }
      })
      .catch((error: unknown) => {
        if (cancelled) {
          return;
        }
        if (gifRouteMissing(error)) {
          setUnsupported(true);
        } else {
          setFailure(gifAdminErrorKey(error));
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
  const source = settings?.source ?? "none";
  const managedByEnvironment = source === "env";
  const locked = busy || managedByEnvironment;

  async function toggle(next: boolean) {
    if (!proxy || busy) {
      return;
    }
    setBusy(true);
    setFailure(null);
    try {
      setSettings(await writeGifEnabled(proxy, next));
    } catch (error) {
      setFailure(gifAdminErrorKey(error));
    } finally {
      setBusy(false);
    }
  }

  async function saveKey() {
    const value = key.trim();
    if (!proxy || value.length === 0 || locked) {
      return;
    }
    setBusy(true);
    setFailure(null);
    try {
      setSettings(await writeGifKey(proxy, value));
      // The secret is not kept in the form any longer than the request.
      setKey("");
    } catch (error) {
      setFailure(gifAdminErrorKey(error));
    } finally {
      setBusy(false);
    }
  }

  async function removeKey() {
    if (!proxy || locked) {
      return;
    }
    setBusy(true);
    setFailure(null);
    try {
      setSettings(await deleteGifKey(proxy));
      setConfirming(false);
    } catch (error) {
      setFailure(gifAdminErrorKey(error));
    } finally {
      setBusy(false);
    }
  }

  return (
    <AdminCard title={t("admin.gif.title")} hint={t("admin.gif.hint")}>
      {loading ? <AdminPending pending /> : null}

      {unsupported ? (
        <p role="alert" className="text-[11px] text-danger" data-testid="gif-settings-unsupported">
          {t("admin.gif.unsupported")}
        </p>
      ) : null}

      {!loading && !unsupported && !settings ? (
        <div className="space-y-2">
          <p role="alert" className="text-[11px] text-danger" data-testid="gif-settings-error">
            {t(failure ?? "gif.errors.unavailable")}
          </p>
          <Button
            size="sm"
            variant="secondary"
            onClick={() => {
              setLoading(true);
              setReload((value) => value + 1);
            }}
            data-testid="gif-settings-retry"
          >
            {t("chat.retry")}
          </Button>
        </div>
      ) : null}

      {settings ? (
        <div className="space-y-3">
          <div className="flex items-start justify-between gap-4">
            <div className="min-w-0">
              <p className="text-[12px] font-medium text-foreground">
                {t("admin.gif.enable")}
              </p>
              <p className="text-[11px] leading-snug text-faint">
                {t("admin.gif.enableHint")}
              </p>
            </div>
            <Switch
              checked={settings.enabled}
              onCheckedChange={(next) => void toggle(next)}
              disabled={busy}
              aria-label={t("admin.gif.enable")}
              data-testid="gif-settings-enable"
            />
          </div>

          <AdminField
            label={t("admin.gif.key")}
            hint={
              managedByEnvironment
                ? t("admin.gif.envHint")
                : t("admin.gif.keyHint")
            }
          >
            <div className="flex items-center gap-1.5">
              <Input
                type="password"
                autoComplete="off"
                value={key}
                onChange={(event) => setKey(event.target.value)}
                disabled={locked}
                className="w-64"
                aria-label={t("admin.gif.key")}
                data-testid="gif-settings-key"
              />
              <Button
                size="sm"
                variant="secondary"
                disabled={locked || key.trim().length === 0}
                onClick={() => void saveKey()}
                data-testid="gif-settings-save"
              >
                {t("common.save")}
              </Button>
            </div>
          </AdminField>

          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px]">
            <span className="text-muted" data-testid="gif-settings-status">
              {configured ? t("admin.gif.keySaved") : t("admin.gif.keyMissing")}
            </span>
            {source === "file" ? (
              <span className="text-faint" data-testid="gif-settings-source">
                {t("admin.gif.sourceFile")}
              </span>
            ) : null}
            {managedByEnvironment ? (
              <span className="text-faint" data-testid="gif-settings-source">
                {t("admin.gif.sourceEnv")}
              </span>
            ) : null}
            {settings.health === "key_rejected" ? (
              <span className="text-danger" data-testid="gif-settings-health">
                {t("admin.gif.health.keyRejected")}
              </span>
            ) : null}
          </div>

          {configured && !managedByEnvironment ? (
            confirming ? (
              <div className="flex flex-wrap items-center gap-2 text-[11px] text-muted">
                <span>{t("admin.gif.removeConfirm")}</span>
                <Button
                  size="xs"
                  variant="danger"
                  disabled={busy}
                  onClick={() => void removeKey()}
                  data-testid="gif-settings-remove-confirm"
                >
                  {t("admin.gif.removeKey")}
                </Button>
                <Button size="xs" variant="ghost" onClick={() => setConfirming(false)}>
                  {t("common.cancel")}
                </Button>
              </div>
            ) : (
              <Button
                size="sm"
                variant="ghost"
                disabled={busy}
                onClick={() => setConfirming(true)}
                data-testid="gif-settings-remove"
              >
                {t("admin.gif.removeKey")}
              </Button>
            )
          ) : null}

          {failure ? (
            <p role="alert" className="text-[11px] text-danger" data-testid="gif-settings-error">
              {t(failure)}
            </p>
          ) : null}

          <p className="border-t border-border pt-2 text-[11px] leading-snug text-faint">
            {t("admin.gif.route")}
          </p>
          <p className="text-[10px] text-faint" data-testid="gif-settings-attribution">
            {t("gif.attribution")}
          </p>
        </div>
      ) : null}
    </AdminCard>
  );
}
