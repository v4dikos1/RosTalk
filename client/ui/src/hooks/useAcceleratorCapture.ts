import { useEffect, useRef } from "react";

import { acceleratorFromEvent, acceleratorFromMouse } from "@/lib/settings";

interface AcceleratorCaptureHandlers {
  /** A key combination or a mouse side button was pressed. */
  onAssign: (accelerator: string) => void;
  /** Backspace or Delete: the binding is cleared. */
  onClear: () => void;
  /** Escape: stop capturing and keep the binding. */
  onCancel: () => void;
}

/**
 * Window-wide accelerator capture for the hotkey editors (P36).
 *
 * While `capturing` is set, every key and side-button press is taken in the
 * capture phase, so a window hotkey cannot fire behind the editor. Escape
 * cancels, Backspace and Delete clear the binding, anything else is assigned.
 * The handlers live in a ref: the listeners are installed once per capture and
 * always call the current closure.
 */
export function useAcceleratorCapture(
  capturing: string | null,
  handlers: AcceleratorCaptureHandlers,
): void {
  const latest = useRef(handlers);

  useEffect(() => {
    latest.current = handlers;
  }, [handlers]);

  useEffect(() => {
    if (!capturing) {
      return;
    }
    function onKey(event: KeyboardEvent) {
      event.preventDefault();
      event.stopPropagation();
      if (event.key === "Escape") {
        latest.current.onCancel();
        return;
      }
      if (event.key === "Backspace" || event.key === "Delete") {
        latest.current.onClear();
        return;
      }
      const accelerator = acceleratorFromEvent(event);
      if (accelerator) {
        latest.current.onAssign(accelerator);
      }
    }
    function onMouse(event: MouseEvent) {
      const accelerator = acceleratorFromMouse(event.button);
      if (accelerator) {
        event.preventDefault();
        event.stopPropagation();
        latest.current.onAssign(accelerator);
      }
    }
    window.addEventListener("keydown", onKey, true);
    window.addEventListener("mousedown", onMouse, true);
    return () => {
      window.removeEventListener("keydown", onKey, true);
      window.removeEventListener("mousedown", onMouse, true);
    };
  }, [capturing]);
}
