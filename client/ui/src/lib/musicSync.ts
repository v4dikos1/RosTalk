/**
 * Clock-free drift correction for the shared track (stage P41).
 *
 * The server builds `Channel.music.positionMs` at serialization time and sends
 * a monotonically increasing `revision`. The client records when it received
 * the frame and compares that extrapolated position with its own widget. A
 * drift above two seconds is corrected with a seek; a paused track never
 * advances its target.
 */

export const MUSIC_SEEK_THRESHOLD_MS = 2_000;

export interface MusicSyncInput {
  /** Revision carried by the room state. */
  revision: number;
  /** True when the server says playback is paused. */
  paused: boolean;
  /** Position at the moment the server built the frame. */
  positionMs: number;
  /** Client clock when that frame was received. */
  receivedAtMs: number;
  /** Position reported by the local widget. */
  localPositionMs: number;
  /** Newest revision this client already applied. */
  knownRevision: number;
  /** Current client clock. */
  nowMs: number;
}

export type MusicSyncDecision =
  | { action: "ignore" }
  | { action: "none"; positionMs: number; revision: number }
  | { action: "seek"; positionMs: number; revision: number };

/** Extrapolates the room position to `nowMs`, or keeps it fixed when paused. */
export function musicPositionAt(
  paused: boolean,
  positionMs: number,
  receivedAtMs: number,
  nowMs: number,
): number {
  const base = Math.max(0, Math.round(positionMs));
  if (paused) {
    return base;
  }
  return base + Math.max(0, Math.round(nowMs - receivedAtMs));
}

/**
 * Decides whether one room revision needs a local seek.
 *
 * A revision that is not newer than the one already applied is ignored, even
 * if its position looks different: it is a late reply from an older action.
 * A pause always snaps to the exact paused position; a playing track only
 * seeks when the drift exceeds the threshold.
 */
export function syncMusic(
  input: MusicSyncInput,
  thresholdMs = MUSIC_SEEK_THRESHOLD_MS,
): MusicSyncDecision {
  if (input.revision <= input.knownRevision) {
    return { action: "ignore" };
  }
  const positionMs = musicPositionAt(
    input.paused,
    input.positionMs,
    input.receivedAtMs,
    input.nowMs,
  );
  if (
    input.paused ||
    Math.abs(input.localPositionMs - positionMs) > thresholdMs
  ) {
    return { action: "seek", positionMs, revision: input.revision };
  }
  return { action: "none", positionMs, revision: input.revision };
}
