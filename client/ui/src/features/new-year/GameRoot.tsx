import { Droplet, RefreshCw, Snowflake } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useStore } from "zustand";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import type { ChatProxyView } from "@/core/api";
import { createGameApi, errorKey, type GameState, type GameTarget } from "./api";
import { Calendar, formatDay, formatMoment, HISTORY_KINDS } from "./Calendar";
import { Roulette } from "./Roulette";
import { TreeEditor } from "./TreeEditor";
import { TreeViewer } from "./TreeViewer";
import { GAME_NS } from "./locales/game";
import type { ArtLocale } from "./locales/art";
import { createGameStore, scopeKey, type GameStore } from "./store";
import "./game.css";

export interface GameRootProps {
  proxy: ChatProxyView;
  serverId: string;
  selfId: number;
  target: GameTarget;
  onClose: () => void;
}

type CardId = "calendar" | "reel";

function Skeleton() {
  return <div className="ny-skeleton" aria-hidden="true"><span /><span /><span /></div>;
}

/** The accrual journal of the snowflake panel: signed amounts in the server zone. */
function FlakeJournal({ state, locale }: { state: GameState; locale: ArtLocale }) {
  const { t } = useTranslation(GAME_NS);
  if (state.history.length === 0) return null;
  return <section className="ny-ledger" aria-labelledby="ny-ledger-title">
    <h4 id="ny-ledger-title">{t("history.title")}</h4>
    <ul className="ny-history" data-testid="ny-history">
      {state.history.map((entry, index) => <li key={`${entry.at}-${index}`}>
        <span>{t(`history.kind.${HISTORY_KINDS.includes(entry.kind) ? entry.kind : "other"}`)}</span>
        <time dateTime={entry.at}>{formatMoment(entry.at, locale, state.zone)}</time>
        <strong>{entry.delta > 0 ? `+${entry.delta}` : entry.delta}</strong>
      </li>)}
    </ul>
  </section>;
}

function Game({ store, target, locale }: { store: GameStore; target: GameTarget; locale: ArtLocale }) {
  const { t } = useTranslation(GAME_NS);
  const s = useStore(store);
  const [card, setCard] = useState<CardId>("calendar");
  const self = target.kind === "self";
  const shell = useRef<HTMLDivElement>(null);
  const handedFocus = useRef(false);

  useEffect(() => {
    if (!self) return;
    const refresh = () => void store.getState().load();
    window.addEventListener("focus", refresh);
    return () => window.removeEventListener("focus", refresh);
  }, [store, self]);

  // The dialog opens on the scene, not on the close button: the tree is what
  // the window is about and its keys drive the camera. Focus is handed over
  // once, when the content is ready, so a later refresh cannot steal it back;
  // a window without a scene (before the season, an error) focuses its own
  // shell so the focus trap still holds inside the dialog.
  const ready = self ? s.state !== null || s.error !== null : s.peer.status !== "loading";
  useEffect(() => {
    if (!ready || handedFocus.current) return;
    handedFocus.current = true;
    const root = shell.current;
    (root?.querySelector<HTMLElement>(".ny-scene") ?? root)?.focus({ preventScroll: true });
  }, [ready]);

  const reload = () => void (self ? s.load() : s.loadPeer());
  const errorText = s.error ? t(`errors.${errorKey(s.error)}`) : "";
  const banner = s.error && s.error.op !== "spin" && s.error.op !== "layout" ? errorText : "";
  const fatal = self && s.state === null && s.error !== null;
  const title = self ? t("title") : t("titlePeer", { name: target.kind === "peer" ? target.nickname : "" });
  const description = self
    ? s.state ? (s.state.phase === "active" ? formatDay(s.state.day, locale) : t(`phase.${s.state.phase}`)) : t("description")
    : t("descriptionPeer");
  const toggleCard = () => setCard((current) => current === "reel" ? "calendar" : "reel");
  const game = s.state;
  const claimedToday = game !== null && game.claims.some((claim) => claim.day === game.day);
  const wateredToday = game !== null && game.wateredDays.includes(game.day);
  const canWater = self && game !== null && game.phase === "active" && game.enrolled && claimedToday && !wateredToday && game.water >= 1;

  return <div className="ny-shell" ref={shell} tabIndex={-1}>
    <header className="ny-top">
      <span className="ny-event-mark" aria-hidden="true"><Snowflake size={16} /></span>
      <div className="ny-titles">
        <DialogTitle asChild><h2>{title}</h2></DialogTitle>
        <DialogDescription asChild><p>{description}</p></DialogDescription>
      </div>
      <div className="ny-top-actions">
        {self && s.state && <Button variant="ghost" className="ny-flake" aria-pressed={card === "reel"} aria-label={t("flakes.label", { count: s.state.flakes })} title={t("reel.title")} onClick={toggleCard}>
          <Snowflake size={14} aria-hidden="true" /><span>{s.state.flakes}</span>
        </Button>}
        <Button variant="ghost" size="icon" className="ny-refresh" aria-label={t("refresh")} title={t("refresh")} disabled={s.loading || s.busy !== null} onClick={reload}>
          <RefreshCw className={s.loading ? "animate-spin" : undefined} size={16} aria-hidden="true" />
        </Button>
      </div>
    </header>

    {banner && <div className="ny-banner" role="alert" data-testid="ny-error">
      <span>{banner}</span>
      {!fatal && <Button variant="ghost" size="xs" onClick={reload}>{t("retry")}</Button>}
      <Button variant="ghost" size="xs" onClick={() => s.clearError()}>{t("dismiss")}</Button>
    </div>}

    <div className="ny-body">
      {fatal
        ? <div className="ny-fatal" data-testid="ny-fatal">
          <p>{s.error?.code === "event_closed" ? t("state.ended") : errorText}</p>
          <Button onClick={reload} disabled={s.loading}>{t("retry")}</Button>
        </div>
        : self && s.state
          ? s.state.phase === "upcoming"
            ? <div className="ny-summary" data-testid="ny-before-start">
              <Snowflake size={22} aria-hidden="true" />
              <p>{t("state.beforeStart")}</p>
            </div>
            : <>
              <TreeEditor state={s.state} draft={s.draft} busy={s.busy !== null} conflict={s.conflict}
                error={s.error?.op === "layout" ? errorText : ""} locale={locale}
                sceneActions={canWater ? <Button variant="secondary" size="sm" className="ny-water" disabled={s.busy !== null} onClick={() => void s.water()}>
                  <Droplet size={16} aria-hidden="true" />{s.busy === "water" ? t("tree.watering") : t("tree.waterAction")}
                </Button> : undefined}
                onDraft={s.setDraft} onSave={() => void s.saveLayout()} onReload={s.reloadLayout} onReapply={s.reapplyDraft} />
              {card === "reel"
                ? <aside className="ny-card ny-card-reel" aria-labelledby="ny-flakes-title">
                  <div className="ny-flakes-head">
                    <header className="ny-card-h">
                      <h3 id="ny-flakes-title">{t("reel.title")}</h3>
                      <span className="ny-flakes-balance"><Snowflake size={14} aria-hidden="true" /><strong>{s.state.flakes}</strong></span>
                    </header>
                    <p className="ny-reel-source">{t("reel.source")}</p>
                  </div>
                  <Roulette balance={s.state.flakes} busy={s.busy !== null || (s.state.phase !== "active" && !s.retryId)} retry={!!s.retryId}
                    receipt={s.receipt} error={s.error?.op === "spin" ? errorText : ""} onOpen={() => void s.spin()} />
                  <FlakeJournal state={s.state} locale={locale} />
                </aside>
                : <Calendar state={s.state} busy={s.busy} locale={locale} lastClaim={s.lastClaim}
                  onClaim={() => void s.claim()} />}
            </>
          : self ? <Skeleton />
            : <div className="ny-board ny-board-peer">
              {s.peer.tree
                ? <TreeViewer tree={s.peer.tree} locale={locale} />
                : <p className="ny-peer-note" role="status">{s.peer.status === "loading" ? t("peer.loading") : s.peer.status === "empty" ? t("peer.empty") : errorText}</p>}
            </div>}
    </div>
  </div>;
}

export default function GameRoot({ proxy, serverId, selfId, target, onClose }: GameRootProps) {
  const { t, i18n } = useTranslation(GAME_NS);
  const peerId = target.kind === "peer" ? target.userId : 0;
  const locale: ArtLocale = i18n.language.startsWith("ru") ? "ru" : "en";
  const { baseUrl, token } = proxy;
  const store = useMemo(
    () => createGameStore(createGameApi({ baseUrl, token }), scopeKey(serverId, selfId), peerId ? { kind: "peer", userId: peerId, nickname: "" } : { kind: "self" }),
    [baseUrl, token, serverId, selfId, peerId],
  );

  useEffect(() => {
    store.getState().activate();
    void (peerId ? store.getState().loadPeer() : store.getState().load());
    return () => store.getState().dispose();
  }, [store, peerId]);

  return <Dialog open onOpenChange={(open) => { if (!open) onClose(); }}>
    {/* ADR 0049: the event window is always the dark graphite preset, whatever
        theme the app uses; autofocus is handed to the scene instead. */}
    <DialogContent className="new-year-game ny-dialog max-h-none p-0" closeLabel={t("close")} data-testid="new-year-game" data-preset="rostalk"
      onOpenAutoFocus={(event) => event.preventDefault()}>
      <Game store={store} target={target} locale={locale} />
    </DialogContent>
  </Dialog>;
}
