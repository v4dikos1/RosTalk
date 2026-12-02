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
  const [readyUrl, setReadyUrl] = useState<string | null>(null);
  // The frame is ready only for the document it reported ready from.
  const ready = hostUrl !== null && readyUrl === hostUrl;
  const handlerRef = useRef(onEvent);

  useEffect(() => {
    handlerRef.current = onEvent;
  }, [onEvent]);

  useEffect(() => {
    if (origin === null) {
      return;
    }
    function onMessage(event: MessageEvent) {
      const frame = iframeRef.current;
      if (!frame || event.source !== frame.contentWindow) {
        return;
      }
      if (event.origin !== origin || !isWidgetEvent(event.data)) {
        return;
      }
      if (event.data.type === "ready") {
        setReadyUrl(hostUrl);
      }
      handlerRef.current(event.data);
    }
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [origin, hostUrl]);

  useEffect(() => {
    const frame = iframeRef.current;
    if (!frame) {
      return;
    }
    if (hostUrl) {
      frame.src = hostUrl;
    } else {
      frame.removeAttribute("src");
    }
  }, [hostUrl]);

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

  return { iframeRef, hostUrl, ready, send };
}
