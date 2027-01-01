import { Maximize, MessageCircle, TreePine, Volume2 } from "lucide-react";
import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { Avatar } from "@/components/ui/avatar";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import type {
  ChannelView,
  LocalePreference,
  MemberView,
  RoleView,
  UserView,
} from "@/core/api";
import { avatarColors } from "@/lib/avatar";
import { avatarUrl } from "@/lib/avatars";
import { joinVoiceChannel } from "@/lib/channels";
import { roleName, roleNameStyle } from "@/lib/roles";
import { formatClock, formatRelative } from "@/lib/time";
import { canJoinUserChannel, userVoiceFlags } from "@/lib/userStatus";
import { initials } from "@/lib/utils";
import { useAppStore } from "@/store/appStore";
import { useChatStore } from "@/store/chatStore";
import { useCoreStore } from "@/store/coreStore";

export interface MemberProfileDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The live participant when the member is online. */
  user: UserView | null;
  /** The directory entry; it carries the last-seen time of an offline member. */
  member: MemberView | null;
  /**
   * Identifier of one opening. A picture that failed in a previous opening is
   * retried when the same URL is opened again.
   */
  attempt: number;
  /** Server identity for the fallback palette. */
  serverId: string | null;
  roles: RoleView[];
  channels: ChannelView[];
  locale: LocalePreference;
  /** Shared clock for relative times; defaults to the current time. */
  now?: number;
  /** Opens the tree for the member when the new-year plugin is live. */
  onOpenTree?: (() => void) | undefined;
}

/** A profile taller than six roles would only repeat the same colour row. */
const MAX_ROLE_CHIPS = 6;

/**
 * Read-only profile of another member (stage P36).
 *
 * Presence comes from the live user list; a person who is not there is an
 * offline row of the directory with a last-seen time. An older server sends no
 * directory, so the detail line is simply absent instead of unknown. A direct
 * message is offered to everyone the directory knows, online or not; a move
 * into the member's voice channel keeps the conditions of the context menu, and
 * the tree appears when its plugin is running. Volume and the local mute stay
 * in the context menu.
 */
export function MemberProfileDialog({
  open,
  onOpenChange,
  user,
  member,
  attempt,
  serverId,
  roles,
  channels,
  locale,
  now,
  onOpenTree,
}: MemberProfileDialogProps) {
  const { t } = useTranslation();
  const proxy = useChatStore((store) => store.proxy);
  const openDm = useAppStore((store) => store.openDm);
  const state = useCoreStore((store) => store.state);
  // The failure belongs to one URL and one opening: a new hash or a new
  // opening is a new attempt, so a temporary error does not stay forever.
  const [failure, setFailure] = useState<{ source: string; attempt: number } | null>(null);
  const [fallbackNow] = useState(() => Date.now());
  const dmButton = useRef<HTMLButtonElement>(null);

  const profile = user ?? member;
  if (!profile) {
    return null;
  }
  const online = user !== null;
  const nickname = profile.nickname;
  const hash = profile.avatarHash;
  const source = proxy && hash ? avatarUrl(proxy, hash) : "";
  const failed =
    source !== "" &&
    failure?.source === source &&
    failure.attempt === attempt;
  const palette = avatarColors(serverId, profile.id);
  const fill = palette?.background ?? "var(--accent)";
  const ink = palette?.foreground ?? "var(--accent-foreground)";
  const showPicture = source !== "" && !failed;

  const memberRoles = roles
    .filter((role) => profile.roleIds.includes(role.id))
    .sort((a, b) => b.position - a.position || a.name.localeCompare(b.name));
  const visibleRoles = memberRoles.slice(0, MAX_ROLE_CHIPS);
  const hiddenRoles = memberRoles.length - visibleRoles.length;

  const flags = user ? userVoiceFlags(user) : null;
  const away = online && flags?.away === true;
  const presence = !online ? "offline" : away ? "away" : "online";
  const presenceLabel =
    presence === "offline"
      ? t("users.offline")
      : presence === "away"
        ? t("users.away")
        : t("users.online");
  const dotClass =
    presence === "offline"
      ? "border border-border-strong"
      : presence === "away"
        ? "bg-warning"
        : "bg-success";

  const voiceLabels = [
    flags?.micMuted ? t("users.micMuted") : null,
    flags?.soundMuted ? t("users.soundMuted") : null,
    flags?.streaming ? t("users.streaming") : null,
  ].filter((label): label is string => label !== null);

  const channel =
    online && user.channelId > 0
      ? channels.find((entry) => entry.id === user.channelId)
      : undefined;
  const friendChannel =
    online && user && canJoinUserChannel(user, state) ? channel : undefined;

  // The status already says "online"; the detail only repeats the clock, so a
  // newcomer and a person who went away both keep one quiet line.
  const detail =
    online && user.connectedAtUnixMs > 0
      ? t("memberProfile.since", {
          time: formatClock(user.connectedAtUnixMs, locale),
        })
      : !online && member && member.lastSeenAtUnixMs > 0
        ? t("memberProfile.lastSeen", {
            time: formatRelative(
              member.lastSeenAtUnixMs,
              locale,
              now ?? fallbackNow,
            ),
          })
        : null;

  async function joinMemberChannel() {
    if (!friendChannel) {
      return;
    }
    onOpenChange(false);
    await joinVoiceChannel(friendChannel.id);
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        className="w-[min(448px,92vw)]"
        closeLabel={t("common.close")}
        data-testid="member-profile"
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          dmButton.current?.focus();
        }}
      >
        <div className="min-h-0 overflow-y-auto px-5 pt-5">
          <div className="flex items-start gap-4">
            <div className="shrink-0">
              {showPicture ? (
                <Dialog>
                  <DialogTrigger asChild>
                    <button
                      type="button"
                      className="group relative block rounded-lg focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
                      aria-label={t("avatar.viewer.open")}
                      title={t("avatar.viewer.open")}
                    >
                      <img
                        src={source}
                        alt={t("avatar.viewer.imageAlt", { name: nickname })}
                        width={96}
                        height={96}
                        draggable={false}
                        data-testid="member-profile-avatar"
                        className="size-24 rounded-lg object-cover"
                        onError={() => setFailure({ source, attempt })}
                      />
                      <span className="absolute bottom-1 right-1 grid size-6 place-items-center rounded bg-scrim text-white" aria-hidden>
                        <Maximize className="size-3.5" />
                      </span>
                    </button>
                  </DialogTrigger>
                  <DialogContent
                    className="h-[calc(94vh/var(--fixed-scale))] max-h-none w-[calc(96vw/var(--fixed-scale))] max-w-none bg-background p-3"
                    closeLabel={t("common.close")}
                    data-testid="member-profile-avatar-full"
                  >
                    <DialogTitle className="shrink-0 truncate pb-2 pr-9 text-sm font-medium">{nickname}</DialogTitle>
                    <DialogDescription className="sr-only">
                      {t("avatar.viewer.imageAlt", { name: nickname })}
                    </DialogDescription>
                    <img
                      src={source}
                      alt={t("avatar.viewer.imageAlt", { name: nickname })}
                      className="min-h-0 w-full flex-1 object-contain"
                      draggable={false}
                    />
                  </DialogContent>
                </Dialog>
              ) : (
                <Avatar
                  className="size-24 rounded-lg"
                  data-testid="member-profile-avatar-fallback"
                >
                  <span
                    className="flex size-full items-center justify-center rounded-[inherit] text-2xl font-semibold"
                    style={{ backgroundColor: fill, color: ink }}
                  >
                    {initials(nickname)}
                  </span>
                </Avatar>
              )}
            </div>

            <div className="min-w-0 flex-1 pt-0.5">
              <DialogTitle className="truncate pr-8 text-xl font-semibold text-foreground" title={nickname}>
                {nickname}
              </DialogTitle>
              <DialogDescription className="sr-only">
                {t("memberProfile.title")}
              </DialogDescription>

              <p
                className="mt-1 text-[12px] font-medium text-foreground"
                data-testid="member-profile-status"
              >
                <span className="inline-flex items-center gap-1.5">
                  <span
                    aria-hidden
                    className={`size-2 shrink-0 rounded-full ${dotClass}`}
                  />
                  {presenceLabel}
                </span>
                {detail ? (
                  <>
                    {" "}
                    <span className="font-normal text-faint">{detail}</span>
                  </>
                ) : null}
              </p>

              {memberRoles.length === 0 ? (
                <span
                  className="mt-2 block text-[11px] text-faint"
                  data-testid="member-profile-no-roles"
                >
                  {t("memberProfile.noRoles")}
                </span>
              ) : (
                <span
                  className="mt-3 flex flex-wrap gap-1"
                  data-testid="member-profile-roles"
                >
                  {visibleRoles.map((role) => (
                    <span
                      key={role.id}
                      data-testid={`member-profile-role-${role.id}`}
                      className="inline-flex h-5 items-center rounded-sm bg-raised px-1.5 text-[11px]"
                      style={roleNameStyle(role.color)}
                    >
                      {roleName(role, t)}
                    </span>
                  ))}
                  {hiddenRoles > 0 ? (
                    <span
                      data-testid="member-profile-roles-more"
                      className="inline-flex h-5 items-center rounded-sm bg-raised px-1.5 text-[11px] text-faint"
                    >
                      +{hiddenRoles}
                    </span>
                  ) : null}
                </span>
              )}
            </div>
          </div>

          {online ? (
            <dl className="mt-4 space-y-2 rounded-lg bg-background/65 p-3 text-[12px]">
              <div className="flex items-center gap-2">
                <Volume2 className="size-4 shrink-0 text-muted" aria-hidden />
                <dt className="sr-only">
                  {t("memberProfile.channel")}
                </dt>
                <dd
                  className="min-w-0 flex-1 truncate font-medium text-foreground"
                  data-testid="member-profile-channel"
                >
                  {channel ? channel.name : t("members.noChannel")}
                </dd>
              </div>
              {voiceLabels.length > 0 ? (
                <div className="flex items-start gap-3">
                  <dt className="w-22 shrink-0 text-[11px] leading-5 text-faint">
                    {t("memberProfile.voice")}
                  </dt>
                  <dd
                    className="min-w-0 flex-1 text-muted"
                    data-testid="member-profile-voice"
                  >
                    {voiceLabels.join(" · ")}
                  </dd>
                </div>
              ) : null}
            </dl>
          ) : null}

          <div className="mt-4 flex flex-wrap items-center gap-2 py-4">
            <Button
              ref={dmButton}
              size="sm"
              className="h-8"
              onClick={() => {
                onOpenChange(false);
                openDm(profile.id);
              }}
              data-testid="member-profile-dm"
            >
              <MessageCircle className="size-3.5" aria-hidden />
              {t("chat.sendDirect")}
            </Button>
            {friendChannel ? (
              <Button
                size="sm"
                variant="secondary"
                className="h-8"
                onClick={() => void joinMemberChannel()}
                data-testid="member-profile-join"
              >
                {t("tree.joinUser", { channel: friendChannel.name })}
              </Button>
            ) : null}
            {onOpenTree ? (
              <Button
                size="sm"
                variant="secondary"
                className="ml-auto h-8"
                onClick={onOpenTree}
                data-testid="member-profile-tree"
              >
                <TreePine className="size-3.5" aria-hidden />
                {t("newYearShell.tree")}
              </Button>
            ) : null}
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
