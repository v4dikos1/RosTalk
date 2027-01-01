import { useImperativeHandle, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { KeyboardEvent, Ref } from "react";
import { useTranslation } from "react-i18next";

import type { ChannelView, RoleView, UnreadView, UserView } from "@/core/api";
import { sortedChannels } from "@/lib/channels";
import { participantKey, participantPreference } from "@/lib/settings";
import { streamViewers } from "@/lib/streamViewers";
import { cn } from "@/lib/utils";
import { useSettingsStore } from "@/store/settingsStore";

import { ChannelRow } from "./ChannelRow";
import { UserRow } from "./UserRow";

export interface ChannelTreeProps {
  channels: ChannelView[];
  users: UserView[];
  roles: RoleView[];
  selfUserId: number;
  selectedChannelId: number | null;
  /** Unread counters of visible channels. */
  unread?: UnreadView[];
  /** Reveal and focus a chat without activating its voice action. */
  revealRef?: Ref<(channelId: number) => void>;
  onSelectChannel: (channelId: number | null) => void;
  onJoinChannel?: (channel: ChannelView) => void;
  /** A click on a live user opens their screen instead of the member list. */
  onWatchStream?: (userId: number) => void;
  /** Users currently talking, measured by the audio engine. */
  speakingUserIds?: ReadonlySet<number>;
  onUserContextMenu?: (
    user: UserView,
    position: { x: number; y: number },
  ) => void;
  /** Server identity used for per-user preferences. */
  serverId?: string | null;
  /** Dragging a person into another channel is server moderation (3.2). */
  canMoveMembers?: boolean;
  onMoveUser?: (userId: number, channelId: number) => void;
  className?: string;
}

interface ChannelRowModel {
  key: string;
  interactive: true;
  kind: "channel";
  channel: ChannelView;
  depth: number;
  hasChildren: boolean;
  expanded: boolean;
  userCount: number;
}

interface UserRowModel {
  key: string;
  interactive: true;
  kind: "user";
  user: UserView;
  depth: number;
}

type RowModel = ChannelRowModel | UserRowModel;

/**
 * Channel tree from design 5.4.
 *
 * Markup is a flat ARIA tree: every channel and every person is a `treeitem`
 * button under one `role=tree` container, with `aria-level`. Nested
 * interactive groups would be invalid, and a flat tree keeps roving focus
 * simple (stage 2.4 requirement 9).
 */
export function ChannelTree({
  channels,
  users,
  roles,
  selfUserId,
  selectedChannelId,
  unread = [],
  revealRef,
  onSelectChannel,
  onJoinChannel,
  onWatchStream,
  speakingUserIds,
  onUserContextMenu,
  serverId = null,
  canMoveMembers = false,
  onMoveUser,
  className,
}: ChannelTreeProps) {
  const { t } = useTranslation();
  const settings = useSettingsStore((state) => state.settings);
  const treeRef = useRef<HTMLDivElement>(null);
  const [collapsed, setCollapsed] = useState<ReadonlySet<number>>(new Set());
  const [focusKey, setFocusKey] = useState<string | null>(null);
  const [draggingUser, setDraggingUser] = useState<number | null>(null);
  const [dropChannel, setDropChannel] = useState<number | null>(null);

  const pendingFocus = useRef<number | null>(null);
  useImperativeHandle(revealRef, () => (channelId) => {
    const parents = new Map(channels.map((channel) => [channel.id, channel.parentId]));
    const ancestors = new Set<number>();
    let parent = parents.get(channelId);
    while (parent && !ancestors.has(parent)) {
      ancestors.add(parent);
      parent = parents.get(parent);
    }
    pendingFocus.current = channelId;
    setCollapsed((current) => {
      const next = new Set(current);
      for (const id of ancestors) next.delete(id);
      return next;
    });
  }, [channels]);

  // The destination button only exists after its ancestors have expanded.
  useLayoutEffect(() => {
    const id = pendingFocus.current;
    pendingFocus.current = null;
    if (id !== null) {
      treeRef.current?.querySelector<HTMLElement>(`[data-channel-id="${id}"]`)?.focus();
    }
  }, [collapsed]);

  const unreadByChannel = useMemo(() => {
    const map = new Map<number, { unread: number; mentions: number }>();
    for (const counter of unread) {
      if (counter.channelId !== 0) {
        map.set(counter.channelId, {
          unread: counter.unread,
          mentions: counter.mentions,
        });
      }
    }
    return map;
  }, [unread]);

  const rows = useMemo<RowModel[]>(() => {
    const byParent = new Map<number, ChannelView[]>();
    const ids = new Set(channels.map((channel) => channel.id));
    for (const channel of sortedChannels(channels)) {
      const parent =
        channel.parentId !== 0 && ids.has(channel.parentId)
          ? channel.parentId
          : 0;
      const list = byParent.get(parent) ?? [];
      list.push(channel);
      byParent.set(parent, list);
    }

    const result: RowModel[] = [];
    const seen = new Set<number>();
    function walk(parentId: number, depth: number) {
      for (const channel of byParent.get(parentId) ?? []) {
        if (seen.has(channel.id)) {
          continue; // A malformed parent loop must not hang the UI.
        }
        seen.add(channel.id);
        const children = byParent.get(channel.id) ?? [];
        const members = users
          .filter((user) => user.channelId === channel.id)
          .sort((a, b) => {
            if (a.id === selfUserId) return -1;
            if (b.id === selfUserId) return 1;
            return a.nickname.localeCompare(b.nickname) || a.id - b.id;
          });
        const expanded = !collapsed.has(channel.id) || children.length === 0;
        result.push({
          key: `channel:${channel.id}`,
          interactive: true,
          kind: "channel",
          channel,
          depth,
          hasChildren: children.length > 0,
          expanded,
          userCount: members.length,
        });
        if (expanded) {
          for (const user of members) {
            result.push({
              key: `user:${user.id}`,
              interactive: true,
              kind: "user",
              user,
              depth: depth + 1,
            });
          }
          walk(channel.id, depth + 1);
        }
      }
    }
    walk(0, 1);
    return result;
  }, [channels, users, collapsed, selfUserId]);

  const items = useMemo(
    () => rows.filter((row): row is ChannelRowModel | UserRowModel => row.interactive),
    [rows],
  );
  const selectedKey =
    selectedChannelId !== null ? `channel:${selectedChannelId}` : null;
  const effectiveFocus = useMemo(() => {
    if (focusKey && items.some((row) => row.key === focusKey)) {
      return focusKey;
    }
    if (selectedKey && items.some((row) => row.key === selectedKey)) {
      return selectedKey;
    }
    return items[0]?.key ?? null;
  }, [focusKey, items, selectedKey]);

  function focusRow(key: string) {
    setFocusKey(key);
    const node = treeRef.current?.querySelector<HTMLElement>(
      `[data-tree-key="${key}"]`,
    );
    node?.focus();
  }

  function activate(row: ChannelRowModel | UserRowModel) {
    if (row.kind === "channel") {
      onSelectChannel(row.channel.id);
      if (row.channel.kind === "voice" && onJoinChannel) {
        onJoinChannel(row.channel);
      }
    } else if (row.user.streaming && onWatchStream) {
      onWatchStream(row.user.id);
    } else {
      onSelectChannel(row.user.channelId);
    }
  }

  function toggle(channelId: number) {
    setCollapsed((current) => {
      const next = new Set(current);
      if (next.has(channelId)) {
        next.delete(channelId);
      } else {
        next.add(channelId);
      }
      return next;
    });
  }

  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    const active = document.activeElement;
    const index = items.findIndex((row) => {
      const node = treeRef.current?.querySelector<HTMLElement>(
        `[data-tree-key="${row.key}"]`,
      );
      return node === active;
    });
    if (index === -1) {
      return;
    }
    const row = items[index];
    if (!row) {
      return;
    }

    if (event.key === "ArrowDown") {
      event.preventDefault();
      focusRow(items[Math.min(items.length - 1, index + 1)]?.key ?? row.key);
      return;
    }
    if (event.key === "ArrowUp") {
      event.preventDefault();
      focusRow(items[Math.max(0, index - 1)]?.key ?? row.key);
      return;
    }
    if (event.key === "Home") {
      event.preventDefault();
      focusRow(items[0]?.key ?? row.key);
      return;
    }
    if (event.key === "End") {
      event.preventDefault();
      focusRow(items[items.length - 1]?.key ?? row.key);
      return;
    }
    if (row.kind === "channel" && event.key === "ArrowRight") {
      event.preventDefault();
      if (row.hasChildren && !row.expanded) {
        toggle(row.channel.id);
      } else if (row.hasChildren) {
        const next = items[index + 1];
        if (next) {
          focusRow(next.key);
        }
      }
      return;
    }
    if (event.key === "ArrowLeft") {
      event.preventDefault();
      if (row.kind === "channel" && row.hasChildren && row.expanded) {
        toggle(row.channel.id);
      } else {
        // Focus the nearest parent channel row above.
        for (let cursor = index - 1; cursor >= 0; cursor -= 1) {
          const candidate = items[cursor];
          if (candidate?.kind === "channel" && candidate.depth < row.depth) {
            focusRow(candidate.key);
            break;
          }
        }
      }
      return;
    }
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      if (!event.repeat) activate(row);
    }
    if (
      row.kind === "user" &&
      (event.key === "ContextMenu" ||
        (event.shiftKey && event.key === "F10")) &&
      onUserContextMenu
    ) {
      event.preventDefault();
      const node = treeRef.current?.querySelector<HTMLElement>(
        `[data-tree-key="${row.key}"]`,
      );
      const rect = node?.getBoundingClientRect();
      onUserContextMenu(row.user, {
        x: rect?.left ?? 0,
        y: rect?.bottom ?? 0,
      });
    }
  }

  if (rows.length === 0) {
    return (
      <nav aria-label={t("tree.label")} className={cn("min-h-0", className)}>
        <div role="tree" aria-label={t("tree.label")}>
          <p className="px-2 py-3 text-[12px] text-faint">
            {t("tree.noChannels")}
          </p>
        </div>
      </nav>
    );
  }

  return (
    <nav aria-label={t("tree.label")} className={cn("min-h-0", className)}>
      <div
        ref={treeRef}
        role="tree"
        aria-label={t("tree.label")}
        onKeyDown={onKeyDown}
        data-testid="channel-tree"
        className="space-y-px"
      >
        {rows.map((row, rowIndex) => {
          if (row.kind === "channel") {
            return (
              <ChannelRow
                key={row.key}
                channel={row.channel}
                depth={row.depth - 1}
                selected={row.channel.id === selectedChannelId}
                connected={
                  users.find((user) => user.id === selfUserId)?.channelId ===
                  row.channel.id
                }
                hasChildren={row.hasChildren}
                expanded={row.expanded}
                userCount={row.userCount}
                unread={unreadByChannel.get(row.channel.id)?.unread ?? 0}
                mentions={unreadByChannel.get(row.channel.id)?.mentions ?? 0}
                groupStart={rowIndex > 0 && row.depth === 1}
                tabIndex={effectiveFocus === row.key ? 0 : -1}
                ariaLevel={row.depth}
                dataTreeKey={row.key}
                onFocus={() => setFocusKey(row.key)}
                onClick={() => {
                  setFocusKey(row.key);
                  onSelectChannel(row.channel.id);
                }}
                onJoin={
                  onJoinChannel
                    ? () => {
                        setFocusKey(row.key);
                        onJoinChannel(row.channel);
                      }
                    : undefined
                }
                onToggle={
                  row.hasChildren ? () => toggle(row.channel.id) : undefined
                }
                dropActive={
                  draggingUser !== null &&
                  dropChannel === row.channel.id &&
                  row.channel.kind === "voice"
                }
                onDragOverRow={
                  canMoveMembers && draggingUser !== null && row.channel.kind === "voice"
                    ? (event) => {
                        event.preventDefault();
                        setDropChannel(row.channel.id);
                      }
                    : undefined
                }
                onDropRow={
                  canMoveMembers && row.channel.kind === "voice"
                    ? (event) => {
                        event.preventDefault();
                        const raw = event.dataTransfer.getData("text/plain");
                        const userId = Number(raw.replace(/^rostalk-user:/, ""));
                        if (Number.isFinite(userId) && userId > 0 && onMoveUser) {
                          onMoveUser(userId, row.channel.id);
                        }
                        setDraggingUser(null);
                        setDropChannel(null);
                      }
                    : undefined
                }
              />
            );
          }
          const preference = participantPreference(
            settings,
            participantKey(serverId, row.user.id),
          );
          return (
            <UserRow
              key={row.key}
              user={row.user}
              isSelf={row.user.id === selfUserId}
              roles={roles}
              serverId={serverId}
              speaking={speakingUserIds?.has(row.user.id) ?? false}
              localMuted={preference.muted}
              localVolume={preference.volume}
              viewers={
                row.user.streaming ? streamViewers(users, row.user.id) : []
              }
              tabIndex={effectiveFocus === row.key ? 0 : -1}
              ariaLevel={row.depth}
              dataTreeKey={row.key}
              onFocus={() => setFocusKey(row.key)}
              onClick={() => {
                setFocusKey(row.key);
                onSelectChannel(row.user.channelId);
              }}
              draggable={canMoveMembers && row.user.id !== selfUserId}
              onDragStartUser={
                canMoveMembers && row.user.id !== selfUserId
                  ? (event) => {
                      event.dataTransfer.effectAllowed = "move";
                      event.dataTransfer.setData(
                        "text/plain",
                        `rostalk-user:${row.user.id}`,
                      );
                      setDraggingUser(row.user.id);
                    }
                  : undefined
              }
              onDragEndUser={() => {
                setDraggingUser(null);
                setDropChannel(null);
              }}
              onContextMenu={
                onUserContextMenu
                  ? (event) => {
                      event.preventDefault();
                      setFocusKey(row.key);
                      const rect = event.currentTarget.getBoundingClientRect();
                      onUserContextMenu(row.user, {
                        x: event.clientX || rect.left,
                        y: event.clientY || rect.bottom,
                      });
                    }
                  : undefined
              }
            />
          );
        })}
      </div>
    </nav>
  );
}
