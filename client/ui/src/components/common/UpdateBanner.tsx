import { Download } from "lucide-react";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";

import { Button } from "@/components/ui/button";
import { coreApi } from "@/core";
import type { UpdateInfo, UpdateProgress } from "@/core/api";
import { runCoreAction } from "@/store/coreStore";

/**
 * Non-blocking "Доступна vX" strip (P34, ADR 0019).
 *
 * The core runs the automatic check at most once a day and stamps the attempt
 * before the request; a failure (offline, no source, a missing manifest) is
 * silent here by design. Nothing installs without this confirmation: the
 * "Обновить" button is the only path to `installUpdate`, which downloads,
 * verifies the signature and restarts the client (ADR 0019 item 4).
 *
 * "Позже" hides the strip for the rest of the run; the next automatic check is
 * at least a day away, so no separate "do not remind me" state is needed.
 */
export function UpdateBanner() {
  const { t } = useTranslation();
  const [available, setAvailable] = useState<UpdateInfo | null>(null);
  const [installing, setInstalling] = useState(false);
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
        // The startup check stays quiet: the attempt is already stamped.
      });
    return () => {
      alive = false;
    };
  }, []);

  if (!available) {
    return null;
  }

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
