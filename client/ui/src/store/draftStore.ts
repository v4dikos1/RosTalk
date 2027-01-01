import { createStore } from "zustand";

import type { ChatTarget, CoreState } from "@/core/api";
import { conversationKey, targetFromKey, type ConversationKey } from "@/lib/chat";
import { hasPermission } from "@/lib/permissions";

import { useCoreStore } from "./coreStore";

interface Draft {
  text: string;
  start: number;
  end: number;
  direction: HTMLTextAreaElement["selectionDirection"];
  replyId: number | undefined;
  revision: number;
  sending: boolean;
}

export const emptyDraft: Draft = {
  text: "",
  start: 0,
  end: 0,
  direction: "none",
  replyId: undefined,
  revision: 0,
  sending: false,
};

function createEditor() {
  return createStore<Draft>(() => emptyDraft);
}

// Only the current connection owns drafts. Never retain a message, file,
// preview URL or proxy here. Bound both the count and UTF-16 text payload.
const drafts = new Map<ConversationKey, ReturnType<typeof createEditor>>();
const MAX_DRAFTS = 50;
const MAX_TEXT_UNITS = 32 * 1024;

// A disconnect and a new snapshot may be batched into one React render.
let connectionGeneration = 0;

export function draftSession(state: CoreState | null): string {
  return state?.connection === "connected" && state.server?.id && state.selfUserId
    ? `${connectionGeneration}:${state.server.id}:${state.selfUserId}`
    : "";
}

// Older snapshots have no directory. userJoined and userUpdated still
// synthesize individual member rows in the mirror, so those partial lists
// must continue to use live presence until a real directory arrives.
const presenceOnly = new WeakMap<CoreState["members"], boolean>();

function usesPresence(state: CoreState): boolean {
  return presenceOnly.get(state.members) ?? state.members.length === 0;
}

export function canDraft(state: CoreState, target: ChatTarget): boolean {
  const rights = state.permissions?.channels ?? [];
  if (target.kind === "dm") {
    const peers = usesPresence(state) ? state.users : state.members;
    return (
      peers.some((peer) => peer.id === target.peerId) &&
      rights.some((entry) => hasPermission(entry.permissions, "sendMessages"))
    );
  }
  const permissions = rights.find((entry) => entry.channelId === target.channelId)?.permissions;
  return (
    state.channels.some((channel) => channel.id === target.channelId) &&
    hasPermission(permissions, "viewChannel") &&
    hasPermission(permissions, "sendMessages")
  );
}

// Removal and logout also matter while the composer is unmounted.
useCoreStore.subscribe(({ state }, { state: previous }) => {
  if (draftSession(state) !== draftSession(previous)) {
    connectionGeneration++;
    drafts.clear();
    return;
  }
  if (!state || !previous) return;
  if (state.server === previous.server && state.members !== previous.members) {
    if (state.users !== previous.users && usesPresence(previous)) {
      presenceOnly.set(state.members, true);
    } else if (state.users === previous.users && previous.members.length === 1 && !state.members.length) {
      // memberRemoved can empty the directory while presence still lingers.
      presenceOnly.set(state.members, false);
    }
  }
  if (
    state.channels !== previous.channels ||
    (state.users !== previous.users && usesPresence(state)) ||
    state.members !== previous.members ||
    state.permissions !== previous.permissions
  ) {
    for (const key of drafts.keys()) {
      if (!canDraft(state, targetFromKey(key))) drafts.delete(key);
    }
  }
});

/** A send can finish while another conversation is open. Keep its lock and
 * revision on the original editor, never on the currently mounted textarea. */
export function openDraft(target: ChatTarget) {
  const key = conversationKey(target);
  const saved = drafts.get(key);
  if (saved) return saved;
  const editor = createEditor();
  const session = draftSession(useCoreStore.getState().state);
  editor.subscribe((draft, previous) => {
    // A completion from an evicted or disconnected editor cannot take
    // ownership again, even after reconnecting with the same IDs.
    if (previous.sending && !draft.sending && drafts.get(key) !== editor) return;
    const state = useCoreStore.getState().state;
    if (!session || !state || draftSession(state) !== session || !canDraft(state, target)) return;
    drafts.delete(key);
    if (!draft.text && !draft.replyId && !draft.sending) return;
    drafts.set(key, editor);
    let units = 0;
    for (const entry of drafts.values()) units += entry.getState().text.length;
    for (const [oldest, entry] of drafts) {
      if (drafts.size <= MAX_DRAFTS && units <= MAX_TEXT_UNITS) break;
      units -= entry.getState().text.length;
      drafts.delete(oldest);
    }
  });
  return editor;
}
