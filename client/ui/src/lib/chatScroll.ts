import type { FeedRow } from "@/lib/chatFeed";

/**
 * Where one conversation was left (stage P39).
 *
 * A bare `scrollTop` is not enough: a feed that was remounted, rewrapped after
 * a resize or trimmed at the top keeps pixel offsets in a layout that no longer
 * exists. The memory therefore names the first visible message and how far it
 * sat above or below the top edge of the viewport. `offsetPx` is
 * `row.start - scrollTop`: negative when the row begins above the top edge,
 * positive when a separator before it fills the top of the viewport.
 *
 * `atBottom` is a deliberate state, not "no anchor": a reader who left the feed
 * at its lower edge wants the newest messages (including the ones that arrived
 * while they were away), not the old position.
 */
export interface ScrollMemory {
  /** id of the first visible message; `0` only when `atBottom` is true. */
  anchorId: number;
  offsetPx: number;
  atBottom: boolean;
}

/** The two fields of a virtualizer item this module needs. */
export interface FeedItem {
  index: number;
  start: number;
}

export interface ResolvedAnchor {
  index: number;
  offsetPx: number;
}

/**
 * Captures the reading position of the feed.
 *
 * The anchor is the first visible *message* row, never a day or unread
 * separator: separators move with the marker and are not what the reader was
 * looking at. Items above the viewport (overscan) are ignored.
 *
 * Returns `null` when no message is rendered for the current offset, so the
 * caller can leave the previous memory alone instead of storing nonsense.
 */
export function captureAnchor(
  rows: readonly FeedRow[],
  items: readonly FeedItem[],
  scrollTop: number,
  atBottom: boolean,
): ScrollMemory | null {
  if (atBottom) {
    return { anchorId: 0, offsetPx: 0, atBottom: true };
  }
  // The virtualizer normally yields ascending indexes; sorting makes the
  // function independent of that promise and keeps the pure tests honest.
  const visible = items
    .filter((item) => item.index >= 0 && item.index < rows.length)
    .slice()
    .sort((a, b) => a.index - b.index);
  if (visible.length === 0) {
    return null;
  }
  // Start on the row that owns the top edge of the viewport, then walk forward
  // until a message row appears. When every item begins below the offset (a
  // short feed pushed down by `mt-auto`), the first row wins.
  let first = 0;
  for (let position = 0; position < visible.length; position += 1) {
    const candidate = visible[position];
    if (!candidate || candidate.start > scrollTop + 0.5) {
      break;
    }
    first = position;
  }
  for (let position = first; position < visible.length; position += 1) {
    const item = visible[position];
    if (!item) {
      break;
    }
    const row = rows[item.index];
    if (row && row.kind === "message") {
      return {
        anchorId: row.message.id,
        offsetPx: item.start - scrollTop,
        atBottom: false,
      };
    }
  }
  return null;
}

/**
 * Turns a memory back into a virtualizer index and offset.
 *
 * The exact message may be gone: it was deleted, or the 400-message cache
 * trimmed it while the reader was away. The nearest older message keeps the
 * reader in the same stretch of history; if not even that is cached, the only
 * honest position left is the bottom.
 */
export function resolveAnchor(
  rows: readonly FeedRow[],
  memory: ScrollMemory,
): ResolvedAnchor | "bottom" {
  if (memory.atBottom || memory.anchorId <= 0) {
    return "bottom";
  }
  let nearestOlder = -1;
  for (let index = 0; index < rows.length; index += 1) {
    const row = rows[index];
    if (!row || row.kind !== "message") {
      continue;
    }
    if (row.message.id === memory.anchorId) {
      return { index, offsetPx: memory.offsetPx };
    }
    if (row.message.id < memory.anchorId) {
      nearestOlder = index;
    }
  }
  return nearestOlder >= 0
    ? { index: nearestOlder, offsetPx: memory.offsetPx }
    : "bottom";
}
