import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";

import { Button } from "@/components/ui/button";
import { coreApi } from "@/core";
import type { ChatProxyView } from "@/core/api";

import { AdminCard, AdminPending } from "./AdminCommon";

type Source = "web" | "none" | "environment" | "saved" | "unknown";
type Failure = "unsupported" | "limited" | "unavailable" | "failed";

const errors: Record<string, Failure> = {
  rate_limited: "limited",
  music_search_unavailable: "unavailable",
};

async function requestSettings(proxy: ChatProxyView, init: RequestInit): Promise<Source> {
  const response = await fetch(`${proxy.baseUrl}/music/settings`, {
    ...init,
    headers: {
      "X-RosTalk-Proxy-Token": proxy.token,
      ...init.headers,
    },
  });
  if (response.status === 404 || response.status === 501) throw new Error("unsupported");
  if (!response.ok) {
    const body = await response.json().catch(() => null) as { error?: { code?: string } } | null;
    throw new Error(errors[body?.error?.code ?? ""] ?? "failed");
  }
  const { source } = (await response.json()) as { source?: string };
  switch (source) {
    case "web":
    case "none":
    case "environment":
    case "saved":
      return source;
    default:
      // A newer server may add another source; show a neutral status instead
      // of failing the whole panel.
      return "unknown";
  }
}

function failureKey(error: unknown): Failure {
  const key = error instanceof Error ? error.message : "";
  switch (key) {
    case "unsupported":
    case "limited":
    case "unavailable":
      return key;
    default:
      return "failed";
  }
}

export function SoundCloudPanel() {
  const { t } = useTranslation();
  const [settings, setSettings] = useState<{ proxy: ChatProxyView; source: Source } | null>(null);
  const [failure, setFailure] = useState<Failure | null>(null);
  const [retry, setRetry] = useState(0);

  useEffect(() => {
    const abort = new AbortController();
    void coreApi.chatProxy().then(async (proxy) => {
      if (!proxy) throw new Error("failed");
      if (proxy.baseUrl.startsWith("fixture://")) throw new Error("unsupported");
      const source = await requestSettings(proxy, { signal: abort.signal });
      if (!abort.signal.aborted) setSettings({ proxy, source });
    }).catch((error: unknown) => {
      if (!abort.signal.aborted) setFailure(failureKey(error));
    });
    return () => abort.abort();
  }, [retry]);

  return (
    <AdminCard className="max-w-xl" title={t("admin.soundCloud.title")} hint={t("admin.soundCloud.hint")}>
      <AdminPending pending={!settings && !failure} />
      {settings && (
        <p role="status" className="mt-3 text-xs text-muted">
          {t(`admin.soundCloud.source.${settings.source}`)}
        </p>
      )}
      {failure && (
        <p role="alert" className="mt-2 text-xs text-danger">{t(`admin.soundCloud.error.${failure}`)}</p>
      )}
      {!settings && failure && failure !== "unsupported" && (
        <Button className="mt-2" size="sm" variant="secondary" onClick={() => {
          setFailure(null);
          setRetry((value) => value + 1);
        }}>{t("chat.retry")}</Button>
      )}
    </AdminCard>
  );
}
