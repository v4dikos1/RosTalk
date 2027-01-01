import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { TooltipProvider } from "@/components/ui/tooltip";
import { coreApi } from "@/core";
import type { ClientSettings } from "@/core/api";
import { i18n } from "@/i18n";
import { toggleOutputPreset, useOutputPreset } from "@/lib/audioScenes";
import { clampSettings } from "@/lib/settings";
import { fixtureSettings } from "@/mock/fixtures";
import { useSettingsStore } from "@/store/settingsStore";

import { VoiceControls } from "./VoiceControls";

function showControls() {
  return render(
    <TooltipProvider>
      <VoiceControls />
    </TooltipProvider>,
  );
}

function pendingResult<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((finish, fail) => {
    resolve = finish;
    reject = fail;
  });
  return { promise, resolve, reject };
}

function setLevel(outputVolume: number) {
  const settings = structuredClone(fixtureSettings);
  settings.voice.outputVolume = outputVolume;
  useSettingsStore.setState({ settings, loaded: true });
}

describe("quick output volume", () => {
  beforeEach(async () => {
    await i18n.changeLanguage("en");
    useOutputPreset.setState({ restore: null, busy: false, failed: false });
    setLevel(135);
    vi.spyOn(coreApi, "setVoiceOutputVolume").mockResolvedValue();
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    localStorage.removeItem("rostalk.outputRestore.v1");
  });

  it("reduces only master output and restores the exact level after reopening", async () => {
    const user = userEvent.setup();
    const save = vi.spyOn(coreApi, "updateSettings");
    const participant = vi.spyOn(coreApi, "setParticipantPreference");
    const mute = vi.spyOn(coreApi, "setVoiceParticipantMuted");
    const before = structuredClone(useSettingsStore.getState().settings);
    const view = showControls();
    const trigger = screen.getByTestId("control-sound-settings");
    act(() => trigger.focus());
    await user.keyboard("{Shift>}{F10}{/Shift}");
    expect(screen.getByRole("button", { name: i18n.t("controls.scenes.reduce", { volume: 70 }) })).toHaveFocus();
    await user.keyboard("{Enter}");
    expect(coreApi.setVoiceOutputVolume).toHaveBeenCalledWith(70);
    expect(useSettingsStore.getState().settings?.voice.outputVolume).toBe(70);
    expect(localStorage.getItem("rostalk.outputRestore.v1")).toBe("135");
    await user.keyboard("{Escape}");
    await vi.waitFor(() => expect(trigger).toHaveFocus());
    view.unmount();

    showControls();
    fireEvent.contextMenu(screen.getByTestId("control-sound-settings"));
    await user.click(screen.getByRole("button", { name: i18n.t("controls.scenes.restore", { volume: 135 }) }));
    expect(vi.mocked(coreApi.setVoiceOutputVolume).mock.calls).toEqual([[70], [135]]);
    expect(useSettingsStore.getState().settings).toEqual(before);
    expect(localStorage.getItem("rostalk.outputRestore.v1")).toBeNull();
    expect(participant).not.toHaveBeenCalled();
    expect(mute).not.toHaveBeenCalled();
    expect(save).not.toHaveBeenCalled();
  });

  it("drops undo on manual changes, even after returning to the reduced level", async () => {
    await toggleOutputPreset();
    setLevel(85);
    setLevel(70);
    await toggleOutputPreset();
    expect(vi.mocked(coreApi.setVoiceOutputVolume).mock.calls).toEqual([[70], [35]]);
  });

  it("ignores repeat requests and leaves a newer slider edit alone on failure", async () => {
    let fail!: () => void;
    vi.mocked(coreApi.setVoiceOutputVolume).mockImplementationOnce(
      () => new Promise((_, reject) => { fail = reject; }),
    );
    const pending = toggleOutputPreset();
    await toggleOutputPreset();
    setLevel(10);
    fail();
    await pending;
    expect(coreApi.setVoiceOutputVolume).toHaveBeenCalledTimes(1);
    expect(useSettingsStore.getState().settings?.voice.outputVolume).toBe(10);
    expect(useOutputPreset.getState().restore).toBeNull();
  });

  it("shows a rejected save and allows retry when local storage is locked", async () => {
    vi.mocked(coreApi.setVoiceOutputVolume).mockRejectedValueOnce(new Error());
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new Error(); });
    showControls();
    fireEvent.contextMenu(screen.getByTestId("control-sound-settings"));
    await act(() => toggleOutputPreset());
    expect(screen.getByRole("alert")).toBeVisible();
    expect(useSettingsStore.getState().settings?.voice.outputVolume).toBe(135);
    await act(() => toggleOutputPreset());
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.getByRole("button", { name: i18n.t("controls.scenes.restore", { volume: 135 }) })).toBeEnabled();
  });

  it("never raises silent or minimum output", async () => {
    for (const volume of [0, 1, 5]) {
      setLevel(volume);
      await toggleOutputPreset();
    }
    expect(coreApi.setVoiceOutputVolume).not.toHaveBeenCalled();
  });

  it("keeps the preset volume through an in-flight full save and queued follow-up", async () => {
    const core = structuredClone(fixtureSettings);
    core.voice.outputVolume = 135;
    let firstSnapshot: ClientSettings | null = null;
    const reply1 = pendingResult<ClientSettings>();
    let writes = 0;
    const update = vi.spyOn(coreApi, "updateSettings").mockImplementation(
      async (incoming) => {
        writes += 1;
        const saved = clampSettings(structuredClone(incoming));
        Object.assign(core, saved);
        if (writes === 1) {
          firstSnapshot = structuredClone(core);
          return reply1.promise;
        }
        return structuredClone(core);
      },
    );
    vi.mocked(coreApi.setVoiceOutputVolume).mockImplementation(async (volume) => {
      core.voice.outputVolume = volume;
    });
    vi.spyOn(coreApi, "getSettings").mockImplementation(async () =>
      structuredClone(core),
    );

    const firstWrite = useSettingsStore
      .getState()
      .update({ notifications: { enabled: true } });
    await vi.waitFor(() => expect(update).toHaveBeenCalledTimes(1));

    const preset = toggleOutputPreset();
    const follow = useSettingsStore.getState().update({ nickname: "Alex2" });
    expect(useSettingsStore.getState().settings?.voice.outputVolume).toBe(70);

    firstSnapshot ??= structuredClone(core);
    reply1.resolve(firstSnapshot);
    await Promise.all([firstWrite, preset, follow]);

    expect(core.voice.outputVolume).toBe(70);
    expect(useSettingsStore.getState().settings?.voice.outputVolume).toBe(70);
    expect(core.notifications.enabled).toBe(true);
    expect(core.nickname).toBe("Alex2");
  });

  it("rolls back a failed preset while a full save is in flight", async () => {
    const core = structuredClone(fixtureSettings);
    core.voice.outputVolume = 135;
    const reply1 = pendingResult<ClientSettings>();
    let writes = 0;
    vi.spyOn(coreApi, "updateSettings").mockImplementation(async (incoming) => {
      writes += 1;
      Object.assign(core, clampSettings(structuredClone(incoming)));
      return writes === 1 ? reply1.promise : structuredClone(core);
    });
    vi.mocked(coreApi.setVoiceOutputVolume).mockRejectedValueOnce(new Error());
    vi.spyOn(coreApi, "getSettings").mockImplementation(async () =>
      structuredClone(core),
    );

    const firstWrite = useSettingsStore
      .getState()
      .update({ notifications: { enabled: true } });
    await vi.waitFor(() => expect(coreApi.updateSettings).toHaveBeenCalledTimes(1));
    const preset = toggleOutputPreset();
    expect(useSettingsStore.getState().settings?.voice.outputVolume).toBe(70);

    reply1.resolve(structuredClone(core));
    await Promise.all([firstWrite, preset]);

    expect(core.voice.outputVolume).toBe(135);
    expect(useSettingsStore.getState().settings?.voice.outputVolume).toBe(135);
    expect(useOutputPreset.getState().failed).toBe(true);
  });

  it("keeps preset volume when a stale full save resolves before an unrelated update", async () => {
    const core = structuredClone(fixtureSettings);
    core.voice.outputVolume = 135;
    let stale: ClientSettings | null = null;
    const reply1 = pendingResult<ClientSettings>();
    let writes = 0;
    const update = vi.spyOn(coreApi, "updateSettings").mockImplementation(
      async (incoming) => {
        writes += 1;
        const saved = clampSettings(structuredClone(incoming));
        Object.assign(core, saved);
        if (writes === 1) {
          stale = structuredClone(core);
          return reply1.promise;
        }
        return structuredClone(core);
      },
    );
    vi.mocked(coreApi.setVoiceOutputVolume).mockImplementation(async (volume) => {
      core.voice.outputVolume = volume;
    });
    vi.spyOn(coreApi, "getSettings").mockImplementation(async () =>
      structuredClone(core),
    );

    const first = useSettingsStore
      .getState()
      .update({ notifications: { enabled: true } });
    await vi.waitFor(() => expect(update).toHaveBeenCalledTimes(1));
    const preset = toggleOutputPreset();
    expect(useSettingsStore.getState().settings?.voice.outputVolume).toBe(70);

    reply1.resolve(stale!);
    await first;
    await preset;
    expect(core.voice.outputVolume).toBe(70);
    expect(useSettingsStore.getState().settings?.voice.outputVolume).toBe(70);

    await useSettingsStore.getState().update({ nickname: "Alex2" });
    expect(update.mock.calls.at(-1)?.[0].voice.outputVolume).toBe(70);
    expect(core.voice.outputVolume).toBe(70);
    expect(useSettingsStore.getState().settings?.voice.outputVolume).toBe(70);
  });

  it("keeps preset volume through gate completion and a later payload", async () => {
    const core = structuredClone(fixtureSettings);
    core.voice.outputVolume = 135;
    const gateReply = pendingResult<void>();
    const setGate = vi.spyOn(coreApi, "setVoiceGate").mockImplementation(
      async (mode) => {
        await gateReply.promise;
        core.voice.gate = structuredClone(mode);
      },
    );
    const update = vi.spyOn(coreApi, "updateSettings").mockImplementation(
      async (incoming) => {
        Object.assign(core, clampSettings(structuredClone(incoming)));
        return structuredClone(core);
      },
    );
    vi.mocked(coreApi.setVoiceOutputVolume).mockImplementation(async (volume) => {
      core.voice.outputVolume = volume;
    });
    vi.spyOn(coreApi, "getSettings").mockImplementation(async () =>
      structuredClone(core),
    );

    const gate = useSettingsStore.getState().setGate({ mode: "pushToTalk" });
    await vi.waitFor(() => expect(setGate).toHaveBeenCalledTimes(1));
    const preset = toggleOutputPreset();
    expect(useSettingsStore.getState().settings?.voice.outputVolume).toBe(70);
    gateReply.resolve();
    await Promise.all([gate, preset]);

    expect(core.voice.gate.mode).toBe("pushToTalk");
    expect(core.voice.outputVolume).toBe(70);
    expect(useSettingsStore.getState().settings?.voice.outputVolume).toBe(70);

    await useSettingsStore.getState().update({ nickname: "Alex2" });
    const payload = update.mock.calls.at(-1)?.[0];
    expect(payload?.voice.gate.mode).toBe("pushToTalk");
    expect(payload?.voice.outputVolume).toBe(70);
    expect(useSettingsStore.getState().settings?.voice.outputVolume).toBe(70);
  });

  it("rolls back both rejected volume edits without resurrecting the rejected slider value", async () => {
    const core = structuredClone(fixtureSettings);
    core.voice.outputVolume = 100;
    setLevel(100);
    const reply = pendingResult<ClientSettings>();
    let writes = 0;
    const update = vi.spyOn(coreApi, "updateSettings").mockImplementation(
      async (incoming) => {
        writes += 1;
        if (writes === 1) {
          return reply.promise;
        }
        Object.assign(core, clampSettings(structuredClone(incoming)));
        return structuredClone(core);
      },
    );
    vi.spyOn(coreApi, "getSettings").mockImplementation(async () =>
      structuredClone(core),
    );
    vi.mocked(coreApi.setVoiceOutputVolume).mockRejectedValueOnce(new Error("disk busy"));

    const sliderEdit = useSettingsStore
      .getState()
      .updateVoice({ outputVolume: 120 });
    await vi.waitFor(() => expect(update).toHaveBeenCalledTimes(1));
    const preset = toggleOutputPreset();
    reply.reject(new Error("disk busy"));
    await Promise.all([sliderEdit, preset]);

    expect(useSettingsStore.getState().settings?.voice.outputVolume).toBe(100);
    expect(useOutputPreset.getState().failed).toBe(true);
    await useSettingsStore.getState().update({ nickname: "Bob" });
    expect(core.voice.outputVolume).toBe(100);
    expect(update.mock.calls.at(-1)?.[0].voice.outputVolume).toBe(100);
    expect(useSettingsStore.getState().settings?.voice.outputVolume).toBe(100);
  });

  it("keeps undo available and reports failure when restoring the preset fails", async () => {
    await toggleOutputPreset();
    expect(useOutputPreset.getState().restore).toBe(135);
    expect(useSettingsStore.getState().settings?.voice.outputVolume).toBe(70);

    vi.mocked(coreApi.setVoiceOutputVolume).mockRejectedValueOnce(new Error("disk busy"));
    await toggleOutputPreset();
    expect(useSettingsStore.getState().settings?.voice.outputVolume).toBe(70);
    expect(useOutputPreset.getState().failed).toBe(true);
    expect(useOutputPreset.getState().restore).toBe(135);

    await toggleOutputPreset();
    expect(useSettingsStore.getState().settings?.voice.outputVolume).toBe(135);
    expect(useOutputPreset.getState().failed).toBe(false);
    expect(useOutputPreset.getState().restore).toBeNull();
  });

  it("classifies reused error objects and primitive throws per call", async () => {
    const shared = new Error("disk busy");
    let fail!: (reason?: unknown) => void;
    vi.mocked(coreApi.setVoiceOutputVolume).mockImplementationOnce(
      () =>
        new Promise((_, reject) => {
          fail = reject;
        }),
    );
    const superseded = toggleOutputPreset();
    setLevel(10);
    await vi.waitFor(() => expect(fail).toBeTypeOf("function"));
    fail(shared);
    await superseded;
    expect(useSettingsStore.getState().settings?.voice.outputVolume).toBe(10);
    expect(useOutputPreset.getState().failed).toBe(false);

    setLevel(135);
    vi.mocked(coreApi.setVoiceOutputVolume).mockRejectedValueOnce(shared);
    await toggleOutputPreset();
    expect(useOutputPreset.getState().failed).toBe(true);
    expect(useSettingsStore.getState().settings?.voice.outputVolume).toBe(135);

    vi.mocked(coreApi.setVoiceOutputVolume).mockRejectedValueOnce("primitive");
    const primitiveSuperseded = toggleOutputPreset();
    setLevel(10);
    await primitiveSuperseded;
    expect(useSettingsStore.getState().settings?.voice.outputVolume).toBe(10);
    expect(useOutputPreset.getState().failed).toBe(false);

    setLevel(70);
    vi.mocked(coreApi.setVoiceOutputVolume).mockRejectedValueOnce("primitive");
    await toggleOutputPreset();
    expect(useOutputPreset.getState().failed).toBe(true);
    expect(useSettingsStore.getState().settings?.voice.outputVolume).toBe(70);
  });
});
