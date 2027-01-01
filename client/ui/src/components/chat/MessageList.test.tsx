import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { vi } from "vitest";

import { TooltipProvider } from "@/components/ui/tooltip";
import { coreApi } from "@/core";
import type { MessageView } from "@/core/api";
import { i18n } from "@/i18n";
import type { ScrollMemory } from "@/lib/chatScroll";
import { fixtureState } from "@/mock/fixtures";
import { useAppStore } from "@/store/appStore";
import { useChatStore } from "@/store/chatStore";
import { useCoreStore } from "@/store/coreStore";

import { ChatPanel } from "./ChatPanel";
import { MessageList } from "./MessageList";

// TanStack Virtual measures DOM nodes; jsdom has no layout. The mock returns
// every item so the test exercises the real MessageItem tree.
const virtualizer = vi.hoisted(() => ({
  scrollToIndex: vi.fn(),
}));

vi.mock("@tanstack/react-virtual", () => ({
  useVirtualizer: ({ count }: { count: number }) => ({
    getTotalSize: () => count * 80,
    getVirtualItems: () =>
      Array.from({ length: count }, (_, index) => ({
        index,
        key: index,
        start: index * 80,
      })),
    getOffsetForIndex: (index: number, align: string) =>
      [index * 80 - (align === "center" ? 60 : 0), align],
    measureElement: () => {},
    measure: () => {},
    scrollToIndex: virtualizer.scrollToIndex,
    // The emoji picker in the message toolbar mounts its own virtualizer and
    // resets its offset when the query changes (P39).
    scrollToOffset: vi.fn(),
  }),
}));

const originalMarkRead = useChatStore.getState().markRead;
const originalEnsureLoaded = useChatStore.getState().ensureLoaded;

beforeEach(() => {
  // A remembered position is conversation state like the cache: every test
  // starts with a clean one, otherwise an unmount capture leaks into the next
  // feed and it opens at a stale anchor.
  useChatStore.setState({ scroll: {} });
});

afterEach(() => {
  // These tests replace store actions to observe read receipts and reloads;
  // leaving them replaced made the file order-dependent (R2-5).
  useChatStore.setState({
    markRead: originalMarkRead,
    ensureLoaded: originalEnsureLoaded,
  });
});

function message(
  id: number,
  body: string,
  createdAtUnixMs = 1_700_000_000_000 + id,
): MessageView {
  return {
    id,
    channelId: 1,
    senderId: 2,
    recipientId: 0,
    senderNickname: "Anya",
    body,
    createdAtUnixMs,
    editedAtUnixMs: 0,
    attachments: [],
    mentionUserIds: [],
  };
}

function loadMessages(messages: MessageView[]) {
  useChatStore.setState({
    conversations: {
      "channel:1": {
        key: "channel:1",
        target: { kind: "channel", channelId: 1 },
        messages,
        nextCursor: "",
        hasMore: false,
        loaded: true,
        loading: false,
        error: null,
        stale: false,
      },
    },
    activeKey: "channel:1",
    proxy: null,
    notices: [],
  });
}

const channelTarget = { kind: "channel" as const, channelId: 1 };

/** A loaded conversation for the two scroll describes below. */
function conversationOf(messages: MessageView[]) {
  return {
    "channel:1": {
      key: "channel:1" as const,
      target: channelTarget,
      messages,
      nextCursor: "",
      hasMore: false,
      loaded: true,
      loading: false,
      error: null,
      stale: false,
    },
  };
}

function seedScroll(messages: MessageView[], scroll?: ScrollMemory) {
  useChatStore.setState({
    conversations: conversationOf(messages),
    activeKey: "channel:1",
    proxy: null,
    notices: [],
    scroll: scroll ? { "channel:1": scroll } : {},
  });
}

function setScrollMessages(messages: MessageView[]) {
  useChatStore.setState({ conversations: conversationOf(messages) });
}

/** jsdom has no layout; the feed only needs a scrollable box. */
function giveGeometry() {
  const list = screen.getByTestId("message-list");
  Object.defineProperty(list, "scrollHeight", {
    value: 2000,
    configurable: true,
  });
  Object.defineProperty(list, "clientHeight", {
    value: 200,
    configurable: true,
  });
  return list;
}

async function flushFrames(times = 3) {
  await act(async () => {
    for (let index = 0; index < times; index += 1) {
      await new Promise<void>((resolve) => {
        requestAnimationFrame(() => resolve());
      });
    }
  });
}

describe("MessageList", () => {
  it("keeps the unsaved edit after the server rejects it", async () => {
    useCoreStore.setState({ state: { ...fixtureState, selfUserId: 1 } });
    loadMessages([{ ...message(1, "original"), senderId: 1 }]);
    const edit = vi.spyOn(coreApi, "editMessage").mockRejectedValueOnce(new Error("offline"));
    try {
      render(<MessageList target={channelTarget} canManage={false} />);
      fireEvent.click(screen.getByTestId("message-edit"));
      const input = screen.getByTestId("message-edit-input");
      fireEvent.change(input, { target: { value: "revised" } });
      await act(async () => {
        fireEvent.keyDown(input, { key: "Enter" });
      });
      expect(edit).toHaveBeenCalledWith(1, "revised");
      expect(screen.queryByTestId("message-edit-input")).toHaveValue("revised");
      fireEvent.keyDown(input, { key: "Enter" });
      await waitFor(() => expect(screen.queryByTestId("message-edit-input")).toBeNull());
    } finally {
      edit.mockRestore();
      useCoreStore.getState().setActionError(null);
    }
  });

  it("renders messages and keeps HTML in the body inert", () => {
    const messages = [
      message(1, "hello **world**"),
      message(2, '<img src=x onerror="alert(1)"><script>alert(2)</script>'),
    ];
    useChatStore.setState({
      conversations: {
        "channel:1": {
          key: "channel:1",
          target: { kind: "channel", channelId: 1 },
          messages,
          nextCursor: "",
          hasMore: false,
          loaded: true,
          loading: false,
          error: null,
          stale: false,
        },
      },
      activeKey: "channel:1",
      proxy: null,
      notices: [],
    });

    const { container } = render(
      <MessageList
        target={{ kind: "channel", channelId: 1 }}
        canManage={false}
      />,
    );

    expect(screen.getAllByTestId("message")).toHaveLength(2);
    expect(container.querySelector("strong")?.textContent).toBe("world");
    expect(container.querySelector("script")).toBeNull();
    expect(container.querySelector("img")).toBeNull();
    expect(screen.getByText(/<img src=x/)).toBeInTheDocument();
    // Chat text opts back into selection inside the otherwise inert chrome.
    expect(screen.getByTestId("message-list")).toHaveClass("select-text");
  });

  it("hides the avatar and name on a continuation row", () => {
    loadMessages([message(1, "one"), message(2, "two")]);
    render(
      <MessageList
        target={{ kind: "channel", channelId: 1 }}
        canManage={false}
      />,
    );

    const rows = screen.getAllByTestId("message");
    expect(rows).toHaveLength(2);
    expect(within(rows[0] as HTMLElement).getByText("Anya")).toBeInTheDocument();
    expect(within(rows[1] as HTMLElement).queryByText("Anya")).toBeNull();
    // The continuation keeps only the hover time in the avatar gutter.
    expect(within(rows[1] as HTMLElement).queryByTestId("avatar-image")).toBeNull();
  });

  it("draws the directory picture of an offline author and initials for an unknown sender", () => {
    const HASH = "d".repeat(64);
    // Марина (id 11) is offline in the fixture directory: she is absent from
    // `users`, so only `members` carries her picture (P45).
    const state = structuredClone(fixtureState);
    state.selfUserId = 1;
    const marina = state.members.find((member) => member.id === 11);
    if (!marina) {
      throw new Error("fixture member is missing");
    }
    marina.avatarHash = HASH;
    marina.color = "#8ab4f8";
    useCoreStore.setState({ state });

    const unknown = {
      ...message(2, "from nobody"),
      senderId: 99,
      senderNickname: "Ghost",
    };
    const offline = {
      ...message(1, "while offline"),
      senderId: 11,
      senderNickname: "Марина",
    };
    loadMessages([offline, unknown]);
    useChatStore.setState({
      proxy: { baseUrl: "http://127.0.0.1:7777", token: "test-token" },
    });

    render(
      <MessageList
        target={{ kind: "channel", channelId: 1 }}
        canManage={false}
      />,
    );

    const [offlineRow, unknownRow] = screen.getAllByTestId("message");

    // The offline author keeps the picture and the role colour of the
    // directory row, resolved from `members` after `users` has no match.
    // Radix only mounts the `<img>` once the picture loads, which jsdom never
    // does, so the hash that builds its URL is the observable evidence.
    const offlineAvatar = offlineRow!.querySelector("[data-avatar-hash]");
    expect(offlineAvatar).toHaveAttribute("data-avatar-hash", HASH);
    expect(
      within(offlineRow!).getByTestId("message-author-offline"),
    ).toHaveAttribute("style", expect.stringContaining("#8ab4f8"));

    // An id in neither list keeps the existing initials fallback.
    expect(unknownRow!.querySelector("[data-avatar-hash]")).toBeNull();
    expect(within(unknownRow!).getByText("GH")).toBeInTheDocument();
  });

  it("does not mark a new message read while the reader is scrolled up", async () => {
    const markRead = vi.fn().mockResolvedValue(undefined);
    const messages = [message(1, "one"), message(2, "two")];
    useChatStore.setState({
      conversations: {
        "channel:1": {
          key: "channel:1",
          target: { kind: "channel", channelId: 1 },
          messages,
          nextCursor: "",
          hasMore: false,
          loaded: true,
          loading: false,
          error: null,
          stale: false,
        },
      },
      activeKey: "channel:1",
      proxy: null,
      notices: [],
      markRead,
    });

    render(
      <MessageList
        target={{ kind: "channel", channelId: 1 }}
        canManage={false}
      />,
    );
    const list = screen.getByTestId("message-list");
    Object.defineProperty(list, "scrollHeight", { value: 1000, configurable: true });
    Object.defineProperty(list, "clientHeight", { value: 100, configurable: true });
    await waitFor(() => expect(markRead).toHaveBeenCalled());
    markRead.mockClear();

    list.scrollTop = 0;
    fireEvent.scroll(list);
    act(() => {
      useChatStore.getState().applyMessage(message(3, "three"), 2);
    });

    expect(markRead).not.toHaveBeenCalled();
  });

  it("does not mark read a message that arrived while the chat was hidden", async () => {
    const markRead = vi.fn().mockResolvedValue(undefined);
    useChatStore.setState({
      conversations: {
        "channel:1": {
          key: "channel:1",
          target: { kind: "channel", channelId: 1 },
          messages: [message(1, "one"), message(2, "two")],
          nextCursor: "",
          hasMore: false,
          loaded: true,
          loading: false,
          error: null,
          stale: false,
        },
      },
      activeKey: null,
      proxy: null,
      notices: [],
      markRead,
    });

    const target = { kind: "channel" as const, channelId: 1 };
    const { rerender } = render(
      <MessageList target={target} canManage={false} active={false} />,
    );
    act(() => {
      useChatStore.getState().applyMessage(message(3, "three"), 2);
    });
    // The feed is behind the streams tab: the message is not seen yet.
    expect(markRead).not.toHaveBeenCalled();

    rerender(<MessageList target={target} canManage={false} active />);
    await waitFor(() =>
      expect(markRead).toHaveBeenCalledWith(
        { kind: "channel", channelId: 1 },
        3,
      ),
    );
  });

  it("scrolls to the newest row only after a page that arrived hidden is shown", async () => {
    const target = { kind: "channel" as const, channelId: 1 };
    useChatStore.setState({
      conversations: {
        "channel:1": {
          key: "channel:1",
          target,
          messages: [],
          nextCursor: "",
          hasMore: false,
          loaded: false,
          loading: true,
          error: null,
          stale: false,
        },
      },
      activeKey: null,
      proxy: null,
      notices: [],
    });
    virtualizer.scrollToIndex.mockClear();
    const flushFrame = () =>
      act(
        () =>
          new Promise<void>((resolve) => {
            requestAnimationFrame(() => resolve());
          }),
      );

    const { rerender } = render(
      <MessageList target={target} canManage={false} active={false} />,
    );
    expect(screen.getByTestId("message-skeleton")).toBeInTheDocument();
    await flushFrame();
    expect(virtualizer.scrollToIndex).not.toHaveBeenCalled();

    // The first page finishes while the chat is still behind the streams tab.
    act(() => {
      useChatStore.setState({
        conversations: {
          "channel:1": {
            key: "channel:1",
            target,
            messages: [message(1, "one"), message(2, "two")],
            nextCursor: "",
            hasMore: false,
            loaded: true,
            loading: false,
            error: null,
            stale: false,
          },
        },
      });
    });
    await flushFrame();
    await flushFrame();
    expect(virtualizer.scrollToIndex).not.toHaveBeenCalled();

    rerender(<MessageList target={target} canManage={false} active />);
    await waitFor(() =>
      expect(virtualizer.scrollToIndex).toHaveBeenCalled(),
    );
    const call = virtualizer.scrollToIndex.mock.calls.at(-1);
    // Date separator plus two messages: the newest row is the last index.
    expect(call?.[0]).toBe(2);
    expect(call?.[1]).toEqual({ align: "end" });
  });

  it("shows the empty state once an empty page is loaded", () => {
    useChatStore.setState({
      conversations: {
        "channel:1": {
          key: "channel:1",
          target: { kind: "channel", channelId: 1 },
          messages: [],
          nextCursor: "",
          hasMore: false,
          loaded: true,
          loading: false,
          error: null,
          stale: false,
        },
      },
      activeKey: "channel:1",
      proxy: null,
      notices: [],
    });
    render(
      <MessageList
        target={{ kind: "channel", channelId: 1 }}
        canManage={false}
      />,
    );
    expect(screen.queryByTestId("message-list")).toBeNull();
    expect(screen.getByText("Здесь пока пусто")).toBeInTheDocument();
  });

  it("inserts day separators between messages from different days", () => {
    const now = Date.now();
    const yesterday = new Date();
    yesterday.setDate(yesterday.getDate() - 1);
    yesterday.setHours(12, 0, 0, 0);
    loadMessages([
      message(1, "old", yesterday.getTime()),
      message(2, "new", now),
    ]);
    render(
      <MessageList
        target={{ kind: "channel", channelId: 1 }}
        canManage={false}
      />,
    );
    expect(screen.getAllByTestId("date-separator")).toHaveLength(2);
    expect(screen.getByText("Сегодня")).toBeInTheDocument();
    expect(screen.getByText("Вчера")).toBeInTheDocument();
    // The date is quiet neutral text between two lines (stage P9).
    expect(screen.getByText("Сегодня").className).toContain("text-faint");
    expect(screen.getByText("Сегодня").className).not.toContain("rounded-full");
  });

  it("marks a mention with an ember rule and keeps the role colour in the name", () => {
    const mentioned = {
      ...message(1, "привет"),
      mentionUserIds: [1],
    };
    loadMessages([mentioned]);
    useCoreStore.setState({
      state: { ...structuredClone(fixtureState), selfUserId: 1 },
    });
    render(
      <MessageList
        target={{ kind: "channel", channelId: 1 }}
        canManage={false}
      />,
    );

    const row = screen.getByTestId("message");
    expect(row.className).toContain("inset_2px_0_0_0_var(--accent)");
    expect(row.className).not.toContain("bg-danger");

    // Stage P9: the role colour is drawn in the nickname, not in a shield icon.
    const author = screen.getByText("Anya");
    expect(author.className).toContain("text-foreground");
    expect(author.getAttribute("style")).toContain("color-mix");
  });

  it("marks the first unread message with a new-messages line", () => {
    const state = structuredClone(fixtureState);
    state.unread = [
      {
        channelId: 1,
        peerUserId: 0,
        unread: 1,
        mentions: 0,
        lastReadMessageId: 1,
        peerNickname: "",
        lastMessageId: 2,
      },
    ];
    useCoreStore.setState({ state });
    loadMessages([message(1, "read"), message(2, "unread")]);
    render(
      <MessageList
        target={{ kind: "channel", channelId: 1 }}
        canManage={false}
      />,
    );
    expect(screen.getByTestId("new-messages-line")).toBeInTheDocument();
    expect(screen.getAllByTestId("message")).toHaveLength(2);

    const line = screen.getByTestId("new-messages-line");
    const pill = within(line).getByText("Новые сообщения");
    expect(line.className).not.toContain("uppercase");
    expect(line.className).not.toContain("danger");
    expect(pill.className).toContain("text-accent");
  });

  it("lets the feed use the full pane width with inner padding", () => {
    loadMessages([message(1, "one")]);
    render(
      <MessageList
        target={{ kind: "channel", channelId: 1 }}
        canManage={false}
      />,
    );

    // P8: the 860 px column left empty space on a wide desktop window and made
    // long messages wrap early. The feed now fills the pane; its own rows keep
    // the inner padding (px-3) and the composer is full width too.
    const column = screen.getByTestId("message-column");
    expect(column.className).toContain("w-full");
    expect(column.className).not.toContain("max-w-[860px]");
    expect(column.className).not.toContain("mx-auto");
  });

  it("lets a moderator delete someone else's message but not edit it", () => {
    useCoreStore.setState({
      state: { ...structuredClone(fixtureState), selfUserId: 1 },
    });
    loadMessages([message(2, "someone else")]);
    render(
      <MessageList
        target={{ kind: "channel", channelId: 1 }}
        canManage
      />,
    );

    // manage_messages moderates and deletes; editing another user's message is
    // not allowed, because an edit would be shown as that user's words.
    expect(screen.queryByTestId("message-edit")).toBeNull();
    expect(screen.getByTestId("message-delete")).toBeInTheDocument();
  });

  it("lets the author edit and delete their own message", () => {
    useCoreStore.setState({
      state: { ...structuredClone(fixtureState), selfUserId: 2 },
    });
    loadMessages([message(2, "mine")]);
    render(
      <MessageList
        target={{ kind: "channel", channelId: 1 }}
        canManage={false}
      />,
    );

    expect(screen.getByTestId("message-edit")).toBeInTheDocument();
    expect(screen.getByTestId("message-delete")).toBeInTheDocument();
  });

  it("keeps the unread separator at the message that was unread on open", () => {
    const state = structuredClone(fixtureState);
    state.selfUserId = 1;
    state.unread = [
      {
        channelId: 1,
        peerUserId: 0,
        unread: 1,
        mentions: 0,
        lastReadMessageId: 1,
        peerNickname: "",
        lastMessageId: 2,
      },
    ];
    useCoreStore.setState({ state });
    loadMessages([message(1, "read"), message(2, "unread")]);
    render(
      <MessageList
        target={{ kind: "channel", channelId: 1 }}
        canManage={false}
      />,
    );

    const firstAfterSeparator = () =>
      screen
        .getByTestId("new-messages-line")
        .parentElement?.nextElementSibling?.querySelector("[data-message-id]")
        ?.getAttribute("data-message-id");
    expect(firstAfterSeparator()).toBe("2");

    // The server advances the read marker as the feed shows messages. The
    // separator is anchored to the moment the conversation was opened, so it
    // must not jump down on every delivered message and read receipt.
    for (const [id, lastRead] of [
      [3, 2],
      [4, 3],
      [5, 4],
    ] as const) {
      act(() => {
        useChatStore.getState().applyMessage(message(id, `next ${id}`), 2);
      });
      act(() => {
        useCoreStore.setState({
          state: {
            ...useCoreStore.getState().state!,
            unread: [
              {
                channelId: 1,
                peerUserId: 0,
                unread: 2,
                mentions: 0,
                lastReadMessageId: lastRead,
                peerNickname: "",
                lastMessageId: id + 1,
              },
            ],
          },
        });
      });
      expect(firstAfterSeparator()).toBe("2");
    }
  });

  it("does not create an unread separator for messages that arrive while reading", () => {
    const state = structuredClone(fixtureState);
    state.selfUserId = 1;
    state.unread = [
      {
        channelId: 1,
        peerUserId: 0,
        unread: 0,
        mentions: 0,
        lastReadMessageId: 2,
        peerNickname: "",
        lastMessageId: 2,
      },
    ];
    useCoreStore.setState({ state });
    loadMessages([message(1, "read"), message(2, "also read")]);
    render(
      <MessageList
        target={{ kind: "channel", channelId: 1 }}
        canManage={false}
      />,
    );
    expect(screen.queryByTestId("new-messages-line")).toBeNull();

    act(() => {
      for (const id of [3, 4, 5]) {
        useChatStore.getState().applyMessage(message(id, `next ${id}`), 2);
      }
    });

    // The reader is at the bottom, so these messages are read as they land;
    // nothing was unread when the conversation opened.
    expect(screen.queryByTestId("new-messages-line")).toBeNull();
  });

  it("shows the reason a history load failed and lets the reader retry", async () => {
    const ensureLoaded = vi.fn().mockResolvedValue(undefined);
    useChatStore.setState({
      conversations: {
        "channel:1": {
          key: "channel:1",
          target: { kind: "channel", channelId: 1 },
          messages: [],
          nextCursor: "",
          hasMore: false,
          loaded: false,
          loading: false,
          error: "access",
          stale: true,
        },
      },
      activeKey: "channel:1",
      proxy: null,
      notices: [],
      ensureLoaded,
    });
    render(
      <MessageList
        target={{ kind: "channel", channelId: 1 }}
        canManage={false}
      />,
    );

    const screenBox = screen.getByTestId("chat-error");
    expect(screenBox).toHaveAttribute("data-error", "access");
    expect(within(screenBox).getByText("Нет доступа к каналу")).toBeInTheDocument();

    // The panel retried once on mount; the button must retry again.
    ensureLoaded.mockClear();
    fireEvent.click(within(screenBox).getByRole("button", { name: "Повторить" }));
    await waitFor(() => expect(ensureLoaded).toHaveBeenCalledTimes(1));
  });

  it("renders video and audio with a player and archives as downloads", () => {
    // Regression for complaint 13: video used to be rejected at upload, and
    // even a stored one had no player in the message.
    const media = message(1, "");
    media.attachments = [
      {
        id: 5,
        fileName: "clip.mp4",
        contentType: "video/mp4",
        sizeBytes: 5_000_000,
        width: 0,
        height: 0,
        image: false,
      },
      {
        id: 6,
        fileName: "voice.ogg",
        contentType: "audio/ogg",
        sizeBytes: 200_000,
        width: 0,
        height: 0,
        image: false,
      },
      {
        id: 7,
        fileName: "pack.zip",
        contentType: "application/zip",
        sizeBytes: 3_000_000,
        width: 0,
        height: 0,
        image: false,
      },
    ];
    loadMessages([media]);
    useChatStore.setState({
      proxy: { baseUrl: "http://127.0.0.1:9", token: "proxy" },
    });

    render(
      <MessageList
        target={{ kind: "channel", channelId: 1 }}
        canManage={false}
      />,
    );

    const video = screen.getByTestId("attachment-video");
    expect(video.tagName).toBe("VIDEO");
    expect(video).toHaveAttribute("controls");
    expect(video).toHaveAttribute("preload", "metadata");
    expect(video).toHaveAttribute(
      "src",
      "http://127.0.0.1:9/chat/attachments/5?pt=proxy",
    );

    const audio = screen.getByTestId("attachment-audio");
    expect(audio.tagName).toBe("AUDIO");
    expect(audio).toHaveAttribute("controls");
    expect(audio).toHaveAttribute("preload", "metadata");

    // Archives are never a player: they stay a download link.
    expect(screen.getByTestId("attachment-file")).toHaveAttribute(
      "download",
      "pack.zip",
    );
    expect(screen.queryByTestId("attachment-image")).toBeNull();
  });
});

describe("MessageList scroll memory", () => {
  const target = channelTarget;
  const seed = seedScroll;
  const setMessages = setScrollMessages;

  beforeEach(() => {
    virtualizer.scrollToIndex.mockClear();
    useChatStore.setState({ scroll: {} });
    // Incoming messages come from user 2; the previous tests leave the core
    // store with a different self id, which would make message 2 "own".
    useCoreStore.setState({
      state: { ...structuredClone(fixtureState), selfUserId: 1 },
    });
  });

  it("restores the reading position when the conversation is reopened", async () => {
    seed(
      [1, 2, 3, 4, 5, 6, 7, 8].map((id) => message(id, `m${id}`)),
      { anchorId: 5, offsetPx: 10, atBottom: false },
    );
    render(<MessageList target={target} canManage={false} />);
    const list = giveGeometry();
    await flushFrames();

    // Date separator at 0, messages 1..8 at 1..8: message 5 is index 5.
    expect(virtualizer.scrollToIndex).not.toHaveBeenCalled();
    // 400 px start minus the remembered 10 px screenshot of the old layout.
    expect(list.scrollTop).toBe(390);
  });

  it("opens at the newest message when the reader left it at the bottom", async () => {
    seed([1, 2, 3].map((id) => message(id, `m${id}`)), {
      anchorId: 0,
      offsetPx: 0,
      atBottom: true,
    });
    render(<MessageList target={target} canManage={false} />);
    giveGeometry();
    await flushFrames();

    const call = virtualizer.scrollToIndex.mock.calls.at(-1);
    expect(call?.[0]).toBe(3);
    expect(call?.[1]).toEqual({ align: "end" });
  });

  it("keeps the anchor when the cache trims old rows", async () => {
    seed(
      [1, 2, 3, 4, 5].map((id) => message(id, `m${id}`)),
      { anchorId: 4, offsetPx: 0, atBottom: false },
    );
    render(<MessageList target={target} canManage={false} />);
    giveGeometry();
    await flushFrames();
    virtualizer.scrollToIndex.mockClear();

    // Message 1 is trimmed; the reader was looking at message 4, which is now
    // one row higher but must stay in place.
    act(() => {
      setMessages([2, 3, 4, 5, 6].map((id) => message(id, `m${id}`)));
    });
    await flushFrames();

    expect(screen.getByTestId("message-list").scrollTop).toBe(3 * 80);
  });

  it("a new message while scrolled up does not move the feed", async () => {
    seed([1, 2, 3].map((id) => message(id, `m${id}`)));
    render(<MessageList target={target} canManage={false} />);
    const list = giveGeometry();
    await flushFrames();
    // The initial open scrolls to the newest row; that is not the subject.
    virtualizer.scrollToIndex.mockClear();

    list.scrollTop = 0;
    fireEvent.scroll(list);
    await flushFrames(1);
    act(() => {
      useChatStore.getState().applyMessage(message(4, "m4"), 1);
    });
    await flushFrames();

    expect(virtualizer.scrollToIndex).not.toHaveBeenCalled();
  });

  it("forgets the position after a server change", async () => {
    // The cleared store makes the feed ask for a first page; without the stub
    // the mock core would load its fixture conversation over the seeded one
    // and move the feed for a reason this test does not measure.
    useChatStore.setState({ ensureLoaded: vi.fn().mockResolvedValue(undefined) });
    seed(
      [1, 2, 3].map((id) => message(id, `m${id}`)),
      { anchorId: 2, offsetPx: 0, atBottom: false },
    );
    render(<MessageList target={target} canManage={false} />);
    giveGeometry();
    await flushFrames();

    act(() => {
      useChatStore.getState().clear();
    });
    expect(useChatStore.getState().scroll).toEqual({});
    expect(screen.queryByTestId("message-list")).toBeNull();

    // The same conversation on the new server has no memory: newest message.
    seed([1, 2, 3].map((id) => message(id, `m${id}`)));
    await flushFrames();

    const call = virtualizer.scrollToIndex.mock.calls.at(-1);
    expect(call?.[0]).toBe(3);
    expect(call?.[1]).toEqual({ align: "end" });
  });
});

describe("MessageList jump to latest", () => {
  beforeEach(() => {
    virtualizer.scrollToIndex.mockClear();
    useChatStore.setState({ scroll: {} });
    useCoreStore.setState({
      state: { ...structuredClone(fixtureState), selfUserId: 1 },
    });
  });

  /** Renders three messages, then leaves the reader one screen above the end. */
  async function renderScrolledUp() {
    seedScroll([1, 2, 3].map((id) => message(id, `m${id}`)));
    render(<MessageList target={channelTarget} canManage={false} />);
    const list = giveGeometry();
    await flushFrames();
    // The opening scroll is not the subject of these tests.
    virtualizer.scrollToIndex.mockClear();
    list.scrollTop = 0;
    fireEvent.scroll(list);
    await flushFrames(1);
    return list;
  }

  it("acknowledges unread arrivals when jumping to the latest message", async () => {
    const markRead = vi.fn().mockResolvedValue(undefined);
    useChatStore.setState({ markRead });
    const list = await renderScrolledUp();
    markRead.mockClear();
    act(() => useChatStore.getState().applyMessage(message(4, "new"), 1));
    expect(markRead).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId("chat-jump-latest"));
    list.scrollTop = 1800;
    fireEvent.scroll(list);
    expect(markRead).toHaveBeenCalledExactlyOnceWith(channelTarget, 4);
  });

  it("lets a manual scroll up supersede a queued follow of a new message", async () => {
    seedScroll([1, 2, 3].map((id) => message(id, "text")));
    render(<MessageList target={channelTarget} canManage={false} />);
    const list = giveGeometry();
    await flushFrames();
    virtualizer.scrollToIndex.mockClear();
    act(() => useChatStore.getState().applyMessage(message(4, "new"), 1));
    list.scrollTop = 300;
    fireEvent.scroll(list);
    await flushFrames();
    expect(virtualizer.scrollToIndex).not.toHaveBeenCalled();
  });

  it("shows the jump button only after scrolling up a screen", async () => {
    seedScroll([1, 2, 3].map((id) => message(id, `m${id}`)));
    render(<MessageList target={channelTarget} canManage={false} />);
    const list = giveGeometry();
    await flushFrames();
    const button = screen.getByTestId("chat-jump-latest");

    expect(button).toHaveAttribute("data-visible", "false");
    expect(button).toHaveAttribute("aria-hidden", "true");
    expect(button.tabIndex).toBe(-1);

    // 1800 px from the bottom is more than the 200 px viewport.
    list.scrollTop = 0;
    fireEvent.scroll(list);
    expect(button).toHaveAttribute("data-visible", "true");
    expect(button).toHaveAttribute("aria-hidden", "false");
    expect(button.tabIndex).toBe(0);

    // Back at the lower edge: the button disappears again.
    list.scrollTop = 1800;
    fireEvent.scroll(list);
    expect(button).toHaveAttribute("data-visible", "false");
  });

  it("counts messages that arrive while away and ignores own", async () => {
    await renderScrolledUp();

    act(() => {
      useChatStore.getState().applyMessage(message(4, "m4"), 1);
    });
    expect(screen.getByTestId("chat-jump-count")).toHaveTextContent("1 новое");

    act(() => {
      useChatStore.getState().applyMessage(message(5, "m5"), 1);
    });
    expect(screen.getByTestId("chat-jump-count")).toHaveTextContent("2 новых");

    // The reader's own message is not news; the feed follows it instead.
    act(() => {
      useChatStore
        .getState()
        .applyMessage({ ...message(6, "mine"), senderId: 1 }, 1);
    });
    expect(screen.queryByTestId("chat-jump-count")).toBeNull();
    expect(screen.getByTestId("chat-jump-latest")).toHaveAttribute(
      "data-visible",
      "false",
    );
  });

  it("jump scrolls to the newest message and hides the button", async () => {
    await renderScrolledUp();
    act(() => {
      useChatStore.getState().applyMessage(message(4, "m4"), 1);
    });
    expect(screen.getByTestId("chat-jump-count")).toBeInTheDocument();
    virtualizer.scrollToIndex.mockClear();

    fireEvent.click(screen.getByTestId("chat-jump-latest"));
    await flushFrames(1);

    // Date separator plus messages 1..4: the newest row is index 4.
    const call = virtualizer.scrollToIndex.mock.calls.at(-1);
    expect(call?.[0]).toBe(4);
    expect(call?.[1]).toEqual({ align: "end" });
    expect(screen.getByTestId("chat-jump-latest")).toHaveAttribute(
      "data-visible",
      "false",
    );
    expect(screen.queryByTestId("chat-jump-count")).toBeNull();

    // The jump set the feed near-bottom: the next message follows it.
    virtualizer.scrollToIndex.mockClear();
    act(() => {
      useChatStore.getState().applyMessage(message(5, "m5"), 1);
    });
    await flushFrames(1);
    expect(virtualizer.scrollToIndex).toHaveBeenCalledWith(5, {
      align: "end",
    });
  });

  it("reloads a stale conversation when jumping", async () => {
    const ensureLoaded = vi.fn().mockResolvedValue(undefined);
    const messages = [1, 2, 3].map((id) => message(id, `m${id}`));
    seedScroll(messages);
    useChatStore.setState({
      conversations: {
        "channel:1": { ...conversationOf(messages)["channel:1"], stale: true },
      },
      ensureLoaded,
    });

    render(<MessageList target={channelTarget} canManage={false} />);
    const list = giveGeometry();
    await flushFrames();
    list.scrollTop = 0;
    fireEvent.scroll(list);
    ensureLoaded.mockClear();

    fireEvent.click(screen.getByTestId("chat-jump-latest"));

    expect(ensureLoaded).toHaveBeenCalledWith(channelTarget);
  });

  it("does not show the button at the bottom", async () => {
    seedScroll([1, 2, 3].map((id) => message(id, `m${id}`)));
    render(<MessageList target={channelTarget} canManage={false} />);
    const list = giveGeometry();
    await flushFrames();

    list.scrollTop = 1800;
    fireEvent.scroll(list);
    expect(screen.getByTestId("chat-jump-latest")).toHaveAttribute(
      "data-visible",
      "false",
    );
    expect(screen.queryByTestId("chat-jump-count")).toBeNull();
  });
});

describe("Find in loaded chat", () => {
  const shortcut = { ctrlKey: true, key: "а", code: "KeyF" };
  const input = () => within(screen.getByRole("search")).getByRole("textbox");
  const status = () => within(screen.getByRole("search")).getByRole("status");
  const originalLoadOlder = useChatStore.getState().loadOlder;

  beforeEach(() => {
    useCoreStore.setState({ state: { ...fixtureState, unread: [] } });
    useChatStore.setState({
      markRead: vi.fn().mockResolvedValue(undefined),
      loadOlder: vi.fn().mockResolvedValue(undefined),
    });
    seedScroll([message(2, "two"), message(3, "three"), message(4, "two too")]);
  });

  afterEach(() => {
    useChatStore.setState({ loadOlder: originalLoadOlder });
    useAppStore.getState().closeSettings();
  });

  it("cycles across separators, ignores auto-follow and restores the reading anchor", async () => {
    const rows = Array.from({ length: 25 }, (_, i) => message(i + 1, i % 12 ? "x" : "word"));
    const conversation = conversationOf(rows)["channel:1"];
    useChatStore.setState({
      conversations: { "channel:1": { ...conversation, hasMore: true } },
    });
    useCoreStore.setState({
      state: { ...fixtureState, unread: [{
        channelId: 1, peerUserId: 0, unread: 10, mentions: 0,
        lastMessageId: 25, lastReadMessageId: 15,
        peerNickname: "",
      }] },
    });
    render(<ChatPanel target={channelTarget} />, { wrapper: TooltipProvider });
    const list = giveGeometry();
    await flushFrames();
    list.scrollTop = 422;
    fireEvent.scroll(list);
    list.focus();
    fireEvent.keyDown(list, shortcut);
    expect(input()).toHaveFocus();
    fireEvent.change(input(), { target: { value: "Word" } });
    expect(list.scrollTop).toBe(1 * 80 - 60);
    list.scrollTop = 0;
    fireEvent.scroll(list);
    expect(useChatStore.getState().loadOlder).not.toHaveBeenCalled();
    fireEvent.keyDown(input(), { key: "Enter", shiftKey: true });
    expect(list.scrollTop).toBe(26 * 80 - 60);
    fireEvent.keyDown(input(), { key: "Enter" });
    expect(list.scrollTop).toBe(1 * 80 - 60);
    virtualizer.scrollToIndex.mockClear();
    act(() => useChatStore.getState().applyMessage({ ...message(26, "mine"), senderId: 1 }, 1));
    await flushFrames();
    expect(virtualizer.scrollToIndex).not.toHaveBeenCalled();
    fireEvent.keyDown(input(), { key: "Escape" });
    await flushFrames();
    expect(list).toHaveFocus();
    expect(list.scrollTop).toBe(422);
    expect(useChatStore.getState().markRead).toHaveBeenCalledTimes(1);
  });

  it("follows the selected id through a prepend, edits and deletion", () => {
    render(<ChatPanel target={channelTarget} />, { wrapper: TooltipProvider });
    const trigger = screen.getByRole("button", { name: /Ctrl\+F/ });
    fireEvent.click(trigger);
    fireEvent.change(input(), { target: { value: "two" } });
    const next = within(screen.getByRole("search")).getByRole("button", {
      name: i18n.t("chat.find.next"),
    });
    fireEvent.click(next);
    expect(status()).toHaveTextContent(i18n.t("chat.find.position", { number: 2, total: 2 }));
    act(() => useChatStore.getState().applyMessage(message(1, "two"), 1));
    expect(status()).toHaveTextContent(i18n.t("chat.find.position", { number: 3, total: 3 }));
    expect(screen.getByTestId("message-list").scrollTop).toBe(4 * 80 - 60);
    act(() => useChatStore.getState().applyMessage(message(4, "gone"), 1));
    expect(status()).toHaveTextContent(i18n.t("chat.find.position", { number: 1, total: 2 }));
    for (const messageId of [1, 2]) {
      act(() => useChatStore.getState().removeMessage({
        channelId: 1, senderId: 2, recipientId: 0, messageId,
      }, 1));
    }
    expect(status()).toHaveTextContent(i18n.t("chat.find.none"));
    expect(next).toBeDisabled();
    fireEvent.keyDown(input(), { key: "Escape" });
    expect(screen.getByRole("button", { name: /Ctrl\+F/ })).toHaveFocus();
    expect(useChatStore.getState().markRead).toHaveBeenCalledTimes(1);
  });

  it("does not take shortcuts from settings, dialogs, editors, other panes or hidden chat", () => {
    seedScroll([{ ...message(2, "edit"), senderId: 1 }]);
    const { rerender } = render(<ChatPanel target={channelTarget} />, {
      wrapper: TooltipProvider,
    });
    const list = screen.getByTestId("message-list");
    expect(fireEvent.keyDown(document.body, shortcut)).toBe(true);
    expect(fireEvent.keyDown(screen.getByTestId("chat-input"), shortcut)).toBe(true);
    fireEvent.click(screen.getByTestId("message-edit"));
    expect(fireEvent.keyDown(screen.getByTestId("message-edit-input"), shortcut)).toBe(true);
    useAppStore.getState().openSettings();
    expect(fireEvent.keyDown(list, shortcut)).toBe(true);
    useAppStore.getState().closeSettings();
    rerender(<><ChatPanel target={channelTarget} /><div role="dialog" /></>);
    expect(fireEvent.keyDown(screen.getByTestId("message-list"), shortcut)).toBe(true);
    rerender(<ChatPanel target={channelTarget} active={false} />);
    expect(fireEvent.keyDown(screen.getByTestId("message-list"), shortcut)).toBe(true);
    expect(screen.queryByRole("search")).toBeNull();
  });

  it("clears local search on access loss, disconnect and tab changes", () => {
    const { rerender } = render(<ChatPanel target={channelTarget} />, {
      wrapper: TooltipProvider,
    });
    for (const change of ["permissions", "connection", "tab"]) {
      fireEvent.keyDown(screen.getByTestId("message-list"), shortcut);
      expect(input()).toHaveValue("");
      fireEvent.change(input(), { target: { value: "two" } });
      if (change === "tab") {
        rerender(<ChatPanel target={channelTarget} active={false} />);
      } else {
        act(() => useCoreStore.setState({ state: {
          ...fixtureState,
          ...(change === "permissions" ? { permissions: null } : { connection: "reconnecting" as const }),
        } }));
      }
      expect(screen.queryByRole("search")).toBeNull();
      act(() => useCoreStore.setState({ state: fixtureState }));
      rerender(<ChatPanel target={channelTarget} />);
      expect(screen.queryByRole("search")).toBeNull();
    }
  });

  it("highlights literal text without changing markup or links", () => {
    const payload = "<img onerror=alert(1)>";
    const row = message(2, `🐈 **bold** @Anya ${payload} https://example.invalid`);
    seedScroll([{ ...row, mentionUserIds: [2] }]);
    const { container } = render(<ChatPanel target={channelTarget} />, { wrapper: TooltipProvider });
    fireEvent.keyDown(screen.getByTestId("message-list"), shortcut);
    fireEvent.change(input(), { target: { value: payload } });
    expect(container.querySelector("mark")).toHaveTextContent(payload);
    expect(container.querySelector("[onerror]")).toBeNull();
    expect(container.querySelector("strong")).toHaveTextContent("bold");
    expect(container.querySelector("[data-mention-id]")).toHaveTextContent("@Anya");
    expect(container.querySelector("a")).toHaveAttribute("href", "https://example.invalid");
  });
});
