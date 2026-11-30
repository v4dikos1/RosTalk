import type { ChatProxyView, GifError, GifItem } from "@/core/api";
import { fixtureGifMediaUrl, fixtureGifPage } from "@/mock/gifFixtures";

import { isFixtureProxy } from "./avatars";

/**
 * Client side of the GIF catalogue (P37, ADR 0044).
 *
 * The server owns the provider key and the catalogue; the page reads it through
 * the core's loopback proxy like avatars and chat. Search results carry opaque
 * media ids, and the chosen item becomes an ordinary `File` in the composer's
 * upload queue, so the message is self-contained and nothing is hotlinked.
 */

/** The server gets one request per pause, not one per keystroke. */
export const GIF_DEBOUNCE_MS = 350;

/** A shorter query is not worth a request; the empty one shows trending. */
export const GIF_MIN_QUERY = 2;

/** The two locales the catalogue accepts. */
export type GifLocale = "ru" | "en";

/** Where the server keeps its key. */
export type GifSource = "none" | "file" | "env";

/** The last provider state the administrator may see. */
export type GifHealth = "unknown" | "ok" | "key_rejected" | "unavailable";

/** Administrator view of the catalogue; it never carries the key itself. */
export interface GifSettingsView {
  enabled: boolean;
  configured: boolean;
  source: GifSource;
  health: GifHealth;
}

/** Query of one catalogue page, as the server documents it. */
export interface GifPageQuery {
  q?: string;
  cursor?: string | null;
  locale?: GifLocale;
}

/**
 * Loopback URL of one media id. An `<img>` cannot set a header, so the proxy
 * token rides in `?pt=` like avatar and attachment reads (ADR 0022).
 */
export function gifMediaUrl(proxy: ChatProxyView, id: string): string {
  if (isFixtureProxy(proxy)) {
    return fixtureGifMediaUrl(id);
  }
  const token = encodeURIComponent(proxy.token);
  return `${proxy.baseUrl}/gifs/media/${encodeURIComponent(id)}?pt=${token}`;
}

/** Path of one catalogue page. Only the three documented parameters survive. */
export function gifPagePath(
  kind: "trending" | "search",
  query: GifPageQuery = {},
): string {
  const params = new URLSearchParams();
  const text = query.q?.trim() ?? "";
  if (kind === "search" && text.length > 0) {
    params.set("q", text);
  }
  if (query.cursor) {
    params.set("cursor", query.cursor);
  }
  params.set("locale", query.locale ?? "en");
  return `/gifs/${kind}?${params.toString()}`;
}

/**
 * Attachment name of a chosen GIF. Only letters and digits survive, joined by
 * single dashes, so the name is safe in a URL query, on disk and in a header;
 * a title that leaves nothing behind falls back to `gif`.
 */
export function gifFileName(title: string): string {
  const base = title
    .toLowerCase()
    .replace(/\.gif$/, "")
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^\p{L}\p{N}]+/gu, "-")
    .replace(/^-+|-+$/g, "");
  return `${Array.from(base).slice(0, 48).join("").replace(/-+$/, "") || "gif"}.gif`;
}

/** A failed catalogue call: HTTP status plus the server's `error.code`. */
export class GifHttpError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = "GifHttpError";
    this.status = status;
    this.code = code;
  }
}

async function gifHttpError(response: Response): Promise<GifHttpError> {
  let code = response.status === 404 ? "not_found" : "request_failed";
  try {
    const body = (await response.json()) as { error?: { code?: string } };
    code = body.error?.code ?? code;
  } catch {
    // An old server has no JSON body here; the status still maps.
  }
  return new GifHttpError(response.status, code, "gif request failed");
}

/**
 * One request through the loopback proxy. A transport failure is the only
 * failure without a status; it becomes `GifHttpError(0, "network")` so the UI
 * can offer a retry.
 */
async function gifRequest(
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
    throw await gifHttpError(response);
  }
  return response;
}

async function gifPageRequest(
  proxy: ChatProxyView,
  path: string,
): Promise<{ items: GifItem[]; next: string | null }> {
  const response = await gifRequest(proxy, path);
  const body = (await response.json()) as {
    items?: GifItem[];
    next?: string | null;
  };
  return {
    items: Array.isArray(body.items) ? body.items : [],
    next: body.next ?? null,
  };
}

/** Trending page; `cursor` is the opaque `next` of the previous one. */
export async function gifTrending(
  proxy: ChatProxyView,
  cursor: string | null = null,
  locale: GifLocale = "en",
): Promise<{ items: GifItem[]; next: string | null }> {
  if (isFixtureProxy(proxy)) {
    return fixtureGifPage("", cursor);
  }
  return gifPageRequest(proxy, gifPagePath("trending", { cursor, locale }));
}

/** Search page; a query below `GIF_MIN_QUERY` is trending by contract. */
export async function gifSearch(
  proxy: ChatProxyView,
  query: string,
  cursor: string | null = null,
  locale: GifLocale = "en",
): Promise<{ items: GifItem[]; next: string | null }> {
  if (isFixtureProxy(proxy)) {
    return fixtureGifPage(query, cursor);
  }
  return gifPageRequest(proxy, gifPagePath("search", { q: query, cursor, locale }));
}

/** Fetches the full GIF and names it from the result title. */
export async function fetchGifFile(
  proxy: ChatProxyView,
  item: GifItem,
): Promise<File> {
  const response = await fetch(gifMediaUrl(proxy, item.id));
  if (!response.ok) {
    throw new GifHttpError(response.status, "media_failed", "gif media request failed");
  }
  const blob = await response.blob();
  return new File([blob], gifFileName(item.title), { type: "image/gif" });
}

const GIF_ERRORS: ReadonlySet<string> = new Set<GifError>([
  "notConfigured",
  "keyRejected",
  "rateLimited",
  "network",
  "timeout",
  "unavailable",
  "badMedia",
]);

/** Maps an HTTP status and `error.code` to the closed UI set (plan 3.3). */
function gifFailure(status: number, code: string): GifError {
  if (status === 0 || code === "network") {
    return "network";
  }
  if (status === 429 || code === "rate_limited") {
    return "rateLimited";
  }
  if (status === 504 || code === "gif_timeout") {
    return "timeout";
  }
  if (code === "gif_bad_media") {
    return "badMedia";
  }
  if (code === "key_rejected") {
    return "keyRejected";
  }
  if (code === "gif_not_configured") {
    return "notConfigured";
  }
  return "unavailable";
}

/**
 * Failure category of a rejected catalogue call. A transport failure is
 * `network`; everything the server did not classify is `unavailable`.
 */
export function gifErrorCode(error: unknown): GifError {
  if (error instanceof GifHttpError) {
    return gifFailure(error.status, error.code);
  }
  if (typeof error === "string" && GIF_ERRORS.has(error)) {
    return error as GifError;
  }
  if (error && typeof error === "object") {
    const { status, code } = error as { status?: unknown; code?: unknown };
    if (typeof status === "number" && typeof code === "string") {
      return gifFailure(status, code);
    }
    if (typeof code === "string" && GIF_ERRORS.has(code)) {
      return code as GifError;
    }
  }
  return "unavailable";
}

/** Localised `gif.errors.*` key of one failure category. */
export function gifErrorKey(code: GifError): string {
  switch (code) {
    case "notConfigured":
      return "gif.errors.notConfigured";
    case "keyRejected":
      return "gif.errors.keyRejected";
    case "rateLimited":
      return "gif.errors.rateLimited";
    case "network":
      return "gif.errors.network";
    case "timeout":
      return "gif.errors.timeout";
    case "badMedia":
      return "gif.errors.media";
    default:
      return "gif.errors.unavailable";
  }
}

/**
 * Only a transport failure is worth repeating. A rejected key or a spent limit
 * stays the same until the user changes something.
 */
export function gifErrorRetryable(code: GifError): boolean {
  return code === "network" || code === "timeout";
}
