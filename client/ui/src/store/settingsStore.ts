import { create } from "zustand";

import { coreApi } from "@/core";
import type {
  ClientSettings,
  CoreError,
  GateMode,
  NewYearPluginState,
  ParticipantSettings,
  VoiceSettings,
} from "@/core/api";
import { asCoreError } from "@/lib/coreError";
import { applyDebugSettings } from "@/lib/debug";
import {
  DEFAULT_SETTINGS,
  clampSettings,
  mergeSettings,
  takeOnboardingReset,
  withParticipant,
  type SettingsPatch,
} from "@/lib/settings";

/**
 * Mirror of the settings owned by the core (stage 2.4 requirement 8).
 *
 * Writes are optimistic so sliders stay responsive, then serialized: two
 * quick changes cannot reorder the persisted file. The core sanitises the
 * value and the reply replaces the optimistic copy.
 */
interface SettingsMirror {
  settings: ClientSettings | null;
  loaded: boolean;
  error: CoreError | null;
  /** Last New Year state confirmed by the core. */
  persistedNewYear: NewYearPluginState;
  /** A pending enable waits for persistence while an optimistic off acts immediately. */
  newYearUpdatePending: boolean;
  hydrate: () => Promise<void>;
  update: (patch: SettingsPatch) => Promise<void>;
  updateVoice: (patch: Partial<VoiceSettings>) => Promise<void>;
  /** Dedicated transmission gate IPC, serialized with full settings writes. */
  setGate: (mode: GateMode) => Promise<void>;
  /** Dedicated master output volume IPC, serialized with full settings writes. */
  setOutputVolume: (volume: number) => Promise<void>;
  setParticipant: (key: string, volume: number, muted: boolean) => Promise<void>;
  /**
   * Applies a participant list that the core changed on its own (P36).
   *
   * A global participant key writes the mute in Rust while the window is not
   * involved; the core emits the stored list so the mirror, the pane indicator
   * and the context menu see it before anything writes a stale copy back.
   */
  applyParticipants: (participants: ParticipantSettings[]) => void;
  completeOnboarding: (nickname: string) => Promise<void>;
  resetOnboarding: () => Promise<void>;
  replaceLocal: (settings: ClientSettings) => void;
}

let writeChain: Promise<void> = Promise.resolve();
let pendingNewYear: ClientSettings | null = null;
let queuedWrites = 0;
/** Result of the previous queued write, so the next one starts from it. */
let chainBase: ClientSettings | null = null;
/** Optimistic full-write patches still in the queue; replayed after rollback. */
const pendingOps: Array<(base: ClientSettings) => ClientSettings> = [];
/** Latest participant list from dedicated IPC or a core event (P36). */
let participantOverlay: ParticipantSettings[] | null = null;

function setAndSync(next: ClientSettings) {
  useSettingsStore.setState({ settings: next, error: null });
}

function withParticipantOverlay(settings: ClientSettings): ClientSettings {
  return participantOverlay === null
    ? settings
    : { ...settings, participants: participantOverlay };
}

function replayPending(base: ClientSettings): ClientSettings {
  return pendingOps.reduce(
    (settings, apply) => apply(settings),
    withParticipantOverlay(base),
  );
}

function dropPending(op: (base: ClientSettings) => ClientSettings) {
  const index = pendingOps.indexOf(op);
  if (index >= 0) {
    pendingOps.splice(index, 1);
  }
}

/** A failed output-volume write that left a newer volume edit in place. */
export class SupersededOutputError extends Error {
  readonly originalError: unknown;

  constructor(originalError: unknown) {
    super("Output volume failure was superseded by a newer edit");
    this.name = "SupersededOutputError";
    this.originalError = originalError;
  }
}

export const useSettingsStore = create<SettingsMirror>()((set, get) => ({
  settings: null,
  loaded: false,
  error: null,
  persistedNewYear: "absent",
  newYearUpdatePending: false,

  hydrate: async () => {
    try {
      const remote = await coreApi.getSettings();
      participantOverlay = null;
      let settings = applyDebugSettings(clampSettings(remote));
      // The settings screen asked for the wizard on the next launch.
      if (takeOnboardingReset()) {
        try {
          settings = clampSettings(await coreApi.resetOnboarding());
        } catch {
          // Keep the loaded settings; the button can be pressed again.
        }
      }
      set({
        settings,
        persistedNewYear: settings.plugins.newYear,
        loaded: true,
        error: null,
      });
    } catch (error) {
      // A broken settings file must not block the interface; the defaults are
      // the same values the Rust core uses.
      participantOverlay = null;
      set({
        settings: applyDebugSettings(structuredClone(DEFAULT_SETTINGS)),
        persistedNewYear: "absent",
        loaded: true,
        error: asCoreError(error),
      });
    }
  },

  update: async (patch) => {
    const current = get().settings;
    if (!current) {
      return;
    }
    const next = mergeSettings(current, patch);
    const newYear = patch.plugins?.newYear;
    if (newYear !== undefined) {
      pendingNewYear = next;
    }
    set({ settings: next, newYearUpdatePending: pendingNewYear !== null, error: null });
    await enqueueWrite(
      next,
      newYear,
      (base) => mergeSettings(base, patch),
      current,
    );
  },

  updateVoice: async (patch) => {
    const current = get().settings;
    if (!current) {
      return;
    }
    const next = mergeSettings(current, { voice: { ...current.voice, ...patch } });
    setAndSync(next);
    await enqueueWrite(
      next,
      undefined,
      (base) => mergeSettings(base, { voice: { ...base.voice, ...patch } }),
      current,
    );
  },

  setGate: async (mode) => {
    const current = get().settings;
    if (!current) {
      await coreApi.setVoiceGate(mode);
      return;
    }
    await enqueueGate(current, mode);
  },

  setOutputVolume: async (volume) => {
    const current = get().settings;
    if (!current) {
      await coreApi.setVoiceOutputVolume(volume);
      return;
    }
    const apply = (base: ClientSettings) =>
      clampSettings({ ...base, voice: { ...base.voice, outputVolume: volume } });
    set({ settings: apply(current) });
    pendingOps.push(apply);
    await enqueue(current, async (base) => {
      try {
        await coreApi.setVoiceOutputVolume(volume);
        const saved = apply(withParticipantOverlay(base));
        chainBase = saved;
        dropPending(apply);
        const latest = useSettingsStore.getState().settings;
        const rebuilt = replayPending(saved);
        // A direct newer edit outside the queue still wins, matching the old
        // preset behaviour; queued edits were already replayed above.
        const settings =
          latest &&
          latest.voice.outputVolume !== volume &&
          rebuilt.voice.outputVolume === volume
            ? {
                ...rebuilt,
                voice: { ...rebuilt.voice, outputVolume: latest.voice.outputVolume },
              }
            : rebuilt;
        useSettingsStore.setState({ settings });
      } catch (error) {
        const latest = useSettingsStore.getState().settings;
        const newer = latest?.voice.outputVolume !== volume;
        const confirmed = chainBase ?? base;
        chainBase = confirmed;
        dropPending(apply);
        const rebuilt = replayPending(confirmed);
        useSettingsStore.setState({
          settings:
            newer && latest
              ? {
                  ...rebuilt,
                  voice: {
                    ...rebuilt.voice,
                    outputVolume: latest.voice.outputVolume,
                  },
                }
              : rebuilt,
        });
        throw newer ? new SupersededOutputError(error) : error;
      }
    });
  },

  setParticipant: async (key, volume, muted) => {
    const current = get().settings;
    if (!current) {
      return;
    }
    const participants = withParticipant(current, key, volume, muted);
    participantOverlay = participants;
    setAndSync({ ...current, participants });
    try {
      const saved = await coreApi.setParticipantPreference(key, volume, muted);
      if (participantOverlay === participants) {
        participantOverlay = saved;
        const latest = get().settings;
        if (latest) {
          set({ settings: { ...latest, participants: saved }, error: null });
        }
      }
    } catch (error) {
      set({ error: asCoreError(error) });
    }
  },

  applyParticipants: (participants) => {
    participantOverlay = participants;
    const current = get().settings;
    if (!current) {
      return;
    }
    set({ settings: { ...current, participants } });
  },

  completeOnboarding: async (nickname) => {
    try {
      const saved = await coreApi.completeOnboarding(nickname);
      participantOverlay = null;
      set({ settings: clampSettings(saved), loaded: true, error: null });
    } catch (error) {
      set({ error: asCoreError(error) });
    }
  },

  resetOnboarding: async () => {
    try {
      const saved = await coreApi.resetOnboarding();
      participantOverlay = null;
      set({ settings: clampSettings(saved), error: null });
    } catch (error) {
      set({ error: asCoreError(error) });
    }
  },

  replaceLocal: (settings) => {
    participantOverlay = null;
    set({ settings: clampSettings(settings) });
  },
}));

function enqueue(
  fallbackBase: ClientSettings,
  run: (base: ClientSettings) => Promise<void>,
): Promise<void> {
  queuedWrites += 1;
  const task = writeChain.then(async () => {
    try {
      await run(chainBase ?? fallbackBase);
    } finally {
      queuedWrites -= 1;
      if (queuedWrites === 0) {
        chainBase = null;
        pendingOps.length = 0;
      }
    }
  });
  writeChain = task.then(
    () => undefined,
    () => undefined,
  );
  return task;
}

function enqueueWrite(
  next: ClientSettings,
  newYear: NewYearPluginState | undefined,
  apply: (base: ClientSettings) => ClientSettings,
  fallbackBase: ClientSettings,
): Promise<void> {
  pendingOps.push(apply);
  return enqueue(fallbackBase, async (base) => {
    const { getState, setState } = useSettingsStore;
    try {
      // Only this edit's patch is applied to the last confirmed (or rolled
      // back) state. A rejected field never rides along on a later queued
      // edit just because it was still visible optimistically.
      const payload = apply(withParticipantOverlay(base));
      // A queued edit to another setting must not retry a rejected enable.
      const remote = await coreApi.updateSettings({
        ...payload,
        plugins: { newYear: newYear ?? getState().persistedNewYear },
      });
      const saved = clampSettings(remote);
      chainBase = saved;
      dropPending(apply);
      if (pendingNewYear === next) {
        pendingNewYear = null;
      }
      setState({
        settings: replayPending(saved),
        persistedNewYear: saved.plugins.newYear,
        newYearUpdatePending: pendingNewYear !== null,
        error: null,
      });
    } catch (error) {
      const failure = asCoreError(error);
      setState({ error: failure });
      const remote = await coreApi.getSettings().catch(() => null);
      const latest = getState();
      const saved = remote ? applyDebugSettings(clampSettings(remote)) : null;
      const confirmed = saved ?? base;
      chainBase = confirmed;
      dropPending(apply);
      const persistedNewYear = saved?.plugins.newYear ?? latest.persistedNewYear;
      if (pendingNewYear === next) {
        pendingNewYear = null;
      }
      setState({
        settings: replayPending(confirmed),
        persistedNewYear,
        newYearUpdatePending: pendingNewYear !== null,
        error: failure,
      });
    }
  });
}

function enqueueGate(fallbackBase: ClientSettings, mode: GateMode): Promise<void> {
  return enqueue(fallbackBase, async (base) => {
    // The core forces the persisted threshold for voice activation; mirror
    // that contract instead of using an unconfirmed optimistic threshold.
    const next: GateMode =
      mode.mode === "voiceActivation"
        ? {
            mode: "voiceActivation",
            threshold_db: base.voice.activationThresholdDb,
            hold_ms: mode.hold_ms,
          }
        : mode;
    try {
      await coreApi.setVoiceGate(next);
      const confirmedBase = withParticipantOverlay(base);
      const saved = clampSettings({
        ...confirmedBase,
        voice: {
          ...confirmedBase.voice,
          gate: next,
          activationThresholdDb:
            next.mode === "voiceActivation"
              ? (next.threshold_db ?? confirmedBase.voice.activationThresholdDb)
              : confirmedBase.voice.activationThresholdDb,
        },
      });
      chainBase = saved;
      useSettingsStore.setState({ settings: replayPending(saved) });
    } catch (error) {
      const confirmed = chainBase ?? base;
      chainBase = confirmed;
      useSettingsStore.setState({ settings: replayPending(confirmed) });
      throw error;
    }
  });
}
