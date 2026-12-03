import { useTranslation } from "react-i18next";
import { useEffect, useState, type CSSProperties } from "react";
import { Button } from "@/components/ui/button";
import { SCENE_REWARDS, SPIN_COST, type SpinReceipt } from "./api";
import { useOrnamentCatalog } from "./catalog";
import { Ornament } from "./art/Ornament";
import type { ArtLocale } from "./locales/art";
import { GAME_NS } from "./locales/game";
import "./reel.css";

const PRIZE_SLOT = 24;
const CARD_COUNT = PRIZE_SLOT + 5;

/** The reel itself: the strip, the result of the last open and the two actions. */
export function Roulette({ balance, busy, retry, receipt, includeDecor = false, error, onOpen }: { balance: number; busy: boolean; retry: boolean; receipt: SpinReceipt | null; includeDecor?: boolean; error: string; onOpen: () => void }) {
  const { t, i18n } = useTranslation(GAME_NS);
  const { items: catalog, name: itemName, rarity: rarityOf } = useOrnamentCatalog();
  const [skippedId, setSkippedId] = useState<string | null>(() => receipt?.requestId ?? null);
  const receiptId = receipt?.requestId;
  useEffect(() => {
    if (!receiptId) return;
    let wasHidden = document.hidden;
    const visibility = () => {
      if (document.hidden || wasHidden) setSkippedId(receiptId);
      wasHidden = document.hidden;
    };
    document.addEventListener("visibilitychange", visibility);
    return () => document.removeEventListener("visibilitychange", visibility);
  }, [receiptId]);
  const locale: ArtLocale = i18n.language.startsWith("ru") ? "ru" : "en";
  const rarity = receipt ? rarityOf(receipt.itemId) : null;
  const eligible = catalog.filter((item) => !("weight" in item) || item.weight !== 0);
  const items = includeDecor ? [...SCENE_REWARDS, ...eligible] : eligible;
  const previews = receipt && items.length > 1 ? items.filter((item) => item.id !== receipt.itemId) : items;
  const cards = Array.from({ length: CARD_COUNT }, (_, index) => {
    if (index === PRIZE_SLOT && receipt) return receipt.itemId;
    // Interleave previews from across the catalog, which is grouped by rarity.
    const previewSlot = (index * 11) % CARD_COUNT;
    return previews[Math.floor(previewSlot * previews.length / CARD_COUNT)]?.id;
  });
  const reveal = receipt && skippedId !== receipt.requestId && !document.hidden;
  return <section className="ny-reel-panel">
    <div className="ny-reel" aria-hidden="true">
      <div key={receiptId ?? "empty"} className={`ny-reel-track${reveal ? " ny-reel-reveal" : ""}`}
        style={{ "--ny-prize-slot": PRIZE_SLOT } as CSSProperties}>
        {cards.map((id, index) => (
          <div className="ny-reel-card" data-rarity={id ? rarityOf(id) ?? undefined : undefined} key={index}>
            {id && <Ornament itemId={id} locale={locale} />}
          </div>
        ))}
      </div>
    </div>
    <div aria-live="polite" className={receipt ? "ny-reel-result" : undefined} data-rarity={rarity ?? undefined}>
      {receipt && <>
        <span key={receipt.requestId} className={`ny-result-art${reveal ? " ny-result-reveal" : ""}`}>
          <Ornament itemId={receipt.itemId} locale={locale} />
        </span>
        <div>
          <p>{itemName(receipt.itemId, locale)}</p>
          {rarity && <p className={`ny-rarity-text ny-rarity-${rarity}`}>{t(`rarity.${rarity}`)}</p>}
          {receipt.duplicate && receipt.refund === 0 && <p className="ny-rarity-text">{t("reel.duplicate")}</p>}
        </div>
      </>}
    </div>
    {error && <p role="alert">{error}</p>}
    <div className="ny-reel-actions"><Button disabled={busy || (!retry && balance < SPIN_COST)} onClick={onOpen}>{t(retry ? "reel.retry" : "reel.open")}</Button>{receipt && <Button variant="ghost" onClick={() => setSkippedId(receipt.requestId)}>{t("reel.skip")}</Button>}</div>
  </section>;
}
