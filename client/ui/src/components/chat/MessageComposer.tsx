import { Loader2, Paperclip, Reply, SendHorizontal, X } from "lucide-react";
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useStore } from "zustand";

import { Button } from "@/components/ui/button";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { coreApi } from "@/core";
import type { ChatTarget, MessageView, UserView } from "@/core/api";
import { conversationKey } from "@/lib/chat";
import { composerMetrics } from "@/lib/composer";
import { cn } from "@/lib/utils";
import { useChatStore } from "@/store/chatStore";
import { runCoreAction, useCoreStore } from "@/store/coreStore";
import { canDraft, draftSession, emptyDraft, openDraft } from "@/store/draftStore";

import { EmojiPicker } from "./EmojiPicker";
import { GifPicker } from "./GifPicker";
import { PendingAttachmentChip } from "./PendingAttachmentChip";
import { MAX_ATTACHMENTS, type ChatUploads } from "./useChatUploads";
import { useTypingSignal } from "./useTypingSignal";

export interface MessageComposerProps {
  target: ChatTarget;
  placeholder: string;
  canSend: boolean;
  canAttach: boolean;
  /** Online users offered after "@"; the server resolves the tag again. */
  mentionCandidates?: UserView[];
  uploads: ChatUploads;
  replyTo?: MessageView | undefined;
  onClearReply?: (messageId: number) => void;
}

/** At most this many people are offered at once; typing narrows the list. */
const MAX_MENTION_OPTIONS = 8;

/** Mirrors the textarea's maxLength; the server caps the body at 4000 runes. */
const MAX_DRAFT_LENGTH = 4000;

/** A tag starts after whitespace or opening punctuation, as on the server. */
const MENTION_BOUNDARY = /[\s([{<,;:.!?]/;

const NO_MENTION_CANDIDATES: UserView[] = [];

/**
 * Message input. Enter sends, Shift+Enter inserts a line break. Files can be
 * picked, pasted as an image or dropped on the panel; they are uploaded
 * through the loopback proxy before the message is sent.
 *
 * Typing "@" opens the people of the server; the arrow keys move, Enter or a
 * click inserts "@nick". The list only swallows Enter while it is open, so
 * Shift+Enter and a plain Enter on a closed list keep their meaning.
 */
export function MessageComposer(props: MessageComposerProps) {
  const session = useCoreStore(({ state }) => draftSession(state));
  const { target, onClearReply } = props;
  const selectedId = props.replyTo?.id;
  // The parent keeps its own reply selection while mounted. Invalidate it
  // even when a new identity opens the same conversation on the same server.
  useLayoutEffect(() => {
    if (!selectedId || !onClearReply) return;
    return useCoreStore.subscribe(({ state }, previous) => {
      if (state === previous.state) return;
      if (!state || draftSession(state) !== session || !canDraft(state, target)) {
        onClearReply(selectedId);
      }
    });
  }, [session, target, selectedId, onClearReply]);
  const allowed = useCoreStore(({ state }) =>
    target.kind !== "dm" || (!!state && canDraft(state, target)),
  );
  const canSend = props.canSend && !!session && allowed;
  return (
    <Composer
      key={`${session}:${conversationKey(target)}:${canSend}`}
      {...props}
      canSend={canSend}
      canAttach={canSend && props.canAttach}
    />
  );
}

function Composer({
  target,
  placeholder,
  canSend,
  canAttach,
  mentionCandidates = NO_MENTION_CANDIDATES,
  uploads,
  replyTo: selectedReply,
  onClearReply,
}: MessageComposerProps) {
  const { t } = useTranslation();
  const [editor] = useState(() => openDraft(target));
  const [initial] = useState(() => {
    const { start, end, direction, text, replyId, revision } = editor.getState();
    return { start, end, direction, restored: !!(text || replyId), revision };
  });
  const { text: draft, replyId, revision, sending } = useStore(editor);
  const statusId = useId();
  const restored = initial.restored && revision === initial.revision;
  const key = conversationKey(target);
  const savedReply = useChatStore(({ conversations }) =>
    replyId ? conversations[key]?.messages.find((message) => message.id === replyId) : undefined,
  );
  const repliesEnabled = useCoreStore(({ state }) => state?.server?.chatReplies);
  const replyTo = canSend && repliesEnabled ? selectedReply ?? savedReply : undefined;
  const [mention, setMention] = useState<{ start: number; query: string } | null>(
    null,
  );
  const [mentionIndex, setMentionIndex] = useState(0);
  const [overflowing, setOverflowing] = useState(false);
  const [fieldHeight, setFieldHeight] = useState(32);
  const inputRef = useRef<HTMLInputElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const replyToId = replyTo?.id;
  useLayoutEffect(() => {
    if (replyId !== replyToId) editor.setState({ replyId: replyToId });
  }, [editor, replyId, replyToId]);
  const selectedId = selectedReply?.id;
  useEffect(() => {
    if (selectedId) textareaRef.current?.focus();
  }, [selectedId]);
  // The server owns the catalogue switch; without the right to attach files
  // the button has no use and is not drawn at all (ADR 0044).
  const gifEnabled = useCoreStore(
    (store) => store.state?.server?.gifEnabled ?? false,
  );
  const typing = useTypingSignal(target);

  const mentionMatches = useMemo(() => {
    if (!mention) {
      return [];
    }
    const query = mention.query.toLocaleLowerCase();
    return mentionCandidates
      .filter((user) => user.nickname.toLocaleLowerCase().startsWith(query))
      .slice(0, MAX_MENTION_OPTIONS);
  }, [mention, mentionCandidates]);
  const activeMention = Math.max(
    0,
    Math.min(mentionIndex, mentionMatches.length - 1),
  );

  const hasAttachments = uploads.pending.length > 0;
  const activeUploads = uploads.pending.filter((item) => item.error === null);
  const failedUploads = uploads.pending.filter((item) => item.error !== null);
  const retryableUploads = failedUploads.filter((item) => item.retryable === true);
  const remainingSlots =
    uploads.remainingSlots ?? Math.max(0, MAX_ATTACHMENTS - activeUploads.length);
  const retryDisabled = remainingSlots <= 0;
  const canSubmit =
    canSend &&
    !sending &&
    !uploads.uploading &&
    (draft.trim().length > 0 || uploads.readyIds.length > 0);

  // Grows to the cap and only then allows the native scrollbar (P31): an empty
  // or single-line field must stay scrollbar-free in WebView2 on Windows 10.
  function resizeField(element: HTMLTextAreaElement) {
    element.style.height = "auto";
    const metrics = composerMetrics(element.scrollHeight);
    element.style.height = `${metrics.height}px`;
    setOverflowing(metrics.overflowing);
    setFieldHeight(metrics.height);
  }

  // A tooltip anchored to a button starts at the button's top edge and the
  // textarea can be taller, so the offset grows with the field: the hint stays
  // above the whole composer instead of covering the text (P31).
  const tooltipOffset = Math.max(6, fieldHeight - 20);

  useLayoutEffect(() => {
    const field = textareaRef.current;
    if (!field || !initial.restored) return;
    field.setSelectionRange(initial.start, initial.end, initial.direction);
    resizeField(field);
  }, [initial]);

  function edit(text: string, start: number, end = start) {
    editor.setState({ text, start, end, direction: "none", revision: revision + 1 });
    typing.onChange(text);
  }

  function clearReply() {
    editor.setState({ replyId: undefined });
    if (replyToId) onClearReply?.(replyToId);
    textareaRef.current?.focus();
  }

  function discard() {
    typing.stop();
    editor.setState({ ...emptyDraft, revision: revision + 1 });
    for (const item of uploads.pending) uploads.remove(item.localId);
    setMention(null);
    clearReply();
    requestAnimationFrame(() => {
      if (textareaRef.current) resizeField(textareaRef.current);
    });
  }

  function insertEmoji(char: string) {
    const element = textareaRef.current;
    const start = element?.selectionStart ?? draft.length;
    const end = element?.selectionEnd ?? start;
    const next = draft.slice(0, start) + char + draft.slice(end);
    if (!canSend || next.length > MAX_DRAFT_LENGTH) {
      element?.focus();
      return;
    }
    edit(next, start + char.length);
    requestAnimationFrame(() => {
      const field = textareaRef.current;
      if (!field) {
        return;
      }
      field.focus();
      const caret = start + char.length;
      field.setSelectionRange(caret, caret);
      resizeField(field);
    });
  }

  async function send() {
    if (!canSubmit || editor.getState().sending) {
      return;
    }
    // Sending ends the indicator even if the request fails: the user stopped
    // typing, and the next change announces a new frame.
    typing.stop();
    editor.setState({ sending: true });
    const body = draft.trim();
    const ok = await runCoreAction(() =>
      replyToId
        ? coreApi.sendMessage(target, body, uploads.readyIds, replyToId)
        : coreApi.sendMessage(target, body, uploads.readyIds),
    );
    const current = editor.getState();
    const unchanged = current.revision === revision;
    editor.setState({
      ...(ok && unchanged ? { ...emptyDraft, revision: revision + 1 } : {}),
      replyId: ok && current.replyId === replyToId ? undefined : current.replyId,
      sending: false,
    });
    if (ok && textareaRef.current) {
      uploads.clear();
      if (replyToId) onClearReply?.(replyToId);
      if (unchanged) {
        setMention(null);
        requestAnimationFrame(() => {
          const field = textareaRef.current;
          if (!field || field.value) return;
          if (document.activeElement === document.body) field.focus();
          resizeField(field);
        });
      }
    }
  }

  /** Opens or closes the picker for the "@" left of the caret. */
  function syncMention(value: string, caret: number) {
    const at = value.lastIndexOf("@", caret - 1);
    const before = at > 0 ? value[at - 1] : " ";
    // `lastIndexOf` clamps a negative position to index 0, and a caret at the
    // "@" itself sits before the fragment: both must close the list, or Home
    // on a draft that starts with "@nick" would keep it open.
    if (at < 0 || caret <= at || !MENTION_BOUNDARY.test(before ?? "")) {
      setMention(null);
      return;
    }
    const query = value.slice(at + 1, caret);
    if (query.includes("\n")) {
      setMention(null);
      return;
    }
    if (mention && mention.start === at && mention.query === query) {
      return;
    }
    setMention({ start: at, query });
    setMentionIndex(0);
  }

  /**
   * Re-reads the caret after a click or a caret key. Moving out of the typed
   * fragment closes the list, so Enter sends the draft instead of replacing
   * text the caret already left.
   */
  function syncCaretMention() {
    const node = textareaRef.current;
    if (!node || !mention) {
      return;
    }
    syncMention(node.value, node.selectionStart ?? node.value.length);
  }

  /** Replaces the typed "@fragment" with "@nick " and keeps the caret after it. */
  function insertMention(user: UserView) {
    if (!mention) {
      return;
    }
    // The replaced range follows the selected nickname, not a boundary scan:
    // nicknames may contain spaces, so only the characters that still match
    // the nickname belong to the fragment. A caret inside the fragment, a
    // half-typed second word and text after the fragment all stay correct.
    const nick = user.nickname.toLowerCase();
    const fragmentStart = mention.start + 1;
    let end = fragmentStart;
    while (
      end < draft.length &&
      nick.startsWith(draft.slice(fragmentStart, end + 1).toLowerCase())
    ) {
      end += 1;
    }
    const next = `${draft.slice(0, mention.start)}@${user.nickname} ${draft.slice(end)}`;
    if (next.length > MAX_DRAFT_LENGTH) {
      // The tag does not fit: keep the valid draft intact instead of growing
      // past maxLength and having the server reject the whole message.
      setMention(null);
      return;
    }
    const position = mention.start + user.nickname.length + 2;
    edit(next, position);
    setMention(null);
    window.requestAnimationFrame(() => {
      const node = textareaRef.current;
      if (!node) {
        return;
      }
      node.focus();
      node.setSelectionRange(position, position);
      resizeField(node);
    });
  }

  function onPaste(event: React.ClipboardEvent<HTMLTextAreaElement>) {
    if (!canAttach) {
      return;
    }
    const files = Array.from(event.clipboardData.files);
    const images = files.filter((file) => file.type.startsWith("image/"));
    if (images.length > 0) {
      event.preventDefault();
      uploads.addFiles(images);
    }
  }

  return (
    <div className="shrink-0 px-4 pb-4 pt-1" data-testid="message-composer">
      {canSend && (draft || replyTo) ? (
        <div className="mb-1 flex items-center justify-end gap-2 text-xs text-muted">
          {restored ? (
            <span id={statusId} role="status">{t("chat.drafts.restored")}</span>
          ) : null}
          <Button
            type="button"
            size="xs"
            variant="ghost"
            disabled={sending}
            onClick={discard}
            data-testid="discard-draft"
          >
            {t("chat.drafts.discard")}
          </Button>
        </div>
      ) : null}
      {replyTo ? (
        <div
          className="mb-1 flex items-center gap-2 rounded-md bg-raised px-2 py-1"
          data-testid="reply-draft"
        >
          <Reply className="size-4 shrink-0 text-accent" aria-hidden />
          <div className="min-w-0 flex-1 text-[12px]">
            <div className="truncate font-medium text-foreground">
              {t("chat.replyingTo", { name: replyTo.senderNickname })}
            </div>
            <div className="truncate text-muted">
              {replyTo.body || t("chat.replyAttachment")}
            </div>
          </div>
          <Button
            size="icon-sm"
            variant="ghost"
            type="button"
            disabled={sending}
            aria-label={t("chat.cancelReply")}
            title={t("chat.cancelReply")}
            onClick={clearReply}
          >
            <X className="size-4" aria-hidden />
          </Button>
        </div>
      ) : null}
      {hasAttachments ? (
        <div className="mb-1 space-y-1">
          {failedUploads.length > 0 ? (
            <div
              className="flex items-center justify-between gap-2 px-1.5 text-xs text-danger"
              data-testid="upload-queue-summary"
            >
              <span role="status">
                {t("chat.uploadQueue.failedCount", { count: failedUploads.length })}
              </span>
              <span className="flex items-center gap-1">
                {canAttach && retryableUploads.length > 0 && uploads.retryAllFailed ? (
                  <Button
                    type="button"
                    size="xs"
                    variant="ghost"
                    disabled={retryDisabled}
                    onClick={() => uploads.retryAllFailed?.()}
                    data-testid="upload-retry-all"
                  >
                    {retryableUploads.length > 1
                      ? t("chat.uploadQueue.retryAll")
                      : t("chat.uploadQueue.retry")}
                  </Button>
                ) : null}
                {uploads.removeAllFailed ? (
                  <Button
                    type="button"
                    size="xs"
                    variant="ghost"
                    onClick={() => {
                      const emptiesQueue = failedUploads.length === uploads.pending.length;
                      uploads.removeAllFailed?.();
                      if (emptiesQueue) {
                        textareaRef.current?.focus();
                      }
                    }}
                    data-testid="upload-clear-failed"
                  >
                    {t("chat.uploadQueue.clearFailed")}
                  </Button>
                ) : null}
              </span>
            </div>
          ) : null}
          <div
            className="flex flex-wrap gap-2 px-1.5"
            data-testid="upload-queue"
          >
            {uploads.pending.map((item) => (
              <PendingAttachmentChip
                key={item.localId}
                item={item}
                onRemove={uploads.remove}
                onRetry={canAttach ? uploads.retry : undefined}
                retryDisabled={retryDisabled}
              />
            ))}
          </div>
        </div>
      ) : null}

      <div className="relative flex w-full items-center gap-2 rounded-lg border border-border bg-raised p-1.5">
        {mentionMatches.length > 0 ? (
          <ul
            role="listbox"
            aria-label={t("chat.mentionsList")}
            className="absolute bottom-full left-0 z-20 mb-1 max-h-48 w-64 overflow-y-auto rounded-md border border-border bg-raised py-1 shadow-lg"
            data-testid="mention-list"
          >
            {mentionMatches.map((user, index) => (
              <li
                key={user.id}
                role="option"
                aria-selected={index === activeMention}
                className={cn(
                  "cursor-pointer truncate px-2 py-1 text-[12px]",
                  index === activeMention
                    ? "bg-hover text-foreground"
                    : "text-muted",
                )}
                style={user.color ? { color: user.color } : undefined}
                // Keep the focus in the textarea so the list does not close
                // before the click lands.
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => insertMention(user)}
                data-testid={`mention-option-${user.id}`}
              >
                @{user.nickname}
              </li>
            ))}
          </ul>
        ) : null}
        <input
          ref={inputRef}
          type="file"
          multiple
          hidden
          onChange={(event) => {
            const files = Array.from(event.target.files ?? []);
            if (canAttach) {
              uploads.addFiles(files);
            }
            event.target.value = "";
          }}
        />
        <Tooltip>
          <TooltipTrigger asChild>
            <span className="flex shrink-0">
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                aria-label={t("chat.attach")}
                disabled={!canAttach}
                className="text-faint"
                onClick={() => inputRef.current?.click()}
                data-testid="chat-attach"
              >
                <Paperclip className="size-4" aria-hidden />
              </Button>
            </span>
          </TooltipTrigger>
          <TooltipContent
            side="top"
            align="start"
            sideOffset={tooltipOffset}
            collisionPadding={8}
          >
            {canAttach ? t("chat.attachHint") : t("chat.cannotAttach")}
          </TooltipContent>
        </Tooltip>

        <textarea
          ref={textareaRef}
          value={canSend ? draft : ""}
          rows={1}
          maxLength={MAX_DRAFT_LENGTH}
          onChange={(event) => {
            const value = event.target.value;
            edit(value, event.target.selectionStart, event.target.selectionEnd);
            syncMention(value, event.target.selectionStart ?? value.length);
            resizeField(event.currentTarget);
          }}
          onPaste={onPaste}
          onSelect={({ currentTarget }) => {
            editor.setState({
              start: currentTarget.selectionStart,
              end: currentTarget.selectionEnd,
              direction: currentTarget.selectionDirection,
            });
            syncCaretMention();
          }}
          onKeyUp={syncCaretMention}
          onClick={syncCaretMention}
          onBlur={() => setMention(null)}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing || event.keyCode === 229) return;
            const caret =
              event.currentTarget.selectionStart ??
              event.currentTarget.value.length;
            // The picker only swallows keys while the caret is inside the
            // synced query. A nickname may contain spaces, so a boundary scan
            // could not tell where the fragment ends; the query always reaches
            // the caret that produced it.
            const caretInMention =
              mention !== null &&
              caret > mention.start &&
              caret <= mention.start + 1 + mention.query.length;
            if (mention && event.key === "Escape") {
              event.preventDefault();
              setMention(null);
              return;
            }
            if (mentionMatches.length > 0 && caretInMention && !event.shiftKey) {
              if (event.key === "ArrowDown") {
                event.preventDefault();
                setMentionIndex(
                  (index) => (index + 1) % mentionMatches.length,
                );
                return;
              }
              if (event.key === "ArrowUp") {
                event.preventDefault();
                setMentionIndex(
                  (index) =>
                    (index - 1 + mentionMatches.length) %
                    mentionMatches.length,
                );
                return;
              }
              if (event.key === "Enter" || event.key === "Tab") {
                // Enter picks a person; it does not send the draft yet.
                event.preventDefault();
                const user = mentionMatches[activeMention];
                if (user) {
                  insertMention(user);
                }
                return;
              }
            }
            if (event.key === "Enter" && !event.shiftKey) {
              event.preventDefault();
              void send();
            }
          }}
          disabled={!canSend}
          placeholder={canSend ? placeholder : t("chat.cannotSend")}
          aria-label={placeholder}
          aria-describedby={restored && (draft || replyTo) ? statusId : undefined}
          data-testid="chat-input"
          className={cn(
            "max-h-[132px] min-h-8 flex-1 resize-none rounded-md border border-transparent bg-transparent px-2 py-1.5 text-[13px] text-foreground outline-none select-text placeholder:text-faint focus-visible:ring-1 focus-visible:ring-accent disabled:opacity-60",
            overflowing ? "overflow-y-auto" : "overflow-y-hidden",
          )}
        />

        {gifEnabled && canAttach ? (
          <GifPicker
            onSelect={(file) => uploads.addFiles([file])}
            onReturnFocus={() => {
              requestAnimationFrame(() => {
                textareaRef.current?.focus();
              });
            }}
          />
        ) : null}

        <EmojiPicker disabled={!canSend} onSelect={insertEmoji} />

        <Tooltip>
          <TooltipTrigger asChild>
            <span className="flex shrink-0">
              <Button
                type="button"
                size="icon-sm"
                aria-label={t("chat.send")}
                disabled={!canSubmit}
                onClick={() => void send()}
                data-testid="chat-send"
              >
                {sending ? (
                  <Loader2 className="size-4 animate-spin" aria-hidden />
                ) : (
                  <SendHorizontal className="size-4" aria-hidden />
                )}
              </Button>
            </span>
          </TooltipTrigger>
          <TooltipContent
            side="top"
            align="end"
            sideOffset={tooltipOffset}
            collisionPadding={8}
          >
            {t("chat.sendHint")}
          </TooltipContent>
        </Tooltip>
      </div>
    </div>
  );
}
