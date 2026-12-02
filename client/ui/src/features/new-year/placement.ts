import { isWithinCrown, type Placement } from "./art/Scene";

export function clampCrown(x: number, y: number) {
  y = Math.max(140, Math.min(930, Math.round(y)));
  const edge = Math.floor(0.42 * y) - 35;
  x = Math.max(500 - edge, Math.min(500 + edge, Math.round(x)));
  return { x, y };
}
export { isWithinCrown };
export function clampScale(scale: number) {
  return Number.isFinite(scale) ? Math.max(60, Math.min(140, Math.round(scale))) : 100;
}
export function validRotation(rotation: number) {
  return Number.isInteger(rotation) && rotation >= -45 && rotation <= 45;
}

const seats = [500, 360, 640, 755, 245, 870].flatMap((y) => {
  const edge = Math.floor(0.42 * y) - 35;
  return [0, -.62, .62, -.31, .31, -.9, .9].map((offset) => ({ x: 500 + Math.round(offset * edge), y }));
});

export function openPlacement(placements: Placement[]) {
  // Keep the first placement near eye level and spread later pieces across the branches.
  return seats.find(({ x, y }) => placements.every((p) => Math.hypot(p.x - x, p.y - y) >= 92))
    ?? seats.find(({ x, y }) => placements.every((p) => p.x !== x || p.y !== y))!;
}
