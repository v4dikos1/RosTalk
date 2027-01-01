import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { CoreEvent, CoreState, MessageView } from "@/core/api";
import { DEFAULT_SETTINGS } from "@/lib/settings";
import { fixtureState } from "@/mock/fixtures";
import { useChatStore } from "@/store/chatStore";
import { useCoreStore } from "@/store/coreStore";
import { useSettingsStore } from "@/store/settingsStore";
import { useTypingStore } from "@/store/typingStore";

import { startChatMirror } from "./chatMirror";

const mocks = vi.hoisted(() => ({
  subscribe: vi.fn(),
  chatProxy: vi.fn(),
  markRead: vi.fn(),
  playVoiceSound: vi.fn(),
  setChatFocus: vi.fn(),
}));

vi.mock("@/core", () => ({ coreApi: mocks }));

function message(id: number): MessageView {
  return {
    id,
    channelId: 1,
    senderId: 2,
    recipientId: 0,
    senderNickname: "Anya",
    body: `message ${id}`,
    createdAtUnixMs: 1_700_000_000_000 + id,
    editedAtUnixMs: 0,
    attachments: [],
    mentionUserIds: [],
  };
}

function seedConversation() {
  useChatStore.setState({
    conversations: {
      "channel:1": {
        key: "channel:1",
        target: { kind: "channel", channelId: 1 },
        messages: [message(1), message(2)],
        nextCursor: "",
        hasMore: false,
        loaded: true,
        loading: false,
        error: null,
        stale: false,
      },
    },
  });
}

function snapshot(activeServerId: string): CoreEvent {
  const payload: CoreState = {
    ...structuredClone(fixtureState),
    activeServerId,
  };
  return { type: "snapshot", payload };
}

function reset(activeServerId: string | null): CoreEvent {
  return {
    type: "delta",
    payload: {
      type: "reset",
      payload: {
        servers: [],
        activeServerId,
        profile: structuredClone(fixtureState.profile),
        error: null,
        protocolVersion: 1,
        clientVersion: "0.1.0",
      },
    },
  };
}

/** Saves cue settings into the mirror the way the settings screen does. */
function cueSettings(sounds: Partial<(typeof DEFAULT_SETTINGS)["voice"]["sounds"]>) {
  useSettingsStore.setState({
    settings: {
      ...structuredClone(DEFAULT_SETTINGS),
      voice: {
        ...DEFAULT_SETTINGS.voice,
        sounds: { ...DEFAULT_SETTINGS.voice.sounds, ...sounds },
      },
    },
  });
}

describe("chat mirror", () => {
  let listener: (event: CoreEvent) => void;

  beforeEach(() => {
    mocks.subscribe.mockReset();
    mocks.chatProxy.mockReset();
    mocks.markRead.mockReset();
    mocks.playVoiceSound.mockReset();
    mocks.setChatFocus.mockReset();
    mocks.chatProxy.mockResolvedValue({
      baseUrl: "http://127.0.0.1:9",
      token: "proxy",
    });
    mocks.subscribe.mockImplementation((callback: (event: CoreEvent) => void) => {
      listener = callback;
      return () => {};
    });
    mocks.markRead.mockResolvedValue(undefined);
    mocks.playVoiceSound.mockResolvedValue(undefined);
    mocks.setChatFocus.mockResolvedValue(undefined);
    useCoreStore.setState({
      state: structuredClone(fixtureState),
      hydrated: true,
      pending: [],
    });
    useChatStore.setState({
      conversations: {},
      activeKey: null,
      proxy: null,
      notices: [],
    });
    // A missing settings object means the defaults: sounds enabled.
    useSettingsStore.setState({ settings: null });
    useTypingStore.getState().reset();
    // jsdom has no window focus; the in-app notice requires it (P39).
    vi.spyOn(document, "hasFocus").mockReturnValue(true);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("keeps conversations but marks them stale on a reset of the same server", () => {
    const stop = startChatMirror();
    listener(snapshot("server-a"));
    seedConversation();

    listener(reset("server-a"));

    const conversations = useChatStore.getState().conversations;
    expect(conversations["channel:1"]?.messages.map((item) => item.id)).toEqual([
      1, 2,
    ]);
    expect(conversations["channel:1"]?.stale).toBe(true);
    stop();
  });

  it("drops the cache when the reset points at another server", () => {
    const stop = startChatMirror();
    listener(snapshot("server-a"));
    seedConversation();

    listener(reset("server-b"));

    expect(useChatStore.getState().conversations).toEqual({});
    stop();
  });

  it("drops the cache when a snapshot arrives from another server", () => {
    const stop = startChatMirror();
    listener(snapshot("server-a"));
    seedConversation();

    listener(snapshot("server-b"));

    expect(useChatStore.getState().conversations).toEqual({});
    stop();
  });

  it("drops the cache when the same address is a different server", () => {
    const stop = startChatMirror();
    listener(snapshot("192.168.0.13:7443"));
    seedConversation();

    const other = snapshot("192.168.0.13:7443");
    if (other.type === "snapshot") {
      other.payload = {
        ...other.payload,
        server: { ...other.payload.server!, id: "another-server" },
      };
    }
    listener(other);

    // The bookmark id is host:port, so a server re-provisioned on the same
    // address must still be recognised as a different conversation space.
    expect(useChatStore.getState().conversations).toEqual({});
    stop();
  });

  it("keeps the cache and marks it stale on a snapshot of the same server", () => {
    const stop = startChatMirror();
    listener(snapshot("server-a"));
    seedConversation();

    listener(snapshot("server-a"));

    const conversation = useChatStore.getState().conversations["channel:1"];
    expect(conversation?.messages.map((item) => item.id)).toEqual([1, 2]);
    expect(conversation?.stale).toBe(true);
    stop();
  });

  it("never creates a web notification", () => {
    const construct = vi.fn();
    class FakeNotification {
      static permission: NotificationPermission = "granted";
      static requestPermission = vi.fn(async () => "granted" as NotificationPermission);
      constructor(...args: unknown[]) {
        construct(...args);
      }
    }
    vi.stubGlobal("Notification", FakeNotification);

    const stop = startChatMirror();
    listener(snapshot("server-a"));
    listener({
      type: "delta",
      payload: {
        type: "messageCreated",
        payload: {
          ...message(7),
          channelId: 0,
          recipientId: 1,
          mentionUserIds: [],
        },
      },
    });

    expect(mocks.playVoiceSound).toHaveBeenCalledWith("directMessage");
    expect(construct).not.toHaveBeenCalled();
    expect(FakeNotification.requestPermission).not.toHaveBeenCalled();
    // The focused window still gets the in-app notice.
    expect(useChatStore.getState().notices).toHaveLength(1);
    stop();
  });

  it("shows an in-app notice only while the window is focused", () => {
    const stop = startChatMirror();
    listener(snapshot("server-a"));

    vi.mocked(document.hasFocus).mockReturnValue(false);
    listener(created({ id: 20, mentionUserIds: [1] }));
    expect(useChatStore.getState().notices).toHaveLength(0);

    vi.mocked(document.hasFocus).mockReturnValue(true);
    listener(created({ id: 21, mentionUserIds: [1] }));
    expect(useChatStore.getState().notices).toHaveLength(1);
    expect(useChatStore.getState().notices[0]?.key).toBe("channel:1");

    // The conversation on screen counts as read: another notice is noise.
    useChatStore.getState().setActive("channel:1");
    listener(created({ id: 22, mentionUserIds: [1] }));
    expect(useChatStore.getState().notices).toHaveLength(1);
    stop();
  });

  it("reports the active conversation to the core", () => {
    useChatStore.getState().setActive("channel:1");
    expect(mocks.setChatFocus).toHaveBeenLastCalledWith({
      kind: "channel",
      channelId: 1,
    });

    useChatStore.getState().setActive("dm:2");
    expect(mocks.setChatFocus).toHaveBeenLastCalledWith({
      kind: "dm",
      peerId: 2,
    });

    useChatStore.getState().setActive(null);
    expect(mocks.setChatFocus).toHaveBeenLastCalledWith(null);
  });

  function created(overrides: Partial<MessageView>): CoreEvent {
    return {
      type: "delta",
      payload: {
        type: "messageCreated",
        payload: { ...message(9), ...overrides },
      },
    };
  }

  it("asks the core for the mention cue once per message even with a repeated tag", () => {
    const stop = startChatMirror();
    listener(snapshot("server-a"));
    listener(created({ mentionUserIds: [1, 1] }));

    expect(mocks.playVoiceSound).toHaveBeenCalledTimes(1);
    expect(mocks.playVoiceSound).toHaveBeenCalledWith("mention");
    expect(useChatStore.getState().notices).toHaveLength(1);
    expect(useChatStore.getState().notices[0]?.mention).toBe(true);
    stop();
  });

  it("still asks for the cue when the saved switches are off, because the core decides", () => {
    // The UI has no say here: the master switch, the group switches and the
    // volume live in the core (`allows()`, `mix_into`). A second rule in the
    // UI would drift from the settings window.
    cueSettings({ enabled: false, messages: false, mentions: false });
    const stop = startChatMirror();
    listener(snapshot("server-a"));
    listener(created({ mentionUserIds: [1] }));

    expect(mocks.playVoiceSound).toHaveBeenCalledWith("mention");
    // Only the sound is the core's business; the mention still reaches the
    // in-app notice.
    expect(useChatStore.getState().notices).toHaveLength(1);
    expect(useChatStore.getState().notices[0]?.mention).toBe(true);
    stop();
  });

  it("uses the core cue for a plain DM and the mention cue for a tag", () => {
    const stop = startChatMirror();
    listener(snapshot("server-a"));

    listener(created({ id: 8, channelId: 0, recipientId: 1, mentionUserIds: [] }));
    expect(mocks.playVoiceSound).toHaveBeenCalledWith("directMessage");
    expect(mocks.playVoiceSound).toHaveBeenCalledTimes(1);

    mocks.playVoiceSound.mockClear();
    listener(created({ id: 9, mentionUserIds: [1] }));
    expect(mocks.playVoiceSound).toHaveBeenCalledTimes(1);
    expect(mocks.playVoiceSound).toHaveBeenCalledWith("mention");
    stop();
  });

  it("chimes once for a burst of three mentions within a second", () => {
    const stop = startChatMirror();
    listener(snapshot("server-a"));
    listener(created({ id: 10, mentionUserIds: [1] }));
    listener(created({ id: 11, mentionUserIds: [1] }));
    listener(created({ id: 12, mentionUserIds: [1] }));

    expect(mocks.playVoiceSound).toHaveBeenCalledTimes(1);
    expect(mocks.playVoiceSound).toHaveBeenCalledWith("mention");
    stop();
  });

  it("chimes again for a mention after switching to another server", () => {
    const now = vi.spyOn(Date, "now").mockReturnValue(1_000);
    const stop = startChatMirror();
    try {
      listener(snapshot("server-a"));
      listener(created({ id: 30, mentionUserIds: [1] }));
      expect(mocks.playVoiceSound).toHaveBeenCalledTimes(1);

      listener(snapshot("server-b"));
      listener(created({ id: 31, mentionUserIds: [1] }));
      expect(mocks.playVoiceSound).toHaveBeenCalledTimes(2);
    } finally {
      stop();
      now.mockRestore();
    }
  });

  it("keeps an emoji whole when truncating a long notice preview", () => {
    const stop = startChatMirror();
    try {
      listener(snapshot("server-a"));
      const body = `${"a".repeat(138)}😀${"b".repeat(10)}`;
      listener(created({ id: 40, body, mentionUserIds: [1] }));

      expect(useChatStore.getState().notices[0]?.body).toBe(
        `Anya: ${"a".repeat(138)}😀…`,
      );
    } finally {
      stop();
    }
  });

  it("stops polling the core for proxy coordinates after the mirror is torn down", async () => {
    vi.useFakeTimers();
    try {
      mocks.chatProxy.mockResolvedValue(null);
      const stop = startChatMirror();
      await vi.advanceTimersByTimeAsync(0);
      expect(mocks.chatProxy).toHaveBeenCalledTimes(1);

      stop();
      await vi.advanceTimersByTimeAsync(2_000);
      expect(mocks.chatProxy).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("cancels proxy retries on disconnected and reconnecting deltas", async () => {
    vi.useFakeTimers();
    try {
      for (const connection of ["disconnected", "reconnecting"] as const) {
        mocks.chatProxy.mockReset();
        mocks.chatProxy.mockResolvedValue(null);
        useChatStore.setState({ proxy: null });
        const stop = startChatMirror();
        await vi.advanceTimersByTimeAsync(0);
        expect(mocks.chatProxy).toHaveBeenCalledTimes(1);

        listener({
          type: "delta",
          payload: {
            type: "connection",
            payload: { connection, reconnect: null, error: null },
          },
        });
        await vi.advanceTimersByTimeAsync(2_000);
        expect(mocks.chatProxy).toHaveBeenCalledTimes(1);
        expect(useChatStore.getState().proxy).toBeNull();
        stop();
      }
    } finally {
      vi.useRealTimers();
    }
  });

  it("ignores a proxy reply that arrives after the connection drops", async () => {
    for (const connection of ["disconnected", "reconnecting"] as const) {
      mocks.chatProxy.mockReset();
      let resolveProxy!: (proxy: { baseUrl: string; token: string }) => void;
      mocks.chatProxy.mockReturnValueOnce(
        new Promise((resolve) => {
          resolveProxy = resolve;
        }),
      );
      useChatStore.setState({ proxy: null });
      const stop = startChatMirror();
      expect(mocks.chatProxy).toHaveBeenCalledTimes(1);

      listener({
        type: "delta",
        payload: {
          type: "connection",
          payload: { connection, reconnect: null, error: null },
        },
      });
      resolveProxy({ baseUrl: "http://127.0.0.1:9", token: "stale" });
      for (let tick = 0; tick < 4; tick += 1) {
        await Promise.resolve();
      }

      expect(useChatStore.getState().proxy).toBeNull();
      stop();
    }
  });

  it("refreshes proxy coordinates again after the connection returns", async () => {
    vi.useFakeTimers();
    try {
      const proxy = { baseUrl: "http://127.0.0.1:9", token: "fresh" };
      mocks.chatProxy.mockReset();
      mocks.chatProxy
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce(proxy);
      useChatStore.setState({ proxy: null });
      const stop = startChatMirror();
      await vi.advanceTimersByTimeAsync(0);
      expect(mocks.chatProxy).toHaveBeenCalledTimes(1);

      listener({
        type: "delta",
        payload: {
          type: "connection",
          payload: { connection: "disconnected", reconnect: null, error: null },
        },
      });
      listener({
        type: "delta",
        payload: {
          type: "connection",
          payload: { connection: "connected", reconnect: null, error: null },
        },
      });
      await vi.advanceTimersByTimeAsync(0);

      expect(mocks.chatProxy).toHaveBeenCalledTimes(2);
      expect(useChatStore.getState().proxy).toEqual(proxy);
      stop();
    } finally {
      vi.useRealTimers();
    }
  });

  it("cancels proxy retries when a reset arrives", async () => {
    vi.useFakeTimers();
    try {
      mocks.chatProxy.mockResolvedValue(null);
      useChatStore.setState({ proxy: null });
      const stop = startChatMirror();
      await vi.advanceTimersByTimeAsync(0);
      expect(mocks.chatProxy).toHaveBeenCalledTimes(1);

      listener(reset("server-a"));
      await vi.advanceTimersByTimeAsync(2_000);
      expect(mocks.chatProxy).toHaveBeenCalledTimes(1);
      expect(useChatStore.getState().proxy).toBeNull();
      stop();
    } finally {
      vi.useRealTimers();
    }
  });

  it("ignores a proxy reply that arrives after a reset", async () => {
    mocks.chatProxy.mockReset();
    let resolveProxy!: (proxy: { baseUrl: string; token: string }) => void;
    mocks.chatProxy.mockReturnValueOnce(
      new Promise((resolve) => {
        resolveProxy = resolve;
      }),
    );
    useChatStore.setState({ proxy: null });
    const stop = startChatMirror();
    expect(mocks.chatProxy).toHaveBeenCalledTimes(1);

    listener(reset("server-a"));
    resolveProxy({ baseUrl: "http://127.0.0.1:9", token: "stale" });
    for (let tick = 0; tick < 4; tick += 1) {
      await Promise.resolve();
    }

    expect(useChatStore.getState().proxy).toBeNull();
    stop();
  });

  it("chimes for a mention even while the conversation is open and focused", () => {
    const stop = startChatMirror();
    listener(snapshot("server-a"));
    useChatStore.getState().setActive("channel:1");
    listener(created({ mentionUserIds: [1] }));

    expect(mocks.playVoiceSound).toHaveBeenCalledWith("mention");
    expect(mocks.markRead).toHaveBeenCalledWith(
      { kind: "channel", channelId: 1 },
      9,
    );
    expect(useChatStore.getState().notices).toHaveLength(0);
    stop();
  });

  it("does not notify a third participant of the same message", () => {
    const stop = startChatMirror();
    listener(snapshot("server-a"));
    listener(created({ mentionUserIds: [4] }));

    expect(mocks.playVoiceSound).not.toHaveBeenCalled();
    expect(useChatStore.getState().notices).toHaveLength(0);
    stop();
  });

  it("does not chime for the author's own mention", () => {
    cueSettings({ enabled: true, volume: 100 });
    const stop = startChatMirror();
    listener(snapshot("server-a"));
    listener(created({ senderId: 1, mentionUserIds: [1] }));

    expect(mocks.playVoiceSound).not.toHaveBeenCalled();
    expect(useChatStore.getState().notices).toHaveLength(0);
    stop();
  });

  it("does not chime for an edited message with a new mention", () => {
    const stop = startChatMirror();
    listener(snapshot("server-a"));
    listener({
      type: "delta",
      payload: {
        type: "messageUpdated",
        payload: { ...message(9), editedAtUnixMs: 1_700_000_000_100, mentionUserIds: [1] },
      },
    });

    expect(mocks.playVoiceSound).not.toHaveBeenCalled();
    stop();
  });

  it("stays silent for a snapshot, because history does not pass the mirror", () => {
    const stop = startChatMirror();
    listener(snapshot("server-a"));
    listener(snapshot("server-a"));

    expect(mocks.playVoiceSound).not.toHaveBeenCalled();
    stop();
  });

  it("applies typing and clears it on a message, a leave and a reset", () => {
    const stop = startChatMirror();
    listener(snapshot("server-a"));

    const typing = (userId: number): CoreEvent => ({
      type: "delta",
      payload: {
        type: "typingUpdated",
        payload: {
          userId,
          channelId: 1,
          peerUserId: 0,
          typing: true,
          expiresInMs: 6000,
        },
      },
    });

    listener(typing(2));
    expect(useTypingStore.getState().typists["channel:1"]?.[2]).toBeDefined();

    listener({
      type: "delta",
      payload: { type: "messageCreated", payload: message(3) },
    });
    expect(useTypingStore.getState().typists["channel:1"]?.[2]).toBeUndefined();

    listener(typing(3));
    listener({
      type: "delta",
      payload: { type: "userLeft", payload: { userId: 3 } },
    });
    expect(useTypingStore.getState().typists["channel:1"]?.[3]).toBeUndefined();

    listener(typing(4));
    listener(reset("server-a"));
    expect(useTypingStore.getState().typists).toEqual({});
    stop();
  });
});
