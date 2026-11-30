import { LogIn, MessageCircle } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";

import { Avatar } from "@/components/ui/avatar";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "@/components/ui/dialog";
import type {
  ChannelView,
  LocalePreference,
  MemberView,
  RoleView,
  UserView,
} from "@/core/api";
import { avatarColors } from "@/lib/avatar";
import { AVATAR_SIZE, avatarUrl } from "@/lib/avatars";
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
  /** Opens the tree for the member when the new-year plugin is live. */
  onOpenTree?: (() => void) | undefined;
}

/**
 * Read-only profile of another member (stage P36).
 *
 * Presence comes from the live user list; a person who is not there is an
 * offline row of the directory with a last-seen time. An older server sends no
 * directory, so the last-seen block is simply absent instead of unknown. Only
 * actions that already exist elsewhere appear here: a direct message, a move
 * into the member's voice channel under the same conditions as the context
 * menu, and the tree when its plugin is running. Volume and the local mute stay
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
  onOpenTree,
}: MemberProfileDialogProps) {
  const { t } = useTranslation();
  const proxy = useChatStore((store) => store.proxy);
  const openDm = useAppStore((store) => store.openDm);
  const state = useCoreStore((store) => store.state);
  // The failure belongs to one URL and one opening: a new hash or a new
  // opening is a new attempt, so a temporary error does not stay forever.
  const [failure, setFailure] = useState<{ source: string; attempt: number } | null>(null);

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

  const flags = user ? userVoiceFlags(user) : null;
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

  const seenAt =
    online && user.connectedAtUnixMs > 0
      ? t("userMenu.connectedAt", {
          time: formatClock(user.connectedAtUnixMs, locale),
        })
      : !online && member && member.lastSeenAtUnixMs > 0
        ? t("memberProfile.lastSeen", {
            time: formatRelative(member.lastSeenAtUnixMs, locale),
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
        className="w-[min(380px,92vw)]"
        data-testid="member-profile"
      >
        <div className="min-h-0 overflow-y-auto p-4">
          <DialogTitle className="truncate text-[15px] font-semibold text-foreground">
            {nickname}
          </DialogTitle>
          <DialogDescription className="sr-only">
            {t("memberProfile.title")}
          </DialogDescription>

          <div className="mt-3 flex justify-center">
            {showPicture ? (
              <img
                src={source}
                alt={t("avatar.viewer.imageAlt", { name: nickname })}
                width={AVATAR_SIZE}
                height={AVATAR_SIZE}
                draggable={false}
                data-testid="member-profile-avatar"
                className="size-64 rounded-lg bg-background object-contain"
                onError={() => setFailure({ source, attempt })}
              />
            ) : (
              <Avatar
                className="size-64 rounded-lg"
                data-testid="member-profile-avatar-fallback"
              >
                <span
                  className="flex size-full items-center justify-center rounded-[inherit] text-6xl font-semibold"
                  style={{ backgroundColor: fill, color: ink }}
                >
                  {initials(nickname)}
                </span>
              </Avatar>
            )}
          </div>

          <dl className="mt-3 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1.5 text-[12px]">
            <dt className="text-faint">{t("memberProfile.presence")}</dt>
            <dd className="min-w-0 text-muted" data-testid="member-profile-status">
              {online ? (flags?.away ? t("users.away") : t("users.online")) : t("users.offline")}
              {seenAt ? (
                <span className="block text-[11px] text-faint">{seenAt}</span>
              ) : null}
            </dd>

            <dt className="text-faint">{t("memberProfile.roles")}</dt>
            <dd className="min-w-0">
              {memberRoles.length === 0 ? (
                <span className="text-muted" data-testid="member-profile-no-roles">
                  {t("memberProfile.noRoles")}
                </span>
              ) : (
                <span
                  className="flex flex-wrap gap-1"
                  data-testid="member-profile-roles"
                >
                  {memberRoles.map((role) => (
                    <span
                      key={role.id}
                      data-testid={`member-profile-role-${role.id}`}
                      className="rounded-sm bg-raised px-1.5 py-0.5 text-[11px]"
                      style={roleNameStyle(role.color)}
                    >
                      {roleName(role, t)}
                    </span>
                  ))}
                </span>
              )}
            </dd>

            {online ? (
              <>
                <dt className="text-faint">{t("memberProfile.channel")}</dt>
                <dd className="min-w-0 truncate text-muted" data-testid="member-profile-channel">
                  {channel ? channel.name : t("members.noChannel")}
                </dd>
              </>
            ) : null}

            {online && voiceLabels.length > 0 ? (
              <>
                <dt className="text-faint">{t("memberProfile.voice")}</dt>
                <dd className="min-w-0 text-muted" data-testid="member-profile-voice">
                  {voiceLabels.join(" · ")}
                </dd>
              </>
            ) : null}
          </dl>

          {online ? (
            <div className="mt-3 flex flex-wrap gap-1.5 border-t border-border pt-3">
              <Button
                size="sm"
                variant="ghost"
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
                  variant="ghost"
                  onClick={() => void joinMemberChannel()}
                  data-testid="member-profile-join"
                >
                  <LogIn className="size-3.5" aria-hidden />
                  {t("tree.joinUser", { channel: friendChannel.name })}
                </Button>
              ) : null}
              {onOpenTree ? (
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={onOpenTree}
                  data-testid="member-profile-tree"
                >
                  {t("newYearShell.tree")}
                </Button>
              ) : null}
            </div>
          ) : null}
        </div>
      </DialogContent>
    </Dialog>
  );
}
