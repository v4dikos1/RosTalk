import { create } from "zustand";

import type { ChannelMusicView } from "@/core/api";

/**
 * Local playback machine of the shared channel music (stage P41).
 *
 * The server owns the track and its paused/position state; this store only
 * describes what the local widget is doing and the per-listener preferences.
 * It never writes `Channel.music`: `MusicCard` sends commands through the core.
 */
export type MusicPhase = "idle" | "loading" | "playing" | "paused";
export type MusicErrorKind = "unavailable" | "network" | "widget";

export interface MusicState {
  phase: MusicPhase;
  error: MusicErrorKind | null;
  /** Autoplay was blocked; the listener must press "listen". */
  needsClick: boolean;
  /** Last accepted room revision. */
  revision: number;
  trackId: number;
  url: string | null;
  startedBy: number;
  /** Room position at the frame the store last accepted. */
  positionMs: number;
  /** Room paused flag. */
  paused: boolean;
  /** The host page reported that SC.Widget is available. */
  widgetReady: boolean;
  /** Local listener mute; it resets on the next track. */
  localMuted: boolean;
  /** Last position reported by the local widget. */
  localPositionMs: number;
  /** Canonical link reported by the widget; falls back to the room URL. */
  permalink: string | null;
}

export const initialMusicState: MusicState = {
  phase: "idle",
  error: null,
  needsClick: false,
  revision: 0,
  trackId: 0,
  url: null,
  startedBy: 0,
  positionMs: 0,
  paused: false,
  widgetReady: false,
  localMuted: false,
  localPositionMs: 0,
  permalink: null,
};

export type MusicAction =
  | { type: "room"; music: ChannelMusicView | null }
  | { type: "ready" }
  | { type: "loaded" }
  | { type: "sound"; permalink: string }
  | { type: "play" }
  | { type: "pause" }
  | { type: "position"; ms: number }
  | { type: "error"; kind: MusicErrorKind | null }
  | { type: "needsClick"; needed: boolean }
  | { type: "mute"; muted: boolean }
  | { type: "reset" };

function playingPhase(paused: boolean): MusicPhase {
  return paused ? "paused" : "playing";
}

/**
 * Pure transitions of the local machine. Forbidden transitions (a widget
 * event in `idle`, a stale room revision, a duplicate play) leave the state
 * untouched.
 */
export function musicReducer(state: MusicState, action: MusicAction): MusicState {
  switch (action.type) {
    case "reset":
      return initialMusicState;

    case "room": {
      const music = action.music;
      if (music === null) {
        if (state.phase === "idle" && state.url === null) {
          return state;
        }
        return initialMusicState;
      }
      const trackId = music.trackId ?? 0;
      const sameTrack = state.url === music.url && state.trackId === trackId;
      if (state.url !== null && music.revision <= state.revision) {
        return state;
      }
      // A new track starts in loading on every listener. A later revision of
      // the current track keeps an already loaded widget in its room phase.
      const phase: MusicPhase =
        sameTrack && state.phase !== "loading"
          ? playingPhase(music.paused)
          : "loading";
      return {
        ...state,
        phase,
        error: sameTrack ? state.error : null,
        revision: music.revision,
        trackId,
        url: music.url,
        startedBy: music.startedBy,
        positionMs: music.positionMs,
        paused: music.paused,
        // "Mute" lasts until the next track, not until the next revision.
        localMuted: sameTrack ? state.localMuted : false,
        needsClick: sameTrack ? state.needsClick : false,
        localPositionMs: sameTrack ? state.localPositionMs : 0,
        permalink: sameTrack ? state.permalink : null,
      };
    }

    case "ready": {
      return { ...state, widgetReady: true };
    }

    case "loaded": {
      if (state.phase !== "loading") {
        return state;
      }
      return { ...state, phase: playingPhase(state.paused) };
    }

    case "sound": {
      if (state.phase === "idle") {
        return state;
      }
      return {
        ...state,
        permalink: action.permalink || state.permalink,
        phase:
          state.phase === "loading"
            ? playingPhase(state.paused)
            : state.phase,
      };
    }

    case "play": {
      if (state.phase === "idle") {
        return state;
      }
      return { ...state, phase: "playing", needsClick: false };
    }

    case "pause": {
      if (state.phase === "idle") {
        return state;
      }
      return { ...state, phase: "paused" };
    }

    case "position":
      return {
        ...state,
        localPositionMs: Math.max(0, Math.round(action.ms)),
      };

    case "error": {
      if (state.phase === "idle") {
        return state;
      }
      return { ...state, error: action.kind, needsClick: false };
    }

    case "needsClick": {
      if (state.phase === "idle") {
        return state;
      }
      return { ...state, needsClick: action.needed };
    }

    case "mute":
      return { ...state, localMuted: action.muted };
  }
}

/**
 * Widget volume from the listener's slider and current local conditions.
 *
 * Deafen wins over everything, ducking scales the slider to 75 %, and the
 * result is a whole percent because `SC.Widget.setVolume` takes 0..100.
 */
export function widgetVolume(
  volume: number,
  ducking: boolean,
  deafened: boolean,
  ducked: boolean,
): number {
  if (deafened) {
    return 0;
  }
  const slider = Number.isFinite(volume)
    ? Math.min(100, Math.max(0, Math.round(volume)))
    : 70;
  return Math.round(slider * (ducking && ducked ? 0.75 : 1));
}

/** Events the host page sends from A4's bridge. */
export type MusicWidgetEvent =
  | { type: "ready" }
  | { type: "loaded" }
  | { type: "play" }
  | { type: "pause" }
  | { type: "finish" }
  | { type: "seek" }
  | { type: "error"; kind: "api" | "widget" | "invalid_url" }
  | { type: "sound"; title: string; author: string; permalink: string }
  | { type: "position"; ms: number };

/** Messages the main frame sends to A4's bridge. */
export type MusicWidgetCommand =
  | { type: "load"; url: string }
  | { type: "play" }
  | { type: "pause" }
  | { type: "seek"; ms: number }
  | { type: "volume"; value: number }
  | { type: "query" };

interface MusicStore extends MusicState {
  applyRoom: (music: ChannelMusicView | null) => void;
  ready: () => void;
  loaded: () => void;
  play: () => void;
  pause: () => void;
  position: (ms: number) => void;
  setError: (kind: MusicErrorKind | null) => void;
  setNeedsClick: (needed: boolean) => void;
  setMuted: (muted: boolean) => void;
  widgetEvent: (event: MusicWidgetEvent) => void;
  reset: () => void;
}

export const useMusicStore = create<MusicStore>()((set) => ({
  ...initialMusicState,
  applyRoom: (music) => set((state) => musicReducer(state, { type: "room", music })),
  ready: () => set((state) => musicReducer(state, { type: "ready" })),
  loaded: () => set((state) => musicReducer(state, { type: "loaded" })),
  play: () => set((state) => musicReducer(state, { type: "play" })),
  pause: () => set((state) => musicReducer(state, { type: "pause" })),
  position: (ms) => set((state) => musicReducer(state, { type: "position", ms })),
  setError: (kind) =>
    set((state) => musicReducer(state, { type: "error", kind })),
  setNeedsClick: (needed) =>
    set((state) => musicReducer(state, { type: "needsClick", needed })),
  setMuted: (muted) => set((state) => musicReducer(state, { type: "mute", muted })),
  widgetEvent: (event) =>
    set((state) => {
      switch (event.type) {
        case "ready":
          return musicReducer(state, { type: "ready" });
        case "loaded":
          return musicReducer(state, { type: "loaded" });
        case "play":
          return musicReducer(state, { type: "play" });
        case "pause":
          return musicReducer(state, { type: "pause" });
        case "position":
          return musicReducer(state, { type: "position", ms: event.ms });
        case "sound":
          return musicReducer(state, {
            type: "sound",
            permalink: event.permalink,
          });
        case "error":
          return musicReducer(state, {
            type: "error",
            kind:
              event.kind === "api"
                ? "network"
                : event.kind === "widget"
                  ? "widget"
                  : "unavailable",
          });
        case "finish":
        case "seek":
          return state;
      }
    }),
  reset: () => set(() => musicReducer(initialMusicState, { type: "reset" })),
}));
