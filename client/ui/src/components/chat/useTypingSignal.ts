import { useCallback, useEffect, useRef } from "react";

import { coreApi } from "@/core";
import type { ChatTarget } from "@/core/api";
import { useCoreStore } from "@/store/coreStore";

/** Minimum gap between two "typing" frames sent to the server. */
export const TYPING_SIGNAL_INTERVAL_MS = 3000;

export interface TypingSignal {
  /** Call on every draft change; an empty draft sends a stop. */
  onChange: (value: string) => void;
  /** Call on send and on leaving the conversation; safe to call twice. */
  stop: () => void;
}

/**
 * Outgoing half of the typing indicator (stage P39).
 *
 * A frame is sent at most once per three seconds while the draft keeps
 * changing. Stopping is explicit — the user sent, cleared the field or left the
 * conversation — because the receiver also expires the indicator on its own.
 * Nothing is sent when the server does not advertise `chatTyping`; an old
 * server simply has no indicator.
 */
export function useTypingSignal(target: ChatTarget): TypingSignal {
  const supported = useCoreStore(
    (store) => store.state?.server?.chatTyping === true,
  );
  // True after a "typing" frame that was not answered by a stop yet.
  const announced = useRef(false);
  const lastSentAt = useRef(0);

  const stop = useCallback(() => {
    if (!announced.current) {
      return;
    }
    announced.current = false;
    lastSentAt.current = 0;
    if (supported) {
      void coreApi.setTyping(target, false).catch(() => {});
    }
  }, [supported, target]);

  const onChange = useCallback(
    (value: string) => {
      if (!supported) {
        return;
      }
      if (value.trim().length === 0) {
        stop();
        return;
      }
      const now = Date.now();
      if (now - lastSentAt.current < TYPING_SIGNAL_INTERVAL_MS) {
        return;
      }
      lastSentAt.current = now;
      announced.current = true;
      void coreApi.setTyping(target, true).catch(() => {});
    },
    [stop, supported, target],
  );

  // Leaving the conversation or the panel stops the indicator immediately; a
  // receiver would expire it, but the sender must not look busy meanwhile.
  useEffect(() => () => stop(), [stop]);

  return { onChange, stop };
}
