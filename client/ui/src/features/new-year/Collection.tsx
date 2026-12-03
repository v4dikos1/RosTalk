import { Lock } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { DEFAULT_DECOR, SCENE_DECOR, SCENE_REWARDS, type GameState, type Rarity } from "./api";
import { useOrnamentCatalog } from "./catalog";
import { Ornament } from "./art/Ornament";
import type { ArtLocale } from "./locales/art";
import { GAME_NS } from "./locales/game";

const rarities = ["common", "rare", "epic", "legendary"] as const;

export function Collection({ state, decor, locale, busy, onDecor, onHang, available }: {
  state: GameState;
  decor: number | undefined;
  locale: ArtLocale;
  busy: boolean;
  onDecor: (decor: number) => void;
  onHang: (id: string) => void;
  available: (id: string) => boolean;
}) {
  const { t } = useTranslation(GAME_NS);
  const { items: ornaments, name: itemName } = useOrnamentCatalog();
  const [filter, setFilter] = useState<Rarity | null>(null);
  const [picked, setPicked] = useState("clock-midnight");
  const owned = new Map(state.inventory.map(({ itemId, qty }) => [itemId, qty]));
  const unlocked = state.unlockedDecor ?? DEFAULT_DECOR;
  for (const reward of SCENE_REWARDS) {
    if (unlocked & SCENE_DECOR[reward.decor]) owned.set(reward.id, 1);
  }
  const catalog = state.unlockedDecor === undefined ? ornaments : [...ornaments, ...SCENE_REWARDS];
  const items = catalog.filter(({ rarity }) => filter === null || filter === rarity);
  const selected = items.find(({ id }) => id === picked) ?? items[0];
  const selectedId = selected?.id ?? "";
  const selectedName = itemName(selectedId, locale);
  const qty = owned.get(selectedId) ?? 0;
  const sceneReward = SCENE_REWARDS.find(({ id }) => id === selectedId);
  const sceneBit = sceneReward ? SCENE_DECOR[sceneReward.decor] : 0;
  const editable = state.phase === "active" && !busy;

  return <aside className="ny-card ny-card-collection" aria-labelledby="ny-collection-title">
    <header className="ny-card-h">
      <h3 id="ny-collection-title">{t("collection.title")}</h3>
      <span>{t("collection.count", { owned: catalog.filter(({ id }) => owned.has(id)).length, total: catalog.length })}</span>
    </header>
    <div className="ny-collection-filters" role="group" aria-label={t("collection.filter")}>
      <button type="button" aria-pressed={filter === null} onClick={() => setFilter(null)}>{t("collection.all")}</button>
      {rarities.map((rarity) => <button key={rarity} type="button" className={`ny-rarity-${rarity}`} aria-pressed={filter === rarity} onClick={() => setFilter(rarity)}>
        {t(`rarity.${rarity}`)}
      </button>)}
    </div>
    {decor !== undefined && <details className="ny-decor-picker">
      <summary>{t("decor.title")}</summary>
      <div className="ny-decor-options">
        {Object.entries(SCENE_DECOR).map(([name, bit]) => <Button variant="secondary" size="sm" key={name}
          aria-pressed={Boolean(decor & bit)} disabled={!editable || !(unlocked & bit)} onClick={() => onDecor(decor ^ bit)}
          title={unlocked & bit ? undefined : t("decor.fromReel")}>
          {t(`decor.${name}`)}
        </Button>)}
      </div>
    </details>}
    {selected && <div className="ny-collection-detail" data-rarity={selected.rarity}>
      <span className="ny-collection-preview"><Ornament itemId={selected.id} locale={locale} /></span>
      <div>
        <span className={`ny-rarity-text ny-rarity-${selected.rarity}`}>{t(`rarity.${selected.rarity}`)}</span>
        <h4>{selectedName}</h4>
        <p>{qty > 0 ? t("collection.owned", { count: qty }) : t(sceneReward ? "decor.fromReel" : "collection.locked")}</p>
        {qty > 0 && state.phase === "active" && (sceneReward
          ? decor !== undefined && <Button size="sm" disabled={!editable} onClick={() => onDecor(decor ^ sceneBit)}>
            {t(decor & sceneBit ? "decor.remove" : "decor.place")}
          </Button>
          : <Button size="sm" disabled={!editable || !available(selected.id)} onClick={() => onHang(selected.id)}>{t("collection.hang")}</Button>)}
      </div>
    </div>}
    <ul className="ny-collection-grid">
      {items.map(({ id, rarity }) => <li key={id}>
        <button type="button" className="ny-collection-tile" data-rarity={rarity} data-locked={!owned.has(id) || undefined}
          aria-pressed={selectedId === id} onClick={() => setPicked(id)}>
          <span className="ny-collection-tile-art" aria-hidden="true"><Ornament itemId={id} locale={locale} /></span>
          {!owned.has(id) && <Lock className="ny-collection-lock" size={12} aria-label={t("collection.locked")} />}
          <span className={`ny-collection-badge ny-rarity-${rarity}`}>{t(`rarity.${rarity}`)}</span>
          <span className="ny-collection-name">{itemName(id, locale)}</span>
        </button>
      </li>)}
    </ul>
  </aside>;
}
