import type { CatalogItem } from "./catalog";

export const CHANCE_TOTAL = 10_000;

/** Round the old distribution to hundredths of a percent, keeping its total exact. */
export function catalogChanceUnits(items: readonly CatalogItem[]): Map<string, number> {
  const total = items.reduce((sum, item) => sum + item.weight, 0);
  if (!total) return new Map(items.map(({ id }) => [id, 0]));
  const ranked = items.map(({ id, weight }) => {
    const scaled = weight * CHANCE_TOTAL;
    return { id, units: Math.floor(scaled / total), remainder: scaled % total, eligible: weight > 0 };
  });
  let left = CHANCE_TOTAL - ranked.reduce((sum, item) => sum + item.units, 0);
  for (const item of ranked.sort((a, b) => b.remainder - a.remainder)) {
    if (left === 0) break;
    item.units++;
    left--;
  }
  // Keep tiny legacy probabilities eligible when the editor first rounds them.
  let reserved = 0;
  for (const item of ranked) {
    if (item.eligible && item.units === 0) {
      item.units = 1;
      reserved++;
    }
  }
  for (const item of ranked.sort((a, b) => b.units - a.units)) {
    if (reserved === 0) break;
    const excess = Math.min(Math.max(0, item.units - 1), reserved);
    item.units -= excess;
    reserved -= excess;
  }
  return new Map(ranked.map(({ id, units }) => [id, units]));
}

export function parseChance(text: string): number | null {
  const match = /^(\d{1,3})(?:[.,](\d{0,2}))?$/.exec(text.trim());
  if (!match) return null;
  const units = Number(match[1]) * 100 + Number((match[2] ?? "").padEnd(2, "0"));
  return units <= CHANCE_TOTAL ? units : null;
}
