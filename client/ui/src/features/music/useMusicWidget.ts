import { useCallback, useEffect, useRef, useState, type RefObject } from "react";

import { useChatStore } from "@/store/chatStore";
import type {
  MusicWidgetCommand,
  MusicWidgetEvent,
} from "@/store/music";

/** The host page lives on the chat proxy's loopback origin (A4). */
function proxyOrigin(baseUrl: string): string | null {
  try {
    const url = new URL(baseUrl);
    if (url.protocol !== "http:" && url.protocol !== "https:") {
      return null;
    }
    return url.origin;
  } catch {
    return null;
  }
}

function isWidgetEvent(value: unknown): value is MusicWidgetEvent {
  if (typeof value !== "object" || value === null || !("type" in value)) {
    return false;
  }
  const type = (value as { type?: unknown }).type;
  if (typeof type !== "string") {
    return false;
  }
  switch (type) {
    case "ready":
    case "loaded":
    case "play":
    case "pause":
    case "finish":
    case "seek":
      return true;
    case "error": {
      const kind = (value as { kind?: unknown }).kind;
      return kind === "api" || kind === "widget" || kind === "invalid_url";
    }
    case "sound":
      return (
        typeof (value as { title?: unknown }).title === "string" &&
        typeof (value as { author?: unknown }).author === "string" &&
        typeof (value as { permalink?: unknown }).permalink === "string"
      );
    case "position":
      return typeof (value as { ms?: unknown }).ms === "number";
    default:
      return false;
  }
}

export interface UseMusicWidgetResult {
  iframeRef: RefObject<HTMLIFrameElement | null>;
  /** Token-free host document URL, null until the proxy is known. */
  hostUrl: string | null;
  /** The bridge has loaded and is listening for commands. */
  ready: boolean;
  /** The current iframe has reported a ready SoundCloud track. */
  loaded: boolean;
  send: (command: MusicWidgetCommand) => void;
}

/**
 * Bridge between the main frame and A4's token-free host page.
 *
 * Messages are accepted only from this iframe and only from the proxy origin;
 * every reply names that same origin instead of `*`. The iframe `src` is set
 * after the message listener, so a fast local document cannot answer before
 * the handler exists.
 */
export function useMusicWidget(
  enabled: boolean,
  frameKey: string,
  onEvent: (event: MusicWidgetEvent) => void,
): UseMusicWidgetResult {
  const proxy = useChatStore((store) => store.proxy);
  const baseOrigin = proxy ? proxyOrigin(proxy.baseUrl) : null;
  const hostUrl =
    enabled && proxy
      ? (proxy.musicHostUrl ??
        (baseOrigin
          ? `${proxy.baseUrl.replace(/\/$/, "")}/music/host`
          : null))
      : null;
  const origin = hostUrl ? proxyOrigin(hostUrl) : null;
  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  const documentKey = hostUrl === null ? null : JSON.stringify([hostUrl, frameKey]);
  const [readyKey, setReadyKey] = useState<string | null>(null);
  const [loadedKey, setLoadedKey] = useState<string | null>(null);
  const ready = documentKey !== null && readyKey === documentKey;
  const loaded = documentKey !== null && loadedKey === documentKey;
  const handlerRef = useRef(onEvent);

  useEffect(() => {
    handlerRef.current = onEvent;
  }, [onEvent]);

  useEffect(() => {
    if (origin === null) {
      return;
    }
    let trackReady = false;
    function onMessage(event: MessageEvent) {
      const frame = iframeRef.current;
      if (!frame || event.source !== frame.contentWindow) {
        return;
      }
      if (event.origin !== origin || !isWidgetEvent(event.data)) {
        return;
      }
      if (event.data.type === "ready") {
        setReadyKey(documentKey);
      } else if (event.data.type === "loaded") {
        trackReady = true;
        setLoadedKey(documentKey);
      } else if (event.data.type !== "error" && !trackReady) {
        return;
      }
      handlerRef.current(event.data);
    }
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [origin, documentKey]);

  useEffect(() => {
    const frame = iframeRef.current;
    if (!frame) {
      return;
    }
    if (hostUrl && frame.getAttribute("src") !== hostUrl) {
      frame.src = hostUrl;
    } else if (!hostUrl) {
      frame.removeAttribute("src");
    }
  }, [hostUrl, documentKey]);

  const send = useCallback(
    (command: MusicWidgetCommand) => {
      const frame = iframeRef.current;
      if (!frame || !origin) {
        return;
      }
      frame.contentWindow?.postMessage(command, origin);
    },
    [origin],
  );

  return { iframeRef, hostUrl, ready, loaded, send };
}
