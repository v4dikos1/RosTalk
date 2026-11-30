import type { GlobalInputStatus, HotkeyAction } from "@/core/api";
import { isKeyboardAccelerator } from "@/lib/settings";

/** The actions whose effective scope the keys settings show. */
export type ScopedHotkeyAction = Extract<
  HotkeyAction,
  "pushToTalk" | "toggleMute" | "toggleDeafen" | "muteChannel"
>;

export const SCOPED_ACTIONS: readonly ScopedHotkeyAction[] = [
  "pushToTalk",
  "toggleMute",
  "toggleDeafen",
  "muteChannel",
];

export type HotkeyScope = "global" | "window" | "unset" | "unavailable";

const MODIFIERS = new Set(["ctrl", "control", "shift", "alt", "meta", "win"]);

export function isScopedAction(
  action: HotkeyAction,
): action is ScopedHotkeyAction {
  return (SCOPED_ACTIONS as readonly string[]).includes(action);
}

/**
 * A binding must end in a real key, not only in modifiers: `Ctrl+Shift` can be
 * captured by the editor but neither the core nor the window can fire it.
 */
export function isUsableAccelerator(
  accelerator: string | null | undefined,
): boolean {
  const value = accelerator?.trim();
  if (!value) {
    return false;
  }
  const key = value.split("+").at(-1)?.trim().toLowerCase() ?? "";
  return key.length > 0 && !MODIFIERS.has(key);
}

interface HotkeyScopeInput {
  action: ScopedHotkeyAction;
  accelerator: string | null | undefined;
  globalInput: GlobalInputStatus | null | undefined;
  /** The master switch; `undefined` and `true` both mean capture is on. */
  backgroundKeyboard?: boolean;
}

/**
 * Effective scope of one background action, mirroring the core's
 * `action_scopes`:
 *
 * - `global` — Raw Input reports this action installed. Since P34 combinations
 *   are captured by default, so a chord is global unless the user turned the
 *   master switch off, and the mouse side buttons are global either way.
 * - `window` — the focused-window handler owns it: a toggle with background
 *   keyboard capture off, or a toggle binding the registration did not deliver.
 * - `unset` / `unavailable` — no binding, or a binding that cannot fire.
 *
 * Push-to-talk has no window fallback (`useGlobalHotkeys.runAction` returns
 * false for it), so unless Raw Input confirms it, the badge is `unavailable`.
 * That includes a keyboard binding while capture is off, the `unknown` hook and
 * a missing status snapshot: the keys section waits for the core's install
 * report instead of promising an in-window PTT that the code never handles.
 */
export function hotkeyScope({
  action,
  accelerator,
  globalInput,
  backgroundKeyboard,
}: HotkeyScopeInput): HotkeyScope {
  if (!accelerator?.trim()) {
    return "unset";
  }
  if (!isUsableAccelerator(accelerator)) {
    return "unavailable";
  }
  // The core drops keyboard triggers when capture is off. Do not trust a stale
  // status snapshot that still lists them: the switch has already been flipped.
  if (backgroundKeyboard === false && isKeyboardAccelerator(accelerator)) {
    return action === "pushToTalk" ? "unavailable" : "window";
  }
  if (globalInput?.registered === true && globalInput[action]) {
    return "global";
  }
  if (action === "pushToTalk") {
    // Raw Input is the only owner of push-to-talk.
    return "unavailable";
  }
  return "window";
}

/**
 * Effective scope of one participant key (P36).
 *
 * The participant keys travel in the same Raw Input registration as the fixed
 * actions, so they follow the master switch the same way: with background
 * keyboard capture on a keyboard accelerator is global, with it off the same
 * key stays window-only. A bare side button is global whenever the
 * registration runs, because it needs no keyboard. A registration that is not
 * running at all (unsupported platform, failed install) leaves every key to
 * the window handler.
 */
export function participantKeyScope(
  accelerator: string | null | undefined,
  globalInput: GlobalInputStatus | null | undefined,
  backgroundKeyboard?: boolean,
): HotkeyScope {
  if (!accelerator?.trim()) {
    return "unset";
  }
  if (!isUsableAccelerator(accelerator)) {
    return "unavailable";
  }
  if (backgroundKeyboard === false && isKeyboardAccelerator(accelerator)) {
    return "window";
  }
  return globalInput?.registered === true ? "global" : "window";
}
