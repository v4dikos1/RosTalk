import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { SEASON_DAYS, itemName, rarityOf, type GameState } from "./api";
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
  watered: boolean;
}

function seasonParts(season: string): [number, number] {
  const match = /^(\d{4})-(\d{2})$/.exec(season);
  return match ? [Number(match[1]), Number(match[2])] : [2026, 12];
}

/** The 31 dated cells of the season. Only the server `day` and `phase` decide the status. */
export function buildDays(state: GameState): CalendarDay[] {
  const claims = new Map(state.claims.map((claim) => [claim.day, claim.itemId]));
  const watered = new Set(state.wateredDays);
  const today = state.phase === "active" ? state.day : null;
  return Array.from({ length: SEASON_DAYS }, (_, index) => {
    const day = index + 1;
    const iso = `${state.season}-${String(day).padStart(2, "0")}`;
    const itemId = claims.get(iso) ?? null;
    const past = state.phase === "gallery" || state.phase === "closed" || (today !== null && iso < today);
    const isToday = iso === today;
    const status: DayStatus = itemId ? "claimed" : isToday ? "today" : past ? "missed" : "future";
    return { day, iso, status, isToday, itemId, watered: watered.has(iso) };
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

const HISTORY_KINDS = ["chat", "voice", "spin", "duplicate"];

/** The floating calendar card: 31 doors, the selected day and the two daily actions. */
export function Calendar({ state, busy, locale, lastClaim, onClaim, onWater }: {
  state: GameState;
  busy: Operation | null;
  locale: ArtLocale;
  lastClaim: string | null;
  onClaim: () => void;
  onWater: () => void;
}) {
  const { t } = useTranslation(GAME_NS);
  const days = buildDays(state);
  const [picked, setPicked] = useState<string | null>(null);
  const selected = days.find((cell) => cell.iso === picked) ?? days.find((cell) => cell.isToday) ?? days[0]!;
  const weekdays = Array.from({ length: 7 }, (_, index) => formatter(locale, { weekday: "short" }).format(new Date(Date.UTC(2024, 0, 1 + index))));
  const active = state.phase === "active";
  const todayCell = days.find((cell) => cell.isToday);
  const wateredToday = todayCell ? todayCell.watered : false;
  const canClaim = active && state.enrolled && selected.status === "today" && busy === null;
  const waterBlocker = !active ? "readOnly" : !state.enrolled ? "notEnrolled" : wateredToday ? "wateredToday" : state.water < 1 ? "noWater" : null;
  const status = (cell: CalendarDay) => t(`status.${cell.status}`);
  const reward = selected.itemId ? itemName(selected.itemId, locale) : "";

  return <aside className="ny-card ny-card-cal" aria-labelledby="ny-calendar-title">
    <header className="ny-card-h">
      <h3 id="ny-calendar-title">{t("calendar.title")}</h3>
      <span>{state.phase === "upcoming" ? t("calendar.preview") : todayCell ? formatDay(todayCell.iso, locale) : t(`phase.${state.phase}`)}</span>
    </header>

    <div className="ny-grid" role="group" aria-label={t("calendar.title")}>
      {weekdays.map((name) => <span key={name} className="ny-weekday" aria-hidden="true">{name}</span>)}
      {Array.from({ length: firstOffset(state.season) }, (_, index) => <span key={`gap-${index}`} aria-hidden="true" />)}
      {days.map((cell) => <Button variant="ghost" key={cell.iso} className="ny-day" data-status={cell.status} data-today={cell.isToday || undefined}
        aria-pressed={cell.iso === selected.iso} aria-current={cell.isToday ? "date" : undefined}
        aria-label={t("calendar.dayLabel", { date: formatDay(cell.iso, locale), status: status(cell), watered: cell.watered ? t("calendar.wateredSuffix") : "" })}
        onClick={() => setPicked(cell.iso)}>
        <span className="ny-day-number" aria-hidden="true">{cell.day}</span>
        {cell.itemId && <span className="ny-day-item" aria-hidden="true"><Ornament itemId={cell.itemId} locale={locale} /></span>}
      </Button>)}
    </div>

    <dl className="ny-stats">
      <div><dt>{t("tree.water")}</dt><dd data-testid="ny-water">{state.water}</dd></div>
      <div><dt>{t("tree.flakes")}</dt><dd data-testid="ny-flakes">{state.flakes}</dd></div>
    </dl>

    <div className="ny-day-detail" data-testid="ny-day-detail">
      <b>{formatDay(selected.iso, locale)} · {status(selected)}{selected.watered ? ` · ${t("calendar.watered")}` : ""}</b>
      {selected.itemId
        ? <span className="ny-day-reward"><Ornament itemId={selected.itemId} locale={locale} />{t("detail.reward", { item: reward })}
          {rarityOf(selected.itemId) && <span className={`ny-rarity-text ny-rarity-${rarityOf(selected.itemId)}`}>{t(`rarity.${rarityOf(selected.itemId)}`)}</span>}</span>
        : <p>{t(`detail.${selected.status}`)}</p>}
    </div>

    <div role="status" aria-live="polite" className="ny-live">{lastClaim ? t("calendar.claimed", { item: itemName(lastClaim, locale) }) : ""}</div>

    <div className="ny-card-actions">
      <Button variant="secondary" onClick={onWater} disabled={waterBlocker !== null || busy !== null}>{busy === "water" ? t("tree.watering") : t("tree.waterAction")}</Button>
      {selected.isToday && active && <div className="ny-action-slot">
        {selected.itemId
          ? <span className="ny-action-note">{t("calendar.claimedShort")}</span>
          : <Button className="ny-claim" onClick={onClaim} disabled={!canClaim}>{busy === "claim" ? t("calendar.claiming") : t("calendar.claim")}</Button>}
      </div>}
    </div>
    {waterBlocker && <p className="ny-hint">{t(`blockers.${waterBlocker}`)}</p>}

    <details className="ny-ledger">
      <summary>{t("history.title")}</summary>
      {state.history.length === 0
        ? <p className="ny-hint">{t("history.empty")}</p>
        : <ul className="ny-history" data-testid="ny-history">
          {state.history.map((entry, index) => <li key={`${entry.at}-${index}`}>
            <span>{t(`history.kind.${HISTORY_KINDS.includes(entry.kind) ? entry.kind : "other"}`)}</span>
            <time dateTime={entry.at}>{formatMoment(entry.at, locale, state.zone)}</time>
            <strong>{entry.delta > 0 ? `+${entry.delta}` : entry.delta}</strong>
          </li>)}
        </ul>}
    </details>
  </aside>;
}
