import { create } from "zustand";

import { SupersededOutputError, useSettingsStore } from "@/store/settingsStore";

// Master volume is global and survives a WebView restart. The only extra
// value needed for undo is the previous percentage.
const restoreKey = "rostalk.outputRestore.v1";

function readRestore() {
  try {
    const raw = localStorage.getItem(restoreKey);
    if (raw && /^\d{1,3}$/.test(raw)) {
      const volume = Number(raw);
      if (volume > 5 && volume <= 200) return volume;
    }
  } catch {
    // Storage may be unavailable in a restricted WebView.
  }
  return null;
}

function remember(volume: number | null) {
  try {
    if (volume === null) localStorage.removeItem(restoreKey);
    else localStorage.setItem(restoreKey, String(volume));
  } catch {
    // Undo still works in memory.
  }
  useOutputPreset.setState({ restore: volume });
}

// Match the settings slider's 5% steps. Never silence a quiet output.
export function quieter(volume: number) {
  return volume <= 5 ? volume : Math.round(volume / 10) * 5;
}

interface OutputPreset {
  restore: number | null;
  busy: boolean;
  failed: boolean;
}

export const useOutputPreset = create<OutputPreset>(() => ({
  restore: readRestore(),
  busy: false,
  failed: false,
}));

// A manual edit wins, even if the slider later returns to the same value.
useSettingsStore.subscribe(({ settings }) => {
  const { restore, busy } = useOutputPreset.getState();
  if (settings && !busy && restore !== null && settings.voice.outputVolume !== quieter(restore)) {
    remember(null);
  }
});

export async function toggleOutputPreset() {
  const before = useSettingsStore.getState().settings?.voice.outputVolume;
  const { busy, restore } = useOutputPreset.getState();
  if (busy || before === undefined) return;
  const undo = restore !== null && before === quieter(restore);
  const next = undo ? restore : quieter(before);
  if (next === before) return;

  useOutputPreset.setState({ busy: true, failed: false });
  // Keep concurrent settings edits on the new level. The store serializes the
  // dedicated command with full settings writes without reapplying devices.
  try {
    await useSettingsStore.getState().setOutputVolume(next);
    remember(!undo && useSettingsStore.getState().settings?.voice.outputVolume === next ? before : null);
  } catch (error) {
    if (error instanceof SupersededOutputError) {
      remember(null);
    } else {
      useOutputPreset.setState({ failed: true });
    }
  } finally {
    useOutputPreset.setState({ busy: false });
  }
}
