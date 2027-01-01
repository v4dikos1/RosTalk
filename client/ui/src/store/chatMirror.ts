import { coreApi } from "@/core";
import type { CoreEvent, MessageView } from "@/core/api";
import { i18n } from "@/i18n";
import { messageConversationKey } from "@/lib/chat";
import { useChatStore } from "@/store/chatStore";
import { useCoreStore } from "@/store/coreStore";
import { useTypingStore } from "@/store/typingStore";

/** The core cue for tags; a burst of them within a second is one chime. */
const MENTION_SOUND_MIN_INTERVAL_MS = 1000;

/**
 * Chat mirror: forwards stored messages into the per-conversation cache,
 * advances read markers and raises the in-app mention/DM notices (stage 4.1;
 * P39 moved the operating-system toast into the core, ADR 0052).
 *
 * The core remains the source of truth. This module never creates messages and
 * never talks to the server directly: history and attachments go through the
 * loopback proxy, live messages arrive as core deltas.
 *
 * Chat history is not part of the core snapshot (ADR 0022), so a re-established
 * session has a gap between the cached tail and the restored one. The cache is
 * therefore kept and marked stale on every new snapshot; the open conversation
 * reloads its first page and merges it. Only switching to another server drops
 * the cache, because conversations of two servers must never mix.
 */
export function startChatMirror(): () => void {
  // Bookmark id (`host:port`) of the server the cache belongs to. A `reset`
  // for the same bookmark is a disconnect and a reconnect, not a change of
  // server. The stable server id catches a re-provisioned server on the same
  // address.
  let serverScope: string | null = null;
  let serverId: string | null = null;
  // Bursts of tags are rate-limited here, not in the cue itself: the core plays
  // whatever it is asked for, and a page of mentions must not become a siren.
  // The budget belongs to one session; a new snapshot or reset starts afresh.
  let lastMentionSoundAt = Number.NEGATIVE_INFINITY;
  const mentionCue = (now: number) => {
    if (now - lastMentionSoundAt < MENTION_SOUND_MIN_INTERVAL_MS) {
      return;
    }
    lastMentionSoundAt = now;
    void coreApi.playVoiceSound("mention").catch(() => {});
  };
  let disposed = false;
  let proxyRetryTimer: number | null = null;
  let proxyRequest = 0;
  const cancelProxyWait = () => {
    if (proxyRetryTimer !== null) {
      window.clearTimeout(proxyRetryTimer);
      proxyRetryTimer = null;
    }
  };
  /** Drops a pending retry and makes an in-flight reply stale. */
  const invalidateProxyWait = () => {
    cancelProxyWait();
    proxyRequest += 1;
  };
  /** The core starts the proxy right after Welcome; retry briefly. */
  const refreshProxy = async (attempt = 0): Promise<void> => {
    if (disposed) {
      return;
    }
    if (attempt === 0) {
      cancelProxyWait();
      proxyRequest += 1;
    }
    const request = proxyRequest;
    const proxy = await coreApi.chatProxy().catch(() => null);
    if (disposed || request !== proxyRequest) {
      return;
    }
    if (proxy) {
      useChatStore.getState().setProxy(proxy);
      return;
    }
    if (attempt < 9) {
      proxyRetryTimer = window.setTimeout(() => {
        proxyRetryTimer = null;
        void refreshProxy(attempt + 1);
      }, 150);
    } else {
      useChatStore.getState().setProxy(null);
    }
  };
  void refreshProxy();
  const unsubscribe = coreApi.subscribe((event: CoreEvent) => {
    if (event.type === "snapshot") {
      const snapshot = event.payload;
      const nextScope = snapshot.activeServerId ?? null;
      const nextServerId = snapshot.server?.id ?? null;
      if (
        isAnotherServer(serverScope, nextScope) ||
        isAnotherServer(serverId, nextServerId)
      ) {
        useChatStore.getState().clear();
      }
      serverScope = nextScope;
      serverId = nextServerId;
      lastMentionSoundAt = Number.NEGATIVE_INFINITY;
      // A snapshot follows every successful connect, including a reconnect.
      // Live deltas that were missed meanwhile are not replayed, so the open
      // feed reloads its first page instead of showing a silent gap.
      useChatStore.getState().markStale();
      // Typing is advisory and never part of the snapshot: after a reconnect
      // the old indicators can only be stale.
      useTypingStore.getState().reset();
      void refreshProxy();
      return;
    }
    // Participant preferences belong to the settings mirror, not to the chat
    // feed (P36).
    if (event.type !== "delta") {
      return;
    }
    const delta = event.payload;
    switch (delta.type) {
      case "connection":
        if (delta.payload.connection === "connected") {
          void refreshProxy();
        } else if (
          delta.payload.connection === "disconnected" ||
          delta.payload.connection === "reconnecting"
        ) {
          // The proxy coordinates belong to the live session; do not let a
          // pending retry or late reply repopulate them while offline.
          invalidateProxyWait();
          useChatStore.getState().setProxy(null);
        }
        break;
      case "messageCreated": {
        const self = useCoreStore.getState().state?.selfUserId ?? 0;
        useChatStore.getState().applyMessage(delta.payload, self);
        // A message ends its author's indicator immediately; the receiver's TTL
        // is only a fallback for a lost stop frame.
        useTypingStore
          .getState()
          .clearTypist(
            messageConversationKey(delta.payload, self),
            delta.payload.senderId,
          );
        onIncoming(delta.payload, self, mentionCue);
        break;
      }
      case "typingUpdated":
        useTypingStore.getState().applyTyping(delta.payload);
        break;
      case "reactionsUpdated":
        // The event carries the complete list; the cache replaces it only when
        // the message is loaded (stage P39).
        useChatStore.getState().applyReactions(delta.payload);
        break;
      case "userLeft":
        useTypingStore.getState().clearUser(delta.payload.userId);
        break;
      case "messageUpdated":
        useChatStore
          .getState()
          .applyMessage(delta.payload, useCoreStore.getState().state?.selfUserId ?? 0);
        break;
      case "messageDeleted":
        useChatStore
          .getState()
          .removeMessage(delta.payload, useCoreStore.getState().state?.selfUserId ?? 0);
        break;
      case "reset": {
        const nextScope = delta.payload.activeServerId ?? null;
        invalidateProxyWait();
        lastMentionSoundAt = Number.NEGATIVE_INFINITY;
        // Typing is session state: a reset drops every indicator.
        useTypingStore.getState().reset();
        if (isAnotherServer(serverScope, nextScope)) {
          // A different server: the cached conversations belong to the old one.
          useChatStore.getState().clear();
        } else {
          // Same server (or the scope is not known yet): the cache is still
          // this server's, it is just no longer guaranteed to be current.
          useChatStore.getState().setProxy(null);
          useChatStore.getState().markStale();
        }
        serverScope = nextScope;
        // A reset only names the bookmark. The stable server id arrives with
        // the next snapshot; until then there is nothing to compare it with.
        serverId = null;
        break;
      }
      default:
        break;
    }
  });
  return () => {
    disposed = true;
    invalidateProxyWait();
    unsubscribe();
  };
}

/** True only when both scopes are known and different. */
function isAnotherServer(previous: string | null, next: string | null): boolean {
  return previous !== null && next !== null && previous !== next;
}

function onIncoming(
  message: MessageView,
  selfUserId: number,
  mentionCue: (now: number) => void,
): void {
  if (selfUserId === 0 || message.senderId === selfUserId) {
    return;
  }
  const key = messageConversationKey(message, selfUserId);
  const active = useChatStore.getState().activeKey;
  const visible = typeof document !== "undefined" && !document.hidden;
  if (active === key && visible) {
    void useChatStore.getState().markRead(targetOf(message, selfUserId), message.id);
  }

  const direct = message.channelId === 0;
  const mentioned = message.mentionUserIds.includes(selfUserId);
  // A mention gets the core's `mention` cue even while the conversation is open
  // and focused. The core is the only place that decides whether a cue plays:
  // the master switch, the group switch and the volume live there (`allows()`,
  // `mix_into`), and a second copy of that rule in the UI would drift. Own
  // messages never ring, because they returned above; history pages never
  // reach this mirror, so loading them cannot ring either.
  if (mentioned) {
    mentionCue(Date.now());
  }
  if (!direct && !mentioned) {
    return;
  }
  if (active === key && visible) {
    return;
  }

  // One cue per message: a mention already asked the core for `mention`, so
  // only a plain direct message asks for `directMessage`.
  if (!mentioned) {
    void coreApi.playVoiceSound("directMessage").catch(() => {});
  }

  // The in-app notice is for a focused window with another conversation open.
  // An unfocused window is covered by the core's Windows toast (ADR 0052), and
  // the conversation on screen counts as read.
  const focused = typeof document !== "undefined" && document.hasFocus();
  if (!focused || active === key) {
    return;
  }

  const state = useCoreStore.getState().state;
  const channel = state?.channels.find((item) => item.id === message.channelId);
  const title = direct
    ? message.senderNickname
    : channel
      ? `#${channel.name}`
      : i18n.t("chat.title");
  const preview = message.body.trim() || i18n.t("chat.attachmentOnly");
  const characters = Array.from(preview);
  const excerpt =
    characters.length > 140
      ? `${characters.slice(0, 139).join("")}…`
      : preview;
  const body = `${message.senderNickname}: ${excerpt}`;

  useChatStore.getState().pushNotice({ key, title, body, mention: mentioned });
}

function targetOf(message: MessageView, selfUserId: number) {
  if (message.channelId !== 0) {
    return { kind: "channel" as const, channelId: message.channelId };
  }
  const peer =
    message.senderId === selfUserId ? message.recipientId : message.senderId;
  return { kind: "dm" as const, peerId: peer };
}
