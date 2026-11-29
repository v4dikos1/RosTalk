import { useTranslation } from "react-i18next";
import { useState } from "react";
import { Snowflake } from "lucide-react";
import { Button } from "@/components/ui/button";
import { CATALOG, itemName, rarityOf, SPIN_COST, type SpinReceipt } from "./api";
import { Ornament } from "./art/Ornament";
import type { ArtLocale } from "./locales/art";
import { GAME_NS } from "./locales/game";
import "./reel.css";

export function Roulette({ balance, busy, retry, receipt, error, onOpen }: { balance: number; busy: boolean; retry: boolean; receipt: SpinReceipt | null; error: string; onOpen: () => void }) {
  const { t, i18n } = useTranslation(GAME_NS);
  const [skippedId, setSkippedId] = useState<string | null>(null);
  const locale: ArtLocale = i18n.language.startsWith("ru") ? "ru" : "en";
  const rarity = receipt ? rarityOf(receipt.itemId) : null;
  const cards = Array.from({ length: 15 }, (_, index) => index === 7 && receipt ? receipt.itemId : CATALOG[index % CATALOG.length]!.id);
  return <section className="ny-reel-panel" aria-label={t("reel.title")}>
    <div className="ny-reel-heading"><h2>{t("reel.title")}</h2><span className="ny-balance"><Snowflake size={16} aria-hidden="true" /> {t("reel.balance")}: <strong>{balance}</strong></span></div>
    <div className="ny-reel" aria-hidden="true"><div key={receipt?.requestId ?? "empty"} className={`ny-reel-track${receipt && skippedId !== receipt.requestId ? " ny-reel-reveal" : ""}`}>{cards.map((id, i) => <div className={`ny-reel-card ny-border-${rarityOf(id) ?? "common"}`} key={i}><Ornament itemId={id} locale={locale} /></div>)}</div></div>
    <div aria-live="polite" className={receipt ? "ny-reel-result" : undefined}>{receipt && <><span className="ny-result-art"><Ornament itemId={receipt.itemId} locale={locale} /></span><p>{t("reel.result")}: {itemName(receipt.itemId, locale)}{rarity && <> · <span className={`ny-rarity-text ny-rarity-${rarity}`}>{t(`rarity.${rarity}`)}</span></>}{receipt.duplicate && <> · {t("reel.duplicate")}</>}</p></>}</div>
    {error && <p role="alert">{error}</p>}
    <div className="ny-reel-actions"><Button disabled={busy || (!retry && balance < SPIN_COST)} onClick={onOpen}>{t(retry ? "reel.retry" : "reel.open")}</Button>{receipt && <Button variant="ghost" onClick={() => setSkippedId(receipt.requestId)}>{t("reel.skip")}</Button>}</div>
  </section>;
}
