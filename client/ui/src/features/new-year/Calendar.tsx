import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { SEASON_DAYS, type GameState } from "./api";
import { useOrnamentCatalog } from "./catalog";
import { Ornament } from "./art/Ornament";
import type { ArtLocale } from "./locales/art";
import { GAME_NS } from "./locales/game";
import type { Operation } from "./store";

export type DayStatus = "claimed" | "missed" | "today" | "future";
export interface CalendarDay {
  day: number;
  iso: string;
  status: DayStatus;
  isToday: boolean;
  itemId: string | null;
}

function seasonParts(season: string): [number, number] {
  const match = /^(\d{4})-(\d{2})$/.exec(season);
  return match ? [Number(match[1]), Number(match[2])] : [2026, 12];
}

/** The 31 dated cells of the season. Only the server `day` and `phase` decide the status. */
export function buildDays(state: GameState): CalendarDay[] {
  const claims = new Map(state.claims.map((claim) => [claim.day, claim.itemId]));
  const today = state.phase === "active" ? state.day : null;
  return Array.from({ length: SEASON_DAYS }, (_, index) => {
    const day = index + 1;
    const iso = `${state.season}-${String(day).padStart(2, "0")}`;
    const itemId = claims.get(iso) ?? null;
    const past = state.phase === "gallery" || state.phase === "closed" || (today !== null && iso < today);
    const isToday = iso === today;
    const status: DayStatus = itemId ? "claimed" : isToday ? "today" : past ? "missed" : "future";
    return { day, iso, status, isToday, itemId };
  });
}

/** Number of empty cells before the 1st with Monday as the first column. */
export function firstOffset(season: string): number {
  const [year, month] = seasonParts(season);
  return (new Date(Date.UTC(year, month - 1, 1)).getUTCDay() + 6) % 7;
}

function formatter(locale: ArtLocale, options: Intl.DateTimeFormatOptions, zone = "UTC") {
  try {
    return new Intl.DateTimeFormat(locale, { ...options, timeZone: zone });
  } catch {
    return new Intl.DateTimeFormat(locale, { ...options, timeZone: "UTC" });
  }
}

export function formatDay(iso: string, locale: ArtLocale): string {
  const [year = 2026, month = 12, day = 1] = iso.split("-").map(Number);
  return formatter(locale, { day: "numeric", month: "long" }).format(new Date(Date.UTC(year, month - 1, day)));
}

export function formatMoment(iso: string, locale: ArtLocale, zone: string): string {
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? "" : formatter(locale, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }, zone).format(date);
}

export const HISTORY_KINDS = ["chat", "voice", "spin", "duplicate"];

/** The side panel: 31 doors, the claim of the day and the item of the selected day. */
export function Calendar({ state, busy, locale, lastClaim, onClaim }: {
  state: GameState;
  busy: Operation | null;
  locale: ArtLocale;
  lastClaim: string | null;
  onClaim: () => void;
}) {
  const { t } = useTranslation(GAME_NS);
  const { name: itemName, rarity: rarityOf } = useOrnamentCatalog();
  const days = buildDays(state);
  const [picked, setPicked] = useState<string | null>(null);
  const active = state.phase === "active";
  const todayCell = days.find((cell) => cell.isToday);
  const selected = (picked ? days.find((cell) => cell.iso === picked) : undefined) ?? (active ? todayCell : undefined) ?? null;
  const weekdays = Array.from({ length: 7 }, (_, index) => formatter(locale, { weekday: "short" }).format(new Date(Date.UTC(2024, 0, 1 + index))));
  const canClaim = active && state.enrolled && selected?.status === "today" && busy === null;
  const label = (cell: CalendarDay) => cell.itemId
    ? t("calendar.dayItem", { date: formatDay(cell.iso, locale), item: itemName(cell.itemId, locale) })
    : t("calendar.dayLabel", { date: formatDay(cell.iso, locale), status: t(`status.${cell.status}`) });
  const rarity = selected?.itemId ? rarityOf(selected.itemId) : null;
  const slotText = selected?.itemId
    ? selected.isToday
      ? t("slot.item", { item: itemName(selected.itemId, locale), rarity: rarity ? t(`rarity.${rarity}`) : t("detail.unknownRarity") })
      : t("slot.itemDated", { date: formatDay(selected.iso, locale), item: itemName(selected.itemId, locale), rarity: rarity ? t(`rarity.${rarity}`) : t("detail.unknownRarity") })
    : "";

  return <aside className="ny-card ny-card-cal" aria-labelledby="ny-calendar-title">
    <header className="ny-card-h">
      <h3 id="ny-calendar-title">{t("calendar.title")}</h3>
      <span>{state.phase === "upcoming" ? t("calendar.preview") : todayCell ? formatDay(todayCell.iso, locale) : t(`phase.${state.phase}`)}</span>
    </header>

    <div className="ny-grid" role="group" aria-label={t("calendar.title")}>
      {weekdays.map((name) => <span key={name} className="ny-weekday" aria-hidden="true">{name}</span>)}
      {Array.from({ length: firstOffset(state.season) }, (_, index) => <span key={`gap-${index}`} aria-hidden="true" />)}
      {days.map((cell) => {
        const interactive = cell.status === "claimed" || cell.status === "today";
        if (!interactive) {
          return <span key={cell.iso} className="ny-day" data-status={cell.status}>
            <span className="ny-day-number" aria-hidden="true">{cell.day}</span>
            <span className="sr-only">{label(cell)}</span>
          </span>;
        }
        return <Button variant="ghost" key={cell.iso} className="ny-day" data-status={cell.status} data-today={cell.isToday || undefined}
          data-selected={cell.iso === selected?.iso || undefined}
          aria-pressed={cell.iso === selected?.iso} aria-current={cell.isToday ? "date" : undefined}
          aria-label={label(cell)} title={cell.itemId ? label(cell) : undefined}
          onClick={() => setPicked(cell.iso)}>
          {cell.itemId
            ? <span className="ny-day-item" aria-hidden="true"><Ornament itemId={cell.itemId} locale={locale} /></span>
            : <span className="ny-day-number" aria-hidden="true">{cell.day}</span>}
        </Button>;
      })}
    </div>

    <div className="ny-today" data-testid="ny-today">
      {selected?.itemId
        ? <div className="ny-today-item"><Ornament itemId={selected.itemId} locale={locale} /><span className="ny-today-text">{slotText}</span></div>
        : selected?.isToday && active
          ? <Button className="ny-claim" onClick={onClaim} disabled={!canClaim}>{busy === "claim" ? t("calendar.claiming") : t("calendar.claim")}</Button>
          : null}
    </div>

    <div role="status" aria-live="polite" className="sr-only">{lastClaim ? t("calendar.claimed", { item: itemName(lastClaim, locale) }) : ""}</div>
  </aside>;
}
