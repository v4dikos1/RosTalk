import { UploadCloud } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import type { ChannelView, ChatTarget, UserView } from "@/core/api";
import {
  conversationKey,
  DEFAULT_MAX_UPLOAD_BYTES,
  mentionCandidates,
} from "@/lib/chat";
import { hasPermission } from "@/lib/permissions";
import { cn } from "@/lib/utils";
import { useChatStore } from "@/store/chatStore";
import { useCoreStore } from "@/store/coreStore";

import { MessageComposer } from "./MessageComposer";
import { MessageList } from "./MessageList";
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
      <MessageList
        key={key}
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
