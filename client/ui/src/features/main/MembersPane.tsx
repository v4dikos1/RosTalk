import { Hash, ListFilter, Search, Volume2, VolumeX, X } from "lucide-react";
import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
} from "react";
import { useTranslation } from "react-i18next";

import { UserStateIcons } from "@/components/channels/UserStateIcons";
import { PresenceDot } from "@/components/common/PresenceDot";
import { UserAvatar } from "@/components/common/UserAvatar";
import { MemberProfileDialog } from "@/components/profile/MemberProfileDialog";
import { Input } from "@/components/ui/input";
import { Select, SelectItem } from "@/components/ui/select";
import { coreApi } from "@/core";
import { useAppStore } from "@/store/appStore";
import { useChatStore } from "@/store/chatStore";
import { useSettingsStore } from "@/store/settingsStore";
import { useVoiceStore } from "@/store/voiceStore";
import { StreamViewerCount } from "@/components/streams/StreamViewers";
import type { ChannelView, MemberView, RoleView, UserView } from "@/core/api";
import { flattenChannels } from "@/lib/channels";
import {
  emptyMemberFilter,
  isMemberFilterActive,
  matchesMemberFilter,
  memberRoleNames,
  roleFilterOptions,
  type MemberDirectoryEntry,
  type MemberFilter,
  type MemberVoiceFilter,
} from "@/lib/memberDirectory";
import { roleName, roleNameStyle } from "@/lib/roles";
import { participantKey } from "@/lib/settings";
import { streamViewers } from "@/lib/streamViewers";
import { formatRelative } from "@/lib/time";
import { cn } from "@/lib/utils";

const RELATIVE_TIME_TICK_MS = 30_000;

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
  // Stable identity of the row that opened the profile: a member who comes
  // online or moves to another group gets a new button, so the old node alone
  // would leave focus on the page body after Escape.
  const profileRestoreId = useRef<number | null>(null);
  const treeRestore = useRef<HTMLElement | null>(null);
  const treeRestoreId = useRef<number | null>(null);
  const paneRef = useRef<HTMLElement>(null);
  const filterPanelRef = useRef<HTMLDivElement>(null);
  const filterButtonRef = useRef<HTMLButtonElement>(null);

  // Ephemeral roster filter. It is local to this pane and is reset on a server
  // switch so a query or role from one server never hides rows of another.
  const [filterOpen, setFilterOpen] = useState(false);
  const [filter, setFilter] = useState<MemberFilter>(emptyMemberFilter);
  const [filterServerId, setFilterServerId] = useState(serverId);
  const [now, setNow] = useState(() => Date.now());
  if (filterServerId !== serverId) {
    setFilterServerId(serverId);
    setFilter(emptyMemberFilter());
    setFilterOpen(false);
  }
  const filterActive = isMemberFilterActive(filter);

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
  // Channels follow the tree order (parent position first), not a flat sort of
  // per-parent positions, so the groups match the sidebar.
  const elsewhere = useMemo(() => {
    const order = flattenChannels(channels).map((entry) => entry.channel);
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

  // The core's mute-all command snapshots the caller's own voice room, not the
  // open channel. Offering it in another room would mute the wrong people (or
  // do nothing), so it belongs only to the channel the self row is in.
  const selfChannelId =
    users.find((user) => user.id === selfUserId)?.channelId ?? 0;
  const inOwnVoiceChannel =
    channel.kind === "voice" && selfChannelId === channel.id;
  const mutedAll = inOwnVoiceChannel && (channelMute?.length ?? 0) > 0;
  const canMuteAll =
    inOwnVoiceChannel &&
    inChannel.some((user) => user.id !== selfUserId);
  const manualMuted = (userId: number): boolean =>
    userId !== selfUserId &&
    (participants?.some(
      (entry) =>
        entry.key === participantKey(serverId, userId) && entry.muted,
    ) ?? false);
  const locallyMuted = (user: UserView): boolean => {
    if (user.id === selfUserId) {
      return false;
    }
    return (
      manualMuted(user.id) ||
      (inOwnVoiceChannel && (channelMute?.includes(user.id) ?? false))
    );
  };

  const onlineEntries = useMemo(() => {
    const map = new Map<number, MemberDirectoryEntry>();
    for (const user of users) {
      const channelName =
        user.channelId === 0
          ? t("members.noChannel")
          : (channels.find((entry) => entry.id === user.channelId)?.name ?? "");
      const flags = user.voice;
      const localMuted =
        user.id !== selfUserId &&
        ((participants?.some(
          (entry) =>
            entry.key === participantKey(serverId, user.id) && entry.muted,
        ) ?? false) ||
          (inOwnVoiceChannel && (channelMute?.includes(user.id) ?? false)));
      map.set(user.id, {
        id: user.id,
        nickname: user.nickname,
        roleIds: user.roleIds,
        roleNames: memberRoleNames(user.roleIds, roles, t),
        channelName,
        online: true,
        inVoice: user.channelId > 0,
        muted:
          flags.selfMuted ||
          flags.serverMuted ||
          flags.selfDeafened ||
          flags.serverDeafened ||
          localMuted,
        away: flags.away,
      });
    }
    return map;
  }, [
    users,
    channels,
    roles,
    t,
    selfUserId,
    participants,
    serverId,
    channelMute,
    inOwnVoiceChannel,
  ]);

  const offlineEntries = useMemo(() => {
    const map = new Map<number, MemberDirectoryEntry>();
    for (const member of offline) {
      map.set(member.id, {
        id: member.id,
        nickname: member.nickname,
        roleIds: member.roleIds,
        roleNames: memberRoleNames(member.roleIds, roles, t),
        channelName: "",
        online: false,
        inVoice: false,
        muted: false,
        away: false,
      });
    }
    return map;
  }, [offline, roles, t]);

  const visibleInChannel = useMemo(() => {
    if (!filterActive) {
      return inChannel;
    }
    return inChannel.filter((user) => {
      const entry = onlineEntries.get(user.id);
      return (
        entry !== undefined && matchesMemberFilter(entry, filter, locale)
      );
    });
  }, [inChannel, filterActive, onlineEntries, filter, locale]);

  const visibleElsewhere = useMemo(() => {
    if (!filterActive) {
      return elsewhere;
    }
    return elsewhere
      .map((group) => ({
        ...group,
        users: group.users.filter((user) => {
          const entry = onlineEntries.get(user.id);
          return (
            entry !== undefined && matchesMemberFilter(entry, filter, locale)
          );
        }),
      }))
      .filter((group) => group.users.length > 0);
  }, [elsewhere, filterActive, onlineEntries, filter, locale]);

  const visibleOffline = useMemo(() => {
    if (!filterActive) {
      return offline;
    }
    return offline.filter((member) => {
      const entry = offlineEntries.get(member.id);
      return (
        entry !== undefined && matchesMemberFilter(entry, filter, locale)
      );
    });
  }, [offline, filterActive, offlineEntries, filter, locale]);

  const totalMatches =
    visibleInChannel.length +
    visibleElsewhere.reduce((sum, group) => sum + group.users.length, 0) +
    visibleOffline.length;

  const roleOptions = useMemo(
    () => roleFilterOptions(roles, t),
    [roles, t],
  );
  if (
    filter.role !== "any" &&
    filter.role !== "none" &&
    !roles.some((role) => String(role.id) === filter.role)
  ) {
    setFilter((current) => ({ ...current, role: "any" }));
  }

  useEffect(() => {
    if (!filterOpen) {
      return;
    }
    filterPanelRef.current?.querySelector("input")?.focus();
  }, [filterOpen]);

  function clearQuery() {
    setFilter((current) => ({ ...current, query: "" }));
    filterPanelRef.current?.querySelector("input")?.focus();
  }

  function clearFilterAndFocus() {
    setFilter(emptyMemberFilter());
    if (filterOpen) {
      filterPanelRef.current?.querySelector("input")?.focus();
    } else {
      filterButtonRef.current?.focus();
    }
  }

  function onFilterKeyDown(event: ReactKeyboardEvent<HTMLDivElement>) {
    if (event.key !== "Escape") {
      return;
    }
    // Events inside a portalled Select menu are not ours to handle.
    if (
      !(event.target instanceof Node) ||
      !filterPanelRef.current?.contains(event.target)
    ) {
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    if (filter.query !== "") {
      setFilter((current) => ({ ...current, query: "" }));
    } else if (filter.role !== "any" || filter.voice !== "any") {
      setFilter((current) => ({ ...current, role: "any", voice: "any" }));
    } else {
      setFilterOpen(false);
      filterButtonRef.current?.focus();
    }
  }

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
    profileRestoreId.current = user.id;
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
    profileRestoreId.current = member.id;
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

  // Relative times in the offline list and an offline profile stay current
  // while they are visible; the timer stops when nothing shows them.
  const showsRelativeTime =
    offline.length > 0 ||
    (profileOpen && profileUser === null && profileMember !== null);
  useEffect(() => {
    if (!showsRelativeTime) {
      return;
    }
    const initial = window.setTimeout(() => setNow(Date.now()), 0);
    const timer = window.setInterval(
      () => setNow(Date.now()),
      RELATIVE_TIME_TICK_MS,
    );
    return () => {
      window.clearTimeout(initial);
      window.clearInterval(timer);
    };
  }, [showsRelativeTime]);

  // Focus belongs to the close, not to a DOM node that may have been replaced
  // when the row changed groups (offline → online or another channel).
  useEffect(() => {
    if (profileView !== null) {
      return;
    }
    const original = profileRestore.current;
    if (original?.isConnected) {
      original.focus();
      return;
    }
    const userId = profileRestoreId.current;
    if (userId === null) {
      return;
    }
    paneRef.current
      ?.querySelector<HTMLElement>(
        `[data-testid="member-pane-${userId}"], [data-testid="member-pane-offline-${userId}"]`,
      )
      ?.focus();
  }, [profileView]);

  useEffect(() => {
    if (gameTarget !== null || treeRestoreId.current === null) return;
    const userId = treeRestoreId.current;
    treeRestoreId.current = null;
    const row =
      treeRestore.current?.isConnected === true
        ? treeRestore.current
        : paneRef.current?.querySelector<HTMLElement>(
            `[data-testid="member-pane-${userId}"], [data-testid="member-pane-offline-${userId}"]`,
          );
    treeRestore.current = null;
    const frame = requestAnimationFrame(() => { if (row?.isConnected) row.focus(); });
    return () => cancelAnimationFrame(frame);
  }, [gameTarget]);

  const showVoiceSection =
    channel.kind === "voice" && (!filterActive || visibleInChannel.length > 0);
  const showOnlineSection = filterActive
    ? visibleElsewhere.length > 0
    : channel.kind === "text" || elsewhere.length > 0;

  return (
    <aside
      ref={paneRef}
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
        <button
          ref={filterButtonRef}
          type="button"
          aria-expanded={filterOpen}
          aria-controls="members-filter-panel"
          aria-label={t("members.filter.toggle")}
          title={t("members.filter.toggle")}
          onClick={() => setFilterOpen((open) => !open)}
          data-testid="members-filter-toggle"
          className={cn(
            "relative inline-flex size-7 shrink-0 items-center justify-center rounded-sm transition-colors duration-150",
            filterOpen || filterActive
              ? "bg-hover text-foreground"
              : "text-faint hover:bg-hover hover:text-foreground",
          )}
        >
          <ListFilter className="size-3.5" aria-hidden />
          {filterActive && !filterOpen ? (
            <span
              className="absolute right-1 top-1 size-1.5 rounded-full bg-accent"
              aria-hidden
            />
          ) : null}
        </button>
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

      {filterOpen ? (
        <div
          ref={filterPanelRef}
          id="members-filter-panel"
          data-testid="members-filter-panel"
          onKeyDown={onFilterKeyDown}
          className="mx-1.5 mb-2 space-y-1.5 rounded-md border border-border bg-background/65 p-1.5"
        >
          <div className="relative">
            <Search
              className="pointer-events-none absolute top-1/2 left-2 size-3.5 -translate-y-1/2 text-faint"
              aria-hidden
            />
            <Input
              value={filter.query}
              onChange={(event) =>
                setFilter((current) => ({
                  ...current,
                  query: event.target.value,
                }))
              }
              placeholder={t("members.filter.searchPlaceholder")}
              aria-label={t("members.filter.searchLabel")}
              className="h-7 pr-7 pl-7 text-[12px]"
              data-testid="members-filter-query"
              autoComplete="off"
              spellCheck={false}
            />
            {filter.query !== "" ? (
              <button
                type="button"
                aria-label={t("members.filter.clearSearch")}
                title={t("members.filter.clearSearch")}
                onClick={clearQuery}
                data-testid="members-filter-clear-query"
                className="absolute top-1/2 right-1 grid size-5 -translate-y-1/2 place-items-center rounded-sm text-faint transition-colors duration-150 hover:bg-hover hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent"
              >
                <X className="size-3" aria-hidden />
              </button>
            ) : null}
          </div>
          <div className="flex gap-1.5">
            <Select
              value={filter.role}
              onValueChange={(role) =>
                setFilter((current) => ({ ...current, role }))
              }
              aria-label={t("members.filter.role")}
              className="h-7 min-w-0 flex-1 px-1.5 text-[11px]"
              contentClassName="min-w-40"
              data-testid="members-filter-role"
            >
              <SelectItem value="any">{t("members.filter.roleAny")}</SelectItem>
              <SelectItem value="none">{t("members.filter.roleNone")}</SelectItem>
              {roleOptions.map((role) => (
                <SelectItem key={role.id} value={String(role.id)}>
                  {role.name}
                </SelectItem>
              ))}
            </Select>
            <Select
              value={filter.voice}
              onValueChange={(voice) =>
                setFilter((current) => ({
                  ...current,
                  voice: voice as MemberVoiceFilter,
                }))
              }
              aria-label={t("members.filter.voice")}
              className="h-7 min-w-0 flex-1 px-1.5 text-[11px]"
              data-testid="members-filter-voice"
            >
              <SelectItem value="any">
                {t("members.filter.voiceAny")}
              </SelectItem>
              <SelectItem value="inVoice">
                {t("members.filter.voiceInVoice")}
              </SelectItem>
              <SelectItem value="muted">
                {t("members.filter.voiceMuted")}
              </SelectItem>
              <SelectItem value="away">
                {t("members.filter.voiceAway")}
              </SelectItem>
            </Select>
          </div>
        </div>
      ) : null}

      {filterActive ? (
        <div
          className="flex shrink-0 items-center justify-between gap-2 px-3 pb-1.5 text-[11px] text-faint"
          data-testid="members-filter-status"
        >
          <span role="status" aria-live="polite">
            {t("members.filter.found", { count: totalMatches })}
          </span>
          <button
            type="button"
            onClick={clearFilterAndFocus}
            data-testid="members-filter-clear"
            className="shrink-0 rounded-sm px-1 py-0.5 text-muted transition-colors duration-150 hover:bg-hover hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent"
          >
            {t("members.filter.clear")}
          </button>
        </div>
      ) : null}

      <div className="min-h-0 flex-1 overflow-y-auto px-1.5 pb-2">
        {filterActive && totalMatches === 0 ? (
          <div
            className="flex flex-col items-center gap-1.5 px-4 py-6 text-center"
            data-testid="members-filter-empty"
          >
            <ListFilter className="size-4 text-faint" aria-hidden />
            <p className="text-[12px] text-muted">
              {t("members.filter.empty")}
            </p>
            <button
              type="button"
              onClick={clearFilterAndFocus}
              data-testid="members-filter-empty-clear"
              className="rounded-sm px-1.5 py-0.5 text-[11px] text-muted transition-colors duration-150 hover:bg-hover hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent"
            >
              {t("members.filter.clear")}
            </button>
          </div>
        ) : (
          <>
            {showVoiceSection ? (
              <section
                aria-label={t("members.count", {
                  count: visibleInChannel.length,
                })}
              >
                <p className="px-2 pb-1 text-[12px] font-medium text-faint">
                  {channel.name}
                </p>
                {visibleInChannel.length === 0 ? (
                  <p
                    className="px-3 py-1 text-[11px] text-faint"
                    data-testid="members-empty"
                  >
                    {t("members.empty")}
                  </p>
                ) : (
                  <ul className="space-y-px">
                    {visibleInChannel.map((user) => (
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
                            user.streaming
                              ? streamViewers(users, user.id)
                              : []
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

            {showOnlineSection ? (
              <section className={cn(showVoiceSection && "mt-5")}>
                <p className="px-2 pb-1 text-[12px] font-medium text-faint">
                  {t("members.onlineTitle")}
                </p>
                {visibleElsewhere.length === 0 ? (
                  <p className="px-3 py-1 text-[11px] text-faint">
                    {t("members.onlineEmpty")}
                  </p>
                ) : null}
                {visibleElsewhere.map((group) => {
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
                                user.streaming
                                  ? streamViewers(users, user.id)
                                  : []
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

            {visibleOffline.length > 0 ? (
              <section
                className={cn(
                  showVoiceSection || showOnlineSection ? "mt-5" : "mt-1",
                )}
                aria-label={t("members.offlineTitle")}
                data-testid="members-offline"
              >
                <p className="px-2 pb-1 text-[12px] font-medium text-faint">
                  {t("members.offlineTitle")}
                </p>
                <ul className="space-y-px">
                  {visibleOffline.map((member) => (
                    <li key={member.id}>
                      <OfflineMemberRow
                        member={member}
                        roles={roles}
                        serverId={serverId}
                        locale={locale}
                        localMuted={manualMuted(member.id)}
                        now={now}
                        onPrimary={(row) => openOffline(member, row)}
                      />
                    </li>
                  ))}
                </ul>
              </section>
            ) : null}
          </>
        )}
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
        now={now}
        onOpenTree={connected && gameOpen && (profileUser ?? profileMember) ? () => { const peer = profileUser ?? profileMember; if (!peer) return; treeRestore.current = profileRestore.current; treeRestoreId.current = profileRestoreId.current; useAppStore.getState().openNewYear({ kind: "peer", userId: peer.id, nickname: peer.nickname }); useAppStore.getState().setAvatarViewerOpen(false); setProfileView(null); } : undefined}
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
  localMuted,
  now,
  onPrimary,
}: {
  member: MemberView;
  roles: RoleView[];
  serverId: string | null;
  locale: "ru" | "en";
  localMuted: boolean;
  now: number;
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
            time: formatRelative(member.lastSeenAtUnixMs, locale, now),
          })}
        </span>
      </span>
      {localMuted ? (
        <span
          role="img"
          aria-label={t("users.localMuted")}
          title={t("users.localMuted")}
          data-testid={`member-local-muted-${member.id}`}
          className="inline-flex shrink-0 text-danger"
        >
          <VolumeX className="size-3.5" aria-hidden />
        </span>
      ) : null}
    </button>
  );
}
