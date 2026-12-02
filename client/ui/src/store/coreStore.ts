import { create } from "zustand";

import { coreApi } from "@/core";
import type {
  CoreError,
  CoreEvent,
  CoreState,
  MemberView,
  StateDelta,
  UserView,
} from "@/core/api";
import { useSettingsStore } from "@/store/settingsStore";

export { useVoiceStore, voiceLevelForUser } from "./voiceStore";

/**
 * The UI half of the state mirror (design 5.1).
 *
 * `CoreHandle` owns the truth. This store keeps the last snapshot and applies
 * deltas; it never changes connection or channel state on its own. Commands go
 * back to the core through `CoreApi`.
 *
 * `applyDelta` is a pure function and is covered by unit tests.
 */
export function applyDelta(state: CoreState, delta: StateDelta): CoreState {
  switch (delta.type) {
    case "connection":
      return {
        ...state,
        connection: delta.payload.connection,
        reconnect: delta.payload.reconnect,
        error: delta.payload.error,
      };
    case "reset":
      return {
        connection: "disconnected",
        reconnect: null,
        server: null,
        roles: [],
        channels: [],
        users: [],
        members: [],
        selfUserId: 0,
        nickname: "",
        profile: delta.payload.profile,
        permissions: null,
        unread: [],
        servers: delta.payload.servers,
        activeServerId: delta.payload.activeServerId,
        error: delta.payload.error,
        protocolVersion: delta.payload.protocolVersion,
        clientVersion: delta.payload.clientVersion,
      };
    case "userJoined":
      return {
        ...state,
        users: upsertUser(state.users, delta.payload),
        // Member fields are a subset of User's: an online user is always in
        // the directory, so a join fills a missing row.
        members: upsertMember(
          state.members,
          memberFromUser(state.members, delta.payload),
        ),
      };
    case "userLeft":
      return {
        ...state,
        users: state.users.filter((user) => user.id !== delta.payload.userId),
      };
    case "userMoved":
      return {
        ...state,
        users: state.users.map((user) =>
          user.id === delta.payload.userId
            ? {
                ...user,
                channelId: delta.payload.toChannelId,
                // A viewer list only names streams of one channel and the move
                // event carries none: a user in another channel watches nothing.
                watchingUserIds: [],
              }
            : user,
        ),
      };
    case "userUpdated":
      return {
        ...state,
        users: upsertUser(state.users, delta.payload),
        members: upsertMember(
          state.members,
          memberFromUser(state.members, delta.payload),
        ),
        nickname:
          delta.payload.id === state.selfUserId
            ? delta.payload.nickname
            : state.nickname,
      };
    case "memberUpdated":
      return {
        ...state,
        members: upsertMember(state.members, delta.payload),
      };
    case "memberRemoved":
      return {
        ...state,
        members: state.members.filter(
          (member) => member.id !== delta.payload.userId,
        ),
      };
    case "channelCreated":
    case "channelUpdated":
      return {
        ...state,
        channels: upsertChannel(state.channels, delta.payload),
      };
    case "channelDeleted":
      return {
        ...state,
        channels: state.channels.filter(
          (channel) => channel.id !== delta.payload.channelId,
        ),
      };
    case "serverUpdated":
      return { ...state, server: delta.payload };
    case "rolesUpdated":
      return { ...state, roles: delta.payload };
    case "permissionsUpdated":
      return { ...state, permissions: delta.payload };
    case "unreadUpdated": {
      const next = state.unread.slice();
      const index = next.findIndex(
        (counter) =>
          counter.channelId === delta.payload.channelId &&
          counter.peerUserId === delta.payload.peerUserId,
      );
      if (index === -1) {
        next.push(delta.payload);
      } else {
        next[index] = delta.payload;
      }
      return { ...state, unread: next };
    }
    case "messageCreated":
    case "messageUpdated":
    case "messageDeleted":
      // Messages live in the chat store, not in the connection snapshot.
      return state;
    case "typingUpdated":
    case "reactionsUpdated":
      // Typing lives in the typing store and reactions in the chat store
      // (stage P39); the connection snapshot only carries server capabilities.
      return state;
    case "bookmarks":
      return { ...state, servers: delta.payload };
    case "profile":
      return { ...state, profile: delta.payload };
  }
}

/**
 * Users online, counting the own user, from the live mirror.
 *
 * `ServerView.onlineUsers` is a snapshot field that only changes with a
 * `serverUpdated` delta, so it stays stale across joins and leaves. The user
 * list is the control-plane truth the deltas keep current, and the server
 * counts the same list (`online_users = len(users)` in the same snapshot).
 */
export function onlineCount(state: CoreState | null): number {
  return state?.users.length ?? 0;
}

function upsertUser(users: UserView[], user: UserView): UserView[] {
  const index = users.findIndex((item) => item.id === user.id);
  if (index === -1) {
    return [...users, user];
  }
  const next = users.slice();
  next[index] = user;
  return next;
}

/** Directory row for an online user, keeping the last-seen of an old row. */
function memberFromUser(members: MemberView[], user: UserView): MemberView {
  const existing = members.find((member) => member.id === user.id);
  return {
    id: user.id,
    nickname: user.nickname,
    roleIds: user.roleIds,
    color: user.color,
    avatarHash: user.avatarHash,
    lastSeenAtUnixMs: existing?.lastSeenAtUnixMs ?? user.connectedAtUnixMs,
  };
}

/** Inserts or replaces one member, newest seen first like the core. */
function upsertMember(members: MemberView[], member: MemberView): MemberView[] {
  const index = members.findIndex((item) => item.id === member.id);
  const next = members.slice();
  if (index === -1) {
    next.push(member);
  } else {
    next[index] = member;
  }
  next.sort(
    (a, b) => b.lastSeenAtUnixMs - a.lastSeenAtUnixMs || a.id - b.id,
  );
  return next;
}

function upsertChannel(
  channels: CoreState["channels"],
  channel: CoreState["channels"][number],
): CoreState["channels"] {
  const index = channels.findIndex((item) => item.id === channel.id);
  if (index === -1) {
    return [...channels, channel];
  }
  const next = channels.slice();
  next[index] = channel;
  return next;
}

interface CoreMirror {
  /** Last known snapshot, `null` until the first hydration. */
  state: CoreState | null;
  /** True after the first snapshot or `getState` reply. */
  hydrated: boolean;
  /** Last failed UI action (not a connection error, those live in state). */
  actionError: CoreError | null;
  /** Channel or action the failed command belonged to, for the notice strip. */
  actionContext: string | null;
  pending: StateDelta[];

  /** Initial reply to `getState`; ignored if a snapshot already arrived. */
  hydrate: (state: CoreState) => void;
  /** A full snapshot from the core; always replaces the mirror. */
  snapshot: (state: CoreState) => void;
  /** A delta from the core. */
  delta: (delta: StateDelta) => void;
  /** Stores a failed command for the notice strip. */
  setActionError: (error: CoreError | null, context?: string | null) => void;
}

/** Media identity of a user is `<user id>:voice`; the UI knows only the id. */

export const useCoreStore = create<CoreMirror>()((set) => ({
  state: null,
  hydrated: false,
  actionError: null,
  actionContext: null,
  pending: [],

  hydrate: (state) =>
    set((current) => {
      if (current.hydrated) {
        return current;
      }
      // Deltas that arrived between `subscribe` and `getState` are replayed on
      // top of the reply; the reply may be a few microseconds old.
      const merged = current.pending.reduce(
        (acc, delta) => applyDelta(acc, delta),
        state,
      );
      return { ...current, state: merged, hydrated: true, pending: [] };
    }),

  snapshot: (state) =>
    set({
      state,
      hydrated: true,
      pending: [],
    }),

  delta: (delta) =>
    set((current) => {
      if (!current.state) {
        return { ...current, pending: [...current.pending, delta] };
      }
      return { ...current, state: applyDelta(current.state, delta) };
    }),

  setActionError: (actionError, actionContext = null) =>
    set({ actionError, actionContext }),
}));

/**
 * Starts the mirror: subscribes to core events and hydrates from `getState`.
 * Returns the unsubscribe function. Call once from the root component.
 */
export function startCoreMirror(): () => void {
  const unsubscribe = coreApi.subscribe((event: CoreEvent) => {
    // Participant preferences live in the settings mirror, not in the server
    // snapshot: a global key changes them in the core without the window
    // (P36), so the stored list goes straight to the settings store.
    if (event.type === "participants") {
      useSettingsStore.getState().applyParticipants(event.payload);
      return;
    }
    const store = useCoreStore.getState();
    if (event.type === "snapshot") {
      store.snapshot(event.payload);
    } else {
      store.delta(event.payload);
    }
  });

  void coreApi
    .getState()
    .then((state) => useCoreStore.getState().hydrate(state))
    .catch((error: unknown) => {
      useCoreStore.getState().setActionError({
        code: "internal",
        message: error instanceof Error ? error.message : String(error),
        retryable: true,
        actionUrl: null,
        serverCode: null,
      });
    });

  return () => {
    unsubscribe();
  };
}

/** Runs a core command and exposes failures in the notice strip. */
export async function runCoreAction(
  action: () => Promise<unknown>,
  context?: string,
): Promise<boolean> {
  try {
    await action();
    useCoreStore.getState().setActionError(null);
    return true;
  } catch (error) {
    useCoreStore.getState().setActionError(toCoreError(error), context ?? null);
    return false;
  }
}

function toCoreError(error: unknown): CoreError {
  if (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    "message" in error
  ) {
    return error as CoreError;
  }
  return {
    code: "internal",
    message: error instanceof Error ? error.message : String(error),
    retryable: true,
    actionUrl: null,
    serverCode: null,
  };
}
