import { describe, expect, it } from "vitest";

import type { GlobalInputStatus } from "@/core/api";

import {
  hotkeyScope,
  isUsableAccelerator,
  participantKeyScope,
} from "./hotkeyScope";

function globalInput(
  overrides: Partial<GlobalInputStatus> = {},
): GlobalInputStatus {
  return {
    registered: true,
    keyboardCaptured: false,
    pushToTalk: false,
    toggleMute: false,
    toggleDeafen: false,
    muteChannel: false,
    ...overrides,
  };
}

describe("hotkeyScope", () => {
  it("keeps an empty binding unset for every action", () => {
    for (const action of ["pushToTalk", "toggleMute", "toggleDeafen"] as const) {
      expect(
        hotkeyScope({ action, accelerator: null, globalInput: globalInput() }),
      ).toBe("unset");
      expect(
        hotkeyScope({ action, accelerator: "  ", globalInput: globalInput() }),
      ).toBe("unset");
    }
  });

  it("marks a modifiers-only binding unusable", () => {
    expect(isUsableAccelerator("Ctrl+Shift")).toBe(false);
    expect(isUsableAccelerator("Ctrl+Shift+M")).toBe(true);
    expect(isUsableAccelerator("X1/X2")).toBe(true);
    expect(
      hotkeyScope({
        action: "toggleMute",
        accelerator: "Ctrl+Shift",
        globalInput: globalInput(),
      }),
    ).toBe("unavailable");
  });

  it("has no window fallback for push-to-talk without a confirmed install", () => {
    for (const global of [
      globalInput(),
      globalInput({ registered: false, pushToTalk: true }),
      null,
      undefined,
    ]) {
      expect(
        hotkeyScope({
          action: "pushToTalk",
          accelerator: "Ctrl+Shift+P",
          globalInput: global,
        }),
      ).toBe("unavailable");
    }
  });

  it("reports push-to-talk background only when Raw Input confirms it", () => {
    expect(
      hotkeyScope({
        action: "pushToTalk",
        accelerator: "X1/X2",
        globalInput: globalInput({ pushToTalk: true }),
      }),
    ).toBe("global");
  });

  it("keeps a mute or deafen chord window-only until it is installed", () => {
    for (const action of ["toggleMute", "toggleDeafen", "muteChannel"] as const) {
      expect(
        hotkeyScope({
          action,
          accelerator: "Ctrl+Shift+M",
          globalInput: globalInput(),
        }),
      ).toBe("window");
      expect(
        hotkeyScope({
          action,
          accelerator: "Ctrl+Shift+M",
          globalInput: globalInput({ registered: false }),
        }),
      ).toBe("window");
    }
  });

  it("reports mute and deafen background when the registration delivers them", () => {
    expect(
      hotkeyScope({
        action: "toggleMute",
        accelerator: "Ctrl+Shift+M",
        globalInput: globalInput({ toggleMute: true }),
      }),
    ).toBe("global");
    expect(
      hotkeyScope({
        action: "toggleDeafen",
        accelerator: "F9",
        globalInput: globalInput({ toggleDeafen: true }),
      }),
    ).toBe("global");
  });

  it("scopes mute-all like the other toggles", () => {
    expect(
      hotkeyScope({
        action: "muteChannel",
        accelerator: null,
        globalInput: globalInput(),
      }),
    ).toBe("unset");
    expect(
      hotkeyScope({
        action: "muteChannel",
        accelerator: "Ctrl+Shift+A",
        globalInput: globalInput(),
      }),
    ).toBe("window");
    expect(
      hotkeyScope({
        action: "muteChannel",
        accelerator: "Ctrl+Shift+A",
        globalInput: globalInput({ muteChannel: true }),
        backgroundKeyboard: true,
      }),
    ).toBe("global");
    // Capture off turns the same chord into a window action.
    expect(
      hotkeyScope({
        action: "muteChannel",
        accelerator: "Ctrl+Shift+A",
        globalInput: globalInput({ muteChannel: true }),
        backgroundKeyboard: false,
      }),
    ).toBe("window");
  });

  it("treats combinations as captured while the master switch is on", () => {
    // P34: no separate opt-in, so a registered chord is global right away.
    expect(
      hotkeyScope({
        action: "toggleMute",
        accelerator: "Ctrl+Shift+M",
        globalInput: globalInput({ toggleMute: true }),
        backgroundKeyboard: true,
      }),
    ).toBe("global");
    expect(
      hotkeyScope({
        action: "pushToTalk",
        accelerator: "Ctrl+Shift+P",
        globalInput: globalInput({ pushToTalk: true }),
        backgroundKeyboard: true,
      }),
    ).toBe("global");
  });

  it("ignores a stale keyboard install once capture is switched off", () => {
    // The status snapshot can still list the old registration for a moment.
    // Keyboard bindings must not claim the background after the switch is off.
    expect(
      hotkeyScope({
        action: "toggleMute",
        accelerator: "Ctrl+Shift+M",
        globalInput: globalInput({ toggleMute: true }),
        backgroundKeyboard: false,
      }),
    ).toBe("window");
    expect(
      hotkeyScope({
        action: "toggleDeafen",
        accelerator: "F9",
        globalInput: globalInput({ toggleDeafen: true }),
        backgroundKeyboard: false,
      }),
    ).toBe("window");
    expect(
      hotkeyScope({
        action: "pushToTalk",
        accelerator: "V",
        globalInput: globalInput({ pushToTalk: true }),
        backgroundKeyboard: false,
      }),
    ).toBe("unavailable");
    expect(
      hotkeyScope({
        action: "pushToTalk",
        accelerator: "Ctrl+Shift+P",
        globalInput: globalInput({ pushToTalk: true }),
        backgroundKeyboard: false,
      }),
    ).toBe("unavailable");
  });

  it("keeps the mouse side buttons global while capture is switched off", () => {
    expect(
      hotkeyScope({
        action: "pushToTalk",
        accelerator: "X1/X2",
        globalInput: globalInput({ pushToTalk: true }),
        backgroundKeyboard: false,
      }),
    ).toBe("global");
    expect(
      hotkeyScope({
        action: "toggleMute",
        accelerator: "Mouse4",
        globalInput: globalInput({ toggleMute: true }),
        backgroundKeyboard: false,
      }),
    ).toBe("global");
  });

  it("does not trust a mouse chord once capture is switched off", () => {
    // The core rejects Ctrl+Mouse4 when capture is off because the
    // chord needs the keyboard for its modifier state.
    expect(
      hotkeyScope({
        action: "pushToTalk",
        accelerator: "Ctrl+Mouse4",
        globalInput: globalInput({ pushToTalk: true }),
        backgroundKeyboard: false,
      }),
    ).toBe("unavailable");
    expect(
      hotkeyScope({
        action: "toggleMute",
        accelerator: "Shift+Mouse5",
        globalInput: globalInput({ toggleMute: true }),
        backgroundKeyboard: false,
      }),
    ).toBe("window");
    // With capture on the same chord is global as reported by the core.
    expect(
      hotkeyScope({
        action: "pushToTalk",
        accelerator: "Ctrl+Mouse4",
        globalInput: globalInput({ pushToTalk: true }),
        backgroundKeyboard: true,
      }),
    ).toBe("global");
  });
});

describe("participantKeyScope", () => {
  it("is global in the background while keyboard capture is on", () => {
    // The participant keys travel in the same registration as the fixed
    // actions, so the master switch alone decides (P36).
    expect(
      participantKeyScope("Ctrl+Shift+3", globalInput(), true),
    ).toBe("global");
    expect(
      participantKeyScope("F9", globalInput({ keyboardCaptured: true })),
    ).toBe("global");
  });

  it("falls back to the window when the master switch is off", () => {
    const global = globalInput({ keyboardCaptured: true });
    expect(participantKeyScope("Ctrl+Shift+3", global, false)).toBe("window");
    expect(participantKeyScope("F9", global, false)).toBe("window");
    // A bare side button needs no keyboard and stays global.
    expect(participantKeyScope("Mouse4", global, false)).toBe("global");
    expect(participantKeyScope("X1/X2", global, false)).toBe("global");
  });

  it("returns everything to the window when the registration is not running", () => {
    for (const global of [
      globalInput({ registered: false }),
      null,
      undefined,
    ]) {
      expect(participantKeyScope("F9", global, true)).toBe("window");
      expect(participantKeyScope("Mouse4", global, true)).toBe("window");
    }
  });

  it("marks an empty or unusable binding", () => {
    expect(participantKeyScope(null, globalInput(), true)).toBe("unset");
    expect(participantKeyScope("  ", globalInput(), true)).toBe("unset");
    expect(participantKeyScope("Ctrl+Shift", globalInput(), true)).toBe(
      "unavailable",
    );
  });
});
