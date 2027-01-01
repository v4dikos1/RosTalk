import { useCallback, useEffect, useRef, useState } from "react";

import type { CoreError } from "@/core/api";
import { sendAdmin } from "@/lib/admin";
import { asCoreError } from "@/lib/coreError";
import type { AdminAction, AdminResult } from "@/proto/rostalk/v1/admin_pb";

/**
 * Read-only admin request runner for lists and searches. A newer request
 * supersedes older replies instead of being dropped while one is pending, and
 * a late reply from a superseded request is ignored. Mutations keep using
 * `useAdminAction`, where ignoring a second click while pending is intended.
 */
export function useAdminQuery() {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<CoreError | null>(null);
  const sequence = useRef(0);

  useEffect(() => () => {
    sequence.current += 1;
  }, []);

  const run = useCallback(async (action: AdminAction): Promise<AdminResult | null> => {
    const id = ++sequence.current;
    setPending(true);
    setError(null);
    try {
      const result = await sendAdmin(action);
      return id === sequence.current ? result : null;
    } catch (reason) {
      if (id === sequence.current) {
        setError(asCoreError(reason));
      }
      return null;
    } finally {
      if (id === sequence.current) {
        setPending(false);
      }
    }
  }, []);

  return { run, pending, error, clearError: () => setError(null) };
}
