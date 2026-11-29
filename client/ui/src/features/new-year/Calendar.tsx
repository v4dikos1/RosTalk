import { Check } from "lucide-react";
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

  return <div className="ny-calendar">
    <p className="ny-calendar-context">{state.phase === "upcoming" ? t("calendar.preview") : todayCell ? `${formatDay(todayCell.iso, locale)} · ${status(todayCell)}` : t(`phase.${state.phase}`)}</p>
    <div className="ny-calendar-layout">
      <section aria-labelledby="ny-days-title">
        <h3 id="ny-days-title" className="ny-heading">{t("calendar.title")}</h3>
        <div className="ny-grid" role="group" aria-label={t("calendar.title")}>
          {weekdays.map((name) => <span key={name} className="ny-weekday" aria-hidden="true">{name}</span>)}
          {Array.from({ length: firstOffset(state.season) }, (_, index) => <span key={`gap-${index}`} aria-hidden="true" />)}
          {days.map((cell) => <Button variant="ghost" key={cell.iso} className="ny-day" data-status={cell.status} data-today={cell.isToday || undefined}
            aria-pressed={cell.iso === selected.iso} aria-current={cell.isToday ? "date" : undefined}
            aria-label={t("calendar.dayLabel", { date: formatDay(cell.iso, locale), status: status(cell), watered: cell.watered ? t("calendar.wateredSuffix") : "" })}
            onClick={() => setPicked(cell.iso)}>
            <span className="ny-day-number" aria-hidden="true">{cell.day}</span>
            {cell.itemId && <span className="ny-day-item" aria-hidden="true"><Ornament itemId={cell.itemId} locale={locale} /></span>}{cell.status === "claimed" && <Check className="ny-day-stamp" size={12} aria-hidden="true" />}
          </Button>)}
        </div>
      </section>
      <section aria-labelledby="ny-tree-title">
        <div className="ny-detail" data-testid="ny-day-detail">
          <h4>{formatDay(selected.iso, locale)}</h4>
          <p>{status(selected)}{selected.watered ? ` · ${t("calendar.watered")}` : ""}</p>
          {selected.itemId
            ? <p className="ny-reward"><span className="ny-reward-art"><Ornament itemId={selected.itemId} locale={locale} /></span><span>{t("detail.reward", { item: itemName(selected.itemId, locale) })}<br /><span className={`ny-rarity-text ny-rarity-${rarityOf(selected.itemId) ?? "common"}`}>{rarityOf(selected.itemId) ? t(`rarity.${rarityOf(selected.itemId)}`) : t("detail.unknownRarity")}</span></span></p>
            : <p>{t(`detail.${selected.status}`)}</p>}
        </div>
        <div role="status" aria-live="polite" className="ny-live">{lastClaim ? t("calendar.claimed", { item: itemName(lastClaim, locale) }) : ""}</div>
        <h3 id="ny-tree-title" className="ny-heading">{t("tree.title")}</h3>
        <div className="ny-ledger"><p className="ny-growth" data-testid="ny-growth">{t("tree.growth", { days: state.growthDays, total: SEASON_DAYS })}</p>
          <dl className="ny-stats"><div><dt>{t("tree.water")}</dt><dd data-testid="ny-water">{state.water}</dd></div><div><dt>{t("tree.flakes")}</dt><dd data-testid="ny-flakes">{state.flakes}</dd></div></dl>
        </div>
        <div className="ny-progress" role="progressbar" aria-label={t("tree.growthLabel")} aria-valuemin={0} aria-valuemax={SEASON_DAYS} aria-valuenow={state.growthDays}>
          <span style={{ width: `${Math.min(100, (state.growthDays / SEASON_DAYS) * 100)}%` }} />
        </div>
        <Button variant="secondary" onClick={onWater} disabled={waterBlocker !== null || busy !== null}>{busy === "water" ? t("tree.watering") : t("tree.waterAction")}</Button>
        {waterBlocker && <p className="ny-hint">{t(`blockers.${waterBlocker}`)}</p>}
        <h4 className="ny-heading">{t("history.title")}</h4>
        {state.history.length === 0
          ? <p className="ny-hint">{t("history.empty")}</p>
          : <ul className="ny-history" data-testid="ny-history">
            {state.history.map((entry, index) => <li key={`${entry.at}-${index}`}>
              <span>{t(`history.kind.${HISTORY_KINDS.includes(entry.kind) ? entry.kind : "other"}`)}</span>
              <time dateTime={entry.at}>{formatMoment(entry.at, locale, state.zone)}</time>
              <strong>{entry.delta > 0 ? `+${entry.delta}` : entry.delta}</strong>
            </li>)}
          </ul>}
      </section>
    </div>
    {selected.status === "today" && active && <div className="ny-claim-dock"><Button className="ny-claim" onClick={onClaim} disabled={!canClaim}>{busy === "claim" ? t("calendar.claiming") : t("calendar.claim")}</Button>{!state.enrolled && <p className="ny-hint">{t("blockers.notEnrolled")}</p>}</div>}
  </div>;
}
