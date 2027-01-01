import type {
  AppearanceSettings,
  ClientSettings,
  HotkeyAction,
  HotkeyBinding,
  NotificationSettings,
  ParticipantSettings,
  PluginSettings,
  UserHotkey,
  VoiceSettings,
} from "@/core/api";
import {
  DEFAULT_APPEARANCE,
  mergeAppearance,
  normalizeAppearance,
  presetTheme,
} from "@/lib/appearance";

export type SettingsSearchSection =
  | "profile"
  | "general"
  | "appearance"
  | "notifications"
  | "voice"
  | "hotkeys"
  | "identity"
  | "diagnostics"
  | "updates"
  | "plugins"
  | "about";

export interface SettingsSearchEntry {
  /** Matches the `data-setting-id` of the row or control in the dialog. */
  id: string;
  section: SettingsSearchSection;
  labelKey: string;
  hintKeys?: readonly string[];
  /** Omit a row that is not rendered in the current settings state. */
  when?: (settings: ClientSettings) => boolean;
}

/**
 * Static index of settings labels. Searching reads these i18n keys for the
 * active locale instead of mounting every section; only the selected section
 * is mounted when the user jumps to a result.
 */
export const SETTINGS_SEARCH_ENTRIES: readonly SettingsSearchEntry[] = [
  { id: "profile.avatar", section: "profile", labelKey: "avatar.change" },
  {
    id: "profile.nickname",
    section: "profile",
    labelKey: "settings.general.nickname",
  },
  {
    id: "general.language",
    section: "general",
    labelKey: "settings.general.language",
  },
  {
    id: "general.closeToTray",
    section: "general",
    labelKey: "settings.general.closeToTray",
    hintKeys: ["settings.general.closeToTrayHint"],
  },
  {
    id: "general.economyMode",
    section: "general",
    labelKey: "settings.general.economyMode",
    hintKeys: ["settings.general.economyModeHint"],
  },
  {
    id: "general.economyMinutes",
    section: "general",
    labelKey: "settings.general.economyMinutes",
    hintKeys: ["settings.general.economyMinutesHint"],
  },
  {
    id: "general.restartOnboarding",
    section: "general",
    labelKey: "settings.general.restartOnboarding",
    hintKeys: ["settings.general.restartOnboardingHint"],
  },
  {
    id: "appearance.experimental",
    section: "appearance",
    labelKey: "settings.appearance.experimental",
    hintKeys: ["settings.appearance.experimentalHint"],
  },
  {
    id: "appearance.preset",
    section: "appearance",
    labelKey: "settings.appearance.preset",
  },
  {
    id: "appearance.accent",
    section: "appearance",
    labelKey: "settings.appearance.accent",
    hintKeys: ["settings.appearance.accentHint"],
  },
  {
    id: "appearance.density",
    section: "appearance",
    labelKey: "settings.appearance.density",
    hintKeys: ["settings.appearance.densityHint"],
  },
  {
    id: "appearance.radius",
    section: "appearance",
    labelKey: "settings.appearance.radius",
  },
  {
    id: "appearance.fontScale",
    section: "appearance",
    labelKey: "settings.appearance.fontScale",
    hintKeys: ["settings.appearance.fontScaleHint"],
  },
  {
    id: "notifications.enabled",
    section: "notifications",
    labelKey: "settings.notifications.enabled",
    hintKeys: ["settings.notifications.enabledHint"],
  },
  {
    id: "notifications.scope",
    section: "notifications",
    labelKey: "settings.notifications.scope",
    hintKeys: ["settings.notifications.scopeHint"],
  },
  {
    id: "notifications.showText",
    section: "notifications",
    labelKey: "settings.notifications.showText",
    hintKeys: ["settings.notifications.showTextHint"],
  },
  {
    id: "voice.inputDevice",
    section: "voice",
    labelKey: "voice.inputDevice",
  },
  {
    id: "voice.outputDevice",
    section: "voice",
    labelKey: "voice.outputDevice",
  },
  { id: "voice.level", section: "voice", labelKey: "voice.level" },
  { id: "voice.mode", section: "voice", labelKey: "voice.mode" },
  {
    id: "voice.threshold",
    section: "voice",
    labelKey: "voice.threshold",
    hintKeys: ["voice.thresholdHint"],
    when: (settings) => settings.voice.gate.mode === "voiceActivation",
  },
  {
    id: "voice.noiseModel",
    section: "voice",
    labelKey: "voice.noiseModel",
    hintKeys: ["voice.help.noiseModel"],
  },
  {
    id: "voice.echoCancellation",
    section: "voice",
    labelKey: "voice.stages.echoCancellation",
    hintKeys: ["voice.help.echoCancellation"],
  },
  {
    id: "voice.noiseSuppression",
    section: "voice",
    labelKey: "voice.stages.noiseSuppression",
    hintKeys: ["voice.help.noiseSuppression"],
  },
  {
    id: "voice.gainControl",
    section: "voice",
    labelKey: "voice.stages.gainControl",
    hintKeys: ["voice.help.gainControl"],
  },
  {
    id: "voice.highPassFilter",
    section: "voice",
    labelKey: "voice.stages.highPassFilter",
    hintKeys: ["voice.help.highPassFilter"],
  },
  {
    id: "voice.outputVolume",
    section: "voice",
    labelKey: "voice.outputVolume",
  },
  {
    id: "voice.levelVoices",
    section: "voice",
    labelKey: "voice.levelVoices",
    hintKeys: ["voice.levelVoicesHint"],
  },
  {
    id: "voice.soundsEnabled",
    section: "voice",
    labelKey: "voice.soundsEnabled",
  },
  {
    id: "voice.soundsVolume",
    section: "voice",
    labelKey: "voice.soundsVolume",
  },
  {
    id: "voice.soundGroup.channel",
    section: "voice",
    labelKey: "voice.soundGroups.channel",
  },
  {
    id: "voice.soundGroup.microphone",
    section: "voice",
    labelKey: "voice.soundGroups.microphone",
  },
  {
    id: "voice.soundGroup.sound",
    section: "voice",
    labelKey: "voice.soundGroups.sound",
  },
  {
    id: "voice.soundGroup.streams",
    section: "voice",
    labelKey: "voice.soundGroups.streams",
  },
  {
    id: "voice.soundGroup.messages",
    section: "voice",
    labelKey: "voice.soundGroups.messages",
    hintKeys: ["voice.soundGroups.messagesHint"],
  },
  {
    id: "voice.soundGroup.mentions",
    section: "voice",
    labelKey: "voice.soundGroups.mentions",
    hintKeys: ["voice.soundGroups.mentionsHint"],
  },
  {
    id: "voice.soundGroup.connection",
    section: "voice",
    labelKey: "voice.soundGroups.connection",
  },
  {
    id: "voice.soundGroup.pushToTalk",
    section: "voice",
    labelKey: "voice.soundGroups.pushToTalk",
  },
  {
    id: "hotkeys.background",
    section: "hotkeys",
    labelKey: "voice.hotkeys.background",
    hintKeys: ["voice.hotkeys.backgroundHint"],
  },
  {
    id: "hotkey.pushToTalk",
    section: "hotkeys",
    labelKey: "voice.hotkeys.pushToTalk",
  },
  {
    id: "hotkey.toggleMute",
    section: "hotkeys",
    labelKey: "voice.hotkeys.toggleMute",
  },
  {
    id: "hotkey.toggleDeafen",
    section: "hotkeys",
    labelKey: "voice.hotkeys.toggleDeafen",
  },
  {
    id: "hotkey.muteChannel",
    section: "hotkeys",
    labelKey: "voice.hotkeys.muteChannel",
  },
  {
    id: "hotkey.commandPalette",
    section: "hotkeys",
    labelKey: "voice.hotkeys.commandPalette",
  },
  {
    id: "hotkey.openSettings",
    section: "hotkeys",
    labelKey: "voice.hotkeys.openSettings",
  },
  {
    id: "hotkey.leaveChannel",
    section: "hotkeys",
    labelKey: "voice.hotkeys.leaveChannel",
  },
  {
    id: "identity.chooseFile",
    section: "identity",
    labelKey: "settings.identity.chooseFile",
  },
  {
    id: "identity.password",
    section: "identity",
    labelKey: "settings.identity.password",
  },
  {
    id: "diagnostics.enabled",
    section: "diagnostics",
    labelKey: "settings.diagnostics.enabled",
    hintKeys: ["settings.diagnostics.enabledHint"],
  },
  {
    id: "diagnostics.export",
    section: "diagnostics",
    labelKey: "settings.diagnostics.export",
    hintKeys: ["settings.diagnostics.exportHint"],
  },
  {
    id: "diagnostics.clear",
    section: "diagnostics",
    labelKey: "settings.diagnostics.clear",
    hintKeys: ["settings.diagnostics.clearHint"],
  },
  {
    id: "updates.autostart",
    section: "updates",
    labelKey: "settings.updates.autostart",
    hintKeys: ["settings.updates.autostartHint"],
  },
  {
    id: "updates.source",
    section: "updates",
    labelKey: "settings.updates.source",
    hintKeys: [
      "settings.updates.sourceHint",
      "settings.updates.sourceEnv",
    ],
  },
  {
    id: "updates.checkNow",
    section: "updates",
    labelKey: "settings.updates.checkNow",
  },
  {
    id: "plugins.newYear",
    section: "plugins",
    labelKey: "newYearShell.title",
  },
];

export interface SettingsSearchHit {
  id: string;
  section: SettingsSearchSection;
  label: string;
  hint: string;
}

/** Case- and diacritic-insensitive text used for setting search matching. */
export function normalizeSettingSearch(value: string): string {
  return value
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Filters the static settings index for the active locale. Label matches rank
 * above hint-only matches, then entries keep their section order.
 */
export function searchSettings(
  query: string,
  translate: (key: string) => string,
  settings?: ClientSettings,
): SettingsSearchHit[] {
  const tokens = normalizeSettingSearch(query).split(" ").filter(Boolean);
  if (tokens.length === 0) {
    return [];
  }
  const joined = tokens.join(" ");
  const ranked: { hit: SettingsSearchHit; score: number; order: number }[] = [];
  SETTINGS_SEARCH_ENTRIES.forEach((entry, order) => {
    if (entry.when && (!settings || !entry.when(settings))) {
      return;
    }
    const label = translate(entry.labelKey);
    const hint = (entry.hintKeys ?? []).map(translate).join(" ");
    const normalizedLabel = normalizeSettingSearch(label);
    const haystack = normalizeSettingSearch(`${label} ${hint}`);
    if (!tokens.every((token) => haystack.includes(token))) {
      return;
    }
    const score =
      normalizedLabel === joined
        ? 0
        : normalizedLabel.startsWith(joined)
          ? 1
          : normalizedLabel.includes(joined)
            ? 2
            : 3;
    ranked.push({
      hit: { id: entry.id, section: entry.section, label, hint },
      score,
      order,
    });
  });
  return ranked
    .sort((a, b) => a.score - b.score || a.order - b.order)
    .map((item) => item.hit);
}

/** Mirrors the Rust defaults so a failed `getSettings` still renders. */
export const DEFAULT_SETTINGS: ClientSettings = {
  version: 4,
  theme: "dark",
  locale: "ru",
  compact: false,
  closeToTray: true,
  economyMode: true,
  economyModeIdleMinutes: 5,
  membersPaneOpen: true,
  onboardingComplete: false,
  nickname: "",
  selfMuted: false,
  selfDeafened: false,
  appearance: DEFAULT_APPEARANCE,
  diagnostics: { consent: "undecided" },
  // Mirrors the Rust defaults: toasts off until the user enables them, direct
  // messages and mentions once on, with the message text (stage P39, ADR 0052).
  notifications: {
    enabled: false,
    scope: "directAndMentions",
    showText: true,
  },
  plugins: { newYear: "absent" },
  updateSource: null,
  lastUpdateCheck: null,
  pendingMandatory: null,
  autostart: false,
  voice: {
    inputDevice: null,
    outputDevice: null,
    gate: { mode: "voiceActivation", threshold_db: -45, hold_ms: 300 },
    processing: {
      echoCancellation: true,
      noiseSuppression: true,
      noiseModel: "rnNoise",
      gainControl: false,
      highPassFilter: true,
    },
    outputVolume: 100,
    activationThresholdDb: -45,
    levelVoices: true,
    backgroundKeyboard: true,
    sounds: {
      enabled: true,
      volume: 70,
      channel: true,
      microphone: true,
      sound: true,
      streams: true,
      messages: true,
      mentions: true,
      connection: true,
      pushToTalk: false,
    },
    music: { volume: 70, ducking: true, listenerConsent: "unset" },
    hotkeys: [
      { action: "pushToTalk", accelerator: "X1/X2" },
      { action: "toggleMute", accelerator: "Ctrl+Shift+M" },
      { action: "toggleDeafen", accelerator: "Ctrl+Shift+D" },
      { action: "muteChannel", accelerator: null },
      { action: "commandPalette", accelerator: "Ctrl+K" },
      { action: "openSettings", accelerator: "Ctrl+Comma" },
      { action: "leaveChannel", accelerator: "Ctrl+Shift+L" },
    ],
    userHotkeys: [],
    customSounds: [],
  },
  participants: [],
};

/** Order in the settings window and the editor. */
export const HOTKEY_ACTIONS: HotkeyAction[] = [
  "pushToTalk",
  "toggleMute",
  "toggleDeafen",
  "muteChannel",
  "commandPalette",
  "openSettings",
  "leaveChannel",
];

/**
 * Human label of a stored accelerator. The core reports push-to-talk as
 * `X1/X2`, which says nothing to most people, and `Ctrl+Comma` reads worse
 * than the key cap it represents.
 */
export function formatAccelerator(
  accelerator: string,
  mouseSideLabel = "Mouse side button (X1/X2)",
): string {
  const parts = accelerator.split("+");
  return parts
    .map((part) => {
      const value = part.trim();
      if (value === "X1/X2") {
        return mouseSideLabel;
      }
      if (value === "Comma") {
        return ",";
      }
      if (value === "Period") {
        return ".";
      }
      return value;
    })
    .join("+");
}

/**
 * "Show the wizard again" must survive until the next launch: resetting the
 * core flag immediately would open the wizard behind the still-open settings
 * dialog. The flag is UI-only and never leaves this machine.
 */
export const ONBOARDING_RESET_KEY = "rostalk.onboardingReset";

export function markOnboardingReset(): void {
  try {
    window.localStorage.setItem(ONBOARDING_RESET_KEY, "1");
  } catch {
    // A locked storage only means the wizard opens next time it is reset.
  }
}

export function takeOnboardingReset(): boolean {
  try {
    const pending = window.localStorage.getItem(ONBOARDING_RESET_KEY) === "1";
    if (pending) {
      window.localStorage.removeItem(ONBOARDING_RESET_KEY);
    }
    return pending;
  } catch {
    return false;
  }
}

/** Stable preference key: user ids are only unique per server. */
export function participantKey(
  serverId: string | null | undefined,
  userId: number,
): string {
  return `${serverId ?? "local"}:${userId}`;
}

/** A patch of the settings; the nested sections are merged, not replaced. */
export type SettingsPatch = Omit<
  Partial<ClientSettings>,
  "appearance" | "notifications" | "plugins" | "voice"
> & {
  appearance?: Partial<AppearanceSettings>;
  notifications?: Partial<NotificationSettings>;
  plugins?: Partial<PluginSettings>;
  voice?: Partial<VoiceSettings>;
};

/** Applies a patch while preserving unchanged nested settings. */
export function mergeSettings(
  current: ClientSettings,
  patch: SettingsPatch,
): ClientSettings {
  const next: ClientSettings = {
    ...current,
    ...patch,
    appearance: patch.appearance
      ? mergeAppearance(current.appearance, patch.appearance)
      : current.appearance,
    notifications: patch.notifications
      ? { ...current.notifications, ...patch.notifications }
      : current.notifications,
    plugins: { ...current.plugins, ...patch.plugins },
    voice: patch.voice
      ? mergeVoiceSettings(current.voice, patch.voice)
      : current.voice,
  };
  return clampSettings(next);
}

/** Applies a voice patch, merging `processing` and `sounds` deeply. */
export function mergeVoiceSettings(
  current: VoiceSettings,
  patch: Partial<VoiceSettings>,
): VoiceSettings {
  const hotkeys = patch.hotkeys
    ? normalizeHotkeys(patch.hotkeys)
    : current.hotkeys;
  return {
    ...current,
    ...patch,
    processing: patch.processing
      ? { ...current.processing, ...patch.processing }
      : current.processing,
    sounds: patch.sounds
      ? { ...current.sounds, ...patch.sounds }
      : current.sounds,
    music: patch.music
      ? { ...current.music, ...patch.music }
      : current.music,
    hotkeys,
    userHotkeys: normalizeUserHotkeys(
      patch.userHotkeys ?? current.userHotkeys,
      hotkeys,
    ),
    customSounds: patch.customSounds ?? current.customSounds,
  };
}

/** Keeps the same invariants as the Rust store. */
export function clampSettings(settings: ClientSettings): ClientSettings {
  // A P36 settings file may still carry a `gif` section. The catalogue moved to
  // the server, so the section is read and dropped on the next write.
  const current = { ...settings } as ClientSettings & { gif?: unknown };
  delete current.gif;
  const gate =
    settings.voice.gate.mode === "voiceActivation"
      ? {
          mode: "voiceActivation" as const,
          threshold_db: Math.min(
            0,
            Math.max(-80, Math.round(settings.voice.gate.threshold_db ?? -45)),
          ),
          hold_ms: Math.min(2000, Math.max(0, settings.voice.gate.hold_ms ?? 300)),
        }
      : settings.voice.gate;
  // While voice activation is active its threshold is the source of truth;
  // otherwise the separate field remembers it for the next switch (P25).
  const activationThresholdDb =
    gate.mode === "voiceActivation"
      ? gate.threshold_db
      : Math.min(
          0,
          Math.max(-80, Math.round(settings.voice.activationThresholdDb ?? -45)),
        );
  const appearance = normalizeAppearance(settings.appearance, settings.theme);
  const newYear = settings.plugins?.newYear;
  const hotkeys = normalizeHotkeys(settings.voice.hotkeys);
  return {
    ...current,
    // The appearance section is the source of truth; these two stay for the
    // tray, the window title and an older UI bundle.
    appearance,
    // A settings payload written before P39 has no section at all; toasts stay
    // off unless the file explicitly says the user turned them on.
    notifications: {
      enabled: settings.notifications?.enabled === true,
      scope:
        settings.notifications?.scope === "all" ? "all" : "directAndMentions",
      showText: settings.notifications?.showText !== false,
    },
    plugins: {
      newYear: newYear === "enabled" || newYear === "disabled" ? newYear : "absent",
    },
    theme: presetTheme(appearance.preset),
    compact: appearance.density === "compact",
    nickname: settings.nickname.trim().slice(0, 64),
    updateSource: settings.updateSource?.trim().slice(0, 2048) || null,
    voice: {
      ...settings.voice,
      gate,
      activationThresholdDb,
      outputVolume: Math.min(200, Math.max(0, settings.voice.outputVolume)),
      sounds: {
        ...settings.voice.sounds,
        volume: Math.min(100, Math.max(0, settings.voice.sounds.volume)),
      },
      music: {
        ...settings.voice.music,
        volume: Math.min(100, Math.max(0, settings.voice.music?.volume ?? 70)),
        ducking: settings.voice.music?.ducking ?? true,
        listenerConsent: settings.voice.music?.listenerConsent ?? "unset",
      },
      hotkeys,
      userHotkeys: normalizeUserHotkeys(
        settings.voice.userHotkeys ?? [],
        hotkeys,
      ),
      customSounds: settings.voice.customSounds ?? [],
    },
    participants: settings.participants.map((entry) => ({
      ...entry,
      volume: Math.min(200, Math.max(0, entry.volume)),
    })),
  };
}

/** Every action exactly once, in UI order; the first binding wins a clash. */
export function normalizeHotkeys(bindings: HotkeyBinding[]): HotkeyBinding[] {
  const used: string[] = [];
  return HOTKEY_ACTIONS.map((action) => {
    const found = bindings.find((binding) => binding.action === action);
    const trimmed = found?.accelerator?.trim();
    const accelerator = trimmed ? migrateAccelerator(trimmed) : null;
    if (accelerator === null) {
      return { action, accelerator: null };
    }
    const occupants = acceleratorOccupants(accelerator);
    if (occupants.some((input) => used.includes(input))) {
      return { action, accelerator: null };
    }
    used.push(...occupants);
    return { action, accelerator };
  });
}

/**
 * Physical inputs one accelerator claims. `X1/X2` is the side-button pair, so
 * it occupies both `Mouse4` and `Mouse5`; a single side button occupies one.
 * Keyboard accelerators occupy their own name.
 *
 * Push-to-talk's implicit side buttons are deliberately not claimed: an
 * explicit mute/deafen binding on `Mouse4` wins over the default pair, and the
 * engine keeps the remaining button for push-to-talk (stage P24).
 */
export function acceleratorOccupants(accelerator: string): string[] {
  const value = accelerator.trim();
  if (/^x1\/x2$/i.test(value)) {
    return ["mouse4", "mouse5"];
  }
  if (/^(mouse4|x1)$/i.test(value)) {
    return ["mouse4"];
  }
  if (/^(mouse5|x2)$/i.test(value)) {
    return ["mouse5"];
  }
  return [value.toLowerCase()];
}

/**
 * True when the accelerator needs the keyboard, not just a mouse side button.
 *
 * Any modifier combination needs the background keyboard capture for its
 * modifier state, including a mouse chord such as `Ctrl+Mouse4` (the core
 * rejects it when capture is off: `ptt.rs::parse_trigger`). Only a bare
 * `X1/X2`, `Mouse4` or `Mouse5` works without the keyboard.
 */
export function isKeyboardAccelerator(
  accelerator: string | null | undefined,
): boolean {
  const value = accelerator?.trim().toLowerCase() ?? "";
  if (!value) {
    return false;
  }
  if (value === "x1/x2") {
    return false;
  }
  const parts = value.split("+").map((part) => part.trim());
  // A chord is keyboard-captured even when it ends in a mouse button: its
  // modifiers arrive only with the keyboard usage.
  if (parts.length > 1 && parts.slice(0, -1).some(Boolean)) {
    return true;
  }
  const key = parts.at(-1) ?? "";
  return !/^(mouse[45]|x[12])$/.test(key);
}

/**
 * Assigns one accelerator, last edit wins.
 *
 * A clash clears the other action. When the new binding takes one side button
 * from the push-to-talk pair, push-to-talk keeps the other button instead of
 * losing the pair entirely; assigning a whole pair takes both buttons back.
 */
export function assignHotkey(
  bindings: HotkeyBinding[],
  action: HotkeyAction,
  accelerator: string | null,
): HotkeyBinding[] {
  const occupants = accelerator ? acceleratorOccupants(accelerator) : [];
  const next = clearOccupied(bindings, occupants);
  const target = next.find((binding) => binding.action === action);
  if (target) {
    target.accelerator = accelerator;
  } else {
    next.push({ action, accelerator });
  }
  return normalizeHotkeys(next);
}

/**
 * Takes one set of physical inputs away from the fixed actions, last edit
 * wins. The push-to-talk pair gives up only the side button that was taken.
 */
function clearOccupied(
  bindings: HotkeyBinding[],
  occupants: string[],
): HotkeyBinding[] {
  return bindings.map((binding) => {
    if (!binding.accelerator) {
      return { ...binding };
    }
    const other = acceleratorOccupants(binding.accelerator);
    if (!other.some((input) => occupants.includes(input))) {
      return { ...binding };
    }
    if (
      binding.action === "pushToTalk" &&
      /^x1\/x2$/i.test(binding.accelerator) &&
      (occupants.includes("mouse4") || occupants.includes("mouse5"))
    ) {
      const takesX1 = occupants.includes("mouse4");
      const takesX2 = occupants.includes("mouse5");
      return {
        ...binding,
        accelerator: takesX1 && !takesX2 ? "Mouse5" : takesX2 && !takesX1 ? "Mouse4" : null,
      };
    }
    return { ...binding, accelerator: null };
  });
}

/** Most participant keys one settings file may carry (P36). */
export const MAX_USER_HOTKEYS = 32;

/**
 * Keeps the participant keys usable: at most 32, one entry per participant,
 * a non-empty accelerator, and no input taken by a fixed action or by another
 * participant (the first entry in stored order keeps it).
 *
 * Both sides of the contract use this rule: the UI before saving and the Rust
 * store on load, so a hand-edited file cannot make one press toggle twice.
 */
export function normalizeUserHotkeys(
  entries: UserHotkey[],
  bindings: HotkeyBinding[],
): UserHotkey[] {
  const occupied = bindings.flatMap((binding) =>
    binding.accelerator ? acceleratorOccupants(binding.accelerator) : [],
  );
  const keys = new Set<string>();
  const result: UserHotkey[] = [];
  for (const entry of entries) {
    if (result.length >= MAX_USER_HOTKEYS) {
      break;
    }
    const key = entry.key.trim();
    const accelerator = entry.accelerator?.trim() ?? "";
    if (!key || key.length > 160 || keys.has(key) || !accelerator) {
      continue;
    }
    const migrated = migrateAccelerator(accelerator);
    if (!migrated) {
      continue;
    }
    const occupants = acceleratorOccupants(migrated);
    if (occupants.some((input) => occupied.includes(input))) {
      continue;
    }
    occupied.push(...occupants);
    keys.add(key);
    result.push({
      key,
      accelerator: migrated,
      name: (entry.name ?? "").trim().slice(0, 64),
    });
  }
  return result;
}

/**
 * Drops participant keys that clash with a newly assigned fixed action: the
 * action was edited last, so it keeps the input.
 */
export function withoutConflictingUserHotkeys(
  entries: UserHotkey[],
  accelerator: string | null,
): UserHotkey[] {
  if (!accelerator) {
    return entries;
  }
  const occupants = acceleratorOccupants(accelerator);
  return entries.filter(
    (entry) =>
      !acceleratorOccupants(entry.accelerator).some((input) =>
        occupants.includes(input),
      ),
  );
}

/**
 * Assigns one participant key, last edit wins.
 *
 * The input is taken from the fixed actions and from other participants; a
 * participant keeps a single key, so assigning again replaces the previous
 * one. `null` removes the entry. At the limit the oldest assignment makes room
 * for the new one instead of the new one disappearing on save.
 */
export function assignUserHotkey(
  voice: Pick<VoiceSettings, "hotkeys" | "userHotkeys">,
  key: string,
  name: string,
  accelerator: string | null,
): { hotkeys: HotkeyBinding[]; userHotkeys: UserHotkey[] } {
  const trimmed = accelerator?.trim() ?? "";
  if (!trimmed) {
    return {
      hotkeys: voice.hotkeys,
      userHotkeys: voice.userHotkeys.filter((entry) => entry.key !== key),
    };
  }
  const occupants = acceleratorOccupants(trimmed);
  const hotkeys = clearOccupied(voice.hotkeys, occupants);
  const entries = voice.userHotkeys.filter(
    (entry) =>
      entry.key === key ||
      !acceleratorOccupants(entry.accelerator).some((input) =>
        occupants.includes(input),
      ),
  );
  const updated: UserHotkey = {
    key,
    accelerator: migrateAccelerator(trimmed),
    name: name.trim().slice(0, 64),
  };
  const index = entries.findIndex((entry) => entry.key === key);
  if (index === -1) {
    if (entries.length >= MAX_USER_HOTKEYS) {
      entries.shift();
    }
    entries.push(updated);
  } else {
    entries[index] = updated;
  }
  const normalizedHotkeys = normalizeHotkeys(hotkeys);
  return {
    hotkeys: normalizedHotkeys,
    userHotkeys: normalizeUserHotkeys(entries, normalizedHotkeys),
  };
}


/** Replaces one user's volume and mute without touching the rest. */
export function withParticipant(
  settings: ClientSettings,
  key: string,
  volume: number,
  muted: boolean,
): ParticipantSettings[] {
  const next = settings.participants
    .filter((entry) => entry.key !== key)
    .concat({ key, volume: Math.min(200, Math.max(0, volume)), muted })
    .sort((a, b) => a.key.localeCompare(b.key));
  return next;
}

/** Volume and mute of one user, defaulting to 100 % and unmuted. */
export function participantPreference(
  settings: ClientSettings | null,
  key: string,
): { volume: number; muted: boolean } {
  const found = settings?.participants.find((entry) => entry.key === key);
  return { volume: found?.volume ?? 100, muted: found?.muted ?? false };
}

/**
 * Layout-independent key names of the physical keys RosTalk can bind. The
 * values are the canonical accelerator names already stored in `settings.json`:
 * letters, digits and function keys are their own names, punctuation keeps the
 * names the old picker produced (`Comma`, `Period`) or the bare character it
 * produced for the remaining keys.
 */
const CODE_KEYS: Record<string, string> = {
  Backquote: "`",
  Minus: "-",
  Equal: "=",
  BracketLeft: "[",
  BracketRight: "]",
  Backslash: "\\",
  Semicolon: ";",
  Quote: "'",
  Comma: "Comma",
  Period: "Period",
  Slash: "/",
  Space: "Space",
  Enter: "Enter",
  NumpadEnter: "NumpadEnter",
  Tab: "Tab",
  Backspace: "Backspace",
  CapsLock: "CapsLock",
  NumLock: "NumLock",
  ScrollLock: "ScrollLock",
  Insert: "Insert",
  Delete: "Delete",
  Home: "Home",
  End: "End",
  PageUp: "PageUp",
  PageDown: "PageDown",
  ArrowUp: "ArrowUp",
  ArrowDown: "ArrowDown",
  ArrowLeft: "ArrowLeft",
  ArrowRight: "ArrowRight",
  PrintScreen: "PrintScreen",
  ContextMenu: "ContextMenu",
  NumpadAdd: "NumpadAdd",
  NumpadSubtract: "NumpadSubtract",
  NumpadMultiply: "NumpadMultiply",
  NumpadDivide: "NumpadDivide",
  NumpadDecimal: "NumpadDecimal",
  Numpad0: "Numpad0",
  Numpad1: "Numpad1",
  Numpad2: "Numpad2",
  Numpad3: "Numpad3",
  Numpad4: "Numpad4",
  Numpad5: "Numpad5",
  Numpad6: "Numpad6",
  Numpad7: "Numpad7",
  Numpad8: "Numpad8",
  Numpad9: "Numpad9",
};

/**
 * ЙЦУКЕН letter on the same physical key as a QWERTY one (playtest-1, P4).
 * A saved `Ctrl+Л` was recorded from the character, not from the key, and is
 * unusable in the English layout. The values are canonical accelerator names.
 */
export const YCUKEN_TO_QWERTY: Record<string, string> = {
  й: "Q",
  ц: "W",
  у: "E",
  к: "R",
  е: "T",
  н: "Y",
  г: "U",
  ш: "I",
  щ: "O",
  з: "P",
  х: "[",
  ъ: "]",
  ф: "A",
  ы: "S",
  в: "D",
  а: "F",
  п: "G",
  р: "H",
  о: "J",
  л: "K",
  д: "L",
  ж: ";",
  э: "'",
  я: "Z",
  ч: "X",
  с: "C",
  м: "V",
  и: "B",
  т: "N",
  ь: "M",
  б: "Comma",
  ю: "Period",
  ё: "`",
};

const MODIFIER_CODES = new Set([
  "ControlLeft",
  "ControlRight",
  "ShiftLeft",
  "ShiftRight",
  "AltLeft",
  "AltRight",
  "MetaLeft",
  "MetaRight",
]);

const MODIFIER_KEYS = new Set(["Control", "Shift", "Alt", "Meta"]);

/**
 * Canonical key name of a `KeyboardEvent.code`, which does not depend on the
 * active layout: `KeyK` stays `K` while `event.key` says `л`.
 */
export function keyFromCode(code: string): string | null {
  if (!code) {
    return null;
  }
  const letter = /^Key([A-Z])$/.exec(code);
  if (letter) {
    return letter[1] ?? null;
  }
  const digit = /^Digit([0-9])$/.exec(code);
  if (digit) {
    return digit[1] ?? null;
  }
  if (/^F([1-9]|1[0-9]|2[0-4])$/.test(code)) {
    return code;
  }
  return CODE_KEYS[code] ?? null;
}

/** Canonical spelling of a bare Cyrillic key recorded before physical keys. */
function latinKey(value: string): string {
  if (value.length !== 1) {
    return value;
  }
  return YCUKEN_TO_QWERTY[value.toLowerCase()] ?? value;
}

/**
 * Key of a keyboard event, independent of the layout.
 *
 * `code` is the physical key and is always present in WebView2. The character
 * fallback keeps synthetic events (tests, some IMEs) working; a Cyrillic
 * character is mapped to the QWERTY key in the same place.
 */
export function physicalKey(event: {
  code?: string;
  key: string;
}): string | null {
  const code = event.code?.trim();
  if (code) {
    if (MODIFIER_CODES.has(code) || code === "Escape") {
      return null;
    }
    const physical = keyFromCode(code);
    if (physical !== null) {
      return physical;
    }
  }
  if (!event.key || MODIFIER_KEYS.has(event.key) || event.key === "Escape") {
    return null;
  }
  return latinKey(canonicalKey(event.key));
}

/**
 * Rewrites a saved accelerator to the physical key: `Ctrl+Л` -> `Ctrl+K`.
 *
 * The migration runs on every load (`normalizeHotkeys`), so a settings file
 * written before P4 becomes usable without the user rebinding it.
 */
export function migrateAccelerator(accelerator: string): string {
  const trimmed = accelerator.trim();
  const separator = trimmed.lastIndexOf("+");
  const modifiers = separator === -1 ? "" : trimmed.slice(0, separator + 1);
  const key = separator === -1 ? trimmed : trimmed.slice(separator + 1);
  if (!key) {
    return trimmed;
  }
  return `${modifiers}${latinKey(key)}`;
}

/** Canonical accelerator of a keyboard or mouse event. */
export function acceleratorFromEvent(event: {
  code?: string;
  key: string;
  ctrlKey: boolean;
  shiftKey: boolean;
  altKey: boolean;
  metaKey: boolean;
}): string | null {
  const key = physicalKey(event);
  if (key === null) {
    return null;
  }
  const parts: string[] = [];
  if (event.ctrlKey) {
    parts.push("Ctrl");
  }
  if (event.shiftKey) {
    parts.push("Shift");
  }
  if (event.altKey) {
    parts.push("Alt");
  }
  if (event.metaKey) {
    parts.push("Meta");
  }
  parts.push(key);
  return parts.join("+");
}

/** Canonical accelerator of a mouse button (0 = left, 1 = middle, 2 = right). */
export function acceleratorFromMouse(button: number): string | null {
  if (button < 3) {
    return null;
  }
  // Browser numbering: 3 = back, 4 = forward; call them Mouse4/Mouse5 like
  // the usual gaming mice.
  return `Mouse${button + 1}`;
}

function canonicalKey(key: string): string {
  if (key === " ") {
    return "Space";
  }
  if (key === ",") {
    return "Comma";
  }
  if (key === ".") {
    return "Period";
  }
  if (key.length === 1) {
    return key.toUpperCase();
  }
  return key;
}

/** True when a keyboard event matches an accelerator on its physical key. */
export function matchesAccelerator(
  accelerator: string | null,
  event: {
    key: string;
    code?: string;
    ctrlKey: boolean;
    shiftKey: boolean;
    altKey: boolean;
    metaKey: boolean;
  },
): boolean {
  if (!accelerator) {
    return false;
  }
  const parts = accelerator.split("+");
  const key = parts.pop();
  if (!key) {
    return false;
  }
  const ctrl = parts.includes("Ctrl");
  const shift = parts.includes("Shift");
  const alt = parts.includes("Alt");
  const meta = parts.includes("Meta");
  if (
    ctrl !== event.ctrlKey ||
    shift !== event.shiftKey ||
    alt !== event.altKey ||
    meta !== event.metaKey
  ) {
    return false;
  }
  const eventKey = physicalKey(event);
  return eventKey !== null && eventKey.toLowerCase() === key.toLowerCase();
}

/**
 * True when a mouse event matches an accelerator on a side button.
 *
 * Browser button 3 is the first side button (X1, the settings name `Mouse4`),
 * 4 is the second (X2, `Mouse5`). Left, middle and right are not offered by
 * the picker and are not matched here.
 */
export function matchesMouseAccelerator(
  accelerator: string | null,
  button: number,
): boolean {
  if (!accelerator) {
    return false;
  }
  const value = accelerator.trim().toLowerCase();
  if (value === "x1/x2") {
    return button === 3 || button === 4;
  }
  const x1 = value === "mouse4" || value === "x1";
  const x2 = value === "mouse5" || value === "x2";
  return (x1 && button === 3) || (x2 && button === 4);
}
