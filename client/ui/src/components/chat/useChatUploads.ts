import { useCallback, useLayoutEffect, useMemo, useRef, useState } from "react";

import type { ChatProxyView, ChatTarget } from "@/core/api";
import {
  ChatHttpError,
  conversationKey,
  DEFAULT_MAX_UPLOAD_BYTES,
  uploadAttachment,
} from "@/lib/chat";
import { useCoreStore } from "@/store/coreStore";
import { canDraft, draftSession } from "@/store/draftStore";

/** Maximum attachments accepted per message by the server. */
export const MAX_ATTACHMENTS = 10;

/** Transient upload failures where retrying the same file can succeed. */
const RETRYABLE_UPLOAD_ERRORS = new Set([
  "network",
  "timeout",
  "rateLimited",
  "quota",
  "failed",
]);

/** One file the user is about to send. */
export interface PendingAttachment {
  localId: number;
  /** Server attachment id, `null` while uploading or after a failure. */
  id: number | null;
  name: string;
  size: number;
  image: boolean;
  progress: number;
  /** Local preview for an image that has not reached the server yet. */
  previewUrl: string | null;
  error: string | null;
  /** True when the original File is held in the live queue for manual retry. */
  retryable?: boolean;
}

export interface ChatUploads {
  pending: PendingAttachment[];
  uploading: boolean;
  readyIds: number[];
  /** Remaining slots before the per-message attachment cap is reached. */
  remainingSlots?: number;
  addFiles: (files: File[]) => void;
  remove: (localId: number) => void;
  retry?: (localId: number) => void;
  retryAllFailed?: () => void;
  removeAllFailed?: () => void;
  clear: () => void;
}

let nextLocalId = 1;

/**
 * Upload queue for one conversation. Files go to the core's loopback proxy;
 * only the resulting attachment ids are sent with the message. Progress is
 * reported per file, and a failed file stays visible with a readable error
 * and manual retry for transient failures while the same conversation and
 * session remain active.
 */
export function useChatUploads(
  target: ChatTarget,
  canAttach: boolean,
  proxy: ChatProxyView | null,
  maxBytes = DEFAULT_MAX_UPLOAD_BYTES,
): ChatUploads {
  const [pending, setPending] = useState<PendingAttachment[]>([]);
  const session = useCoreStore(({ state }) =>
    state && canDraft(state, target) ? draftSession(state) : "",
  );
  const targetKey = conversationKey(target);
  const allowed = canAttach && !!session;
  const endpoint = proxy?.baseUrl;
  const proxyToken = proxy?.token;
  // A picker may resolve after navigation. Its callback must still refer to
  // the old queue, even when the user has already returned to the same chat.
  // Retained File references live only on this queue instance and are dropped
  // on any conversation, permission, session or proxy change.
  const queue = useMemo(() => ({
    targetKey,
    session,
    allowed,
    endpoint,
    proxyToken,
    controllers: new Map<number, AbortController>(),
    previews: new Map<number, string>(),
    files: new Map<number, File>(),
    activeSlots: new Set<number>(),
    failedIds: new Set<number>(),
  }), [targetKey, session, allowed, endpoint, proxyToken]);
  const active = useRef<typeof queue | null>(null);

  useLayoutEffect(() => {
    active.current = queue;
    return () => {
      active.current = null;
      for (const controller of queue.controllers.values()) controller.abort();
      queue.controllers.clear();
      for (const url of queue.previews.values()) URL.revokeObjectURL(url);
      queue.previews.clear();
      queue.files.clear();
      queue.activeSlots.clear();
      queue.failedIds.clear();
    };
  }, [queue]);

  const [previous, setPrevious] = useState(queue);
  if (previous !== queue) {
    setPrevious(queue);
    setPending([]);
  }

  const update = useCallback(
    (localId: number, patch: Partial<PendingAttachment>) => {
      setPending((current) =>
        current.map((item) =>
          item.localId === localId ? { ...item, ...patch } : item,
        ),
      );
    },
    [],
  );

  const remove = useCallback((localId: number) => {
    if (active.current !== queue) return;
    queue.controllers.get(localId)?.abort();
    queue.controllers.delete(localId);
    queue.activeSlots.delete(localId);
    queue.failedIds.delete(localId);
    queue.files.delete(localId);
    const preview = queue.previews.get(localId);
    if (preview) URL.revokeObjectURL(preview);
    queue.previews.delete(localId);
    setPending((current) => current.filter((item) => item.localId !== localId));
  }, [queue]);

  const startUpload = useCallback(
    (localId: number, file: File) => {
      if (active.current !== queue || !allowed || !proxy) {
        return;
      }
      const controller = new AbortController();
      queue.controllers.set(localId, controller);
      queue.activeSlots.add(localId);
      queue.failedIds.delete(localId);
      queue.files.set(localId, file);
      void uploadAttachment(proxy, target, file, {
        signal: controller.signal,
        onProgress: (fraction) => {
          if (!controller.signal.aborted && active.current === queue) {
            update(localId, { progress: fraction });
          }
        },
      })
        .then((id) => {
          if (!controller.signal.aborted && active.current === queue) {
            queue.files.delete(localId);
            queue.failedIds.delete(localId);
            update(localId, { id, progress: 1, error: null, retryable: false });
          }
        })
        .catch((error: unknown) => {
          if (error instanceof ChatHttpError && error.code === "aborted") {
            return;
          }
          if (!controller.signal.aborted && active.current === queue) {
            queue.activeSlots.delete(localId);
            queue.failedIds.add(localId);
            const errorKey = uploadErrorKey(error);
            const retryable = RETRYABLE_UPLOAD_ERRORS.has(errorKey);
            if (!retryable) {
              queue.files.delete(localId);
            }
            update(localId, { error: errorKey, progress: 0, retryable });
          }
        })
        .finally(() => {
          if (queue.controllers.get(localId) === controller) {
            queue.controllers.delete(localId);
          }
        });
    },
    [allowed, proxy, queue, target, update],
  );

  // A send acknowledges only the attachments in its own snapshot. A new file
  // added during the request belongs to the next message.
  const clear = useCallback(() => {
    if (active.current !== queue) return;
    for (const item of pending) {
      if (item.id !== null) remove(item.localId);
    }
  }, [pending, queue, remove]);

  const addFiles = useCallback(
    (files: File[]) => {
      if (active.current !== queue || !allowed || !proxy || files.length === 0) {
        return;
      }
      const remaining = Math.max(0, MAX_ATTACHMENTS - queue.activeSlots.size);
      if (remaining === 0) {
        return;
      }
      for (const file of files.slice(0, remaining)) {
        const localId = nextLocalId++;
        const image = file.type.startsWith("image/");
        // A preview costs one blob per image; a file the server will reject
        // never gets one, so the chip shows a plain tile instead.
        const previewUrl =
          image && file.size <= maxBytes ? URL.createObjectURL(file) : null;
        if (previewUrl) queue.previews.set(localId, previewUrl);
        if (file.size > maxBytes) {
          queue.failedIds.add(localId);
          setPending((current) => [
            ...current,
            {
              localId,
              id: null,
              name: file.name || "file",
              size: file.size,
              image,
              progress: 0,
              previewUrl,
              error: "tooLarge",
              retryable: false,
            },
          ]);
          continue;
        }
        setPending((current) => [
          ...current,
          {
            localId,
            id: null,
            name: file.name || "file",
            size: file.size,
            image,
            progress: 0,
            previewUrl,
            error: null,
            retryable: false,
          },
        ]);
        startUpload(localId, file);
      }
    },
    [allowed, queue, proxy, maxBytes, startUpload],
  );

  const retry = useCallback(
    (localId: number) => {
      if (active.current !== queue || !allowed || !proxy) {
        return;
      }
      if (queue.controllers.has(localId)) {
        return;
      }
      const file = queue.files.get(localId);
      if (!file) {
        return;
      }
      if (file.size > maxBytes) {
        queue.files.delete(localId);
        queue.failedIds.add(localId);
        const preview = queue.previews.get(localId);
        if (preview) {
          URL.revokeObjectURL(preview);
          queue.previews.delete(localId);
        }
        update(localId, {
          error: "tooLarge",
          progress: 0,
          previewUrl: null,
          retryable: false,
        });
        return;
      }
      if (queue.activeSlots.size >= MAX_ATTACHMENTS) {
        return;
      }
      update(localId, { error: null, progress: 0, retryable: false });
      startUpload(localId, file);
    },
    [allowed, maxBytes, proxy, queue, startUpload, update],
  );

  const retryAllFailed = useCallback(() => {
    if (active.current !== queue || !allowed || !proxy) {
      return;
    }
    for (const localId of [...queue.files.keys()]) {
      if (!queue.controllers.has(localId)) {
        retry(localId);
      }
    }
  }, [allowed, proxy, queue, retry]);

  const removeAllFailed = useCallback(() => {
    if (active.current !== queue || queue.failedIds.size === 0) {
      return;
    }
    const failed = new Set(queue.failedIds);
    for (const localId of failed) {
      queue.failedIds.delete(localId);
      queue.files.delete(localId);
      const preview = queue.previews.get(localId);
      if (preview) {
        URL.revokeObjectURL(preview);
        queue.previews.delete(localId);
      }
    }
    setPending((current) => current.filter((item) => !failed.has(item.localId)));
  }, [queue]);

  const activeCount = pending.filter((item) => item.error === null).length;
  const readyIds = pending
    .filter((item) => item.id !== null && item.error === null)
    .map((item) => item.id as number);

  return {
    pending,
    uploading: pending.some((item) => item.id === null && item.error === null),
    readyIds,
    remainingSlots: Math.max(0, MAX_ATTACHMENTS - activeCount),
    addFiles,
    remove,
    retry,
    retryAllFailed,
    removeAllFailed,
    clear,
  };
}

/**
 * Maps a failed upload to an i18n key. The proxy and the server send stable
 * codes; the status is only a fallback for an older server or a truncated
 * reply. A raw XHR network failure has status 0 and is reported by code.
 */
function uploadErrorKey(error: unknown): string {
  if (error instanceof ChatHttpError) {
    switch (error.code) {
      case "file_too_large":
        return "tooLarge";
      case "unsupported_type":
        return "unsupported";
      case "quota_exceeded":
        return "quota";
      case "timeout":
        return "timeout";
      case "network":
        return "network";
      case "rate_limited":
        return "rateLimited";
      case "permission_denied":
        return "forbidden";
      default:
        break;
    }
    if (error.status === 413) {
      return "tooLarge";
    }
    if (error.status === 415) {
      return "unsupported";
    }
    if (error.status === 507) {
      return "quota";
    }
    if (error.status === 429) {
      return "rateLimited";
    }
    if (error.status === 408 || error.status === 504) {
      return "timeout";
    }
    if (error.status === 401 || error.status === 403) {
      return "forbidden";
    }
    if (error.status === 0) {
      return "network";
    }
  }
  return "failed";
}
