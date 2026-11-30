import { coreApi } from "@/core";
import { participantKey, participantPreference } from "@/lib/settings";
import { useCoreStore } from "@/store/coreStore";
import { useSettingsStore } from "@/store/settingsStore";

/**
 * Toggles the manual local mute of one participant (P36).
 *
 * The context menu and an assigned participant key share this path: the saved
 * preference goes through the core, which also drops the id from the temporary
 * mute-all overlay, and the voice engine gets the same change for the running
 * track.
 *
 * `volume` is the value the caller is showing. The menu passes its slider so a
 * mute click cannot discard a volume the user just dragged but that is still
 * waiting for its own debounce.
 *
 * `false` means nothing was changed: the person is offline, is the local user,
 * or the client is not connected. An assigned key must stay harmless while its
 * owner is away, without an error.
 */
export async function toggleUserMute(
  userId: number,
  volume?: number,
): Promise<boolean> {
  const state = useCoreStore.getState().state;
  if (!state || state.connection !== "connected") {
    return false;
  }
  if (userId === state.selfUserId || !state.users.some((user) => user.id === userId)) {
    return false;
  }
  const key = participantKey(state.server?.id ?? null, userId);
  const preference = participantPreference(
    useSettingsStore.getState().settings,
    key,
  );
  const muted = !preference.muted;
  await useSettingsStore
    .getState()
    .setParticipant(key, volume ?? preference.volume, muted);
  await coreApi.setVoiceParticipantMuted(`${userId}:voice`, muted).catch(() => {});
  return true;
}
