/**
 * The scene camera. Pure functions only: the component keeps one `Camera` in
 * state and renders it as `translate(x, y) scale(z)` with the origin at 0 0.
 */
export interface Camera {
  z: number;
  x: number;
  y: number;
}

export interface Viewport {
  width: number;
  height: number;
}

export interface Point {
  x: number;
  y: number;
}

export const MIN_ZOOM = 1;
export const MAX_ZOOM = 2.5;
/** The levels of the zoom buttons, the wheel and the keys, from far to close. */
export const ZOOM_LEVELS = [MIN_ZOOM, 1.5, 2, MAX_ZOOM] as const;
/** A shorter pointer move is a click: it places the selected ornament. */
export const DRAG_THRESHOLD = 4;

/** The whole tree, centered and untouched. */
export function fit(): Camera {
  return { z: MIN_ZOOM, x: 0, y: 0 };
}

export function clampZoom(level: number): number {
  return Number.isFinite(level) ? Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, level)) : MIN_ZOOM;
}

/** The next level in `direction`, or the current one at a limit. */
export function nextLevel(level: number, direction: 1 | -1): number {
  const current = clampZoom(level);
  if (direction > 0) return ZOOM_LEVELS.find((entry) => entry > current + 0.001) ?? MAX_ZOOM;
  return ZOOM_LEVELS.reduce((best, entry) => entry < current - 0.001 ? entry : best, MIN_ZOOM);
}

export function clampPan(camera: Camera, viewport: Viewport): Camera {
  const z = clampZoom(camera.z);
  if (z === MIN_ZOOM) return fit();
  const width = Math.max(0, viewport.width);
  const height = Math.max(0, viewport.height);
  const x = Number.isFinite(camera.x) ? camera.x : 0;
  const y = Number.isFinite(camera.y) ? camera.y : 0;
  return {
    z,
    x: Math.min(0, Math.max(-(z - 1) * width, x)),
    y: Math.min(0, Math.max(-(z - 1) * height, y)),
  };
}

/** Zooms to `level` and keeps the scene point under `point` where it is. */
export function zoomAt(camera: Camera, point: Point, level: number, viewport: Viewport): Camera {
  const z = clampZoom(level);
  const ratio = z / camera.z;
  return clampPan({ z, x: point.x - (point.x - camera.x) * ratio, y: point.y - (point.y - camera.y) * ratio }, viewport);
}

/** One wheel gesture must not jump several levels: a burst counts as one step. */
export const WHEEL_BURST_MS = 100;

/** True when `now` starts a new wheel step rather than continuing a gesture. */
export function wheelStep(previous: number, now: number): boolean {
  return !(now - previous < WHEEL_BURST_MS);
}

/** Arrow keys pan the view by 40 px; Shift makes one long step. */
export const KEY_PAN_STEP = 40;
export const KEY_PAN_SHIFT_STEP = 120;
export const PAN_KEYS = ["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"] as const;
export type PanKey = (typeof PAN_KEYS)[number];

export function isPanKey(key: string): key is PanKey {
  return (PAN_KEYS as readonly string[]).includes(key);
}

/**
 * The camera after one arrow-key press. The arrow moves the view, not the
 * picture: right reveals the right side of the tree. The result is clamped to
 * the scene edges, so at 1× the camera stays at rest.
 */
export function keyPan(camera: Camera, key: PanKey, shift: boolean, viewport: Viewport): Camera {
  const step = shift ? KEY_PAN_SHIFT_STEP : KEY_PAN_STEP;
  const delta: Record<PanKey, Point> = {
    ArrowLeft: { x: step, y: 0 },
    ArrowRight: { x: -step, y: 0 },
    ArrowUp: { x: 0, y: step },
    ArrowDown: { x: 0, y: -step },
  };
  const move = delta[key];
  return clampPan({ ...camera, x: camera.x + move.x, y: camera.y + move.y }, viewport);
}

export function transformOf(camera: Camera): string {
  return `translate(${camera.x}px, ${camera.y}px) scale(${camera.z})`;
}
