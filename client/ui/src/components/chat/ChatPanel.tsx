import { ChevronDown, ChevronUp, Search, UploadCloud, X } from "lucide-react";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import type { ChannelView, ChatTarget, UserView } from "@/core/api";
import { rawInputOwnsKey } from "@/hooks/useGlobalHotkeys";
import {
  conversationKey,
  DEFAULT_MAX_UPLOAD_BYTES,
  mentionCandidates,
} from "@/lib/chat";
import { findMessages, type ChatMatch } from "@/lib/chatFind";
import { hasPermission } from "@/lib/permissions";
import { cn } from "@/lib/utils";
import { useAppStore } from "@/store/appStore";
import { useChatStore } from "@/store/chatStore";
import { useCoreStore } from "@/store/coreStore";

import { MessageComposer } from "./MessageComposer";
import { MessageList, type MessageListProps } from "./MessageList";
import { TypingIndicator } from "./TypingIndicator";
import { useChatUploads } from "./useChatUploads";

export interface ChatPanelProps {
  target: ChatTarget;
  channel?: ChannelView | undefined;
  peer?: UserView | undefined;
  /** Nickname of a direct-message peer who is offline and has no live row. */
  peerNickname?: string | undefined;
  /** False while the panel is mounted but hidden behind the streams tab. */
  active?: boolean;
}

/**
 * Channel or direct-message chat: feed, composer and the drop target.
 * Permissions are advisory here; the server checks every send again.
 */
export function ChatPanel({
  target,
  channel,
  peer,
  peerNickname = "",
  active = true,
}: ChatPanelProps) {
  const { t } = useTranslation();
  const key = conversationKey(target);
  const state = useCoreStore((store) => store.state);
  const proxy = useChatStore((store) => store.proxy);
  const setActive = useChatStore((store) => store.setActive);
  const [dragging, setDragging] = useState(false);
  const [replyDraft, setReplyDraft] = useState<{
    scope: string;
    messageId: number;
  } | null>(null);
  const dragDepth = useRef(0);

  const channelPermissions = useMemo(() => {
    if (!state || target.kind !== "channel") {
      return null;
    }
    return (
      state.permissions?.channels.find(
        (entry) => entry.channelId === target.channelId,
      )?.permissions ?? null
    );
  }, [state, target]);

  const directPermissions = useMemo(() => {
    if (!state) {
      return null;
    }
    // The server checks direct messages against the role union; the UI only
    // needs to know whether any channel grants the chat rights.
    const union = new Set<string>();
    for (const entry of state.permissions?.channels ?? []) {
      for (const permission of entry.permissions) {
        union.add(permission);
      }
    }
    return [...union];
  }, [state]);

  const permissions = target.kind === "channel" ? channelPermissions : directPermissions;
  const canSend = hasPermission(permissions, "sendMessages");
  const canReply =
    canSend && state?.connection === "connected" && state.server?.chatReplies === true;
  const replyScope = `${state?.server?.id ?? ""}:${key}`;
  const replyTo = useChatStore((store) =>
    canReply && replyDraft?.scope === replyScope
      ? store.conversations[key]?.messages.find(
          (message) => message.id === replyDraft.messageId,
        )
      : undefined,
  );
  const canAttach = hasPermission(permissions, "attachFiles");
  const mentionOptions = useMemo(
    () => mentionCandidates(state?.users ?? [], target, state?.selfUserId ?? 0),
    [state, target],
  );
  const canManage =
    target.kind === "channel" && hasPermission(permissions, "manageMessages");
  // The server owns the limit (stage P3); the constant is only a fallback
  // while a snapshot without the field is still in the store.
  const uploads = useChatUploads(
    target,
    canAttach,
    proxy,
    state?.server?.maxAttachmentBytes || DEFAULT_MAX_UPLOAD_BYTES,
  );

  useEffect(() => {
    // A hidden chat is not the active conversation: no read receipts, no
    // reconnect reload and notifications stay on (P31).
    if (!active) {
      setActive(null);
      return;
    }
    setActive(key);
    return () => {
      setActive(null);
    };
  }, [active, key, setActive]);

  const placeholder =
    target.kind === "dm"
      ? t("chat.dmPlaceholder", {
          name:
            peer?.nickname ||
            peerNickname ||
            state?.unread.find(
              (counter) => counter.peerUserId === target.peerId,
            )?.peerNickname ||
            "",
        })
      : t("chat.placeholder", { channel: channel?.name ?? "" });
  const title =
    channel?.name ?? (peer?.nickname || peerNickname || t("chat.title"));

  return (
    <section
      aria-label={title}
      className="relative flex min-h-0 flex-1 flex-col bg-background"
      data-testid="chat-panel"
      onDragEnter={(event) => {
        if (!canAttach || !event.dataTransfer.types.includes("Files")) {
          return;
        }
        dragDepth.current += 1;
        setDragging(true);
      }}
      onDragOver={(event) => {
        if (canAttach) {
          event.preventDefault();
        }
      }}
      onDragLeave={() => {
        dragDepth.current = Math.max(0, dragDepth.current - 1);
        if (dragDepth.current === 0) {
          setDragging(false);
        }
      }}
      onDrop={(event) => {
        if (!canAttach) {
          return;
        }
        event.preventDefault();
        dragDepth.current = 0;
        setDragging(false);
        uploads.addFiles(Array.from(event.dataTransfer.files));
      }}
    >
      <ChatFeed
        key={`${replyScope}:${state?.selfUserId}`}
        canFind={
          state?.connection === "connected" &&
          (target.kind === "dm" || hasPermission(permissions, "viewChannel"))
        }
        target={target}
        canManage={canManage}
        active={active}
        onReply={
          canReply
            ? (message) => setReplyDraft({ scope: replyScope, messageId: message.id })
            : undefined
        }
      />
      <TypingIndicator target={target} />
      <MessageComposer
        target={target}
        placeholder={placeholder}
        canSend={canSend}
        canAttach={canAttach}
        mentionCandidates={mentionOptions}
        uploads={uploads}
        replyTo={replyTo}
        onClearReply={(messageId) =>
          setReplyDraft((current) =>
            current?.scope === replyScope && current.messageId === messageId
              ? null
              : current,
          )
        }
      />
      <div
        aria-hidden={!dragging}
        className={cn(
          "pointer-events-none absolute inset-2 z-10 flex flex-col items-center justify-center gap-2 rounded-lg border-2 border-dashed border-accent/60 bg-background/85 transition-opacity duration-150",
          dragging ? "opacity-100" : "opacity-0",
        )}
      >
        <UploadCloud className="size-7 text-accent" aria-hidden />
        <p className="text-[12px] font-medium text-foreground">
          {t("chat.dropTitle")}
        </p>
        <p className="text-[11px] text-muted">{t("chat.dropHint")}</p>
      </div>
    </section>
  );
}

/** Keep the shortcut local to the feed. React events also bubble from portals. */
function ChatFeed({
  canFind,
  ...props
}: MessageListProps & { canFind: boolean }) {
  const { t } = useTranslation();
  const key = conversationKey(props.target);
  const conversation = useChatStore((store) => store.conversations[key]);
  const available =
    canFind && props.active !== false && conversation?.loaded && conversation.error !== "access";
  const [query, setQuery] = useState<string | null>(null);
  const [selected, setSelected] = useState<number | null>(null);
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const origin = useRef<HTMLElement | null>(null);
  const open = available && query !== null;
  const hits = useMemo(
    () => findMessages(conversation?.messages ?? [], query ?? ""),
    [conversation?.messages, query],
  );
  const ids = [...hits.keys()];
  const current = selected !== null && hits.has(selected) ? selected : ids[0] ?? null;
  const index = current === null ? -1 : ids.indexOf(current);
  const hit = current === null ? undefined : hits.get(current);
  // Keep the selection by id across prepends, edits and removals.
  if (!available && query !== null) setQuery(null);
  if (current !== selected) setSelected(current);

  function start(source: HTMLElement) {
    if (open) {
      root.current?.querySelector<HTMLInputElement>('[role="search"] input')?.select();
      return;
    }
    origin.current = source;
    setQuery("");
  }

  function step(direction: number) {
    if (!ids.length) return;
    setSelected((id) => {
      const from = id === null ? 0 : ids.indexOf(id);
      return ids[(from + direction + ids.length) % ids.length] ?? null;
    });
  }

  useLayoutEffect(() => {
    if (open || !origin.current) return;
    const source = origin.current;
    origin.current = null;
    if (!available) return;
    const destination = source.isConnected
      ? source
      : trigger.current ?? root.current?.querySelector<HTMLElement>('[role="region"]');
    destination?.focus({ preventScroll: true });
  }, [available, open]);

  return (
    <div
      ref={root}
      className="flex min-h-0 flex-1 flex-col"
      onKeyDown={(event) => {
        const target = event.target;
        const shortcut = event.ctrlKey && !event.altKey && !event.metaKey &&
          !event.shiftKey && (event.code === "KeyF" || event.key.toLowerCase() === "f");
        if (!shortcut && !(open && event.key === "Escape")) return;
        if (
          !available || event.defaultPrevented || event.nativeEvent.isComposing ||
          !(target instanceof HTMLElement) || !event.currentTarget.contains(target) ||
          target.closest('textarea, [contenteditable], [role="dialog"], [role="menu"]') ||
          useAppStore.getState().settingsOpen ||
          document.querySelector('[role="dialog"], [role="alertdialog"], [aria-modal="true"]')
        ) return;
        if (target.closest("input") && !target.closest('[role="search"]')) return;
        if (shortcut) {
          event.preventDefault();
          if (!rawInputOwnsKey(event.nativeEvent)) start(target);
        } else {
          event.preventDefault();
          event.stopPropagation();
          setQuery(null);
        }
      }}
    >
      {open ? (
        <div
          role="search"
          aria-label={t("chat.find.open")}
          className="shrink-0 border-b border-border px-3 py-1"
        >
          <div className="flex items-center gap-1">
            <Input
              autoFocus
              autoComplete="off"
              spellCheck={false}
              maxLength={4000}
              aria-label={t("chat.find.open")}
              placeholder={t("chat.find.open")}
              className="h-7 min-w-0 flex-1"
              value={query}
              onChange={(event) => {
                setSelected(null);
                setQuery(event.target.value);
              }}
              onKeyDown={(event) => {
                if (event.key === "Enter" && !event.nativeEvent.isComposing) {
                  event.preventDefault();
                  step(event.shiftKey ? -1 : 1);
                }
              }}
            />
            <span role="status" className="px-1 text-xs text-muted tabular-nums">
              {hit ? t("chat.find.position", { number: index + 1, total: ids.length })
                : query.trim() ? t("chat.find.none") : null}
            </span>
            <Button
              variant="ghost"
              size="icon-sm"
              disabled={!hit}
              title={t("chat.find.previous")}
              aria-label={t("chat.find.previous")}
              onClick={() => step(-1)}
            >
              <ChevronUp className="size-4" aria-hidden />
            </Button>
            <Button
              variant="ghost"
              size="icon-sm"
              disabled={!hit}
              title={t("chat.find.next")}
              aria-label={t("chat.find.next")}
              onClick={() => step(1)}
            >
              <ChevronDown className="size-4" aria-hidden />
            </Button>
            <Button
              variant="ghost"
              size="icon-sm"
              title={t("common.close")}
              aria-label={t("common.close")}
              onClick={() => setQuery(null)}
            >
              <X className="size-4" aria-hidden />
            </Button>
          </div>
          <div className="flex items-center justify-between gap-2 pt-1 text-[11px] text-muted">
            {hit && <MatchPreview hit={hit} />}
            <span className="shrink-0">{t("chat.find.scope")}</span>
          </div>
        </div>
      ) : available && conversation.messages.length > 0 ? (
        <Button
          ref={trigger}
          variant="ghost"
          size="sm"
          className="mr-2 mt-1 shrink-0 self-end"
          aria-keyshortcuts="Control+f"
          onClick={(event) => start(event.currentTarget)}
        >
          <Search className="size-3.5" aria-hidden />
          {t("chat.find.open")}
          <kbd className="font-sans text-[11px] text-faint">{t("chat.find.shortcut")}</kbd>
        </Button>
      ) : null}
      <MessageList {...props} find={open ? { selectedId: current, hits } : null} />
    </div>
  );
}

/** Show the literal hit even for hidden group names, media names and markup.
 * Leave the original links, mentions and code blocks intact. */
function MatchPreview({ hit }: { hit: ChatMatch }) {
  const { t } = useTranslation();
  const { text, start, end } = hit;
  const before = Array.from(text.slice(0, start));
  const after = Array.from(text.slice(end));
  return (
    <span className="truncate">
      {t(`chat.find.${hit.field}`)} · {before.length > 16 && "…"}{before.slice(-16).join("")}
      <mark className="rounded-sm bg-accent text-accent-foreground">{text.slice(start, end)}</mark>
      {after.slice(0, 36).join("")}{after.length > 36 && "…"}
    </span>
  );
}
