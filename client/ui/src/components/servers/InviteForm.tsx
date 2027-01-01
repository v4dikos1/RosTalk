import { Copy, Loader2, UserPlus } from "lucide-react";
import { useLayoutEffect, useReducer, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select, SelectItem } from "@/components/ui/select";
import { copyText } from "@/components/admin/AdminCommon";
import type { CoreError, CoreState } from "@/core/api";
import { inviteCreate, resultInvite, sendAdmin } from "@/lib/admin";
import { asCoreError, coreErrorText } from "@/lib/coreError";
import { hasPermission } from "@/lib/permissions";
import { cn } from "@/lib/utils";
import { useCoreStore } from "@/store/coreStore";

function inviteOwner(state: CoreState | null): string | null {
  if (
    state?.connection !== "connected" ||
    !state.server?.id ||
    state.selfUserId <= 0 ||
    !hasPermission(state.permissions?.server, "manageInvites")
  ) {
    return null;
  }
  return JSON.stringify([state.server.id, state.activeServerId, state.selfUserId]);
}

/**
 * The invite form shared by the sidebar popover and the server-menu dialog.
 * Creation goes through the same admin action as the settings screen, so the
 * server writes its audit entry.
 */
export function InviteForm({ showHint = true }: { showHint?: boolean } = {}) {
  const { t } = useTranslation();
  const allowed = useCoreStore((store) =>
    hasPermission(store.state?.permissions?.server, "manageInvites"),
  );
  const owner = useCoreStore(({ state }) => inviteOwner(state));
  const [generation, invalidate] = useReducer((value: number) => value + 1, 0);

  // A reconnect or rights restoration can be batched into the same render
  // as the loss. Observe the intervening store transition as well.
  useLayoutEffect(() => {
    if (owner === null) return;
    return useCoreStore.subscribe(({ state }, previous) => {
      if (state !== previous.state && inviteOwner(state) !== owner) {
        invalidate();
      }
    });
  }, [owner]);

  if (!allowed) {
    return (
      <p
        data-testid="invite-no-right"
        className="mt-1 rounded-sm border border-border bg-raised px-2 py-1.5 text-[11px] text-muted"
      >
        {t("invite.noRight")}
      </p>
    );
  }

  // Remount before the next owner can see or copy the previous invite.
  return (
    <SessionInviteForm
      key={`${generation}:${owner}`}
      enabled={owner !== null}
      showHint={showHint}
    />
  );
}

function SessionInviteForm({ enabled, showHint }: { enabled: boolean; showHint: boolean }) {
  const { t } = useTranslation();
  const [maxUses, setMaxUses] = useState(5);
  const [busy, setBusy] = useState(false);
  const [url, setUrl] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState<CoreError | null>(null);
  const requestSeq = useRef(0);
  const copyTimer = useRef<number | null>(null);
  const mounted = useRef(true);

  useLayoutEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      requestSeq.current += 1;
      if (copyTimer.current !== null) {
        window.clearTimeout(copyTimer.current);
        copyTimer.current = null;
      }
    };
  }, []);

  async function create() {
    if (busy || !enabled) {
      return;
    }
    const sequence = ++requestSeq.current;
    if (copyTimer.current !== null) {
      window.clearTimeout(copyTimer.current);
      copyTimer.current = null;
    }
    setBusy(true);
    setError(null);
    setUrl(null);
    setCopied(false);
    try {
      const result = await sendAdmin(
        inviteCreate({
          roleId: 0,
          expiresInSeconds: 86_400,
          maxUses,
        }),
      );
      if (!mounted.current || sequence !== requestSeq.current) {
        return;
      }
      const invite = resultInvite(result);
      if (invite) {
        setUrl(invite.url);
      }
    } catch (reason) {
      if (!mounted.current || sequence !== requestSeq.current) {
        return;
      }
      setError(asCoreError(reason));
    } finally {
      if (mounted.current && sequence === requestSeq.current) {
        setBusy(false);
      }
    }
  }

  async function copy() {
    if (!url) {
      return;
    }
    const sequence = requestSeq.current;
    const ok = await copyText(url);
    if (!ok || !mounted.current || sequence !== requestSeq.current) {
      return;
    }
    setCopied(true);
    if (copyTimer.current !== null) {
      window.clearTimeout(copyTimer.current);
    }
    copyTimer.current = window.setTimeout(() => {
      copyTimer.current = null;
      setCopied(false);
    }, 1500);
  }

  return (
    <>
      {showHint ? (
        <p className="mt-0.5 text-[11px] leading-snug text-muted">
          {t("invite.hint")}
        </p>
      ) : null}
      <label className="mt-2 block space-y-1">
        <span className="text-[11px] text-muted">{t("invite.uses")}</span>
        <Select
          value={maxUses}
          onValueChange={(value) => setMaxUses(Number(value))}
          data-testid="invite-uses"
        >
          {[1, 3, 5].map((value) => (
            <SelectItem key={value} value={value}>
              {value === 1
                ? t("invite.usesOne")
                : t("invite.usesMany", { count: value })}
            </SelectItem>
          ))}
        </Select>
      </label>
      <Button
        className="mt-2"
        size="sm"
        disabled={busy || !enabled}
        onClick={() => void create()}
        data-testid="invite-create"
      >
        {busy ? (
          <Loader2 className="size-3.5 animate-spin" aria-hidden />
        ) : (
          <UserPlus className="size-3.5" aria-hidden />
        )}
        {t("invite.create")}
      </Button>
      {error ? (
        <p
          role="alert"
          className="mt-2 text-[11px] text-danger"
          title={coreErrorText(error).detail}
        >
          {t(coreErrorText(error).key)}
        </p>
      ) : null}
      {url ? (
        <div className="mt-2 space-y-1 rounded-sm border border-success/40 bg-success/10 p-2">
          <p className="text-[11px] font-medium text-success">
            {t("invite.shownOnce")}
          </p>
          <div className="flex items-center gap-1">
            <Input
              readOnly
              value={url}
              className="min-w-0 flex-1 font-mono text-[10px]"
              data-testid="invite-link"
            />
            <Button
              size="icon-sm"
              variant="ghost"
              aria-label={t("invite.copy")}
              onClick={() => void copy()}
              data-testid="invite-copy"
            >
              <Copy className="size-3.5" aria-hidden />
            </Button>
          </div>
          <p
            className={cn("text-[10px] text-faint", copied && "text-success")}
            role="status"
          >
            {copied ? t("invite.copied") : null}
          </p>
        </div>
      ) : null}
    </>
  );
}
