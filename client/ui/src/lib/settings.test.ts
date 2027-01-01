import { describe, expect, it } from "vitest";

import {
  DEFAULT_SETTINGS,
  MAX_USER_HOTKEYS,
  YCUKEN_TO_QWERTY,
  acceleratorFromEvent,
  acceleratorOccupants,
  assignHotkey,
  assignUserHotkey,
  clampSettings,
  isKeyboardAccelerator,
  matchesAccelerator,
  matchesMouseAccelerator,
  mergeSettings,
  migrateAccelerator,
  normalizeHotkeys,
  normalizeSettingSearch,
  normalizeUserHotkeys,
  participantKey,
  searchSettings,
  withoutConflictingUserHotkeys,
} from "./settings";
import { i18n } from "@/i18n";

describe("settings search", () => {
  const translateRu = (key: string) => String(i18n.t(key, { lng: "ru" }));
  const translateEn = (key: string) => String(i18n.t(key, { lng: "en" }));

  it("finds localized labels and hints across sections", () => {
    const noiseRu = searchSettings(
      "модель шумоподавления",
      translateRu,
      DEFAULT_SETTINGS,
    );
    expect(noiseRu[0]).toMatchObject({
      id: "voice.noiseModel",
      section: "voice",
      label: "Модель шумоподавления",
    });
    expect(
      searchSettings("noise model", translateEn, DEFAULT_SETTINGS).map(
        (hit) => hit.id,
      ),
    ).toContain("voice.noiseModel");
    // Hint text is searchable too, so the model name from the help line works.
    expect(
      searchSettings("RNNoise", translateEn, DEFAULT_SETTINGS)[0]?.id,
    ).toBe("voice.noiseModel");
    expect(
      searchSettings("закрывать в трей", translateRu, DEFAULT_SETTINGS)[0]?.id,
    ).toBe("general.closeToTray");
    expect(
      searchSettings("file password", translateEn, DEFAULT_SETTINGS)[0]?.id,
    ).toBe("identity.password");
  });

  it("normalizes case, diacritics and extra spaces", () => {
    expect(normalizeSettingSearch("  ЁЛКА  ")).toBe("елка");
    expect(
      searchSettings("  новогодняя   ЕЛКА ", translateRu, DEFAULT_SETTINGS).map(
        (hit) => hit.id,
      ),
    ).toContain("plugins.newYear");
    expect(searchSettings("   ", translateRu, DEFAULT_SETTINGS)).toEqual([]);
    expect(searchSettings("нет-такой-настройки", translateRu, DEFAULT_SETTINGS)).toEqual(
      [],
    );
  });

  it("omits rows that are not rendered in the current state", () => {
    expect(
      searchSettings("порог активации", translateRu, DEFAULT_SETTINGS)[0]?.id,
    ).toBe("voice.threshold");
    const pushToTalk = structuredClone(DEFAULT_SETTINGS);
    pushToTalk.voice.gate = { mode: "pushToTalk" };
    expect(
      searchSettings("порог активации", translateRu, pushToTalk),
    ).toEqual([]);
  });
});

describe("participantKey", () => {
  it("matches the shared Rust vectors", () => {
    // The same vectors as `participant_key` in `crates/core/src/settings.rs`.
    expect(participantKey(null, 5)).toBe("local:5");
    expect(participantKey(undefined, 5)).toBe("local:5");
    expect(participantKey("srv", 7)).toBe("srv:7");
    expect(participantKey("a1b2", 42)).toBe("a1b2:42");
  });
});

describe("New Year settings", () => {
  it("defaults an older settings snapshot to absent", () => {
    const legacy = { ...DEFAULT_SETTINGS, version: 3 };
    Reflect.deleteProperty(legacy, "plugins");
    expect(clampSettings(legacy).plugins).toEqual({ newYear: "absent" });
  });

  it("keeps installation on unrelated edits and supports explicit uninstall", () => {
    const installed = mergeSettings(DEFAULT_SETTINGS, { plugins: { newYear: "enabled" } });
    const disabled = mergeSettings(installed, { plugins: { newYear: "disabled" } });
    expect(mergeSettings(disabled, { nickname: "Alex" }).plugins.newYear).toBe("disabled");
    expect(mergeSettings(disabled, { plugins: { newYear: "absent" } }).plugins.newYear).toBe("absent");
  });
});

/** A keyboard event; `key` is the character the layout produced. */
function keyEvent(
  code: string,
  key: string,
  modifiers: {
    ctrlKey?: boolean;
    shiftKey?: boolean;
    altKey?: boolean;
    metaKey?: boolean;
  } = {},
) {
  return {
    code,
    key,
    ctrlKey: modifiers.ctrlKey ?? false,
    shiftKey: modifiers.shiftKey ?? false,
    altKey: modifiers.altKey ?? false,
    metaKey: modifiers.metaKey ?? false,
  };
}

describe("normalizeHotkeys", () => {
  it("keeps every action once, in UI order", () => {
    const bindings = normalizeHotkeys([
      { action: "leaveChannel", accelerator: "Ctrl+Shift+L" },
      { action: "pushToTalk", accelerator: "F8" },
    ]);
    expect(bindings.map((item) => item.action)).toEqual([
      "pushToTalk",
      "toggleMute",
      "toggleDeafen",
      "muteChannel",
      "commandPalette",
      "openSettings",
      "leaveChannel",
    ]);
    expect(bindings[0]?.accelerator).toBe("F8");
    expect(bindings.find((item) => item.action === "leaveChannel")?.accelerator).toBe(
      "Ctrl+Shift+L",
    );
    expect(bindings.find((item) => item.action === "toggleMute")?.accelerator).toBeNull();
  });

  it("unbinds a duplicate accelerator but keeps the first action", () => {
    const bindings = normalizeHotkeys([
      { action: "pushToTalk", accelerator: "F8" },
      { action: "toggleMute", accelerator: "f8" },
    ]);
    expect(bindings[0]?.accelerator).toBe("F8");
    expect(bindings[1]?.accelerator).toBeNull();
  });

  it("treats the side-button pair as both Mouse4 and Mouse5", () => {
    const bindings = normalizeHotkeys([
      { action: "pushToTalk", accelerator: "X1/X2" },
      { action: "toggleMute", accelerator: "Mouse4" },
    ]);
    expect(bindings[0]?.accelerator).toBe("X1/X2");
    expect(bindings[1]?.accelerator).toBeNull();
    // An explicit mute binding survives a keyboard push-to-talk: the pair is
    // only an implicit default then.
    const keyboard = normalizeHotkeys([
      { action: "pushToTalk", accelerator: "V" },
      { action: "toggleMute", accelerator: "Mouse4" },
    ]);
    expect(keyboard[1]?.accelerator).toBe("Mouse4");
  });

  it("keeps mute-all unbound and unbinds it on a duplicate", () => {
    const defaulted = normalizeHotkeys([
      { action: "pushToTalk", accelerator: "X1/X2" },
      { action: "commandPalette", accelerator: "Ctrl+K" },
    ]);
    expect(
      defaulted.find((item) => item.action === "muteChannel")?.accelerator,
    ).toBeNull();

    // The first action in UI order keeps a clash; mute-all comes before the
    // command palette, so it keeps the key and the palette loses it.
    const clashed = normalizeHotkeys([
      { action: "muteChannel", accelerator: "Ctrl+K" },
      { action: "commandPalette", accelerator: "Ctrl+K" },
    ]);
    expect(
      clashed.find((item) => item.action === "muteChannel")?.accelerator,
    ).toBe("Ctrl+K");
    expect(
      clashed.find((item) => item.action === "commandPalette")?.accelerator,
    ).toBeNull();
  });
});

describe("assignHotkey", () => {
  it("gives one side button to mute and leaves the other to push-to-talk", () => {
    const bindings = assignHotkey(
      [
        { action: "pushToTalk", accelerator: "X1/X2" },
        { action: "toggleMute", accelerator: null },
      ],
      "toggleMute",
      "Mouse4",
    );
    expect(bindings.find((item) => item.action === "pushToTalk")?.accelerator).toBe(
      "Mouse5",
    );
    expect(bindings.find((item) => item.action === "toggleMute")?.accelerator).toBe(
      "Mouse4",
    );
  });

  it("takes both side buttons back when push-to-talk is assigned the pair", () => {
    const bindings = assignHotkey(
      [
        { action: "pushToTalk", accelerator: "Mouse5" },
        { action: "toggleMute", accelerator: "Mouse4" },
      ],
      "pushToTalk",
      "X1/X2",
    );
    expect(bindings.find((item) => item.action === "pushToTalk")?.accelerator).toBe(
      "X1/X2",
    );
    expect(bindings.find((item) => item.action === "toggleMute")?.accelerator).toBeNull();
  });

  it("clears a keyboard clash", () => {
    const bindings = assignHotkey(
      [
        { action: "pushToTalk", accelerator: "F8" },
        { action: "toggleMute", accelerator: null },
      ],
      "toggleMute",
      "F8",
    );
    expect(bindings.find((item) => item.action === "pushToTalk")?.accelerator).toBeNull();
    expect(bindings.find((item) => item.action === "toggleMute")?.accelerator).toBe("F8");
  });
});

describe("physical hotkeys", () => {
  it("builds Latin combinations while the Russian layout is active", () => {
    expect(acceleratorFromEvent(keyEvent("KeyK", "л", { ctrlKey: true }))).toBe(
      "Ctrl+K",
    );
    expect(
      acceleratorFromEvent(keyEvent("KeyM", "ь", { ctrlKey: true, shiftKey: true })),
    ).toBe("Ctrl+Shift+M");
  });

  it("matches a saved accelerator by the physical key, not the character", () => {
    expect(
      matchesAccelerator("Ctrl+K", keyEvent("KeyK", "л", { ctrlKey: true })),
    ).toBe(true);
    expect(
      matchesAccelerator("Ctrl+K", keyEvent("KeyL", "д", { ctrlKey: true })),
    ).toBe(false);
    // The same event in the English layout still matches.
    expect(
      matchesAccelerator("Ctrl+K", keyEvent("KeyK", "k", { ctrlKey: true })),
    ).toBe(true);
  });

  it("maps digits and function keys independently of the layout", () => {
    expect(acceleratorFromEvent(keyEvent("Digit1", "1", { ctrlKey: true }))).toBe(
      "Ctrl+1",
    );
    expect(acceleratorFromEvent(keyEvent("F8", "F8"))).toBe("F8");
    expect(acceleratorFromEvent(keyEvent("F24", "F24", { altKey: true }))).toBe(
      "Alt+F24",
    );
  });

  it("keeps the stored names of comma and period", () => {
    expect(acceleratorFromEvent(keyEvent("Comma", "б", { ctrlKey: true }))).toBe(
      "Ctrl+Comma",
    );
    expect(acceleratorFromEvent(keyEvent("Period", "ю", { ctrlKey: true }))).toBe(
      "Ctrl+Period",
    );
    expect(
      matchesAccelerator("Ctrl+Comma", keyEvent("Comma", "б", { ctrlKey: true })),
    ).toBe(true);
  });

  it("ignores modifiers alone and Escape", () => {
    expect(
      acceleratorFromEvent(keyEvent("ControlLeft", "Control", { ctrlKey: true })),
    ).toBeNull();
    expect(acceleratorFromEvent(keyEvent("ShiftLeft", "Shift"))).toBeNull();
    expect(acceleratorFromEvent(keyEvent("Escape", "Escape"))).toBeNull();
  });

  it("falls back to the character for synthetic events without a code", () => {
    const modifiers = {
      ctrlKey: false,
      shiftKey: false,
      altKey: false,
      metaKey: false,
    };
    expect(acceleratorFromEvent({ key: "F8", ...modifiers })).toBe("F8");
    // An event that only carries the Russian character still migrates.
    expect(
      acceleratorFromEvent({ key: "л", ...modifiers, ctrlKey: true }),
    ).toBe("Ctrl+K");
  });
});

describe("ЙЦУКЕН -> QWERTY migration", () => {
  it("covers the whole Russian alphabet", () => {
    expect(Object.keys(YCUKEN_TO_QWERTY)).toHaveLength(33);
    for (const [cyrillic, latin] of Object.entries(YCUKEN_TO_QWERTY)) {
      expect(migrateAccelerator(`Ctrl+${cyrillic}`)).toBe(`Ctrl+${latin}`);
      // Saved accelerators uppercase a single character.
      expect(migrateAccelerator(`Ctrl+Shift+${cyrillic.toUpperCase()}`)).toBe(
        `Ctrl+Shift+${latin}`,
      );
    }
  });

  it("migrates the palette binding from a saved settings file", () => {
    const bindings = normalizeHotkeys([
      { action: "commandPalette", accelerator: "Ctrl+Л" },
    ]);
    expect(
      bindings.find((binding) => binding.action === "commandPalette")?.accelerator,
    ).toBe("Ctrl+K");
  });

  it("migrates a single-key push-to-talk binding", () => {
    expect(migrateAccelerator("Л")).toBe("K");
    expect(migrateAccelerator(" V ")).toBe("V");
  });

  it("leaves mouse and already-Latin accelerators alone", () => {
    expect(migrateAccelerator("X1/X2")).toBe("X1/X2");
    expect(migrateAccelerator("Ctrl+Shift+M")).toBe("Ctrl+Shift+M");
    expect(migrateAccelerator("Mouse5")).toBe("Mouse5");
  });
});

describe("mouse hotkeys", () => {
  it("matches the side buttons by their settings names", () => {
    expect(matchesMouseAccelerator("Mouse4", 3)).toBe(true);
    expect(matchesMouseAccelerator("Mouse5", 4)).toBe(true);
    expect(matchesMouseAccelerator("X1", 3)).toBe(true);
    expect(matchesMouseAccelerator("X2", 4)).toBe(true);
    expect(matchesMouseAccelerator("X1/X2", 3)).toBe(true);
    expect(matchesMouseAccelerator("X1/X2", 4)).toBe(true);
    expect(matchesMouseAccelerator("Mouse4", 4)).toBe(false);
    expect(matchesMouseAccelerator("Mouse5", 3)).toBe(false);
    expect(matchesMouseAccelerator(null, 3)).toBe(false);
  });
});

describe("isKeyboardAccelerator", () => {
  it("treats a bare side button as mouse-only", () => {
    for (const accelerator of [
      "X1/X2",
      "x1/x2",
      "Mouse4",
      "mouse5",
      "X1",
      "X2",
      " Mouse4 ",
    ]) {
      expect(isKeyboardAccelerator(accelerator)).toBe(false);
    }
    expect(isKeyboardAccelerator(null)).toBe(false);
    expect(isKeyboardAccelerator("")).toBe(false);
  });

  it("treats keys and any combination as keyboard-captured", () => {
    for (const accelerator of [
      "V",
      "F8",
      "Ctrl+K",
      "Ctrl+Shift+M",
      // The core needs the keyboard for a mouse chord's modifier state too.
      "Ctrl+Mouse4",
      "Shift+X1",
      "Alt+Mouse5",
    ]) {
      expect(isKeyboardAccelerator(accelerator)).toBe(true);
    }
  });
});

describe("participant keys", () => {
  const defaults = DEFAULT_SETTINGS.voice.hotkeys;

  it("uses the same occupied-input dictionary as Rust", () => {
    // The same vectors as `accelerator_occupants` in `crates/core/src/settings.rs`.
    expect(acceleratorOccupants("F9")).toEqual(["f9"]);
    expect(acceleratorOccupants("Ctrl+Shift+M")).toEqual(["ctrl+shift+m"]);
    expect(acceleratorOccupants("Mouse4")).toEqual(["mouse4"]);
    expect(acceleratorOccupants("X1")).toEqual(["mouse4"]);
    expect(acceleratorOccupants("Mouse5")).toEqual(["mouse5"]);
    expect(acceleratorOccupants("X2")).toEqual(["mouse5"]);
    expect(acceleratorOccupants("X1/X2")).toEqual(["mouse4", "mouse5"]);
  });

  it("drops a participant key taken by a fixed action", () => {
    // `toggleMute` ships on Ctrl+Shift+M.
    expect(
      normalizeUserHotkeys(
        [{ key: "srv:2", accelerator: "Ctrl+Shift+M", name: "Anya" }],
        defaults,
      ),
    ).toEqual([]);
    // Push-to-talk owns the side-button pair until it is bound to a key.
    expect(
      normalizeUserHotkeys(
        [{ key: "srv:2", accelerator: "Mouse4", name: "Anya" }],
        defaults,
      ),
    ).toEqual([]);
    expect(
      normalizeUserHotkeys(
        [{ key: "srv:2", accelerator: "X2", name: "Anya" }],
        defaults,
      ),
    ).toEqual([]);
    const keyboardPtt = normalizeHotkeys([
      { action: "pushToTalk", accelerator: "V" },
    ]);
    expect(
      normalizeUserHotkeys(
        [{ key: "srv:2", accelerator: "Mouse4", name: "Anya" }],
        keyboardPtt,
      ),
    ).toHaveLength(1);
  });

  it("keeps the first participant when two share an input", () => {
    const entries = normalizeUserHotkeys(
      [
        { key: "srv:2", accelerator: "Ctrl+Shift+1", name: "Anya" },
        { key: "srv:3", accelerator: "ctrl+shift+1", name: "Maxim" },
      ],
      defaults,
    );
    expect(entries.map((entry) => entry.key)).toEqual(["srv:2"]);
  });

  it("limits to 32, drops duplicates and trims the name", () => {
    const many = Array.from({ length: 40 }, (_, index) => ({
      key: `srv:${index}`,
      accelerator: `Ctrl+Alt+${index}`,
      name: `User ${index}`,
    }));
    const limited = normalizeUserHotkeys(many, defaults);
    expect(limited).toHaveLength(MAX_USER_HOTKEYS);
    expect(MAX_USER_HOTKEYS).toBe(32);
    expect(limited[31]?.key).toBe("srv:31");

    const entries = normalizeUserHotkeys(
      [
        { key: "srv:2", accelerator: "Ctrl+Shift+1", name: "  Anya  " },
        { key: "srv:2", accelerator: "Ctrl+Shift+2", name: "Again" },
        { key: "  ", accelerator: "Ctrl+Shift+3", name: "Nobody" },
        { key: "srv:4", accelerator: "   ", name: "No key" },
        { key: "srv:5", accelerator: "Ctrl+Shift+5", name: "x".repeat(70) },
      ],
      defaults,
    );
    expect(entries.map((entry) => entry.key)).toEqual(["srv:2", "srv:5"]);
    expect(entries[0]?.name).toBe("Anya");
    expect(entries[1]?.name).toHaveLength(64);
  });

  it("assigns by last edit and takes the input from another participant", () => {
    const voice = {
      hotkeys: defaults,
      userHotkeys: [
        { key: "srv:3", accelerator: "Ctrl+Shift+3", name: "Maxim" },
      ],
    };
    const next = assignUserHotkey(voice, "srv:2", "Anya", "Ctrl+Shift+3");
    expect(next.userHotkeys).toEqual([
      { key: "srv:2", accelerator: "Ctrl+Shift+3", name: "Anya" },
    ]);
  });

  it("takes the input from a fixed action when assigning", () => {
    const next = assignUserHotkey(
      { hotkeys: defaults, userHotkeys: [] },
      "srv:2",
      "Anya",
      "Ctrl+Shift+M",
    );
    expect(
      next.hotkeys.find((binding) => binding.action === "toggleMute")
        ?.accelerator,
    ).toBeNull();
    expect(next.userHotkeys).toEqual([
      { key: "srv:2", accelerator: "Ctrl+Shift+M", name: "Anya" },
    ]);
  });

  it("replaces the key of one participant and clears it", () => {
    const first = assignUserHotkey(
      { hotkeys: defaults, userHotkeys: [] },
      "srv:2",
      "Anya",
      "Ctrl+Shift+1",
    );
    const again = assignUserHotkey(first, "srv:2", "Anya 2", "Ctrl+Shift+2");
    expect(again.userHotkeys).toEqual([
      { key: "srv:2", accelerator: "Ctrl+Shift+2", name: "Anya 2" },
    ]);
    const cleared = assignUserHotkey(again, "srv:2", "Anya", null);
    expect(cleared.userHotkeys).toEqual([]);
    // The action bindings are untouched by a participant edit.
    expect(cleared.hotkeys).toEqual(again.hotkeys);
  });

  it("clears a participant key when an action is edited last", () => {
    const entries = [
      { key: "srv:2", accelerator: "Ctrl+Shift+1", name: "Anya" },
      { key: "srv:3", accelerator: "Ctrl+Shift+3", name: "Maxim" },
    ];
    expect(withoutConflictingUserHotkeys(entries, "Ctrl+Shift+1")).toEqual([
      entries[1],
    ]);
    expect(withoutConflictingUserHotkeys(entries, null)).toEqual(entries);
  });

  it("normalizes the stored keys through the settings clamp", () => {
    const legacy = structuredClone(DEFAULT_SETTINGS);
    Reflect.deleteProperty(legacy.voice, "userHotkeys");
    expect(clampSettings(legacy).voice.userHotkeys).toEqual([]);
  });
});

describe("default settings", () => {
  it("match the Rust defaults and bind push-to-talk to X1/X2", () => {
    expect(DEFAULT_SETTINGS.theme).toBe("dark");
    expect(DEFAULT_SETTINGS.locale).toBe("ru");
    expect(DEFAULT_SETTINGS.closeToTray).toBe(true);
    expect(
      DEFAULT_SETTINGS.voice.hotkeys.find(
        (item) => item.action === "commandPalette",
      )?.accelerator,
    ).toBe("Ctrl+K");
    expect(
      DEFAULT_SETTINGS.voice.hotkeys.find(
        (item) => item.action === "pushToTalk",
      )?.accelerator,
    ).toBe("X1/X2");
  });

  it("keeps toast notifications off until the file says the user enabled them", () => {
    expect(DEFAULT_SETTINGS.notifications.enabled).toBe(false);

    // A beta file carries the section but no switch: it must stay off.
    const legacy = structuredClone(DEFAULT_SETTINGS);
    Reflect.deleteProperty(legacy.notifications, "enabled");
    expect(clampSettings(legacy).notifications.enabled).toBe(false);

    const enabled = structuredClone(DEFAULT_SETTINGS);
    enabled.notifications.enabled = true;
    expect(clampSettings(enabled).notifications.enabled).toBe(true);
  });

  it("drops an old GIF section and keeps the rest of the file", () => {
    const legacy = {
      ...structuredClone(DEFAULT_SETTINGS),
      nickname: "Alex",
      gif: { enabled: true, installId: "old-install-id" },
    };
    const clamped = clampSettings(legacy);
    expect("gif" in clamped).toBe(false);
    expect(clamped.nickname).toBe("Alex");
    expect(clamped.version).toBe(DEFAULT_SETTINGS.version);

    // A later edit writes the file without the section as well.
    const merged = mergeSettings(clamped, { nickname: "Anya" });
    expect("gif" in merged).toBe(false);
    expect(merged.nickname).toBe("Anya");
  });
});
