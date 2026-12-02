import { create } from "zustand";

import type { TypingView } from "@/core/api";
import type { ConversationKey } from "@/lib/chat";

/**
 * Typing indicators of stage P39.
 *
 * The server never stores typing: it forwards a frame to the other participants
 * and the receiver owns the timer. This store keeps the expiry of every typist
 * per conversation, removes an entry when its own timer fires, and drops a
 * typist as soon as their message arrives or they leave.
 */

/** How long a typist stays when the server sends no usable TTL. */
export const DEFAULT_TYPING_TTL_MS = 6000;

/** Conversation key → user id → expiry timestamp in milliseconds. */
export type TypingByConversation = Record<string, Record<number, number>>;

interface TypingState {
  typists: TypingByConversation;
  /** Applies one server frame; `typing=false` removes the user immediately. */
  applyTyping: (delta: TypingView) => void;
  /** Removes one user from one conversation (their message arrived). */
  clearTypist: (key: ConversationKey, userId: number) => void;
  /** Removes a user from every conversation (they disconnected). */
  clearUser: (userId: number) => void;
  /** Drops every indicator and its timer (server change, reset). */
  reset: () => void;
}

/**
 * The conversation a typing frame belongs to. A direct frame carries the
 * typist as both ids; the receiver's conversation key is `dm:<typist>`.
 */
export function typingConversationKey(delta: TypingView): ConversationKey {
  if (delta.channelId !== 0) {
    return `channel:${delta.channelId}`;
  }
  const peer = delta.peerUserId !== 0 ? delta.peerUserId : delta.userId;
  return `dm:${peer}`;
}

/** Live expiry timers, keyed by conversation and user. */
const timers = new Map<string, ReturnType<typeof setTimeout>>();

function timerKey(key: string, userId: number): string {
  return `${key}\u0000${userId}`;
}

function cancelTimer(key: string, userId: number): void {
  const id = timerKey(key, userId);
  const timer = timers.get(id);
  if (timer !== undefined) {
    clearTimeout(timer);
    timers.delete(id);
  }
}

export const useTypingStore = create<TypingState>()((set, get) => ({
  typists: {},

  applyTyping: (delta) => {
    const key = typingConversationKey(delta);
    if (!delta.typing) {
      get().clearTypist(key, delta.userId);
      return;
    }
    const ttl =
      delta.expiresInMs > 0 ? delta.expiresInMs : DEFAULT_TYPING_TTL_MS;
    const expiresAt = Date.now() + ttl;
    set((state) => ({
      typists: {
        ...state.typists,
        [key]: { ...(state.typists[key] ?? {}), [delta.userId]: expiresAt },
      },
    }));
    cancelTimer(key, delta.userId);
    timers.set(
      timerKey(key, delta.userId),
      setTimeout(() => {
        timers.delete(timerKey(key, delta.userId));
        // A newer frame may have extended the expiry while this timer ran.
        if (get().typists[key]?.[delta.userId] === expiresAt) {
          get().clearTypist(key, delta.userId);
        }
      }, ttl),
    );
  },

  clearTypist: (key, userId) => {
    set((state) => {
      const current = state.typists[key];
      if (!current || current[userId] === undefined) {
        return state;
      }
      const next = { ...current };
      delete next[userId];
      const typists = { ...state.typists };
      if (Object.keys(next).length === 0) {
        delete typists[key];
      } else {
        typists[key] = next;
      }
      return { ...state, typists };
    });
    cancelTimer(key, userId);
  },

  clearUser: (userId) => {
    const keys = Object.keys(get().typists).filter(
      (key) => get().typists[key]?.[userId] !== undefined,
    );
    if (keys.length === 0) {
      return;
    }
    set((state) => {
      const typists: TypingByConversation = {};
      for (const [key, users] of Object.entries(state.typists)) {
        if (users[userId] === undefined) {
          typists[key] = users;
          continue;
        }
        const next = { ...users };
        delete next[userId];
        if (Object.keys(next).length > 0) {
          typists[key] = next;
        }
      }
      return { ...state, typists };
    });
    for (const key of keys) {
      cancelTimer(key, userId);
    }
  },

  reset: () => {
    for (const timer of timers.values()) {
      clearTimeout(timer);
    }
    timers.clear();
    set({ typists: {} });
  },
}));
