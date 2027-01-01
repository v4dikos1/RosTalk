import { useTranslation } from "react-i18next";
import { useEffect, useState } from "react";
import { Snowflake, TreePine } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { coreApi } from "@/core";
import { useCoreStore } from "@/store/coreStore";
import { useSettingsStore } from "@/store/settingsStore";
import { useChatStore } from "@/store/chatStore";
import { useAppStore } from "@/store/appStore";
import { clearPreferences, support, write, type Support } from "./support";

export function PluginSettings() {
  const { t } = useTranslation();
  const status = useSettingsStore((s) => s.settings?.plugins.newYear ?? "absent");
  const persisted = useSettingsStore((s) => s.persistedNewYear);
  const pending = useSettingsStore((s) => s.newYearUpdatePending);
  const error = useSettingsStore((s) => s.error);
  const update = useSettingsStore((s) => s.update);
  const state = useCoreStore((s) => s.state);
  const proxy = useChatStore((s) => s.proxy);
  const connected = state?.connection === "connected";
  const self = state?.users.find((user) => user.id === state.selfUserId);
  const scope = connected && state?.server?.id && self && proxy ? `${state.server.id}:${self.id}:${self.connectedAtUnixMs}:${proxy.baseUrl}` : "";
  const [result, setResult] = useState<{ scope: string; value: Support | null } | null>(null);
  useEffect(() => {
    if (!scope || !proxy || status !== "enabled" || persisted !== "enabled") return;
    let live = true;
    void coreApi.chatProxy().then((actual) => live && actual && actual.baseUrl === proxy.baseUrl && actual.token === proxy.token ? support(proxy, scope) : null)
      .then((value) => { if (live) setResult({ scope, value }); }).catch(() => { if (live) setResult({ scope, value: null }); });
    return () => { live = false; };
  }, [scope, proxy, status, persisted]);
  const checked = result?.scope === scope && scope !== "";
  const compatible = checked && result.value?.apiVersion === 1;
  const connectionText = !connected ? t("newYearShell.offline") : status !== "enabled" || persisted !== "enabled" ? t("newYearShell.notChecked") : !checked ? t("newYearShell.checking") : compatible ? t("newYearShell.supported", { season: result.value!.season, phase: t(`newYearShell.phase.${result.value!.phase}`) }) : t("newYearShell.unavailable");
  const remove = async () => {
    useAppStore.getState().setNewYearUninstalling(true);
    try {
      await update({ plugins: { newYear: "absent" } });
      if (useSettingsStore.getState().persistedNewYear !== "absent") return;
      clearPreferences();
      const state = useCoreStore.getState().state;
      const self = state?.users.find((user) => user.id === state.selfUserId);
      const proxy = useChatStore.getState().proxy;
      if (state?.connection === "connected" && state.server?.id && self && proxy) write(`rostalk.newYear.uninstalled:${state.server.id}:${self.id}:${self.connectedAtUnixMs}:${proxy.baseUrl}`, "1");
    } finally { useAppStore.getState().setNewYearUninstalling(false); }
  };
  return <section data-setting-id="plugins.newYear" className="rounded-xl border border-[#c5bba5] bg-[#efe6d2] p-4 text-[#26352d]"><div className="flex items-start gap-4"><span className="flex size-16 shrink-0 items-center justify-center border border-dashed border-[#8e3b46] text-[#8e3b46]"><TreePine size={30} aria-hidden="true" /></span><div className="min-w-0 space-y-2"><div className="flex flex-wrap items-center gap-2"><h2 className="font-[Georgia,serif] text-xl font-normal">{t("newYearShell.title")}</h2>{(!connected || !checked || compatible) && <Badge variant="outline" className="border-[#a9997b] text-[#455248]">{t(`newYearShell.${status}`)}</Badge>}</div><p className="text-sm text-[#455248]">{t("newYearShell.description")}</p></div></div><p className="mt-4 flex items-center gap-2 text-xs text-[#455248]" role="status"><Snowflake size={14} aria-hidden="true" />{connectionText}</p><p className="mt-2 text-xs text-[#455248]">{t("newYearShell.activity")}</p>{error && <p role="alert" className="mt-2 text-[#8e3b46]">{t("newYearShell.saveError")}</p>}<div className="mt-4 flex gap-2">{status === "absent" ? <Button className="bg-[#26352d] text-[#f2ebdd] hover:bg-[#354b3d]" disabled={pending} onClick={() => void update({ plugins: { newYear: "enabled" } })}>{t("newYearShell.install")}</Button> : <><Button className="bg-[#26352d] text-[#f2ebdd] hover:bg-[#354b3d]" disabled={pending} onClick={() => void update({ plugins: { newYear: status === "enabled" ? "disabled" : "enabled" } })}>{t(status === "enabled" ? "newYearShell.disable" : "newYearShell.enable")}</Button><Button variant="ghost" className="text-[#26352d]" disabled={pending} onClick={() => void remove()}>{t("newYearShell.remove")}</Button></>}</div></section>;
}
