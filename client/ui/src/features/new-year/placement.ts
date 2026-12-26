import type { Placement } from "./api";

export const TOPPER = { itemId: "star-topper", x: 500, y: 0 };

// Crown silhouette from tree-base.webp in 50-unit steps, mirrored in layout.go.
const crownEdges = [
  [447, 571], [423, 617], [340, 641], [315, 672], [345, 732],
  [251, 674], [193, 795], [240, 720], [190, 850], [125, 778],
  [162, 867], [90, 811], [82, 902], [167, 844], [56, 937],
  [83, 865], [55, 891], [15, 975], [80, 894],
] as const;
const crownMinY = 50;
const crownMaxY = 950;

function crownBounds(y: number, wideCrown: boolean) {
  if (!wideCrown) {
    const edge = Math.floor(0.42 * y) - 35;
    return [500 - edge, 500 + edge] as const;
  }
  const index = Math.floor((y - crownMinY) / 50);
  const left = crownEdges[index]!;
  const right = crownEdges[index + 1] ?? left;
  const remainder = (y - crownMinY) % 50;
  return [
    Math.floor((left[0] * (50 - remainder) + right[0] * remainder) / 50),
    Math.floor((left[1] * (50 - remainder) + right[1] * remainder) / 50),
  ] as const;
}

export function isWithinCrown(x: number, y: number, wideCrown = true) {
  const min = wideCrown ? crownMinY : 140;
  const max = wideCrown ? crownMaxY : 930;
  if (!Number.isInteger(x) || !Number.isInteger(y) || y < min || y > max) return false;
  const [left, right] = crownBounds(y, wideCrown);
  return x >= left && x <= right;
}

export function isTopper(p: Pick<Placement, "itemId" | "x" | "y">) {
  return p.itemId === TOPPER.itemId && p.x === TOPPER.x && p.y === TOPPER.y;
}

export function clampCrown(x: number, y: number, wideCrown = true) {
  const min = wideCrown ? crownMinY : 140;
  const max = wideCrown ? crownMaxY : 930;
  y = Math.max(min, Math.min(max, Math.round(y)));
  const [left, right] = crownBounds(y, wideCrown);
  x = Math.max(left, Math.min(right, Math.round(x)));
  return { x, y };
}
export function clampScale(scale: number) {
  return Number.isFinite(scale) ? Math.max(60, Math.min(140, Math.round(scale))) : 100;
}
export function validRotation(rotation: number) {
  return Number.isInteger(rotation) && rotation >= -45 && rotation <= 45;
}

export function openPlacement(placements: Placement[], itemId?: string) {
  if (itemId === TOPPER.itemId && !placements.some(isTopper)) {
    return { x: TOPPER.x, y: TOPPER.y };
  }
  const wide = itemId !== undefined;
  if (placements.length === 0) return { x: 500, y: 500 };
  // Sample a low-discrepancy sequence across the actual crown. Prefer a
  // pocket with space on every side, even after many copies have been hung.
  let best = { x: 500, y: 500 };
  let clearance = -1;
  for (let n = 1; n <= 180; n++) {
    const k = n + placements.length * 97;
    const y = Math.round(160 + 740 * ((k * 0.569840291) % 1));
    const [left, right] = crownBounds(y, wide);
    const x = Math.round(left + (right - left) * (.06 + .88 * ((k * .754877666) % 1)));
    let nearest = Infinity;
    for (const p of placements) {
      nearest = Math.min(nearest, ((p.x - x) ** 2 + (p.y - y) ** 2) / (100 + p.scale) ** 2);
      if (nearest <= clearance) break;
    }
    if (nearest > clearance) {
      best = { x, y };
      clearance = nearest;
    }
  }
  return best;
}
