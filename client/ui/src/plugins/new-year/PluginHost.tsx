import { lazy, Suspense, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Snowflake, TreePine } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { coreApi } from "@/core";
import { useAppStore } from "@/store/appStore";
import { useChatStore } from "@/store/chatStore";
import { useCoreStore } from "@/store/coreStore";
import { useSettingsStore } from "@/store/settingsStore";
import { read, support, supportClock, write, type Support } from "./support";

const GameRoot = lazy(() => import("@/features/new-year/GameRoot"));

export function PluginHost() {
  const { t } = useTranslation();
  const state = useCoreStore((s) => s.state);
  const proxy = useChatStore((s) => s.proxy);
  const settings = useSettingsStore((s) => s.settings);
  const persisted = useSettingsStore((s) => s.persistedNewYear);
  const installPending = useSettingsStore((s) => s.newYearUpdatePending);
  const update = useSettingsStore((s) => s.update);
  const app = useAppStore();
  const [result, setResult] = useState<{ scope: string; support: Support | null } | null>(null);
  const [promoScope, setPromoScope] = useState<string | null>(null);
  const [installErrorScope, setInstallErrorScope] = useState<string | null>(null);
  const previousScope = useRef("");
  const self = state?.users.find((user) => user.id === state.selfUserId);
  const serverId = state?.server?.id;
  const scope = state?.connection === "connected" && serverId && self && proxy ? `${serverId}:${self.id}:${self.connectedAtUnixMs}:${proxy.baseUrl}` : "";
  const setting = settings?.plugins.newYear ?? "absent";
  const enabled = setting === "enabled" && persisted === "enabled";
  const seenKey = `rostalk.newYear.seen:${serverId}:2026-12`;
  // The auto-open marker survives reconnects: it belongs to the reader and the
  // server, not to one connection's clock or proxy address.
  const openKey = `rostalk.newYear.open:${serverId}:${self?.id}:2026-12`;
  const modalBusy = app.settingsOpen || app.wizardOpen || app.connectOpen || app.hostingOpen || app.serverSettingsOpen || app.serverListOpen || app.inviteOpen || app.paletteOpen || app.avatarViewerOpen || app.channelPasswordId !== null;

  useEffect(() => {
    if (!scope || !proxy || !settings?.onboardingComplete || app.wizardOpen || app.newYearUninstalling || installPending || setting === "disabled" || (setting === "absent" && (persisted !== "absent" || read(seenKey) === "1" || read(`rostalk.newYear.uninstalled:${scope}`) === "1"))) return;
    let live = true;
    let timer: number | undefined;
    const refresh = async () => {
      const value = await coreApi.chatProxy().then((actual) => {
        if (!live || !actual || actual.baseUrl !== proxy.baseUrl || actual.token !== proxy.token) return null;
        return support(proxy, scope);
      }).catch(() => null);
      if (!live) return;
      setResult({ scope, support: value });
      if (value?.apiVersion !== 1 || value.refreshAt === undefined || (setting === "absent" && value.phase !== "upcoming")) return;
      const { refreshAt } = value;
      const schedule = () => {
        const remaining = Math.ceil(refreshAt - supportClock());
        if (remaining <= 0) void refresh();
        // Long phases can exceed the largest browser timeout. The intermediate
        // wake only rearms the timer and never reads support.
        else timer = window.setTimeout(schedule, Math.min(remaining, 2_147_483_647));
      };
      schedule();
    };
    void refresh();
    return () => { live = false; window.clearTimeout(timer); };
  }, [scope, proxy, settings?.onboardingComplete, app.wizardOpen, app.newYearUninstalling, setting, persisted, installPending, seenKey]);

  const available = result?.scope === scope && result.support?.apiVersion === 1 && (result.support.phase === "active" || result.support.phase === "gallery");
  const phase = result?.scope === scope ? result.support?.phase ?? null : null;
  const setNewYearPhase = useAppStore((state) => state.setNewYearPhase);
  useEffect(() => { setNewYearPhase(phase); }, [phase, setNewYearPhase]);
  useEffect(() => {
    if (!scope || !available || modalBusy || app.newYearUninstalling || app.newYearTarget || !result?.support) return;
    if (setting === "absent" && read(seenKey) !== "1" && read(`rostalk.newYear.uninstalled:${scope}`) !== "1" && result.support.phase === "active") {
      write(seenKey, "1"); queueMicrotask(() => setPromoScope(scope));
    } else if (enabled && result.support.phase === "active" && read(openKey) !== "1") {
      write(openKey, "1"); app.openNewYear({ kind: "self" });
    }
  }, [scope, available, modalBusy, app.newYearUninstalling, app.newYearTarget, app.openNewYear, result, setting, enabled, seenKey, openKey]);

  useEffect(() => {
    const changed = previousScope.current !== "" && previousScope.current !== scope;
    previousScope.current = scope;
    const target = app.newYearTarget;
    const missingPeer = target?.kind === "peer" &&
      !state?.members.some((member) => member.id === target.userId) &&
      !state?.users.some((user) => user.id === target.userId);
    if (changed || !enabled || !scope || missingPeer) app.closeNewYear();
  }, [enabled, scope, state?.members, state?.users, app.newYearTarget, app.closeNewYear]);

  const showPromo = promoScope === scope && phase === "active" && (setting === "absent" || (setting === "enabled" && persisted !== "enabled")) && !modalBusy;
  const install = async () => {
    const attemptScope = scope;
    setInstallErrorScope(null);
    try {
      await update({ plugins: { newYear: "enabled" } });
      if (useSettingsStore.getState().persistedNewYear === "enabled") setPromoScope((current) => current === attemptScope ? null : current);
      else setInstallErrorScope(attemptScope);
    } catch { setInstallErrorScope(attemptScope); }
  };
  const target = app.newYearTarget;
  return <>
    <Dialog open={showPromo} onOpenChange={(open) => { if (!open) setPromoScope(null); }}><DialogContent closeLabel={t("newYearShell.close")} className="w-[min(480px,92vw)] rounded-[14px] border-[#b2a27d] bg-[#efe6d2] p-0 text-[#26352d]"><div className="flex items-center gap-4 border-b border-[#c9a227] p-5 pr-12"><span className="flex size-16 shrink-0 items-center justify-center border border-dashed border-[#8e3b46] text-[#8e3b46]"><TreePine size={32} aria-hidden="true" /></span><div><DialogTitle className="font-[Georgia,serif] text-2xl font-normal">{t("newYearShell.title")}</DialogTitle><DialogDescription className="mt-1 text-sm text-[#455248]">{t("newYearShell.description")}</DialogDescription></div></div><div className="p-5"><p className="mb-4 flex gap-2 text-xs text-[#455248]"><Snowflake size={16} aria-hidden="true" />{t("newYearShell.activity")}</p>{installErrorScope === scope && <p role="alert" className="mb-3 text-sm text-[#8e3b46]">{t("newYearShell.saveError")}</p>}<div className="flex gap-2"><Button className="bg-[#26352d] text-[#f2ebdd] hover:bg-[#354b3d]" disabled={installPending} onClick={() => void install()}>{t("newYearShell.install")}</Button><Button variant="ghost" className="text-[#26352d]" onClick={() => setPromoScope(null)}>{t("newYearShell.later")}</Button></div></div></DialogContent></Dialog>
    {enabled && target && !modalBusy && result?.scope === scope && !available && <Dialog open onOpenChange={(open) => { if (!open) app.closeNewYear(); }}><DialogContent closeLabel={t("newYearShell.close")}><DialogTitle>{t("newYearShell.title")}</DialogTitle><DialogDescription>{phase === "upcoming" ? t("newYearShell.beforeStart") : phase === "closed" ? t("newYearShell.ended") : t("newYearShell.unavailable")}</DialogDescription><Button onClick={app.closeNewYear}>{t("newYearShell.later")}</Button></DialogContent></Dialog>}
    {enabled && available && scope && proxy && serverId && self && target && !modalBusy && <Suspense fallback={null}><GameRoot key={`${scope}:${phase}`} proxy={proxy} serverId={serverId} selfId={self.id} target={target} onClose={app.closeNewYear} /></Suspense>}
  </>;
}
