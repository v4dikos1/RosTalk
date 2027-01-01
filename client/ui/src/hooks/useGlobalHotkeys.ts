import { useEffect } from "react";

import { isScopedAction, participantKeyScope } from "@/components/settings/hotkeyScope";
import { coreApi } from "@/core";
import type { HotkeyAction } from "@/core/api";
import { toggleUserMute } from "@/lib/localMute";
import {
  acceleratorFromEvent,
  DEFAULT_SETTINGS,
  matchesAccelerator,
  matchesMouseAccelerator,
} from "@/lib/settings";
import { useAppStore } from "@/store/appStore";
import { runCoreAction, useCoreStore } from "@/store/coreStore";
import { useSettingsStore } from "@/store/settingsStore";
import { useVoiceStore } from "@/store/voiceStore";

/**
 * Raw Input receives the physical key even when the WebView cancels its
 * default action. Focused shortcuts must yield to an installed binding.
 */
export function rawInputOwnsKey(event: KeyboardEvent): boolean {
  const global = useVoiceStore.getState().state?.globalInput;
  if (!global?.registered || !global.keyboardCaptured) return false;
  const voice = useSettingsStore.getState().settings?.voice ?? DEFAULT_SETTINGS.voice;
  if (voice.backgroundKeyboard === false) return false;
  return voice.hotkeys.some(({ action, accelerator }) => {
    if (!isScopedAction(action) || !global[action] || !accelerator) return false;
    if (action !== "pushToTalk") return matchesAccelerator(accelerator, event);
    // ptt.rs accepts extra modifiers for a hold, but toggles match exactly.
    const pressed = acceleratorFromEvent(event)?.toLowerCase().split("+");
    const required = accelerator.toLowerCase().split("+");
    return !!pressed && required.pop() === pressed.pop() &&
      required.every((modifier) => pressed.includes(modifier));
  }) || voice.userHotkeys.some(({ accelerator }) => matchesAccelerator(accelerator, event));
}

/**
 * Window-local hotkeys and the focused-window half of the global ones.
 *
 * Push-to-talk, mute and deafen also run in the background through Raw Input
 * (`src-tauri/src/ptt.rs`, ADR 0012); here the same accelerators work while the
 * RosTalk window has focus. Background keyboard capture is a master switch that
 * is on by default (P34): when the user turns it off the core drops the
 * keyboard triggers entirely, so the toggles below fall back to this handler
 * and push-to-talk has no window fallback at all.
 *
 * One action per deliberate press: a held key must not toggle mute on every
 * auto-repeat, and the keys held at the moment focus leaves are forgotten so
 * the next press is not swallowed.
 */
export function useGlobalHotkeys(): void {
  useEffect(() => {
    function bindings() {
      return (
        useSettingsStore.getState().settings?.voice.hotkeys ??
        DEFAULT_SETTINGS.voice.hotkeys
      );
    }

    function accelerator(action: HotkeyAction): string | null {
      return (
        bindings().find((binding) => binding.action === action)?.accelerator ??
        null
      );
    }

    /**
     * Keys assigned to one participant (P36). They travel in the same Raw
     * Input registration as the fixed actions, so with background keyboard
     * capture on the registration owns them and this handler must not toggle
     * the same person a second time.
     */
    function userHotkeys() {
      return useSettingsStore.getState().settings?.voice.userHotkeys ?? [];
    }

    /** True when Raw Input owns this participant key on this machine. */
    function participantKeyIsGlobal(accelerator: string): boolean {
      return (
        participantKeyScope(
          accelerator,
          useVoiceStore.getState().state?.globalInput,
          useSettingsStore.getState().settings?.voice.backgroundKeyboard ?? true,
        ) === "global"
      );
    }

    /**
     * True when the Raw Input layer owns this action on this machine. The core
     * reports each action separately: an invalid push-to-talk binding must not
     * make a valid mute/deafen toggle look window-only. With background
     * keyboard capture on (the P34 default) a combination is global here too;
     * with the master switch off the core reports nothing and this handler
     * keeps the toggles.
     */
    function handledGlobally(action: HotkeyAction): boolean {
      const global = useVoiceStore.getState().state?.globalInput;
      return !!global?.registered && isScopedAction(action) && global[action];
    }

    function isTyping(target: EventTarget | null): boolean {
      if (!(target instanceof HTMLElement)) {
        return false;
      }
      return (
        target.isContentEditable ||
        target.tagName === "INPUT" ||
        target.tagName === "TEXTAREA" ||
        target.tagName === "SELECT"
      );
    }

    /**
     * Runs one action if the server state allows it. A moderator mute/deafen
     * and the idle channel (ADR 0009) are stronger than a local shortcut, so
     * the toggle is ignored instead of fighting the server.
     */
    function runAction(action: HotkeyAction): boolean {
      if (action === "pushToTalk") {
        // The background router owns push-to-talk; a local copy would fight it.
        return false;
      }
      if (action === "commandPalette") {
        useAppStore.getState().openPalette();
        return true;
      }
      if (action === "openSettings") {
        useAppStore.getState().openSettings();
        return true;
      }
      const state = useCoreStore.getState().state;
      if (state?.connection !== "connected") {
        return false;
      }
      if (action === "leaveChannel") {
        void runCoreAction(() => coreApi.leaveChannel());
        return true;
      }
      if (action === "muteChannel") {
        // A local overlay: the server mute, the idle channel and the own
        // microphone state do not apply to it.
        void coreApi.toggleChannelMute().catch(() => {});
        return true;
      }
      const self = state.users.find((user) => user.id === state.selfUserId);
      if (!self) {
        return false;
      }
      const idleChannel =
        state.channels.find((channel) => channel.id === self.channelId)?.afk ===
        true;
      if (action === "toggleMute") {
        if (self.voice.serverMuted || idleChannel) {
          return false;
        }
        void runCoreAction(() => coreApi.toggleVoiceState("mute"));
        return true;
      }
      if (action === "toggleDeafen") {
        if (self.voice.serverDeafened) {
          return false;
        }
        void runCoreAction(() => coreApi.toggleVoiceState("deafen"));
        return true;
      }
      return false;
    }

    /** Keys currently down, so auto-repeat is not a new press. */
    const held = new Set<string>();

    function isBlocked(): boolean {
      const app = useAppStore.getState();
      // Every open dialog owns the keyboard: the settings screen, the wizard
      // and command palette, but also the member profile, the connect and
      // hosting dialogs, server settings, the saved-server list, invites and a
      // channel-password prompt. A participant or mute-all key must not fire
      // behind them (P36).
      return (
        app.paletteOpen ||
        app.settingsOpen ||
        app.wizardOpen ||
        app.connectOpen ||
        app.hostingOpen ||
        app.serverSettingsOpen ||
        app.serverListOpen ||
        app.inviteOpen ||
        app.avatarViewerOpen ||
        app.channelPasswordId !== null
      );
    }

    /**
     * Toggles one participant's manual mute. A saved key for somebody who is
     * offline or is the local user does nothing: ids stay in the settings file
     * while the person is away. An open participant menu owns its keys, so a
     * press there cannot toggle somebody behind the menu.
     */
    function runUserHotkey(key: string): boolean {
      const state = useCoreStore.getState().state;
      if (state?.connection !== "connected") {
        return false;
      }
      if (useAppStore.getState().userMenu !== null) {
        return false;
      }
      // The server id can contain colons (`192.168.0.13:7443`), the user id
      // cannot: split on the last one and compare the server part exactly.
      const separator = key.lastIndexOf(":");
      const userId = Number(key.slice(separator + 1));
      if (separator <= 0 || !Number.isSafeInteger(userId) || userId <= 0) {
        return false;
      }
      if (key.slice(0, separator) !== (state.server?.id ?? "local")) {
        return false;
      }
      if (userId === state.selfUserId) {
        return false;
      }
      if (!state.users.some((user) => user.id === userId)) {
        return false;
      }
      void toggleUserMute(userId);
      return true;
    }

    function onKeyDown(event: KeyboardEvent) {
      if (event.defaultPrevented || isBlocked()) {
        return;
      }
      const id = event.code || event.key;
      if (held.has(id) || event.repeat) {
        return;
      }
      if (matchesAccelerator(accelerator("commandPalette"), event)) {
        event.preventDefault();
        held.add(id);
        runAction("commandPalette");
        return;
      }
      if (matchesAccelerator(accelerator("openSettings"), event)) {
        event.preventDefault();
        held.add(id);
        runAction("openSettings");
        return;
      }
      if (isTyping(event.target)) {
        return;
      }
      for (const action of [
        "toggleMute",
        "toggleDeafen",
        "muteChannel",
        "leaveChannel",
      ] as const) {
        if (handledGlobally(action)) {
          continue;
        }
        if (matchesAccelerator(accelerator(action), event)) {
          event.preventDefault();
          held.add(id);
          runAction(action);
          return;
        }
      }
      for (const entry of userHotkeys()) {
        if (participantKeyIsGlobal(entry.accelerator)) {
          continue;
        }
        if (matchesAccelerator(entry.accelerator, event)) {
          event.preventDefault();
          held.add(id);
          runUserHotkey(entry.key);
          return;
        }
      }
    }

    function onKeyUp(event: KeyboardEvent) {
      held.delete(event.code || event.key);
    }

    function clearHeld() {
      held.clear();
    }

    function onMouseDown(event: MouseEvent) {
      if (isBlocked()) {
        return;
      }
      for (const action of [
        "toggleMute",
        "toggleDeafen",
        "muteChannel",
        "leaveChannel",
      ] as const) {
        if (handledGlobally(action)) {
          continue;
        }
        if (matchesMouseAccelerator(accelerator(action), event.button)) {
          event.preventDefault();
          event.stopPropagation();
          runAction(action);
          return;
        }
      }
      for (const entry of userHotkeys()) {
        if (participantKeyIsGlobal(entry.accelerator)) {
          continue;
        }
        if (matchesMouseAccelerator(entry.accelerator, event.button)) {
          event.preventDefault();
          event.stopPropagation();
          runUserHotkey(entry.key);
          return;
        }
      }
    }

    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("keyup", onKeyUp);
    window.addEventListener("mousedown", onMouseDown);
    // A release that happens after focus left never reaches this window; a
    // stale "held" entry would swallow the next press.
    window.addEventListener("blur", clearHeld);
    document.addEventListener("visibilitychange", clearHeld);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("keyup", onKeyUp);
      window.removeEventListener("mousedown", onMouseDown);
      window.removeEventListener("blur", clearHeld);
      document.removeEventListener("visibilitychange", clearHeld);
    };
  }, []);
}
