import { beforeEach, describe, expect, it, vi } from "vitest";

import { coreApi } from "@/core";
import type { CoreEvent } from "@/core/api";
import { fixtureSettings, fixtureState } from "@/mock/fixtures";
import { startCoreMirror, useCoreStore } from "@/store/coreStore";
import { useSettingsStore } from "@/store/settingsStore";

/**
 * H1 regression (P36): a participant mute toggled by a global key is written
 * in the core without the window. The core must tell the settings mirror, and
 * a later whole-settings save must not resurrect the stale list.
 */
describe("participant preferences mirror", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    useSettingsStore.setState({
      settings: structuredClone(fixtureSettings),
      loaded: true,
      error: null,
    });
    useCoreStore.setState({
      state: structuredClone(fixtureState),
      hydrated: true,
      pending: [],
      actionError: null,
    });
  });

  it("applies a list the core changed on its own", () => {
    let listener: ((event: CoreEvent) => void) | undefined;
    vi.spyOn(coreApi, "subscribe").mockImplementation((callback) => {
      listener = callback;
      return () => {};
    });
    vi.spyOn(coreApi, "getState").mockResolvedValue(
      structuredClone(fixtureState),
    );
    startCoreMirror();

    const before = useCoreStore.getState().state;
    listener?.({
      type: "participants",
      payload: [{ key: "fixture-server:2", volume: 130, muted: true }],
    });

    expect(useSettingsStore.getState().settings?.participants).toEqual([
      { key: "fixture-server:2", volume: 130, muted: true },
    ]);
    // The event is not a snapshot or a delta: the server mirror is untouched.
    expect(useCoreStore.getState().state).toBe(before);
  });

  it("keeps the list through an unrelated settings save", async () => {
    // The global-key path: the core writes the preference and tells the
    // mirror through the fixture adapter's `participants` event.
    const stop = startCoreMirror();
    await coreApi.setParticipantPreference("fixture-server:2", 130, true);
    expect(useSettingsStore.getState().settings?.participants).toContainEqual({
      key: "fixture-server:2",
      volume: 130,
      muted: true,
    });

    await useSettingsStore.getState().update({ locale: "en" });
    stop();

    const settings = useSettingsStore.getState().settings;
    expect(settings?.locale).toBe("en");
    expect(settings?.participants).toContainEqual({
      key: "fixture-server:2",
      volume: 130,
      muted: true,
    });
  });
});
