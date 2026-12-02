import type { ChannelView } from "@/core/api";

import { hasPermission } from "./permissions";

/**
 * Whether the "start music" action belongs to this room for this caller
 * (stage P41): a voice channel the caller is actually in, not AFK, with the
 * stream right. The other checks (an active track, a server rejection) stay in
 * the dialog and on the server.
 */
export function canStartMusicInChannel(
  channel: ChannelView | undefined,
  selfChannelId: number,
  connected: boolean,
  permissions: readonly string[] | null | undefined,
): boolean {
  return (
    channel !== undefined &&
    channel.kind === "voice" &&
    connected &&
    selfChannelId === channel.id &&
    !channel.afk &&
    hasPermission(permissions, "stream")
  );
}
