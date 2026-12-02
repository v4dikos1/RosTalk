import { Download, ShieldAlert } from "lucide-react";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";

import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "@/components/ui/dialog";
import { coreApi, windowChrome } from "@/core";
import type { PendingMandatory, UpdateInfo, UpdateProgress } from "@/core/api";
import { runCoreAction } from "@/store/coreStore";

/**
 * Startup update prompt (P34 banner, P40 mandatory modal, ADR 0019).
 *
 * The core runs the automatic check at most once a day and stamps the attempt
 * before the request; a failure (offline, no source, a missing manifest) is
 * silent by default. Nothing installs without a confirmation: the "Обновить"
 * button is the only path to `installUpdate`, which downloads, verifies the
 * signature and restarts the client (ADR 0019 item 4).
 *
 * A release the manifest marks as mandatory becomes a modal without a close
 * path: Esc and an outside click do nothing, and the only ways out are the
 * update or quitting the client. If the source cannot be read but the client
 * has seen a mandatory release before, the modal says so and offers "Повторить"
 * and "Продолжить" — the client never locks itself out (P40).
 *
 * A non-mandatory release stays the "Доступна vX" strip; "Позже" hides it for
 * the rest of the run, because the next automatic check is a day away.
 */
export function UpdateBanner() {
  const { t } = useTranslation();
  const [available, setAvailable] = useState<UpdateInfo | null>(null);
  const [pending, setPending] = useState<PendingMandatory | null>(null);
  const [installing, setInstalling] = useState(false);
  const [retrying, setRetrying] = useState(false);
  const [progress, setProgress] = useState<UpdateProgress | null>(null);

  useEffect(() => coreApi.subscribeUpdateProgress(setProgress), []);

  useEffect(() => {
    let alive = true;
    void coreApi
      .maybeCheckForUpdate()
      .then((update) => {
        if (alive && update) {
          setAvailable(update);
        }
      })
      .catch(() => {
        // The source is unreachable. A previously seen mandatory release still
        // warrants a warning, but only it: everything else stays silent.
        void coreApi
          .pendingMandatoryUpdate()
          .then((record) => {
            if (alive && record) {
              setPending(record);
            }
          })
          .catch(() => {
            // Nothing to show; the attempt is already stamped.
          });
      });
    return () => {
      alive = false;
    };
  }, []);

  const percent =
    progress?.total && progress.total > 0
      ? Math.min(100, Math.round((progress.downloaded / progress.total) * 100))
      : null;

  async function install() {
    setInstalling(true);
    setProgress(null);
    // A failure lands in the notice strip; a bad signature is reported there
    // as "nothing was installed" by the core. If it succeeds the client exits
    // and the installer restarts it, so the button stays busy.
    const ok = await runCoreAction(() => coreApi.installUpdate());
    if (!ok) {
      setInstalling(false);
    }
  }

  async function retry() {
    setRetrying(true);
    try {
      const update = await coreApi.maybeCheckForUpdate();
      // A successful answer is authoritative: the core already dropped or
      // rewrote the record, so the "could not check" state is over.
      setPending(null);
      setAvailable(update);
    } catch {
      // Still unreachable: the window keeps «Повторить» and «Продолжить».
    } finally {
      setRetrying(false);
    }
  }

  const required = available?.mandatory ? available : null;

  if (required || pending) {
    const version = required ? required.version : (pending?.version ?? "");
    return (
      <Dialog open>
        <DialogContent
          showClose={false}
          className="w-[min(420px,92vw)]"
          data-testid={required ? "update-mandatory" : "update-check-failed"}
          onEscapeKeyDown={(event) => event.preventDefault()}
          onPointerDownOutside={(event) => event.preventDefault()}
          onInteractOutside={(event) => event.preventDefault()}
        >
          <div className="flex items-center gap-3 border-b border-border px-4 py-3">
            <ShieldAlert className="size-5 shrink-0 text-accent" aria-hidden />
            <DialogTitle className="text-[13px] font-semibold text-foreground">
              {required
                ? t("updates.mandatoryTitle", { version })
                : t("updates.checkFailedTitle")}
            </DialogTitle>
          </div>
          <div className="space-y-3 p-4">
            <DialogDescription className="text-[12px] text-muted">
              {required
                ? t("updates.mandatoryBody")
                : t("updates.checkFailedBody", { version })}
            </DialogDescription>
            {required && installing ? (
              <p className="text-[11px] text-muted" data-testid="update-progress">
                {percent === null
                  ? t("settings.updates.downloading")
                  : t("settings.updates.downloadingPercent", { percent })}
              </p>
            ) : null}
          </div>
          <div className="flex items-center justify-end gap-2 border-t border-border px-4 py-3">
            {required ? (
              <>
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => void windowChrome.quit()}
                  data-testid="update-quit"
                >
                  {t("updates.quit")}
                </Button>
                <Button
                  size="sm"
                  onClick={() => void install()}
                  disabled={installing}
                  data-testid="update-install"
                >
                  {t("updates.update")}
                </Button>
              </>
            ) : (
              <>
                <Button
                  size="sm"
                  onClick={() => void retry()}
                  disabled={retrying}
                  data-testid="update-retry"
                >
                  {t("updates.retry")}
                </Button>
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => setPending(null)}
                  data-testid="update-continue"
                >
                  {t("updates.continue")}
                </Button>
              </>
            )}
          </div>
        </DialogContent>
      </Dialog>
    );
  }

  if (!available) {
    return null;
  }

  return (
    <div
      role="status"
      data-testid="update-banner"
      className="animate-fade-in flex min-h-9 items-center gap-2 border-b border-border bg-surface px-3 text-xs text-foreground"
    >
      <Download className="size-4 shrink-0 text-accent" aria-hidden />
      <span className="min-w-0 flex-1 truncate">
        {t("updates.available", { version: available.version })}
        {installing ? (
          <span className="ml-2 text-muted">
            {percent === null
              ? t("settings.updates.downloading")
              : t("settings.updates.downloadingPercent", { percent })}
          </span>
        ) : null}
      </span>
      <Button
        size="xs"
        onClick={() => void install()}
        disabled={installing}
        data-testid="update-install"
      >
        {t("updates.update")}
      </Button>
      <Button
        variant="ghost"
        size="xs"
        onClick={() => setAvailable(null)}
        disabled={installing}
        data-testid="update-later"
      >
        {t("updates.later")}
      </Button>
    </div>
  );
}
