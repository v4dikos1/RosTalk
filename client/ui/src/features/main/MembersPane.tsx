import { Hash, Volume2, VolumeX, X } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { UserStateIcons } from "@/components/channels/UserStateIcons";
import { PresenceDot } from "@/components/common/PresenceDot";
import { UserAvatar } from "@/components/common/UserAvatar";
import { MemberProfileDialog } from "@/components/profile/MemberProfileDialog";
import { coreApi } from "@/core";
import { useAppStore } from "@/store/appStore";
import { useChatStore } from "@/store/chatStore";
import { useSettingsStore } from "@/store/settingsStore";
import { useVoiceStore } from "@/store/voiceStore";
import { StreamViewerCount } from "@/components/streams/StreamViewers";
import type { ChannelView, MemberView, RoleView, UserView } from "@/core/api";
import { roleName, roleNameStyle } from "@/lib/roles";
import { participantKey } from "@/lib/settings";
import { streamViewers } from "@/lib/streamViewers";
import { formatRelative } from "@/lib/time";
import { cn } from "@/lib/utils";

export interface MembersPaneProps {
  /** The open channel; its voice members come first. */
  channel: ChannelView;
  users: UserView[];
  /** The whole directory, online and offline (stage P35). */
  members: MemberView[];
  channels: ChannelView[];
  roles: RoleView[];
  selfUserId: number;
  speakingUserIds: ReadonlySet<number>;
  /** Server identity for the avatar palette. */
  serverId: string | null;
  /** Presence is only meaningful while the control plane is connected. */
  connected: boolean;
  /** Always visible on a narrow window: the pane is an overlay there. */
  overlay?: boolean;
  onClose: () => void;
  /** Opens the user context menu at a position (right click, Shift+F10 or Menu). */
  onUserMenu: (user: UserView, position: { x: number; y: number }) => void;
  /** Opens the profile section when your own row is activated (stage P27). */
  onOpenProfile: () => void;
}

/**
 * Right-hand member pane (stage P8).
 *
 * Above: the people in the open voice channel with speaking, microphone,
 * sound, stream and role state. Below: everyone else online on the server,
 * grouped by channel, then the offline members of the directory with their
 * last-seen time (stage P35).
 *
 * Stage P27: the primary click (or Enter) on another participant opens a
 * read-only profile (stage P36), while the context action and
 * Shift+F10/ContextMenu keep the user menu. Your own row opens the profile
 * instead, which is where the avatar editor lives now.
 */
export function MembersPane({
  channel,
  users,
  members,
  channels,
  roles,
  selfUserId,
  speakingUserIds,
  serverId,
  connected,
  overlay = false,
  onClose,
  onUserMenu,
  onOpenProfile,
}: MembersPaneProps) {
  const gameEnabled = useSettingsStore((s) => s.persistedNewYear === "enabled" && s.settings?.plugins.newYear === "enabled");
  const gameTarget = useAppStore((s) => s.newYearTarget);
  const gamePhase = useAppStore((s) => s.newYearPhase);
  const gameOpen = gameEnabled && (gamePhase === "active" || gamePhase === "gallery");
  const { t } = useTranslation();
  const locale = useSettingsStore((store) => store.settings?.locale ?? "ru");
  // Manual mutes are saved per `server_id:user_id`; the overlay is the engine's
  // temporary mute-all of this channel (P36). The pane shows the union.
  const participants = useSettingsStore((store) => store.settings?.participants);
  const channelMute = useVoiceStore((store) => store.state?.channelMute);
  // The open profile remembers its server and, for an online participant, the
  // join: the target is resolved from the current users every render, so a new
  // picture arrives in place. A server switch or a departed participant makes
  // the dialog close; an offline row is gone when it leaves the directory.
  // Clearing the request during render means a later return of the same id or
  // server needs a new click. The row that opened it lives in a ref and
  // receives focus only while it is still in the document.
  const [profileView, setProfileView] = useState<{
    userId: number;
    serverId: string | null;
    /** The join of an online participant; `null` for an offline directory row. */
    connectedAt: number | null;
    attempt: number;
    open: boolean;
  } | null>(null);
  // Strictly increasing across openings, so a failure from an earlier open
  // can never match a later one even after the request state was cleared.
  const profileAttempt = useRef(0);
  // Focus target for a close that was not requested by the page (a departed
  // participant or a server switch). It is written only in event handlers.
  const profileRestore = useRef<HTMLElement | null>(null);
  const treeRestore = useRef<HTMLElement | null>(null);

  const byName = useMemo(
    () => (a: UserView, b: UserView) =>
      a.id === selfUserId
        ? -1
        : b.id === selfUserId
          ? 1
          : a.nickname.localeCompare(b.nickname) || a.id - b.id,
    [selfUserId],
  );

  const inChannel = useMemo(
    () =>
      users
        .filter((user) => user.channelId === channel.id)
        .slice()
        .sort(byName),
    [users, channel.id, byName],
  );

  // "Online on the server" lists the other channels only: the open channel is
  // already above, and repeating it would read as a second, different group.
  const elsewhere = useMemo(() => {
    const order = channels
      .slice()
      .sort(
        (a, b) => a.position - b.position || a.name.localeCompare(b.name),
      );
    const groups: Array<{ id: number; name: string; kind: ChannelView["kind"]; users: UserView[] }> =
      [];
    for (const entry of order) {
      if (entry.id === channel.id) {
        continue;
      }
      const members = users
        .filter((user) => user.channelId === entry.id)
        .slice()
        .sort(byName);
      if (members.length > 0) {
        groups.push({
          id: entry.id,
          name: entry.name,
          kind: entry.kind,
          users: members,
        });
      }
    }
    const idle = users
      .filter((user) => user.channelId === 0)
      .slice()
      .sort(byName);
    if (idle.length > 0) {
      groups.push({
        id: 0,
        name: t("members.noChannel"),
        kind: "text",
        users: idle,
      });
    }
    return groups;
  }, [channels, users, channel.id, byName, t]);

  // Presence is `users`; the directory adds offline rows below. A member is
  // offline exactly when its id is not in the live user list.
  const offline = useMemo(() => {
    const onlineIds = new Set(users.map((user) => user.id));
    return members
      .filter((member) => !onlineIds.has(member.id))
      .slice()
      .sort(
        (a, b) =>
          b.lastSeenAtUnixMs - a.lastSeenAtUnixMs || a.id - b.id,
      );
  }, [members, users]);

  const onlineCount =
    channel.kind === "voice" ? inChannel.length : users.length;

  const mutedAll = (channelMute?.length ?? 0) > 0;
  // The button is only offered where the snapshot has somebody to take: the
  // open voice channel must contain at least one other member.
  const canMuteAll =
    channel.kind === "voice" &&
    inChannel.some((user) => user.id !== selfUserId);
  const locallyMuted = (user: UserView): boolean => {
    if (user.id === selfUserId) {
      return false;
    }
    const manual =
      participants?.find(
        (entry) => entry.key === participantKey(serverId, user.id),
      )?.muted ?? false;
    return manual || (channelMute?.includes(user.id) ?? false);
  };

  async function toggleMuteAll() {
    try {
      const applied = await coreApi.toggleChannelMute();
      if (!applied) {
        useChatStore.getState().pushNotice({
          key: null,
          title: t("members.muteAllNobody"),
          body: "",
          mention: false,
          voice: true,
        });
      }
    } catch {
      // The next engine snapshot is the source of truth; no dialog for this.
    }
  }

  function openMenu(
    user: UserView,
    position: { x: number; y: number },
  ) {
    onUserMenu(user, position);
  }

  function openPrimary(user: UserView, row: HTMLElement) {
    if (user.id === selfUserId) {
      onOpenProfile();
      return;
    }
    profileAttempt.current += 1;
    profileRestore.current = row;
    useAppStore.getState().setAvatarViewerOpen(true);
    setProfileView({
      userId: user.id,
      serverId,
      connectedAt: user.connectedAtUnixMs,
      attempt: profileAttempt.current,
      open: true,
    });
  }

  /** An offline row keeps no voice state: its id only lives in the directory. */
  function openOffline(member: MemberView, row: HTMLElement) {
    profileAttempt.current += 1;
    profileRestore.current = row;
    useAppStore.getState().setAvatarViewerOpen(true);
    setProfileView({
      userId: member.id,
      serverId,
      connectedAt: null,
      attempt: profileAttempt.current,
      open: true,
    });
  }

  const onlineCandidate =
    profileView === null
      ? null
      : (users.find((user) => user.id === profileView.userId) ?? null);
  const memberCandidate =
    profileView === null
      ? null
      : (members.find((member) => member.id === profileView.userId) ?? null);
  // A departed participant, a vanished directory row or a server switch
  // finishes the request for good: clearing it during render (the supported
  // "adjust state on prop change" path) means a later return of the same id or
  // server needs a new click. An offline member who comes online keeps the
  // dialog: the same id stays in the directory.
  const profileTargetGone =
    profileView !== null &&
    (profileView.serverId !== serverId ||
      (profileView.connectedAt !== null
        ? onlineCandidate === null ||
          onlineCandidate.connectedAtUnixMs !== profileView.connectedAt
        : memberCandidate === null));
  if (profileTargetGone) {
    setProfileView(null);
  }
  const profileUser = profileTargetGone ? null : onlineCandidate;
  const profileMember = profileTargetGone ? null : memberCandidate;
  const profileOpen =
    profileView?.open === true &&
    (profileUser !== null || profileMember !== null);
  useEffect(() => {
    if (!profileOpen) useAppStore.getState().setAvatarViewerOpen(false);
  }, [profileOpen]);
  useEffect(() => () => { useAppStore.getState().setAvatarViewerOpen(false); }, []);

  // Focus belongs to the close, not to a row that may already be gone.
  useEffect(() => {
    if (profileView === null && profileRestore.current?.isConnected) {
      profileRestore.current.focus();
    }
  }, [profileView]);

  useEffect(() => {
    if (gameTarget !== null || treeRestore.current === null) return;
    const row = treeRestore.current;
    treeRestore.current = null;
    const frame = requestAnimationFrame(() => { if (row.isConnected) row.focus(); });
    return () => cancelAnimationFrame(frame);
  }, [gameTarget]);

  return (
    <aside
      data-testid="members-pane"
      data-layout={overlay ? "overlay" : "docked"}
      aria-label={t("members.title")}
      className={cn(
        "sheet sheet-members flex w-60 shrink-0 flex-col bg-surface",
        overlay &&
          "absolute inset-y-0 right-0 z-30 rounded-none border-l border-border shadow-panel",
      )}
    >
      <header className="flex h-12 shrink-0 items-center gap-2 px-3">
        <h2 className="min-w-0 flex-1 truncate text-[13px] font-medium text-foreground">
          {t("members.title")}
        </h2>
        <span className="shrink-0 text-[11px] tabular-nums text-faint">
          {onlineCount}
        </span>
        {canMuteAll ? (
          <button
            type="button"
            aria-pressed={mutedAll}
            aria-label={
              mutedAll ? t("members.unmuteAll") : t("members.muteAll")
            }
            title={mutedAll ? t("members.unmuteAll") : t("members.muteAll")}
            onClick={() => void toggleMuteAll()}
            data-testid="members-mute-all"
            className={cn(
              "inline-flex size-7 shrink-0 items-center justify-center rounded-sm transition-colors duration-150",
              mutedAll
                ? "bg-danger/15 text-danger"
                : "text-faint hover:bg-hover hover:text-foreground",
            )}
          >
            <VolumeX className="size-3.5" aria-hidden />
          </button>
        ) : null}
        <button
          type="button"
          aria-label={t("members.hide")}
          title={t("members.hide")}
          onClick={onClose}
          data-testid="members-pane-close"
          className="inline-flex size-7 shrink-0 items-center justify-center rounded-sm text-faint transition-colors duration-150 hover:bg-hover hover:text-foreground"
        >
          <X className="size-3.5" aria-hidden />
        </button>
      </header>

      <div className="min-h-0 flex-1 overflow-y-auto px-1.5 pb-2">
        {channel.kind === "voice" ? (
          <section aria-label={t("members.count", { count: inChannel.length })}>
            <p className="px-2 pb-1 text-[12px] font-medium text-faint">
              {channel.name}
            </p>
            {inChannel.length === 0 ? (
              <p
                className="px-3 py-1 text-[11px] text-faint"
                data-testid="members-empty"
              >
                {t("members.empty")}
              </p>
            ) : (
              <ul className="space-y-px">
                {inChannel.map((user) => (
                  <li key={user.id}>
                    <MemberRow
                      user={user}
                      isSelf={user.id === selfUserId}
                      roles={roles}
                      serverId={serverId}
                      speaking={speakingUserIds.has(user.id)}
                      online={connected}
                      localMuted={locallyMuted(user)}
                      viewers={
                        user.streaming ? streamViewers(users, user.id) : []
                      }
                      onPrimary={(row) => openPrimary(user, row)}
                      onMenu={(position) => openMenu(user, position)}
                    />
                  </li>
                ))}
              </ul>
            )}
          </section>
        ) : null}

        {channel.kind === "text" || elsewhere.length > 0 ? (
          <section
            className={cn(
              channel.kind === "voice" && "mt-5",
            )}
          >
            <p className="px-2 pb-1 text-[12px] font-medium text-faint">
              {t("members.onlineTitle")}
            </p>
            {elsewhere.length === 0 ? (
              <p className="px-3 py-1 text-[11px] text-faint">
                {t("members.onlineEmpty")}
              </p>
            ) : null}
            {elsewhere.map((group) => {
              const Icon = group.kind === "voice" ? Volume2 : Hash;
              return (
                <div key={group.id} className="mb-1">
                  <p className="mt-1.5 flex items-center gap-1.5 px-2 py-0.5 text-[11px] text-faint">
                    <Icon className="size-3 shrink-0" aria-hidden />
                    <span className="min-w-0 truncate">{group.name}</span>
                  </p>
                  <ul className="space-y-px">
                    {group.users.map((user) => (
                      <li key={user.id}>
                        <MemberRow
                          user={user}
                          isSelf={user.id === selfUserId}
                          roles={roles}
                          serverId={serverId}
                          speaking={speakingUserIds.has(user.id)}
                          online={connected}
                          localMuted={locallyMuted(user)}
                          compact
                          viewers={
                            user.streaming ? streamViewers(users, user.id) : []
                          }
                          onPrimary={(row) => openPrimary(user, row)}
                          onMenu={(position) => openMenu(user, position)}
                        />
                      </li>
                    ))}
                  </ul>
                </div>
              );
            })}
          </section>
        ) : null}

        {offline.length > 0 ? (
          <section
            className="mt-5"
            aria-label={t("members.offlineTitle")}
            data-testid="members-offline"
          >
            <p className="px-2 pb-1 text-[12px] font-medium text-faint">
              {t("members.offlineTitle")}
            </p>
            <ul className="space-y-px">
              {offline.map((member) => (
                <li key={member.id}>
                  <OfflineMemberRow
                    member={member}
                    roles={roles}
                    serverId={serverId}
                    locale={locale}
                    onPrimary={(row) => openOffline(member, row)}
                  />
                </li>
              ))}
            </ul>
          </section>
        ) : null}
      </div>
      <MemberProfileDialog
        open={profileOpen}
        user={profileUser}
        member={profileMember}
        attempt={profileView?.attempt ?? 0}
        onOpenChange={(next) => {
          if (!next) {
            useAppStore.getState().setAvatarViewerOpen(false);
            setProfileView(null);
          }
        }}
        serverId={serverId}
        roles={roles}
        channels={channels}
        locale={locale}
        onOpenTree={connected && gameOpen && (profileUser ?? profileMember) ? () => { const peer = profileUser ?? profileMember; if (!peer) return; treeRestore.current = profileRestore.current; useAppStore.getState().openNewYear({ kind: "peer", userId: peer.id, nickname: peer.nickname }); useAppStore.getState().setAvatarViewerOpen(false); setProfileView(null); } : undefined}
      />
    </aside>
  );
}

function MemberRow({
  user,
  isSelf,
  roles,
  serverId,
  speaking,
  online,
  localMuted,
  viewers = [],
  compact = false,
  onPrimary,
  onMenu,
}: {
  user: UserView;
  isSelf: boolean;
  roles: RoleView[];
  serverId: string | null;
  speaking: boolean;
  online: boolean;
  /** Manually muted or covered by the mute-all overlay (P36). */
  localMuted: boolean;
  viewers?: UserView[];
  compact?: boolean;
  onPrimary: (row: HTMLButtonElement) => void;
  onMenu: (position: { x: number; y: number }) => void;
}) {
  const { t } = useTranslation();
  const highestRole = roles
    .filter((role) => user.roleIds.includes(role.id))
    .sort((a, b) => b.position - a.position)[0];
  const showRole = highestRole !== undefined && highestRole.position > 1;
  const roleLabel = roleName(highestRole, t);
  const displayName = user.nickname;

  function showMenu(row: HTMLButtonElement) {
    const rect = row.getBoundingClientRect();
    onMenu({ x: rect.left, y: rect.bottom });
  }

  return (
    <button
      type="button"
      onClick={(event) => onPrimary(event.currentTarget)}
      onContextMenu={(event) => {
        event.preventDefault();
        onMenu({ x: event.clientX, y: event.clientY });
      }}
      onKeyDown={(event) => {
        // A keyboard context menu is Shift+F10 or the dedicated Menu key.
        if (
          (event.key === "F10" && event.shiftKey) ||
          event.key === "ContextMenu"
        ) {
          event.preventDefault();
          showMenu(event.currentTarget);
        }
      }}
      title={
        isSelf
          ? t("members.openProfile")
          : t("members.openMember", { name: user.nickname })
      }
      data-testid={`member-pane-${user.id}`}
      className={cn(
        "flex w-full items-center gap-2.5 rounded-md px-2 text-left transition-colors duration-150 hover:bg-hover focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-accent",
        compact ? "row-dense" : "h-10",
      )}
    >
      <span className="relative inline-flex shrink-0">
        <UserAvatar
          name={displayName}
          color={user.color}
          role={showRole ? roleLabel : undefined}
          serverId={serverId}
          userId={user.id}
          avatarHash={user.avatarHash}
          speaking={speaking}
          // One avatar size for every row of the pane (P45): the open channel,
          // the other online groups and the offline directory all read as the
          // same list. The channel group keeps its weight from the taller row,
          // the heading and the role line, not from a bigger picture.
          size="sm"
        />
        <PresenceDot online={online && !user.voice.away} />
      </span>
      <span className="min-w-0 flex-1">
        <span
          className={cn(
            "block truncate text-[13px]",
            speaking ? "font-medium text-foreground" : "text-muted",
          )}
          style={roleNameStyle(user.color)}
        >
          {displayName}
        </span>
        {!compact && showRole ? (
          <span className="block truncate text-[11px] leading-tight text-faint">
            {roleLabel}
          </span>
        ) : null}
      </span>
      {localMuted ? (
        <span
          role="img"
          aria-label={t("users.localMuted")}
          title={t("users.localMuted")}
          data-testid={`member-local-muted-${user.id}`}
          className="inline-flex shrink-0 text-danger"
        >
          <VolumeX className="size-3.5" aria-hidden />
        </span>
      ) : null}
      <UserStateIcons
        voice={user.voice}
        streaming={user.streaming}
        speaking={speaking}
      />
      {user.streaming ? (
        <StreamViewerCount
          viewers={viewers}
          testId={`member-viewers-${user.id}`}
        />
      ) : null}
    </button>
  );
}

/**
 * One offline directory row: dimmed, with the last-seen time instead of the
 * voice state. It opens the same read-only profile as an online row; the
 * dialog shows only the directory data it has.
 */
function OfflineMemberRow({
  member,
  roles,
  serverId,
  locale,
  onPrimary,
}: {
  member: MemberView;
  roles: RoleView[];
  serverId: string | null;
  locale: "ru" | "en";
  onPrimary: (row: HTMLButtonElement) => void;
}) {
  const { t } = useTranslation();
  const highestRole = roles
    .filter((role) => member.roleIds.includes(role.id))
    .sort((a, b) => b.position - a.position)[0];
  const roleLabel = roleName(highestRole, t);

  return (
    <button
      type="button"
      onClick={(event) => onPrimary(event.currentTarget)}
      title={t("members.openMember", { name: member.nickname })}
      data-testid={`member-pane-offline-${member.id}`}
      className="flex h-10 w-full items-center gap-2.5 rounded-md px-2 text-left opacity-60 transition-opacity duration-150 hover:opacity-100 focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-accent"
    >
      <UserAvatar
        name={member.nickname}
        color={member.color}
        role={
          highestRole !== undefined && highestRole.position > 1
            ? roleLabel
            : undefined
        }
        serverId={serverId}
        userId={member.id}
        avatarHash={member.avatarHash}
        size="sm"
      />
      <span className="min-w-0 flex-1">
        <span
          className="block truncate text-[13px] text-muted"
          style={roleNameStyle(member.color)}
        >
          {member.nickname}
        </span>
        <span className="block truncate text-[11px] leading-tight text-faint">
          {t("members.lastSeen", {
            time: formatRelative(member.lastSeenAtUnixMs, locale),
          })}
        </span>
      </span>
    </button>
  );
}
