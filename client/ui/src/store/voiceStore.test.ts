import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { coreApi } from "@/core";
import type { DeviceList, VoiceState } from "@/core/api";

import { useVoiceStore } from "./voiceStore";

function makeState(overrides: Partial<VoiceState> = {}): VoiceState {
  return {
    media: "connected",
    publishing: true,
    publishAllowed: true,
    channelId: 3,
    selfMuted: false,
    deafened: false,
    micTest: false,
    gate: { mode: "voiceActivation", threshold_db: -45, hold_ms: 300 },
    pushToTalk: { hook: "active", binding: "X1/X2", error: null },
    globalInput: {
      registered: true,
      keyboardCaptured: false,
      pushToTalk: true,
      toggleMute: false,
      toggleDeafen: false,
      muteChannel: false,
    },
    channelMute: [],
    inputDevice: "mic-old",
    outputDevice: "out-old",
    error: null,
    ...overrides,
  };
}

function makeDevices(inputId: string, inputName: string): DeviceList {
  return {
    inputs: [
      {
        id: inputId,
        name: inputName,
        isDefault: true,
        channels: 1,
        sampleRate: 48_000,
        sampleFormat: "F32",
      },
    ],
    outputs: [
      {
        id: "out-1",
        name: "Headphones",
        isDefault: true,
        channels: 2,
        sampleRate: 48_000,
        sampleFormat: "F32",
      },
    ],
    defaultInput: inputId,
    defaultOutput: "out-1",
  };
}

describe("useVoiceStore", () => {
  beforeEach(() => {
    useVoiceStore.setState({
      state: null,
      levels: null,
      stats: null,
      previousStats: null,
      devices: null,
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("does not let an in-flight voice refresh overwrite a newer live device list event", async () => {
    const staleDevices = makeDevices("mic-old", "Old Microphone");
    const newerDevices = makeDevices("mic-new", "USB Headset");
    let resolveDevices!: (value: DeviceList) => void;
    vi.spyOn(coreApi, "getVoiceState").mockResolvedValue(makeState());
    vi.spyOn(coreApi, "getVoiceDevices").mockImplementation(
      () =>
        new Promise<DeviceList>((resolve) => {
          resolveDevices = resolve;
        }),
    );

    const pending = useVoiceStore.getState().refresh();
    useVoiceStore.getState().apply({ type: "devices", payload: newerDevices });

    resolveDevices(staleDevices);
    await pending;

    expect(useVoiceStore.getState().devices).toEqual(newerDevices);
  });

  it("coalesces overlapping refresh calls into a single IPC pair", async () => {
    let finishDevices!: (value: DeviceList) => void;
    const getState = vi.spyOn(coreApi, "getVoiceState").mockResolvedValue(makeState());
    const getDevices = vi.spyOn(coreApi, "getVoiceDevices").mockImplementation(
      () =>
        new Promise<DeviceList>((resolve) => {
          finishDevices = resolve;
        }),
    );

    const first = useVoiceStore.getState().refresh();
    const second = useVoiceStore.getState().refresh();
    expect(useVoiceStore.getState().refreshing).toBe(true);
    expect(getState).toHaveBeenCalledTimes(1);
    expect(getDevices).toHaveBeenCalledTimes(1);

    finishDevices(makeDevices("mic-1", "Desk Mic"));
    await Promise.all([first, second]);

    expect(useVoiceStore.getState().refreshing).toBe(false);
    expect(useVoiceStore.getState().devices?.defaultInput).toBe("mic-1");
  });

  it("preserves voice state when getVoiceDevices fails during refresh", async () => {
    const voiceState = makeState({ micTest: true });
    vi.spyOn(coreApi, "getVoiceState").mockResolvedValue(voiceState);
    vi.spyOn(coreApi, "getVoiceDevices").mockRejectedValue(new Error("no host"));

    await useVoiceStore.getState().refresh();

    expect(useVoiceStore.getState().state).toEqual(voiceState);
    expect(useVoiceStore.getState().devices).toBeNull();
    expect(useVoiceStore.getState().refreshing).toBe(false);
  });
});
