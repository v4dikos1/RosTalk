import type { TFunction } from "i18next";

import type { CoreState, LocalePreference, UserView } from "@/core/api";
import { hasPermission } from "@/lib/permissions";
import { formatClock } from "@/lib/time";

/**
 * Voice limits that are worth one line in a member list or a profile.
 *
 * The server and the person themselves both flip a flag; for the reader the
 * result is the same, so the pairs are merged here once instead of in every
 * place that draws a member.
 */
export interface UserVoiceFlags {
  away: boolean;
  micMuted: boolean;
  soundMuted: boolean;
  streaming: boolean;
}

export function userVoiceFlags(user: UserView): UserVoiceFlags {
  return {
    away: user.voice.away,
    micMuted: user.voice.serverMuted || user.voice.selfMuted,
    soundMuted: user.voice.serverDeafened || user.voice.selfDeafened,
    streaming: user.streaming,
  };
}

/**
 * One-line status under a nickname: the strongest limit first, then the time
 * the person joined. Empty when there is nothing to say.
 */
export function userStatusLine(
  user: UserView,
  locale: LocalePreference,
  t: TFunction,
): string {
  const flags = userVoiceFlags(user);
  if (flags.away) {
    return t("users.away");
  }
  if (flags.soundMuted) {
    return t("users.soundMuted");
  }
  if (flags.micMuted) {
    return t("users.micMuted");
  }
  if (flags.streaming) {
    return t("users.streaming");
  }
  return user.connectedAtUnixMs > 0
    ? t("userMenu.connectedAt", {
        time: formatClock(user.connectedAtUnixMs, locale),
      })
    : "";
}

/**
 * True when the member sits in another voice channel that the current user may
 * join. The server still authorises the join; this only keeps an action that is
 * guaranteed to be rejected out of the way (stage 2.4, same rule as the tree).
 */
export function canJoinUserChannel(
  user: UserView,
  state: CoreState | null,
): boolean {
  if (!state || user.id === state.selfUserId || user.channelId <= 0) {
    return false;
  }
  const ownChannelId =
    state.users.find((item) => item.id === state.selfUserId)?.channelId ?? 0;
  if (ownChannelId === user.channelId) {
    return false;
  }
  const channel = state.channels.find((item) => item.id === user.channelId);
  if (!channel || channel.kind !== "voice") {
    return false;
  }
  const permissions = state.permissions?.channels.find(
    (entry) => entry.channelId === channel.id,
  )?.permissions;
  return permissions === undefined || hasPermission(permissions, "joinChannel");
}
