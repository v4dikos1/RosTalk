import { ArrowRightLeft, RefreshCw } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { useCoreStore } from "@/store/coreStore";
import type { GameState, TradeRequest } from "./api";
import { Ornament } from "./art/Ornament";
import { useOrnamentCatalog } from "./catalog";
import type { ArtLocale } from "./locales/art";
import { GAME_NS } from "./locales/game";
import { newRequestId, type GameStoreState } from "./store";

export function Exchange({ selfId, state, store, locale }: {
  selfId: number; state: GameState; store: GameStoreState; locale: ArtLocale;
}) {
  const { t } = useTranslation(GAME_NS);
  const catalog = useOrnamentCatalog();
  const members = useCoreStore((s) => s.state?.members);
  const users = useCoreStore((s) => s.state?.users);
  const people = new Map([...(members ?? []), ...(users ?? [])].map((user) => [user.id, user.nickname]));
  people.delete(selfId);
  const [peer, setPeer] = useState(0);
  const [give, setGive] = useState("");
  const [want, setWant] = useState("");
  const [notice, setNotice] = useState("");
  const free = new Map(state.inventory.map(({ itemId, qty }) => [itemId, qty]));
  for (const { itemId } of state.layout.placements) free.set(itemId, (free.get(itemId) ?? 0) - 1);
  const spare = [...free].filter(([, count]) => count > 0);
  const offered = (free.get(give) ?? 0) > 0 ? give : spare[0]?.[0] ?? "";
  const options = catalog.items.filter(({ id }) => id !== offered);
  const wanted = options.some(({ id }) => id === want) ? want : options[0]?.id ?? "";
  const disabled = !!store.draft || !!store.busy;
  const send = async (request: TradeRequest) => {
    setNotice("");
    if (await store.trade(request)) {
      setNotice(request.action === "accept" ? t("trade.done") : request.action === "offer" ? t("trade.sent") : "");
    }
  };
  return <aside className="ny-card ny-exchange">
    <header className="ny-card-h">
      <h3>{t("trade.title")}</h3>
      <Button size="icon" variant="ghost" disabled={!!store.busy} aria-label={t("trade.refresh")} onClick={() => void store.load()}><RefreshCw size={15} /></Button>
    </header>
    {store.draft && <p>{t("trade.draft")}</p>}
    {notice && <p role="status">{notice}</p>}
    {state.trades?.length === 0 && <p>{t("trade.none")}</p>}
    {state.trades?.map(({ id, peer, incoming, offered, wanted }) => {
      const from = incoming ? wanted : offered;
      const to = incoming ? offered : wanted;
      const available = (free.get(from) ?? 0) > 0;
      return <section key={id}>
        <strong>{t(incoming ? "trade.incoming" : "trade.outgoing")} · {people.get(peer) || t("trade.member", { id: peer })}</strong>
        <div className="ny-exchange-pair">
          <span>{t("trade.give")}<Ornament itemId={from} locale={locale} />{catalog.name(from, locale)}</span>
          <ArrowRightLeft size={16} />
          <span>{t(incoming ? "trade.receive" : "trade.want")}<Ornament itemId={to} locale={locale} />{catalog.name(to, locale)}</span>
        </div>
        {incoming && !available && <p>{t("trade.unavailable")}</p>}
        {incoming && <Button size="sm" disabled={disabled || !available} onClick={() => void send({ id, peer, action: "accept" })}>{t("trade.accept")}</Button>}
        <Button variant="ghost" size="sm" disabled={disabled} onClick={() => void send({ id, peer, action: "close" })}>{t(incoming ? "trade.decline" : "trade.cancel")}</Button>
      </section>;
    })}
    {offered ? <section>
      <label>{t("trade.peer")}<select value={peer} onChange={(e) => setPeer(Number(e.target.value))}>
        <option value={0}>{t("trade.choose")}</option>
        {[...people].map(([id, name]) => <option key={id} value={id}>{name} · #{id}</option>)}
      </select></label>
      <label>{t("trade.give")}<select value={offered} onChange={(e) => setGive(e.target.value)}>
        {spare.map(([id, count]) => <option key={id} value={id}>{catalog.name(id, locale)} × {count}</option>)}
      </select></label>
      <label>{t("trade.want")}<select value={wanted} onChange={(e) => setWant(e.target.value)}>
        {options.map(({ id }) => <option key={id} value={id}>{catalog.name(id, locale)}</option>)}
      </select></label>
      <Button size="sm" disabled={disabled || !people.has(peer) || !wanted} onClick={() => void send({ id: newRequestId(), peer, offered, wanted, action: "offer" })}>{t("trade.send")}</Button>
    </section> : <p>{t("trade.empty")}</p>}
  </aside>;
}
