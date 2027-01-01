import { useVirtualizer } from "@tanstack/react-virtual";
import { ArrowDown, Loader2 } from "lucide-react";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useTranslation } from "react-i18next";

import { EmptyState } from "@/components/common/EmptyState";
import { Button } from "@/components/ui/button";
import { coreApi } from "@/core";
import type { ChatTarget, MessageView } from "@/core/api";
import { conversationKey } from "@/lib/chat";
import type { ChatMatch } from "@/lib/chatFind";
import { buildFeedRows, readAnchor, type FeedRow } from "@/lib/chatFeed";
import {
  captureAnchor,
  resolveAnchor,
  type ScrollMemory,
} from "@/lib/chatScroll";
import type { DayLabel } from "@/lib/time";
import { cn } from "@/lib/utils";
import { useChatStore } from "@/store/chatStore";
import { useCoreStore } from "@/store/coreStore";
import { runCoreAction } from "@/store/coreStore";
import { useSettingsStore } from "@/store/settingsStore";

import { MessageItem } from "./MessageItem";

export interface MessageListProps {
  target: ChatTarget;
  canManage: boolean;
  find?: {
    selectedId: number | null;
    hits: ReadonlyMap<number, ChatMatch>;
  } | null;
  onReply?: ((message: MessageView) => void) | undefined;
  /**
   * False while the chat is mounted but hidden behind another tab. The real
   * browser drops the scroll offset of a `display: none` scroller, so the
   * feed captures it when it becomes hidden and restores it when shown.
   */
  active?: boolean;
}

/**
 * Virtualized message feed.
 *
 * Older pages are requested by cursor when the viewport approaches the top;
 * the scroll position is kept stable while a page is prepended. New messages
 * scroll into view only when the reader is already at the bottom or wrote the
 * message themselves.
 *
 * The read anchor is captured once, when the feed opens (see `readAnchor`).
 */
export function MessageList({
  target,
  canManage,
  onReply,
  active = true,
  find = null,
}: MessageListProps) {
  const { t } = useTranslation();
  const key = conversationKey(target);
  const conversation = useChatStore((state) => state.conversations[key]);
  const proxy = useChatStore((state) => state.proxy);
  const ensureLoaded = useChatStore((state) => state.ensureLoaded);
  const loadOlder = useChatStore((state) => state.loadOlder);
  const markRead = useChatStore((state) => state.markRead);
  const state = useCoreStore((store) => store.state);
  const locale = useSettingsStore((store) => store.settings?.locale ?? "ru");
  const selfUserId = state?.selfUserId ?? 0;
  const serverId = state?.server?.id ?? null;
  const unread = state?.unread;

  // The "read up to" anchor is frozen while this conversation is open. The
  // live counter keeps moving as messages are read; following it moved the
  // separator on every message (playtest-1, complaint 7).
  const anchor = useRef<number | null>(null);
  if (anchor.current === null && state) {
    anchor.current = readAnchor(unread, target);
  }
  const lastReadMessageId = anchor.current ?? 0;

  const parentRef = useRef<HTMLDivElement>(null);
  const nearBottom = useRef(true);
  const finding = useRef(false);
  // The floating "to the latest" button (P39): shown once the reader is more
  // than a screen away from the newest message, with a count of messages that
  // arrived meanwhile.
  const [showJump, setShowJump] = useState(false);
  const [jumpCount, setJumpCount] = useState(0);
  // The first paint of a remounted feed must not show the top of the cache
  // while the virtualizer is still estimating row heights (P47). The rows
  // exist and measure, but stay invisible until the restored position has
  // settled for a couple of frames; a brief blank feed is not a jump.
  const [positioned, setPositioned] = useState(false);
  // P31 fallback: when a hide happened before any scroll could be remembered,
  // the raw offset still restores the streams-tab round-trip exactly.
  const savedOffset = useRef<number | null>(null);
  const visible = useRef(active);
  // True while the feed is placing itself at a remembered anchor. Programmatic
  // scrolling must not overwrite the memory it is restoring from.
  const restoring = useRef(false);
  const rememberFrame = useRef(0);
  const restoreFrame = useRef(0);
  const revealFrame = useRef(0);
  const positionedRef = useRef(false);
  const rowsRef = useRef<FeedRow[]>([]);
  const messages = useMemo(
    () => conversation?.messages ?? [],
    [conversation?.messages],
  );
  const messagesById = useMemo(
    () => new Map(messages.map((message) => [message.id, message])),
    [messages],
  );
  const rows = useMemo(
    () => buildFeedRows(messages, lastReadMessageId, locale),
    [messages, lastReadMessageId, locale],
  );
  // An author may have gone offline since writing: `users` holds presence only,
  // the directory `members` keeps the picture and the role colour of everyone
  // known to the server (P45). A live user wins when both know the id; a sender
  // missing from both keeps the neutral name and the initials.
  const authors = useMemo(() => {
    const directory = new Map<
      number,
      { color: string | null; avatarHash: string }
    >();
    for (const member of state?.members ?? []) {
      directory.set(member.id, {
        color: member.color,
        avatarHash: member.avatarHash,
      });
    }
    for (const user of state?.users ?? []) {
      directory.set(user.id, {
        color: user.color,
        avatarHash: user.avatarHash,
      });
    }
    return directory;
  }, [state?.members, state?.users]);
  const newestId = messages.at(-1)?.id ?? 0;
  const oldestMessageId = messages[0]?.id ?? 0;
  rowsRef.current = rows;

  // eslint-disable-next-line react-hooks/incompatible-library -- TanStack Virtual owns its memoization.
  const virtualizer = useVirtualizer({
    count: rows.length,
    getScrollElement: () => parentRef.current,
    estimateSize: () => 84,
    overscan: 10,
    getItemKey: (index) => rows[index]?.key ?? index,
  });
  // The feed is remounted per conversation, but the virtualizer object changes
  // on every render of this instance. The callbacks below talk to the latest
  // one through a ref, so their identity stays stable across renders.
  const virtualizerRef = useRef(virtualizer);
  virtualizerRef.current = virtualizer;

  // The tab switch commits `display: none` after this render, so the last
  // visible offset has to be read here, before the browser drops it. Scrolling
  // itself is remembered continuously; this is only the P31 fallback.
  if (active !== visible.current) {
    const element = parentRef.current;
    if (!active && element && element.clientHeight > 0) {
      savedOffset.current = element.scrollTop;
    }
    visible.current = active;
  }

  /** The position this conversation was left at, if any. */
  const readMemory = useCallback(
    (): ScrollMemory | null => useChatStore.getState().scroll[key] ?? null,
    [key],
  );

  /** Stores the current reading position without triggering a render. */
  const rememberNow = useCallback(() => {
    const element = parentRef.current;
    // After a server change the conversation is gone with the cache: do not
    // resurrect a position for a feed that belonged to the old server. A
    // pending frame must also not read a `display: none` scroller: it reports
    // zero height and a zero offset.
    if (
      !element ||
      element.clientHeight === 0 ||
      finding.current ||
      restoring.current ||
      !useChatStore.getState().conversations[key]?.loaded
    ) {
      return;
    }
    const memory = captureAnchor(
      rowsRef.current,
      virtualizerRef.current.getVirtualItems(),
      element.scrollTop,
      nearBottom.current,
    );
    if (memory) {
      useChatStore.getState().rememberScroll(key, memory);
    }
  }, [key]);

  const scrollToBottom = useCallback(() => {
    const count = rowsRef.current.length;
    if (count === 0) {
      return;
    }
    nearBottom.current = true;
    restoring.current = false;
    cancelAnimationFrame(restoreFrame.current);
    // An explicit "bottom" is a position too: a reader who left the feed at
    // its lower edge wants the messages that arrived meanwhile.
    useChatStore
      .getState()
      .rememberScroll(key, { anchorId: 0, offsetPx: 0, atBottom: true });
    virtualizerRef.current.scrollToIndex(count - 1, { align: "end" });
    restoreFrame.current = requestAnimationFrame(() => {
      restoreFrame.current = 0;
      if (nearBottom.current) {
        virtualizerRef.current.scrollToIndex(count - 1, { align: "end" });
      }
    });
  }, [key]);

  /**
   * The floating button: go to the newest message now, without smooth
   * scrolling (smooth makes a long jump look like a lost position). A stale
   * cache reloads its first page on the way, as any other forced move does.
   */
  const jumpToLatest = useCallback(() => {
    setShowJump(false);
    setJumpCount(0);
    scrollToBottom();
    // scrollToBottom already set nearBottom, so onScroll sees no transition.
    if (active && !document.hidden && newestId > 0) {
      void markRead(target, newestId);
    }
    if (conversation?.stale) {
      void ensureLoaded(target);
    }
  }, [active, conversation?.stale, ensureLoaded, markRead, newestId, scrollToBottom, target]);

  // Own one cancellable retry loop while row heights settle. scrollToIndex
  // retries on its own and can undo a newer find jump or an exact offset.
  const placeRow = useCallback((index: number, offset: number | "center") => {
    cancelAnimationFrame(restoreFrame.current);
    restoring.current = true;
    let attempts = 0;
    let quiet = 0;
    const settle = () => {
      const node = parentRef.current;
      const list = virtualizerRef.current;
      if (!node || !visible.current) {
        restoring.current = false;
        return;
      }
      const item = list.getVirtualItems().find((entry) => entry.index === index);
      const position = offset === "center"
        ? list.getOffsetForIndex(index, "center")?.[0]
        : item?.start ?? list.getOffsetForIndex(index, "start")?.[0];
      if (position !== undefined) {
        const target = Math.max(0, position - (offset === "center" ? 0 : offset));
        const settled = Math.abs(node.scrollTop - target) <= 1;
        if (!settled) node.scrollTop = target;
        quiet = item && settled ? quiet + 1 : 0;
      }
      attempts += 1;
      if (attempts >= 20 || quiet >= 2) {
        restoring.current = false;
        return;
      }
      restoreFrame.current = requestAnimationFrame(settle);
    };
    settle();
  }, []);

  /**
   * Reveals the feed once the first placement has stopped moving. Estimated
   * row heights are replaced by measured ones over a few frames, which shifts
   * every row below a measured one; showing that correction is the jump P47
   * reports. The hidden rows still lay out and measure, so this wait is short.
   */
  const revealWhenSettled = useCallback(() => {
    if (positionedRef.current) {
      return;
    }
    cancelAnimationFrame(revealFrame.current);
    let attempts = 0;
    let quiet = 0;
    let lastTop = Number.NaN;
    let lastTotal = Number.NaN;
    const check = () => {
      const element = parentRef.current;
      if (!element) {
        return;
      }
      const top = element.scrollTop;
      const total = virtualizerRef.current.getTotalSize();
      quiet = top === lastTop && total === lastTotal ? quiet + 1 : 0;
      lastTop = top;
      lastTotal = total;
      attempts += 1;
      if (quiet >= 2 || attempts >= 24) {
        positionedRef.current = true;
        setPositioned(true);
        return;
      }
      revealFrame.current = requestAnimationFrame(check);
    };
    revealFrame.current = requestAnimationFrame(check);
  }, []);

  const restore = useCallback(
    (memory: ScrollMemory | null) => {
      if (rowsRef.current.length === 0) {
        return;
      }
      const resolved = memory ? resolveAnchor(rowsRef.current, memory) : "bottom";
      if (resolved === "bottom") {
        scrollToBottom();
        return;
      }
      nearBottom.current = false;
      virtualizerRef.current.measure();
      placeRow(resolved.index, resolved.offsetPx);
    },
    [placeRow, scrollToBottom],
  );

  // `display: none` drops the offset of a real browser scroller, and the
  // virtualizer measures a zero-height viewport while the streams tab is open.
  // Restore before paint, then retry for a few frames until the measured rows
  // give the scroller enough height to accept the position (P31).
  const canRestore = Boolean(conversation?.loaded && rows.length > 0);
  useLayoutEffect(() => {
    if (!active || !canRestore) {
      return;
    }
    const element = parentRef.current;
    if (!element) {
      return;
    }
    const memory = readMemory();
    if (memory) {
      savedOffset.current = null;
      restore(memory);
      revealWhenSettled();
      return;
    }
    // A first page that finished while hidden has no captured offset, and a
    // feed that sat at its lower edge should follow messages that arrived in
    // the meantime. Only a scrolled-up feed gets its exact offset back.
    const offset = savedOffset.current;
    if (offset === null) {
      restore(null);
      revealWhenSettled();
      return;
    }
    savedOffset.current = null;
    if (nearBottom.current) {
      restore(null);
      revealWhenSettled();
      return;
    }
    let frame = 0;
    let attempts = 0;
    const restoreOffset = () => {
      element.scrollTop = offset;
      if (Math.abs(element.scrollTop - offset) > 1 && attempts < 20) {
        attempts += 1;
        virtualizerRef.current.measure();
        frame = requestAnimationFrame(restoreOffset);
      }
    };
    restoreOffset();
    revealWhenSettled();
    return () => cancelAnimationFrame(frame);
  }, [active, canRestore, readMemory, restore, revealWhenSettled]);

  // A find jump is temporary. Freeze the normal reading position and keep it
  // out of pagination, read receipts and the conversation's scroll memory.
  const searching = find !== null;
  const selectedId = find?.selectedId;
  const resultIndex = selectedId == null
    ? -1
    : rows.findIndex((row) => row.kind === "message" && row.message.id === selectedId);
  useLayoutEffect(() => {
    if (searching && !finding.current) {
      rememberNow();
      cancelAnimationFrame(restoreFrame.current);
      restoring.current = false;
    }
    if (!searching && finding.current && active && canRestore) {
      restore(readMemory());
    }
    finding.current = searching;
    if (resultIndex < 0) return;
    placeRow(resultIndex, "center");
    return () => {
      cancelAnimationFrame(restoreFrame.current);
      restoring.current = false;
    };
  }, [searching, resultIndex, selectedId, active, canRestore, readMemory, rememberNow, restore, placeRow]);

  const stale = conversation?.stale ?? false;
  useEffect(() => {
    // A hidden chat must not load (and acknowledge) history behind the streams
    // tab. The effect runs again when the tab becomes active (P31).
    if (!active) {
      return;
    }
    // A reconnect marks the cache stale: the open conversation reloads its
    // first page and merges it instead of leaving a silent gap.
    if (stale || !conversation?.loaded) {
      void ensureLoaded(target);
    }
  }, [active, ensureLoaded, key, target, stale, conversation?.loaded]);

  // A read marker only moves while the feed is visible and at its lower edge.
  // Reading history must not clear the unread counter of messages the user has
  // not reached yet; a hidden feed must not clear messages the user has not
  // seen, and returning at the bottom acknowledges what arrived meanwhile.
  const newestBeforeFind = useRef<number | null>(null);
  useEffect(() => {
    if (searching) {
      newestBeforeFind.current ??= newestId;
      return;
    }
    const unchanged = newestBeforeFind.current === newestId;
    newestBeforeFind.current = null;
    if (unchanged || !active || !newestId || !nearBottom.current || document.hidden) {
      return;
    }
    void markRead(target, newestId);
  }, [active, searching, newestId, target, markRead]);

  useEffect(() => {
    const onVisibility = () => {
      if (
        active &&
        !finding.current &&
        !document.hidden &&
        nearBottom.current &&
        newestId > 0
      ) {
        void markRead(target, newestId);
      }
    };
    document.addEventListener("visibilitychange", onVisibility);
    return () => document.removeEventListener("visibilitychange", onVisibility);
  }, [active, markRead, newestId, target]);

  // Auto-scroll on messages that arrive after the page was shown. A hidden
  // feed does not move; the show-time layout effect puts it back or follows
  // the newest row. A reader who is scrolled up keeps their place: the newest
  // row is only followed by someone who was already at the bottom, or by the
  // author of the message. Incoming messages above the reader are counted for
  // the jump button instead. The newest id, not the array length, says what is
  // new: at the 400-message cap one arrival also drops one old row.
  const previousNewestId = useRef(0);
  useEffect(() => {
    const previous = previousNewestId.current;
    previousNewestId.current = newestId;
    if (!newestId || newestId <= previous || previous === 0) {
      return;
    }
    const added = messages.filter((message) => message.id > previous);
    const incoming = added.filter(
      (message) => message.senderId !== selfUserId,
    ).length;
    const own = incoming < added.length;
    if (!active || finding.current) {
      // Keep the count for a reader returning from streams or a search.
      if (!nearBottom.current && incoming > 0) {
        setJumpCount((value) => value + incoming);
      }
      return;
    }
    if ((nearBottom.current || own) && !restoring.current) {
      setShowJump(false);
      setJumpCount(0);
      cancelAnimationFrame(restoreFrame.current);
      restoreFrame.current = requestAnimationFrame(() => {
        restoreFrame.current = 0;
        if (!visible.current || (!own && !nearBottom.current)) return;
        virtualizerRef.current.scrollToIndex(rowsRef.current.length - 1, {
          align: "end",
        });
      });
      return;
    }
    if (!nearBottom.current && incoming > 0) {
      setJumpCount((value) => value + incoming);
    }
  }, [active, messages, selfUserId, newestId]);

  // Trimming the 400-message cache at the top, or prepending an older page,
  // moves every row above the viewport. The stored anchor still names the same
  // message, so it is re-applied at the message's new index. Only a reader who
  // is scrolled up notices; at the bottom the new messages win.
  const previousOldest = useRef(oldestMessageId);
  useLayoutEffect(() => {
    const previous = previousOldest.current;
    previousOldest.current = oldestMessageId;
    if (previous === oldestMessageId) {
      return;
    }
    if (!active || finding.current || !conversation?.loaded || nearBottom.current) {
      return;
    }
    const memory = readMemory();
    if (memory) {
      restore(memory);
    }
  }, [oldestMessageId, active, conversation?.loaded, readMemory, restore]);

  // A width change rewraps messages above the viewport: pixel offsets stop
  // meaning what they meant, the anchored message does not. Re-apply it only
  // for a reader who is not at the bottom.
  useEffect(() => {
    const element = parentRef.current;
    if (!element || typeof ResizeObserver === "undefined") {
      return;
    }
    let width = element.clientWidth;
    let frame = 0;
    const observer = new ResizeObserver(() => {
      const next = element.clientWidth;
      if (Math.abs(next - width) < 1) {
        return;
      }
      width = next;
      if (!active || finding.current || nearBottom.current) {
        return;
      }
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        const memory = readMemory();
        if (!finding.current && memory && !memory.atBottom) restore(memory);
      });
    });
    observer.observe(element);
    return () => {
      observer.disconnect();
      cancelAnimationFrame(frame);
    };
  }, [active, conversation?.loaded, readMemory, restore]);

  // The last scroll before a click can still be waiting for its frame when the
  // conversation unmounts. Layout cleanup still sees the attached scroller.
  useLayoutEffect(() => {
    return () => {
      cancelAnimationFrame(rememberFrame.current);
      cancelAnimationFrame(restoreFrame.current);
      cancelAnimationFrame(revealFrame.current);
      rememberNow();
    };
  }, [rememberNow]);

  const rememberSoon = useCallback(() => {
    if (rememberFrame.current !== 0) {
      return;
    }
    rememberFrame.current = requestAnimationFrame(() => {
      rememberFrame.current = 0;
      rememberNow();
    });
  }, [rememberNow]);

  const onScroll = useCallback(() => {
    const element = parentRef.current;
    if (!element || !active || finding.current || restoring.current) {
      return;
    }
    const distanceToBottom =
      element.scrollHeight - element.scrollTop - element.clientHeight;
    const wasNearBottom = nearBottom.current;
    nearBottom.current = distanceToBottom < 120;
    // The button appears only after a full screen of history is above the
    // viewport, and disappears once the reader is back at the lower edge.
    if (distanceToBottom > element.clientHeight) {
      setShowJump(true);
    } else if (distanceToBottom < 120) {
      setShowJump(false);
      setJumpCount(0);
    }
    if (
      active &&
      !wasNearBottom &&
      nearBottom.current &&
      newestId > 0 &&
      !document.hidden
    ) {
      void markRead(target, newestId);
    }
    // A frame of programmatic scrolling belongs to a restore, not to a new
    // position: storing it would overwrite the anchor being restored.
    if (conversation?.loaded) {
      rememberSoon();
    }
    if (element.scrollTop < 100 && conversation?.hasMore && !conversation.loading) {
      // Capture before the page is prepended; the trim effect then places the
      // same message back where it was instead of guessing with scrollHeight.
      rememberNow();
      void loadOlder(target);
    }
  }, [
    active,
    conversation?.hasMore,
    conversation?.loading,
    conversation?.loaded,
    loadOlder,
    target,
    newestId,
    markRead,
    rememberNow,
    rememberSoon,
  ]);

  if (!conversation) {
    return <MessageSkeleton label={t("chat.loadingSkeleton")} />;
  }

  if (conversation.error && messages.length === 0) {
    const title =
      conversation.error === "access"
        ? t("chat.errorAccess")
        : conversation.error === "unreachable"
          ? t("chat.errorUnreachable")
          : t("chat.errorLoad");
    return (
      <div
        className="flex flex-1 flex-col items-center justify-center gap-2 p-6 text-center"
        data-testid="chat-error"
        data-error={conversation.error}
      >
        <p className="text-[13px] font-medium text-foreground">{title}</p>
        <p className="text-[12px] text-muted">{t("chat.errorHint")}</p>
        <Button size="sm" onClick={() => void ensureLoaded(target)}>
          {t("chat.retry")}
        </Button>
      </div>
    );
  }

  if (!conversation.loaded && messages.length === 0) {
    return <MessageSkeleton label={t("chat.loadingSkeleton")} />;
  }

  if (conversation.loaded && messages.length === 0) {
    return (
      <EmptyState
        className="flex-1"
        title={t("chat.emptyConversationTitle")}
      />
    );
  }

  return (
    <div className="relative flex min-h-0 flex-1 flex-col">
      <div
        ref={parentRef}
        onScroll={onScroll}
        tabIndex={0}
        role="region"
        aria-label={t("chat.messagesLabel")}
        className="chat-surface flex min-h-0 flex-1 flex-col overflow-y-auto bg-background select-text focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-accent"
        data-testid="message-list"
        data-conversation={key}
      >
        {conversation.loading && messages.length > 0 ? (
          <div className="flex items-center justify-center gap-1.5 py-2 text-[11px] text-faint">
            <Loader2 className="size-3 animate-spin" aria-hidden />
            {t("chat.loadingOlder")}
          </div>
        ) : null}
        <div
          data-testid="message-column"
          className={cn(
            "relative mt-auto w-full shrink-0",
            // Keep layout and measurement, skip the visible correction.
            !positioned && "invisible",
          )}
          style={{ height: `${virtualizer.getTotalSize()}px` }}
        >
          {virtualizer.getVirtualItems().map((item) => {
            const row = rows[item.index];
            if (!row) {
              return null;
            }
            const author =
              row.kind === "message"
                ? authors.get(row.message.senderId)
                : undefined;
            return (
              <div
                key={item.key}
                data-index={item.index}
                ref={virtualizer.measureElement}
                aria-current={item.index === resultIndex || undefined}
                className={cn(
                  "absolute left-0 top-0 w-full",
                  row.kind === "message" && find?.hits.has(row.message.id) &&
                    (item.index === resultIndex
                      ? "bg-accent/15 shadow-[inset_3px_0_0_0_var(--accent)]"
                      : "bg-accent/5"),
                )}
                style={{ transform: `translateY(${item.start}px)` }}
              >
                {row.kind === "date" ? (
                  <DaySeparator label={row.label} />
                ) : row.kind === "new" ? (
                  <FeedSeparator tone="accent" text={t("chat.newMessages")} />
                ) : (
                  <MessageItem
                    message={row.message}
                    continued={row.continued}
                    selfUserId={selfUserId}
                    authorColor={author?.color ?? null}
                    authorAvatarHash={author?.avatarHash ?? ""}
                    serverId={serverId}
                    proxy={proxy}
                    canManage={canManage}
                    onReply={onReply}
                    replyOriginal={
                      row.message.reply
                        ? messagesById.get(row.message.reply.messageId)
                        : undefined
                    }
                    onEdit={(messageId, body) =>
                      runCoreAction(() => coreApi.editMessage(messageId, body))
                    }
                    onDelete={async (messageId) => {
                      await runCoreAction(() =>
                        coreApi.deleteMessage(messageId),
                      );
                    }}
                  />
                )}
              </div>
            );
          })}
        </div>
      </div>
      {/* The button sits right after the feed in DOM order, so Tab reaches it
          after the message list; it fades instead of unmounting (P39). */}
      <Button
        hidden={searching}
        type="button"
        size={jumpCount > 0 ? "sm" : "icon"}
        variant="secondary"
        aria-label={t("chat.jumpLatest")}
        aria-hidden={!showJump}
        tabIndex={showJump ? 0 : -1}
        data-testid="chat-jump-latest"
        data-visible={showJump ? "true" : "false"}
        onClick={jumpToLatest}
        className={cn(
          "absolute bottom-3 right-3 z-10 h-8 rounded-full border-border/80 bg-surface/95 shadow-panel backdrop-blur-sm transition-opacity duration-150",
          showJump ? "opacity-100" : "pointer-events-none opacity-0",
        )}
      >
        <ArrowDown className="size-4" aria-hidden />
        {jumpCount > 0 ? (
          <span
            data-testid="chat-jump-count"
            className="text-[11px] font-medium leading-none"
          >
            {t("chat.jumpNew", { count: jumpCount })}
          </span>
        ) : null}
      </Button>
    </div>
  );
}

/**
 * One separator in the feed: a date, or the unread boundary. The date is quiet
 * neutral text between two lines; only the unread boundary takes the accent.
 */
function FeedSeparator({
  text,
  tone = "neutral",
}: {
  text: string;
  tone?: "neutral" | "accent";
}) {
  const accent = tone === "accent";
  return (
    <div
      role="separator"
      aria-label={text}
      data-testid={accent ? "new-messages-line" : "date-separator"}
      className="flex items-center gap-2 px-3 py-2"
    >
      <span
        aria-hidden
        className={cn("h-px flex-1", accent ? "bg-accent/40" : "bg-border")}
      />
      <span
        className={cn(
          "shrink-0 text-[11px] font-medium leading-none",
          accent ? "text-accent" : "text-faint",
        )}
      >
        {text}
      </span>
      <span
        aria-hidden
        className={cn("h-px flex-1", accent ? "bg-accent/40" : "bg-border")}
      />
    </div>
  );
}

function MessageSkeleton({ label }: { label: string }) {
  return (
    <div
      className="flex flex-1 flex-col gap-3 p-3"
      data-testid="message-skeleton"
      aria-busy="true"
    >
      {[0, 1, 2].map((row) => (
        <div key={row} className="flex animate-pulse gap-2.5" aria-hidden>
          <div className="size-7 shrink-0 rounded-lg bg-active" />
          <div className="flex-1 space-y-1.5 pt-0.5">
            <div className="h-2 w-24 rounded-full bg-active" />
            <div className="h-2 w-3/4 rounded-full bg-active/80" />
            <div className="h-2 w-1/2 rounded-full bg-active/60" />
          </div>
        </div>
      ))}
      <p className="sr-only">{label}</p>
    </div>
  );
}

function DaySeparator({ label }: { label: DayLabel }) {
  const { t } = useTranslation();
  let text: string;
  if (label.kind === "date") {
    text = label.text;
  } else {
    text = label.kind === "today" ? t("chat.today") : t("chat.yesterday");
  }
  return <FeedSeparator text={text} />;
}
