import { useEffect, useState, type FormEvent } from "react";
import { useTranslation } from "react-i18next";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { coreApi } from "@/core";
import type { ChatProxyView } from "@/core/api";

import { AdminCard, AdminField, AdminPending } from "./AdminCommon";

type Source = "none" | "environment" | "saved";
type Failure = "unsupported" | "invalid" | "rejected" | "limited" | "unavailable" | "failed";

const errors: Record<string, Failure> = {
  invalid_credentials: "invalid",
  credentials_rejected: "rejected",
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
  const { source } = (await response.json()) as { source: string };
  if (source !== "none" && source !== "environment" && source !== "saved") throw new Error("failed");
  return source;
}

function failureKey(error: unknown): Failure {
  const key = error instanceof Error ? error.message : "";
  switch (key) {
    case "unsupported":
    case "invalid":
    case "rejected":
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
  const [clientId, setClientId] = useState("");
  const [clientSecret, setClientSecret] = useState("");
  const [failure, setFailure] = useState<Failure | null>(null);
  const [busy, setBusy] = useState(false);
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

  async function save(event: FormEvent) {
    event.preventDefault();
    if (!settings || busy || !clientId.trim() || !clientSecret.trim()) return;
    setBusy(true);
    setFailure(null);
    try {
      const source = await requestSettings(settings.proxy, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ clientId: clientId.trim(), clientSecret: clientSecret.trim() }),
      });
      setSettings({ proxy: settings.proxy, source });
      setClientId("");
      setClientSecret("");
    } catch (error) {
      setFailure(failureKey(error));
    } finally {
      setBusy(false);
    }
  }

  return (
    <AdminCard className="max-w-xl" title={t("admin.soundCloud.title")} hint={t("admin.soundCloud.hint")}>
      <AdminPending pending={!settings && !failure} />
      {settings && (
        <form className="mt-3 space-y-3" autoComplete="off" onSubmit={(event) => void save(event)}>
          <p role="status" className="text-xs text-muted">
            {t(`admin.soundCloud.source.${settings.source}`)}
          </p>
          <AdminField label={t("admin.soundCloud.clientId")}>
            <Input required maxLength={256} value={clientId} spellCheck={false} disabled={busy}
              onChange={(event) => setClientId(event.target.value)} />
          </AdminField>
          <AdminField label={t("admin.soundCloud.clientSecret")}>
            <Input type="password" autoComplete="new-password" required maxLength={256}
              value={clientSecret} disabled={busy} onChange={(event) => setClientSecret(event.target.value)} />
          </AdminField>
          <div className="flex flex-wrap items-center gap-3">
            <Button type="submit" size="sm" disabled={busy || !clientId.trim() || !clientSecret.trim()}>
              {t(busy ? "admin.soundCloud.checking" : "admin.soundCloud.save")}
            </Button>
            <a className="text-xs text-accent underline" href="https://developers.soundcloud.com/docs/api/register-app"
              target="_blank" rel="noreferrer noopener">{t("music.search.credentials")}</a>
          </div>
        </form>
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
