import type { ChatProxyView } from "@/core/api";

/**
 * Administrator side of the music cookie file (stage P45).
 *
 * The file is an account credential. It goes to the server once, is never read
 * back, and every response carries only whether it exists. The server checks
 * `manage_server` again and stores it with mode 0600.
 */
export interface MusicCookiesView {
  configured: boolean;
  source: "file" | "none";
}

export class MusicCookiesHttpError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, code: string) {
    super(`Music cookies request failed: ${code}`);
    this.status = status;
    this.code = code;
  }
}

async function request(
  proxy: ChatProxyView,
  init: RequestInit = {},
): Promise<Response> {
  let response: Response;
  try {
    response = await fetch(`${proxy.baseUrl}/music-cookies`, {
      ...init,
      headers: {
        "X-RosTalk-Proxy-Token": proxy.token,
        ...init.headers,
      },
    });
  } catch {
    throw new MusicCookiesHttpError(0, "network");
  }
  if (!response.ok) {
    let code = response.status === 404 ? "not_found" : "request_failed";
    try {
      const body = (await response.json()) as { error?: { code?: string } };
      code = body.error?.code ?? code;
    } catch {
      // Older servers answer with a plain status; the mapping below still works.
    }
    throw new MusicCookiesHttpError(response.status, code);
  }
  return response;
}

/** Reads whether the server has a cookie file. */
export async function readMusicCookies(
  proxy: ChatProxyView,
): Promise<MusicCookiesView> {
  return (await (await request(proxy)).json()) as MusicCookiesView;
}

/** Uploads a Netscape cookies.txt for a source that needs a session. */
export async function writeMusicCookies(
  proxy: ChatProxyView,
  cookies: string,
): Promise<MusicCookiesView> {
  return (await (
    await request(proxy, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ cookies }),
    })
  ).json()) as MusicCookiesView;
}

/** Removes the file; the next track goes back to the anonymous flow. */
export async function clearMusicCookies(
  proxy: ChatProxyView,
): Promise<MusicCookiesView> {
  await request(proxy, { method: "DELETE" });
  return readMusicCookies(proxy);
}

/** Localised message of a failed administrator call. */
export function musicCookiesAdminErrorKey(error: unknown): string {
  if (!(error instanceof MusicCookiesHttpError)) {
    return "admin.musicCookies.errors.unavailable";
  }
  switch (error.status) {
    case 0:
      return "admin.musicCookies.errors.network";
    case 400:
      return "admin.musicCookies.errors.invalid";
    case 403:
      return "admin.musicCookies.errors.forbidden";
    case 404:
      return "admin.musicCookies.errors.unsupported";
    case 413:
      return "admin.musicCookies.errors.tooLarge";
    case 409:
      return "admin.musicCookies.errors.unavailable";
    default:
      return "admin.musicCookies.errors.unavailable";
  }
}
