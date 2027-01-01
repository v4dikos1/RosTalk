import type { QueuedMusicTrack } from "@/core/api";

/** A filter field is useful once the queue can hide a track below the fold. */
export const QUEUE_FILTER_MIN = 2;

/**
 * Shows only the canonical path part of a queued SoundCloud link.
 * Queue entries arrive canonical from the server; malformed input is shown
 * trimmed instead of being parsed or fetched.
 */
export function queueTrackLabel(url: string): string {
  const trimmed = url.trim();
  const prefix = "https://soundcloud.com/";
  const withoutHost = trimmed.toLowerCase().startsWith(prefix)
    ? trimmed.slice(prefix.length)
    : trimmed;
  const path = withoutHost.replace(/[?#].*$/, "").replace(/\/+$/, "");
  return path || trimmed;
}

/**
 * Filters the shared queue by every whitespace-separated query token. Matching
 * is case-insensitive over the visible track path and the canonical link, and
 * keeps the server's arrival order.
 */
export function filterQueuedTracks(
  queue: readonly QueuedMusicTrack[],
  query: string,
): QueuedMusicTrack[] {
  const tokens = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (tokens.length === 0) {
    return [...queue];
  }
  return queue.filter((entry) => {
    const haystack = `${queueTrackLabel(entry.url)} ${entry.url}`.toLowerCase();
    return tokens.every((token) => haystack.includes(token));
  });
}

/**
 * Maps queue list navigation keys to the next index. Movement stops at the
 * ends of the filtered list instead of wrapping, so Home/End stay predictable.
 */
export function moveQueueSelection(
  current: number,
  count: number,
  key: string,
): number | null {
  if (count <= 0) {
    return null;
  }
  const index = Number.isFinite(current)
    ? Math.min(count - 1, Math.max(0, Math.trunc(current)))
    : 0;
  switch (key) {
    case "ArrowDown":
      return Math.min(count - 1, index + 1);
    case "ArrowUp":
      return Math.max(0, index - 1);
    case "Home":
      return 0;
    case "End":
      return count - 1;
    default:
      return null;
  }
}
