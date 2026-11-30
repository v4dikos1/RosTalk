import type { ChatProxyView } from "@/core/api";
import {
  fixtureClearGifKey,
  fixtureGifSettings,
  fixtureSetGifEnabled,
  fixtureSetGifKey,
} from "@/mock/gifFixtures";

import { isFixtureProxy } from "./avatars";
import {
  GifHttpError,
  gifErrorCode,
  gifErrorKey,
  type GifSettingsView,
} from "./gifs";

/**
 * Administrator side of the GIF catalogue (P37, ADR 0044).
 *
 * The key goes from the password field to the server once and is never read
 * back: every response here carries only the switch, whether a key exists, its
 * source and the last provider state. The server checks `manage_server` again.
 */

async function gifAdminRequest(
  proxy: ChatProxyView,
  path: string,
  init: RequestInit = {},
): Promise<Response> {
  let response: Response;
  try {
    response = await fetch(`${proxy.baseUrl}${path}`, {
      ...init,
      headers: {
        "X-RosTalk-Proxy-Token": proxy.token,
        ...init.headers,
      },
    });
  } catch {
    throw new GifHttpError(0, "network", "the server did not answer");
  }
  if (!response.ok) {
    let code = response.status === 404 ? "not_found" : "request_failed";
    try {
      const body = (await response.json()) as { error?: { code?: string } };
      code = body.error?.code ?? code;
    } catch {
      // An old server has no JSON body here; the status still maps.
    }
    throw new GifHttpError(response.status, code, "gif settings request failed");
  }
  return response;
}

/** True when an old server does not know the catalogue routes at all. */
export function gifRouteMissing(error: unknown): boolean {
  return error instanceof GifHttpError && error.status === 404;
}

/** Reads the switch, key presence, source and provider health. */
export async function readGifSettings(
  proxy: ChatProxyView,
): Promise<GifSettingsView> {
  if (isFixtureProxy(proxy)) {
    return fixtureGifSettings();
  }
  const response = await gifAdminRequest(proxy, "/gifs/settings");
  return (await response.json()) as GifSettingsView;
}

/** Turns the catalogue on or off; returns the server's fresh view. */
export async function writeGifEnabled(
  proxy: ChatProxyView,
  enabled: boolean,
): Promise<GifSettingsView> {
  if (isFixtureProxy(proxy)) {
    return fixtureSetGifEnabled(enabled);
  }
  const response = await gifAdminRequest(proxy, "/gifs/settings", {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ enabled }),
  });
  return (await response.json()) as GifSettingsView;
}

/** Sends a new key; the server checks it with KLIPY before storing it. */
export async function writeGifKey(
  proxy: ChatProxyView,
  key: string,
): Promise<GifSettingsView> {
  if (isFixtureProxy(proxy)) {
    return fixtureSetGifKey(key);
  }
  const response = await gifAdminRequest(proxy, "/gifs/key", {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ key }),
  });
  return (await response.json()) as GifSettingsView;
}

/** Removes the stored key; the switch stays where the administrator left it. */
export async function deleteGifKey(
  proxy: ChatProxyView,
): Promise<GifSettingsView> {
  if (isFixtureProxy(proxy)) {
    return fixtureClearGifKey();
  }
  await gifAdminRequest(proxy, "/gifs/key", { method: "DELETE" });
  return readGifSettings(proxy);
}

/**
 * Localised message of a failed administrator call. A 404 means the server
 * predates the catalogue; the rest follows the shared GIF error table.
 */
export function gifAdminErrorKey(error: unknown): string {
  if (error instanceof GifHttpError) {
    if (error.status === 404) {
      return "admin.gif.unsupported";
    }
    if (error.status === 0) {
      return "gif.errors.network";
    }
    if (error.code === "invalid_key") {
      return "admin.gif.errors.invalidKey";
    }
    if (error.code === "key_managed_by_environment") {
      return "admin.gif.errors.managedByEnvironment";
    }
    if (error.code === "key_rejected") {
      return "admin.gif.health.keyRejected";
    }
  }
  return gifErrorKey(gifErrorCode(error));
}
