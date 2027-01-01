import { ArrowDownToLine, Search } from "lucide-react";
import { useEffect, useMemo, useRef } from "react";
import type { KeyboardEvent } from "react";
import { useTranslation } from "react-i18next";

import { ChannelTree } from "@/components/channels/ChannelTree";
import { UserContextMenu } from "@/components/channels/UserContextMenu";
import { PresenceDot } from "@/components/common/PresenceDot";
import { UserAvatar } from "@/components/common/UserAvatar";
import { ConnectionQuality } from "@/components/connection/ConnectionQuality";
import { VoiceControls } from "@/components/controls/VoiceControls";
import { ServerSwitcher } from "@/components/servers/ServerSwitcher";
import { Button } from "@/components/ui/button";
import { ScrollArea } from "@/components/ui/scroll-area";
import type { MemberView, UnreadView, UserView } from "@/core/api";
import { cn } from "@/lib/utils";
import { memberMove, sendAdmin } from "@/lib/admin";
import { joinVoiceChannel, unreadQueue } from "@/lib/channels";
import { asCoreError } from "@/lib/coreError";
import { hasPermission } from "@/lib/permissions";
import { watchStreamInChannel } from "@/lib/streams";
import { useAppStore } from "@/store/appStore";
import { useCoreStore } from "@/store/coreStore";
import { useVoiceStore, voiceLevelForUser } from "@/store/voiceStore";

type ConversationId = Pick<UnreadView, "channelId" | "peerUserId">;

interface DirectMessageListProps {
  unread: UnreadView[];
  users: UserView[];
  members: MemberView[];
  selfUserId: number;
  activePeerId: number | null;
  serverId: string | null;
  onOpen: (peerId: number) => void;
}

/** Direct conversations with unread history; empty until one starts. */
function DirectMessageList({
  unread,
  users,
  members,
  selfUserId,
  activePeerId,
  serverId,
  onOpen,
}: DirectMessageListProps) {
  const { t } = useTranslation();
  const conversations = unread
    .filter((counter) =>
      counter.channelId === 0 && counter.peerUserId > 0 && counter.peerUserId !== selfUserId,
    )
    .sort((a, b) => (b.lastMessageId ?? 0) - (a.lastMessageId ?? 0));
  if (conversations.length === 0) {
    return null;
  }
  return (
    <div className="mx-2 mb-3 mt-1">
      <p className="px-2 pb-1 text-[12px] font-medium text-faint">
        {t("chat.directMessages")}
      </p>
      <div className="space-y-0.5">
        {conversations.map((counter) => {
          const online = users.find((user) => user.id === counter.peerUserId);
          const peer = online ?? members.find((member) => member.id === counter.peerUserId);
          const mentioned = counter.mentions > 0;
          const count = mentioned ? counter.mentions : counter.unread;
          const name = peer?.nickname || counter.peerNickname || `#${counter.peerUserId}`;
          return (
            <button
              key={counter.peerUserId}
              type="button"
              onClick={() => onOpen(counter.peerUserId)}
              data-testid={`dm-${counter.peerUserId}`}
              data-peer-id={counter.peerUserId}
              aria-current={activePeerId === counter.peerUserId || undefined}
              data-active={activePeerId === counter.peerUserId ? "true" : undefined}
              className={cn(
                "row-dense flex w-full items-center gap-2 rounded-md px-2 text-left text-[13px] transition-colors duration-150 hover:bg-hover",
                activePeerId === counter.peerUserId
                  ? "bg-active text-foreground"
                  : "text-muted",
              )}
            >
              <span className="relative inline-flex shrink-0">
                <UserAvatar
                  name={name}
                  color={peer?.color ?? null}
                  serverId={serverId}
                  userId={counter.peerUserId}
                  avatarHash={peer?.avatarHash ?? ""}
                  size="sm"
                />
                <PresenceDot online={online !== undefined} />
              </span>
              <span className="min-w-0 flex-1 truncate">{name}</span>
              {count > 0 ? (
                <span
                  aria-label={t(mentioned ? "tree.mentions" : "tree.unread", { count })}
                  className={cn(
                    "flex h-[18px] min-w-[18px] items-center justify-center rounded-full px-1.5 text-[11px] font-semibold leading-none tabular-nums",
                    mentioned ? "bg-danger text-danger-foreground" : "bg-accent text-accent-foreground",
                  )}
                >
                  {count > 99 ? "99+" : count}
                </span>
              ) : null}
            </button>
          );
        })}
      </div>
    </div>
  );
}

export function Sidebar({ docked = false }: { docked?: boolean }) {
  const { t } = useTranslation();
  const state = useCoreStore((core) => core.state);
  const selectedChannelId = useAppStore((app) => app.selectedChannelId);
  const selectChannel = useAppStore((app) => app.selectChannel);
  const openPalette = useAppStore((app) => app.openPalette);
  const openUserMenu = useAppStore((app) => app.openUserMenu);
  const openDm = useAppStore((app) => app.openDm);
  const dmPeerId = useAppStore((app) => app.dmPeerId);
  const view = useAppStore((app) => app.view);
  const setView = useAppStore((app) => app.setView);
  const setActionError = useCoreStore((store) => store.setActionError);
  const levels = useVoiceStore((store) => store.levels);
  const canMoveMembers = hasPermission(state?.permissions?.server, "moveMembers");
  const connected = state?.connection === "connected";
  const session = connected ? `${state.server?.id}:${state.selfUserId}` : null;
  const { queue, total, mentions, priority } = useMemo(() => {
    const queue = unreadQueue(state);
    return {
      queue,
      total: queue.reduce((sum, item) => sum + item.unread, 0),
      mentions: queue.reduce((sum, item) => sum + item.mentions, 0),
      // Restart at mentions when the priority group changes, but keep our
      // place when another message just increments an existing counter.
      priority: queue
        .filter((item) => item.mentions > 0)
        .map((item) => `${item.channelId}:${item.peerUserId}`)
        .join(","),
    };
  }, [state]);
  const revealChannel = useRef<((id: number) => void) | null>(null);
  const scrollArea = useRef<HTMLDivElement>(null);
  const lastJump = useRef<ConversationId | null>(null);

  const hasUnread = queue.length > 0;
  useEffect(() => {
    lastJump.current = null;
  }, [session, hasUnread, priority]);

  function openChannelChat(id: number | null) {
    selectChannel(id);
    setView("chat");
  }

  function nextUnread() {
    const active = (item: ConversationId) =>
      view === "chat" &&
      (dmPeerId !== null
        ? item.peerUserId === dmPeerId
        : item.channelId === selectedChannelId);
    // Start with the first mention on manual entry. Repeated jumps advance
    // even while the current conversation still has outstanding receipts.
    const last = lastJump.current;
    const index = last && active(last) ? queue.findIndex(active) : -1;
    let next = queue[index + 1] ?? queue[0];
    if (!next) return;
    if (active(next)) next = queue[1] ?? next;
    lastJump.current = { channelId: next.channelId, peerUserId: next.peerUserId };
    if (next.channelId) {
      openChannelChat(next.channelId);
      revealChannel.current?.(next.channelId);
    } else {
      openDm(next.peerUserId);
      scrollArea.current?.querySelector<HTMLElement>(
        `[data-peer-id="${next.peerUserId}"]`,
      )?.focus();
    }
  }

  function onUnreadKey(event: KeyboardEvent) {
    if (
      hasUnread && event.key === "ArrowDown" && event.altKey &&
      !event.ctrlKey && !event.metaKey && !event.shiftKey &&
      !event.nativeEvent.isComposing
    ) {
      event.preventDefault();
      event.stopPropagation();
      if (!event.repeat) nextUnread();
    }
  }

  const self = state?.users.find((user) => user.id === state.selfUserId);
  const micMuted =
    self?.voice.selfMuted === true || self?.voice.serverMuted === true;
  const speaking = new Set<number>(
    connected && !micMuted && (levels?.selfSpeaking ?? false) && self
      ? [self.id]
      : [],
  );
  for (const user of state?.users ?? []) {
    if (user.id === state?.selfUserId) {
      continue;
    }
    if (voiceLevelForUser(levels, user.id)?.speaking) {
      speaking.add(user.id);
    }
  }

  return (
    <aside
      data-testid="sidebar"
      className="sheet sheet-side flex w-[264px] shrink-0 flex-col bg-surface"
    >
      <header className="flex h-14 shrink-0 items-center gap-2.5 px-3">
        <ServerSwitcher />
        <ConnectionQuality compact />
      </header>

      <div className="shrink-0 px-2 pb-2">
        <button
          type="button"
          onClick={openPalette}
          data-testid="open-palette"
          className="flex h-8 w-full items-center gap-2 rounded-md border border-border bg-background px-2.5 text-left text-[12px] text-faint transition-colors duration-150 hover:bg-hover hover:text-muted"
        >
          <Search className="size-3.5" aria-hidden />
          <span className="min-w-0 flex-1 truncate">{t("palette.placeholder")}</span>
          <kbd className="rounded-sm border border-border px-1 text-[10px]">
            Ctrl K
          </kbd>
        </button>
      </div>

      {hasUnread && (
        <Button
          variant="ghost"
          size="sm"
          data-testid="next-unread"
          aria-keyshortcuts="Alt+ArrowDown"
          title={t("tree.unreadNav.hint")}
          onKeyDown={onUnreadKey}
          className="mx-2 mb-1 shrink-0 justify-start px-2 text-accent"
          onClick={nextUnread}
        >
          <ArrowDownToLine aria-hidden className="size-4" />
          <span className="min-w-0 flex-1 truncate text-left">
            {t("tree.unreadNav.next")}
          </span>
          {mentions > 0 && (
            <span
              className="text-danger tabular-nums"
              aria-label={t("tree.mentions", { count: mentions })}
            >
              @{mentions > 99 ? "99+" : mentions}
            </span>
          )}
          {total > 0 && (
            <span
              className="rounded-full bg-active px-1.5 tabular-nums"
              aria-label={t("tree.unread", { count: total })}
            >
              {total > 99 ? "99+" : total}
            </span>
          )}
        </Button>
      )}

      <ScrollArea
        ref={scrollArea}
        className="min-h-0 flex-1"
        onKeyDownCapture={onUnreadKey}
      >
        <DirectMessageList
          unread={state?.unread ?? []}
          users={state?.users ?? []}
          selfUserId={state?.selfUserId ?? 0}
          members={state?.members ?? []}
          activePeerId={dmPeerId}
          serverId={state?.server?.id ?? null}
          onOpen={openDm}
        />
        <div className="px-2 pb-2">
          <ChannelTree
            key={session}
            revealRef={revealChannel}
            channels={state?.channels ?? []}
            users={state?.users ?? []}
            roles={state?.roles ?? []}
            selfUserId={state?.selfUserId ?? 0}
            selectedChannelId={selectedChannelId}
            unread={queue}
            onSelectChannel={openChannelChat}
            onJoinChannel={(channel) => void joinVoiceChannel(channel.id)}
            onWatchStream={(userId) => {
              const user = state?.users.find((item) => item.id === userId);
              if (!user) {
                return;
              }
              selectChannel(user.channelId);
              setView("streams");
              void watchStreamInChannel(user.channelId, userId);
            }}
            speakingUserIds={speaking}
            onUserContextMenu={(user, position) => {
              openUserMenu(user.id, position.x, position.y);
            }}
            serverId={state?.server?.id ?? null}
            canMoveMembers={canMoveMembers}
            onMoveUser={(userId, channelId) => {
              void sendAdmin(memberMove(userId, channelId)).catch((error: unknown) =>
                setActionError(asCoreError(error)),
              );
            }}
          />
        </div>
      </ScrollArea>

      {!docked && <footer className="shrink-0 border-t border-border px-2 py-2">
        <VoiceControls />
      </footer>}

      <UserContextMenu />
    </aside>
  );
}
