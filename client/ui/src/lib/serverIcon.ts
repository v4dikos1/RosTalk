import type { ChatProxyView } from "@/core/api";
import {
  fixtureClearServerIcon,
  fixtureUploadServerIcon,
} from "@/mock/avatarFixtures";

import {
  AvatarHttpError,
  MAX_AVATAR_BYTES,
  avatarErrorKey,
  isFixtureProxy,
  proxyError,
} from "./avatars";

/**
 * Client side of the server icon endpoints (stage P35).
 *
 * The icon travels through the core's loopback proxy like avatars and is
 * served by the same content-addressed `/avatars/{hash}` route. Only an
 * administrator may change it; the server checks `manage_server` again.
 */

/** Localised key for a failed icon call, mirroring `avatar.errors.*`. */
export function serverIconErrorKey(error: unknown): string {
  const key = avatarErrorKey(error);
  return key === "avatar.errors.failed" ? "serverIcon.errors.failed" : key;
}

/** Uploads a square PNG produced by the crop dialog; returns the new hash. */
export async function uploadServerIcon(
  proxy: ChatProxyView,
  picture: Blob,
): Promise<string> {
  if (isFixtureProxy(proxy)) {
    return fixtureUploadServerIcon(picture);
  }
  if (picture.size > MAX_AVATAR_BYTES) {
    throw new AvatarHttpError(413, "file_too_large", "the picture is too large");
  }
  const response = await fetch(`${proxy.baseUrl}/server/icon`, {
    method: "PUT",
    headers: {
      "X-RosTalk-Proxy-Token": proxy.token,
      "Content-Type": "image/png",
    },
    body: picture,
  });
  if (!response.ok) {
    throw await proxyError(response);
  }
  const body = (await response.json()) as { iconHash?: string };
  if (!body.iconHash) {
    throw new AvatarHttpError(
      response.status,
      "invalid_response",
      "no icon hash",
    );
  }
  return body.iconHash;
}

/** Removes the server icon; the UI falls back to the name's initials. */
export async function removeServerIcon(proxy: ChatProxyView): Promise<void> {
  if (isFixtureProxy(proxy)) {
    fixtureClearServerIcon();
    return;
  }
  const response = await fetch(`${proxy.baseUrl}/server/icon`, {
    method: "DELETE",
    headers: { "X-RosTalk-Proxy-Token": proxy.token },
  });
  if (!response.ok) {
    throw await proxyError(response);
  }
}
