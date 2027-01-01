import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { coreApi } from "@/core";
import type { ClientSettings, GateMode, ParticipantSettings } from "@/core/api";
import { clampSettings, withParticipant } from "@/lib/settings";
import { resetFixtureSettings } from "@/mock/fixtureApi";
import { fixtureSettings } from "@/mock/fixtures";

import { useSettingsStore } from "./settingsStore";

const { getState } = useSettingsStore;
const SAVE_ERROR = {
  code: "internal" as const,
  message: "Could not write settings",
  retryable: true,
  actionUrl: null,
  serverCode: null,
};

function pendingResult<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((finish, fail) => {
    resolve = finish;
    reject = fail;
  });
  return { promise, resolve, reject };
}

function applyCoreGate(core: ClientSettings, mode: GateMode): ClientSettings {
  const effective: GateMode =
    mode.mode === "voiceActivation"
      ? {
          mode: "voiceActivation",
          threshold_db: core.voice.activationThresholdDb,
          hold_ms: mode.hold_ms,
        }
      : mode;
  return clampSettings({
    ...core,
    voice: {
      ...core.voice,
      gate: effective,
      activationThresholdDb:
        effective.mode === "voiceActivation"
          ? (effective.threshold_db ?? core.voice.activationThresholdDb)
          : core.voice.activationThresholdDb,
    },
  });
}

function pendingSave() {
  let resolve!: (settings: ClientSettings) => void;
  const promise = new Promise<ClientSettings>((finish) => {
    resolve = finish;
  });
  return { promise, resolve };
}

beforeEach(async () => {
  resetFixtureSettings();
  vi.spyOn(coreApi, "getSettings");
  await getState().hydrate();
});

afterEach(() => vi.restoreAllMocks());

describe("New Year settings persistence", () => {
  it("round-trips installation and uninstall through the version 4 fixture", async () => {
    expect(getState().settings?.version).toBe(4);
    expect(getState().persistedNewYear).toBe("absent");

    for (const newYear of ["enabled", "disabled", "absent"] as const) {
      await getState().update({ plugins: { newYear } });
      await getState().hydrate();
      expect(getState().settings?.plugins.newYear).toBe(newYear);
      expect(getState().persistedNewYear).toBe(newYear);
    }
  });

  it("confirms enable only after persistence and applies disable immediately", async () => {
    const enable = pendingSave();
    const disable = pendingSave();
    vi.spyOn(coreApi, "updateSettings")
      .mockReturnValueOnce(enable.promise)
      .mockReturnValueOnce(disable.promise);

    const enabling = getState().update({ plugins: { newYear: "enabled" } });
    expect(getState().settings?.plugins.newYear).toBe("enabled");
    expect(getState().persistedNewYear).toBe("absent");
    expect(getState().newYearUpdatePending).toBe(true);
    enable.resolve({ ...fixtureSettings, plugins: { newYear: "enabled" } });
    await enabling;
    expect(getState().persistedNewYear).toBe("enabled");
    expect(getState().newYearUpdatePending).toBe(false);

    const disabling = getState().update({ plugins: { newYear: "disabled" } });
    expect(getState().settings?.plugins.newYear).toBe("disabled");
    expect(getState().persistedNewYear).toBe("enabled");
    disable.resolve({ ...fixtureSettings, plugins: { newYear: "disabled" } });
    await disabling;
    expect(getState().persistedNewYear).toBe("disabled");
    expect(getState().newYearUpdatePending).toBe(false);
  });

  it("rehydrates the confirmed value and keeps the save error", async () => {
    const failure = { code: "internal", message: "Could not write settings" };
    vi.spyOn(coreApi, "updateSettings").mockRejectedValueOnce(failure);

    await getState().update({ plugins: { newYear: "enabled" } });

    expect(getState().settings?.plugins.newYear).toBe("absent");
    expect(getState().persistedNewYear).toBe("absent");
    expect(getState().newYearUpdatePending).toBe(false);
    expect(getState().error).toEqual(failure);
    expect(coreApi.getSettings).toHaveBeenCalledTimes(2);
  });

  it("does not retry a failed enable with an unrelated queued write", async () => {
    const update = vi.spyOn(coreApi, "updateSettings")
      .mockRejectedValueOnce({ code: "internal", message: "Could not write settings" })
      .mockImplementationOnce(async (settings) => settings);

    const enabling = getState().update({ plugins: { newYear: "enabled" } });
    const rename = getState().update({ nickname: "Alex2" });
    await Promise.all([enabling, rename]);

    expect(update.mock.calls.map(([settings]) => settings.plugins.newYear)).toEqual([
      "enabled", "absent",
    ]);
    expect(getState().settings?.plugins.newYear).toBe("absent");
    expect(getState().settings?.nickname).toBe("Alex2");
    expect(getState().persistedNewYear).toBe("absent");
  });
});

describe("Notification settings persistence", () => {
  it("does not resend a rejected notification enable with a queued text edit", async () => {
    const update = vi.spyOn(coreApi, "updateSettings")
      .mockRejectedValueOnce({
        code: "internal",
        message: "Could not write settings",
      })
      .mockImplementation(async (settings) => settings);

    const enabling = getState().update({ notifications: { enabled: true } });
    const hidingText = getState().update({ notifications: { showText: false } });
    await Promise.all([enabling, hidingText]);

    expect(update).toHaveBeenCalledTimes(2);
    expect(update.mock.calls[1]?.[0].notifications).toEqual({
      enabled: false,
      scope: "directAndMentions",
      showText: false,
    });
    expect(getState().settings?.notifications.enabled).toBe(false);
  });
});

describe("Transmission gate serialization", () => {
  it("serializes a gate change behind an in-flight write and carries it into a queued follow-up", async () => {
    let core = structuredClone(fixtureSettings);
    const firstReply = pendingResult<ClientSettings>();
    const gateReply = pendingResult<void>();
    let writes = 0;
    const update = vi.spyOn(coreApi, "updateSettings").mockImplementation(
      async (incoming) => {
        writes += 1;
        if (writes === 1) {
          return firstReply.promise;
        }
        core = clampSettings(structuredClone(incoming));
        return structuredClone(core);
      },
    );
    const setGate = vi.spyOn(coreApi, "setVoiceGate").mockImplementation(
      async (mode) => {
        await gateReply.promise;
        core = applyCoreGate(core, mode);
      },
    );
    vi.spyOn(coreApi, "getSettings").mockImplementation(async () =>
      structuredClone(core),
    );

    const first = getState().update({ notifications: { enabled: true } });
    await vi.waitFor(() => expect(update).toHaveBeenCalledTimes(1));
    const gate = getState().setGate({ mode: "pushToTalk" });
    const follow = getState().update({ nickname: "Alex2" });
    await Promise.resolve();

    expect(setGate).not.toHaveBeenCalled();
    expect(update).toHaveBeenCalledTimes(1);
    expect(getState().settings?.voice.gate.mode).toBe("voiceActivation");

    core = clampSettings({
      ...core,
      notifications: { ...core.notifications, enabled: true },
    });
    firstReply.resolve(structuredClone(core));
    await vi.waitFor(() =>
      expect(setGate).toHaveBeenCalledWith({ mode: "pushToTalk" }),
    );
    expect(update).toHaveBeenCalledTimes(1);

    gateReply.resolve();
    await vi.waitFor(() => expect(update).toHaveBeenCalledTimes(2));
    expect(update.mock.calls[1]?.[0].voice.gate.mode).toBe("pushToTalk");
    await Promise.all([first, gate, follow]);

    expect(core.voice.gate.mode).toBe("pushToTalk");
    expect(getState().settings?.voice.gate.mode).toBe("pushToTalk");
    expect(getState().settings?.notifications.enabled).toBe(true);
    expect(getState().settings?.nickname).toBe("Alex2");
  });

  it("rolls back a rejected write, keeps the confirmed gate, and never resurrects the edit", async () => {
    const core = structuredClone(fixtureSettings);
    const firstReply = pendingResult<ClientSettings>();
    let writes = 0;
    const update = vi.spyOn(coreApi, "updateSettings").mockImplementation(
      async (incoming) => {
        writes += 1;
        if (writes === 1) {
          return firstReply.promise;
        }
        Object.assign(core, clampSettings(structuredClone(incoming)));
        return structuredClone(core);
      },
    );
    vi.spyOn(coreApi, "setVoiceGate").mockImplementation(async (mode) => {
      Object.assign(core, applyCoreGate(core, mode));
    });
    vi.spyOn(coreApi, "getSettings").mockImplementation(async () =>
      structuredClone(core),
    );

    const first = getState().update({ notifications: { enabled: true } });
    await vi.waitFor(() => expect(update).toHaveBeenCalledTimes(1));
    const gate = getState().setGate({ mode: "pushToTalk" });
    firstReply.reject(SAVE_ERROR);
    await Promise.all([first, gate]);

    expect(getState().error).toEqual(SAVE_ERROR);
    expect(getState().settings?.notifications.enabled).toBe(false);
    expect(getState().settings?.voice.gate.mode).toBe("pushToTalk");
    expect(core.voice.gate.mode).toBe("pushToTalk");

    await getState().update({ nickname: "Alex2" });
    const last = update.mock.calls.at(-1)?.[0];
    expect(last?.notifications.enabled).toBe(false);
    expect(last?.voice.gate.mode).toBe("pushToTalk");
    expect(core.notifications.enabled).toBe(false);
    expect(getState().settings?.notifications.enabled).toBe(false);
    expect(getState().settings?.nickname).toBe("Alex2");
  });

  it("keeps the confirmed gate when the dedicated setVoiceGate rejects", async () => {
    const core = structuredClone(fixtureSettings);
    vi.spyOn(coreApi, "updateSettings").mockImplementation(async (incoming) => {
      Object.assign(core, clampSettings(structuredClone(incoming)));
      return structuredClone(core);
    });
    vi.spyOn(coreApi, "setVoiceGate").mockRejectedValueOnce(SAVE_ERROR);
    vi.spyOn(coreApi, "getSettings").mockImplementation(async () =>
      structuredClone(core),
    );

    await expect(getState().setGate({ mode: "pushToTalk" })).rejects.toEqual(
      SAVE_ERROR,
    );
    expect(getState().settings?.voice.gate.mode).toBe("voiceActivation");
    expect(core.voice.gate.mode).toBe("voiceActivation");

    await getState().update({ nickname: "Alex2" });
    expect(core.voice.gate.mode).toBe("voiceActivation");
    expect(core.nickname).toBe("Alex2");
  });

  it("uses the core-persisted activation threshold when switching to voice activation during a rejected threshold edit", async () => {
    const core = structuredClone(fixtureSettings);
    core.voice.gate = { mode: "pushToTalk" };
    core.voice.activationThresholdDb = -45;
    const thresholdReply = pendingResult<ClientSettings>();
    let writes = 0;
    vi.spyOn(coreApi, "updateSettings").mockImplementation(async (incoming) => {
      writes += 1;
      if (writes === 1) {
        return thresholdReply.promise;
      }
      Object.assign(core, clampSettings(structuredClone(incoming)));
      return structuredClone(core);
    });
    const setGate = vi.spyOn(coreApi, "setVoiceGate").mockImplementation(
      async (mode) => {
        Object.assign(core, applyCoreGate(core, mode));
      },
    );
    vi.spyOn(coreApi, "getSettings").mockImplementation(async () =>
      structuredClone(core),
    );
    await getState().hydrate();

    const threshold = getState().updateVoice({ activationThresholdDb: -20 });
    await vi.waitFor(() => expect(coreApi.updateSettings).toHaveBeenCalledTimes(1));
    const gate = getState().setGate({
      mode: "voiceActivation",
      threshold_db: -20,
      hold_ms: 300,
    });
    expect(getState().settings?.voice.gate.mode).toBe("pushToTalk");

    thresholdReply.reject(SAVE_ERROR);
    await Promise.all([threshold, gate]);

    expect(setGate).toHaveBeenCalledWith({
      mode: "voiceActivation",
      threshold_db: -45,
      hold_ms: 300,
    });
    expect(core.voice.gate).toEqual({
      mode: "voiceActivation",
      threshold_db: -45,
      hold_ms: 300,
    });
    expect(core.voice.activationThresholdDb).toBe(-45);
    expect(getState().settings?.voice.gate).toEqual({
      mode: "voiceActivation",
      threshold_db: -45,
      hold_ms: 300,
    });
    expect(getState().settings?.voice.activationThresholdDb).toBe(-45);
  });
});

describe("Independent participant edits", () => {
  it("keeps applyParticipants through a stale full save reply and next payload", async () => {
    const core = structuredClone(fixtureSettings);
    const firstReply = pendingResult<ClientSettings>();
    let writes = 0;
    const update = vi.spyOn(coreApi, "updateSettings").mockImplementation(
      async (incoming) => {
        writes += 1;
        if (writes === 1) {
          return firstReply.promise;
        }
        Object.assign(core, clampSettings(structuredClone(incoming)));
        return structuredClone(core);
      },
    );
    vi.spyOn(coreApi, "getSettings").mockImplementation(async () =>
      structuredClone(core),
    );

    const first = getState().update({ notifications: { enabled: true } });
    await vi.waitFor(() => expect(update).toHaveBeenCalledTimes(1));
    const participants = withParticipant(
      fixtureSettings,
      "fixture-server:2",
      150,
      true,
    );
    getState().applyParticipants(participants);
    vi.spyOn(coreApi, "setVoiceOutputVolume").mockResolvedValue(undefined);
    const preset = getState().setOutputVolume(45);

    const stale = clampSettings({
      ...core,
      notifications: { ...core.notifications, enabled: true },
    });
    firstReply.resolve(stale);
    await first;
    await preset;
    expect(getState().settings?.participants).toEqual(participants);
    expect(getState().settings?.voice.outputVolume).toBe(45);

    await getState().update({ nickname: "Alex2" });
    const payload = update.mock.calls.at(-1)?.[0];
    expect(payload?.participants).toEqual(participants);
    expect(payload?.voice.outputVolume).toBe(45);
    expect(getState().settings?.participants).toEqual(participants);
    expect(getState().settings?.voice.outputVolume).toBe(45);
  });

  it("keeps applyParticipants through a pending updateVoice after a stale full reply", async () => {
    const core = structuredClone(fixtureSettings);
    const firstReply = pendingResult<ClientSettings>();
    let writes = 0;
    const update = vi.spyOn(coreApi, "updateSettings").mockImplementation(
      async (incoming) => {
        writes += 1;
        if (writes === 1) {
          return firstReply.promise;
        }
        Object.assign(core, clampSettings(structuredClone(incoming)));
        return structuredClone(core);
      },
    );
    vi.spyOn(coreApi, "getSettings").mockImplementation(async () =>
      structuredClone(core),
    );

    const first = getState().update({ notifications: { enabled: true } });
    await vi.waitFor(() => expect(update).toHaveBeenCalledTimes(1));
    const participants = withParticipant(
      fixtureSettings,
      "fixture-server:2",
      175,
      true,
    );
    getState().applyParticipants(participants);
    const voice = getState().updateVoice({ outputVolume: 85 });

    const stale = clampSettings({
      ...core,
      notifications: { ...core.notifications, enabled: true },
    });
    firstReply.resolve(stale);
    await Promise.all([first, voice]);
    expect(getState().settings?.participants).toEqual(participants);
    expect(getState().settings?.voice.outputVolume).toBe(85);
    expect(update.mock.calls[1]?.[0].participants).toEqual(participants);
    expect(update.mock.calls[1]?.[0].voice.outputVolume).toBe(85);

    await getState().update({ nickname: "Alex2" });
    const payload = update.mock.calls.at(-1)?.[0];
    expect(payload?.participants).toEqual(participants);
    expect(payload?.voice.outputVolume).toBe(85);
    expect(getState().settings?.participants).toEqual(participants);
  });

  it("keeps setParticipant through a stale full save reply and next payload", async () => {
    const core = structuredClone(fixtureSettings);
    const firstReply = pendingResult<ClientSettings>();
    const participantReply = pendingResult<ParticipantSettings[]>();
    let writes = 0;
    const update = vi.spyOn(coreApi, "updateSettings").mockImplementation(
      async (incoming) => {
        writes += 1;
        if (writes === 1) {
          return firstReply.promise;
        }
        Object.assign(core, clampSettings(structuredClone(incoming)));
        return structuredClone(core);
      },
    );
    vi.spyOn(coreApi, "getSettings").mockImplementation(async () =>
      structuredClone(core),
    );
    vi.spyOn(coreApi, "setParticipantPreference").mockReturnValue(
      participantReply.promise,
    );

    const first = getState().update({ notifications: { enabled: true } });
    await vi.waitFor(() => expect(update).toHaveBeenCalledTimes(1));
    const participants = withParticipant(
      fixtureSettings,
      "fixture-server:2",
      155,
      true,
    );
    const participant = getState().setParticipant("fixture-server:2", 155, true);
    participantReply.resolve(participants);
    await participant;

    const stale = clampSettings({
      ...core,
      notifications: { ...core.notifications, enabled: true },
    });
    firstReply.resolve(stale);
    await first;
    expect(getState().settings?.participants).toEqual(participants);

    await getState().update({ nickname: "Alex2" });
    const payload = update.mock.calls.at(-1)?.[0];
    expect(payload?.participants).toEqual(participants);
    expect(getState().settings?.participants).toEqual(participants);
  });

  it("keeps participant edits through gate completion and a later payload", async () => {
    const core = structuredClone(fixtureSettings);
    const gateReply = pendingResult<void>();
    const setGate = vi.spyOn(coreApi, "setVoiceGate").mockImplementation(
      async (mode) => {
        await gateReply.promise;
        Object.assign(core, applyCoreGate(core, mode));
      },
    );
    const update = vi.spyOn(coreApi, "updateSettings").mockImplementation(
      async (incoming) => {
        Object.assign(core, clampSettings(structuredClone(incoming)));
        return structuredClone(core);
      },
    );
    vi.spyOn(coreApi, "getSettings").mockImplementation(async () =>
      structuredClone(core),
    );

    const gate = getState().setGate({ mode: "pushToTalk" });
    await vi.waitFor(() => expect(setGate).toHaveBeenCalledTimes(1));
    const participants = withParticipant(
      fixtureSettings,
      "fixture-server:2",
      160,
      true,
    );
    getState().applyParticipants(participants);
    gateReply.resolve();
    await gate;
    expect(getState().settings?.participants).toEqual(participants);
    expect(getState().settings?.voice.gate.mode).toBe("pushToTalk");

    await getState().update({ nickname: "Alex2" });
    const payload = update.mock.calls.at(-1)?.[0];
    expect(payload?.participants).toEqual(participants);
    expect(payload?.voice.gate.mode).toBe("pushToTalk");
  });

  it("keeps participant edits while a rejected full write rolls back", async () => {
    const core = structuredClone(fixtureSettings);
    const firstReply = pendingResult<ClientSettings>();
    let writes = 0;
    const update = vi.spyOn(coreApi, "updateSettings").mockImplementation(
      async (incoming) => {
        writes += 1;
        if (writes === 1) {
          return firstReply.promise;
        }
        Object.assign(core, clampSettings(structuredClone(incoming)));
        return structuredClone(core);
      },
    );
    vi.spyOn(coreApi, "getSettings").mockImplementation(async () =>
      structuredClone(core),
    );

    const first = getState().update({ notifications: { enabled: true } });
    await vi.waitFor(() => expect(update).toHaveBeenCalledTimes(1));
    const participants = withParticipant(
      fixtureSettings,
      "fixture-server:2",
      170,
      true,
    );
    getState().applyParticipants(participants);
    firstReply.reject(SAVE_ERROR);
    await first;

    expect(getState().error).toEqual(SAVE_ERROR);
    expect(getState().settings?.notifications.enabled).toBe(false);
    expect(getState().settings?.participants).toEqual(participants);

    await getState().update({ nickname: "Alex2" });
    const payload = update.mock.calls.at(-1)?.[0];
    expect(payload?.notifications.enabled).toBe(false);
    expect(payload?.participants).toEqual(participants);
    expect(getState().settings?.notifications.enabled).toBe(false);
    expect(getState().settings?.participants).toEqual(participants);
  });
});
