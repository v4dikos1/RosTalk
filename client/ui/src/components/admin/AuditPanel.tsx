/* eslint-disable react-hooks/set-state-in-effect -- data screens synchronise with the core through async requests */
import { Filter, Search, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select, SelectItem } from "@/components/ui/select";
import type { ChannelView } from "@/core/api";
import { auditList, resultAudit, type AdminAuditEntry, type AdminRole, type AdminUser } from "@/lib/admin";
import { formatDateTime } from "@/lib/time";
import { useSettingsStore } from "@/store/settingsStore";

import { AdminCard, AdminEmpty, AdminErrorNotice, AdminPending } from "./AdminCommon";
import { useAdminQuery } from "./useAdminQuery";
import { filterAuditEntries } from "./auditSearch";

const ACTION_KEYS: Record<string, string> = {
  "role.create": "roleCreate",
  "role.update": "roleUpdate",
  "role.delete": "roleDelete",
  "role.reorder": "roleReorder",
  "role.assign": "roleAssign",
  "role.unassign": "roleUnassign",
  "channel.create": "channelCreate",
  "channel.update": "channelUpdate",
  "channel.delete": "channelDelete",
  "channel.move": "channelMove",
  "channel.override.set": "overrideSet",
  "channel.override.clear": "overrideClear",
  "invite.create": "inviteCreate",
  "invite.revoke": "inviteRevoke",
  "settings.update": "settingsUpdate",
  "member.kick": "kick",
  "member.ban": "ban",
  "member.unban": "unban",
  "member.move": "move",
  "member.mute": "mute",
  "member.deafen": "deafen",
  "member.stop_stream": "stopStream",
  "api_token.create": "tokenCreate",
  "api_token.revoke": "tokenRevoke",
  "gif.key_set": "gifKeySet",
  "music.credentials_set": "soundCloudCredentialsSet",
  "gif.key_clear": "gifKeyClear",
  "gif.enable": "gifEnable",
  "gif.disable": "gifDisable",
};

export function AuditPanel({
  roles,
  channels,
  users,
}: {
  roles: AdminRole[];
  channels: ChannelView[];
  users: AdminUser[];
}) {
  const { t } = useTranslation();
  const settings = useSettingsStore((store) => store.settings);
  const queryAction = useAdminQuery();
  const [entries, setEntries] = useState<AdminAuditEntry[]>([]);
  const [actionPrefix, setActionPrefix] = useState("");
  const [actorId, setActorId] = useState(0);
  const [reloadToken, setReloadToken] = useState(0);
  const [search, setSearch] = useState("");
  const [hasMore, setHasMore] = useState(false);
  const [nextBefore, setNextBefore] = useState(0);
  const searchWrapRef = useRef<HTMLDivElement>(null);

  const locale = settings?.locale ?? "ru";

  useEffect(() => {
    let active = true;
    setEntries([]);
    setHasMore(false);
    setNextBefore(0);
    void queryAction
      .run(auditList({ limit: 50, beforeId: 0, actionPrefix, actorId }))
      .then((result) => {
        if (!active || !result) {
          return;
        }
        const page = resultAudit(result);
        setEntries(page.entries);
        setHasMore(page.hasMore);
        setNextBefore(page.nextBeforeId);
      });
    return () => {
      active = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [actionPrefix, actorId, reloadToken]);

  async function loadMore() {
    if (queryAction.pending || !hasMore) {
      return;
    }
    const result = await queryAction.run(
      auditList({ limit: 50, beforeId: nextBefore, actionPrefix, actorId }),
    );
    if (!result) {
      return;
    }
    const page = resultAudit(result);
    setEntries((current) => {
      const seen = new Set(current.map((entry) => entry.id));
      return [
        ...current,
        ...page.entries.filter((entry) => !seen.has(entry.id)),
      ];
    });
    setHasMore(page.hasMore);
    setNextBefore(page.nextBeforeId);
  }

  function actionLabel(action: string): string {
    const key = ACTION_KEYS[action];
    return key ? t(`admin.audit.actions.${key}`) : action;
  }

  function label(entry: AdminAuditEntry): string {
    return actionLabel(entry.action);
  }

  function userName(id: number): string {
    const nickname = users.find((user) => user.id === id)?.nickname;
    return nickname ? `${nickname} · #${id}` : `#${id}`;
  }

  function channelName(id: number): string {
    return channels.find((channel) => channel.id === id)?.name ?? `#${id}`;
  }

  function roleName(id: number): string {
    return roles.find((role) => role.id === id)?.name ?? `#${id}`;
  }

  function focusSearch() {
    searchWrapRef.current?.querySelector("input")?.focus();
  }

  function clearSearch() {
    setSearch("");
    focusSearch();
  }

  function clearAllFilters() {
    setSearch("");
    setActionPrefix("");
    setActorId(0);
    focusSearch();
  }

  // The server settings dialog handles Escape on the document capture phase.
  // Catch Escape on the window capture phase only while the audit search has
  // text to clear, so an empty search still lets the dialog close normally.
  useEffect(() => {
    function onKeyDown(event: globalThis.KeyboardEvent) {
      if (event.key !== "Escape") {
        return;
      }
      const target = event.target;
      if (!(target instanceof Node) || !searchWrapRef.current?.contains(target)) {
        return;
      }
      if (event.isComposing) {
        event.preventDefault();
        event.stopPropagation();
        return;
      }
      if (search === "") {
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      setSearch("");
      focusSearch();
    }
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [search]);

  const filteredEntries = filterAuditEntries(entries, search, locale, {
    roles,
    channels,
    users,
    actionLabel,
    localActorLabel: t("admin.audit.localActor"),
  });
  const filtersActive = search !== "" || actionPrefix !== "" || actorId !== 0;

  return (
    <div data-testid="audit-panel">
    <AdminCard
      title={t("admin.audit.title")}
      hint={t("admin.audit.hint")}
      actions={<AdminPending pending={queryAction.pending} />}
    >
      <div className="flex flex-wrap items-end gap-2">
        <label className="min-w-40 flex-1 space-y-1">
          <span className="text-[11px] text-muted">{t("admin.audit.actionFilter")}</span>
          <Input
            value={actionPrefix}
            onChange={(event) => setActionPrefix(event.target.value)}
            placeholder="member."
            data-testid="audit-filter-action"
          />
        </label>
        <label className="w-44 space-y-1">
          <span className="text-[11px] text-muted">{t("admin.audit.actorFilter")}</span>
          <Select
            value={actorId}
            onValueChange={(value) => setActorId(Number(value))}
            data-testid="audit-filter-actor"
          >
            <SelectItem value={0}>{t("admin.audit.allActors")}</SelectItem>
            {users.map((user) => (
              <SelectItem key={user.id} value={user.id}>
                {user.nickname}
              </SelectItem>
            ))}
          </Select>
        </label>
        <Button
          size="sm"
          variant="secondary"
          disabled={queryAction.pending}
          onClick={() => setReloadToken((value) => value + 1)}
        >
          <Filter className="size-3.5" aria-hidden />
          {t("admin.audit.apply")}
        </Button>
      </div>

      <div className="mt-2 flex items-center gap-2">
        <div ref={searchWrapRef} className="relative min-w-0 flex-1">
          <Search
            className="pointer-events-none absolute top-1/2 left-2 size-3.5 -translate-y-1/2 text-faint"
            aria-hidden
          />
          <Input
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            placeholder={t("admin.audit.search")}
            aria-label={t("admin.audit.search")}
            aria-controls="audit-entries"
            autoComplete="off"
            spellCheck={false}
            className="h-7 pr-7 pl-7 text-[11px]"
            data-testid="audit-search"
          />
          {search !== "" ? (
            <button
              type="button"
              aria-label={t("admin.audit.clearSearch")}
              title={t("admin.audit.clearSearch")}
              onClick={clearSearch}
              data-testid="audit-search-clear"
              className="absolute top-1/2 right-1 grid size-5 -translate-y-1/2 place-items-center rounded-sm text-faint transition-colors duration-150 hover:bg-hover hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent"
            >
              <X className="size-3" aria-hidden />
            </button>
          ) : null}
        </div>
        {filtersActive ? (
          <Button
            size="xs"
            variant="ghost"
            onClick={clearAllFilters}
            data-testid="audit-clear-filters"
          >
            {t("admin.audit.clearFilters")}
          </Button>
        ) : null}
      </div>

      <div className="mt-1.5 flex items-center justify-between gap-2 text-[10px] text-faint">
        <span
          role="status"
          aria-live="polite"
          className="tabular-nums"
          data-testid="audit-count"
        >
          {t("admin.audit.count", {
            shown: filteredEntries.length,
            total: entries.length,
          })}
        </span>
      </div>

      <div
        id="audit-entries"
        className="mt-1 max-h-[320px] space-y-1 overflow-y-auto pr-1"
      >
        {filteredEntries.map((entry) => (
          <div
            key={entry.id}
            className="rounded-sm border border-border/70 px-2 py-1.5 text-[11px]"
            data-testid={`audit-row-${entry.id}`}
          >
            <div className="flex items-center gap-2">
              <Badge variant="outline">{label(entry)}</Badge>
              <span className="min-w-0 flex-1 truncate text-foreground">
                {entry.actorName || t("admin.audit.localActor")}
              </span>
              <span className="shrink-0 text-[10px] tabular-nums text-faint">
                {formatDateTime(entry.createdAtUnixMs, locale)}
              </span>
            </div>
            <div className="mt-0.5 flex flex-wrap gap-x-3 text-[10px] text-faint">
              {entry.targetUserId > 0 ? <span>{userName(entry.targetUserId)}</span> : null}
              {entry.targetChannelId > 0 ? <span>{channelName(entry.targetChannelId)}</span> : null}
              {entry.targetRoleId > 0 ? <span>{roleName(entry.targetRoleId)}</span> : null}
              {entry.details ? <span className="text-muted">{entry.details}</span> : null}
            </div>
          </div>
        ))}
        {entries.length === 0 ? (
          <AdminEmpty>{t("admin.audit.empty")}</AdminEmpty>
        ) : filteredEntries.length === 0 ? (
          <div data-testid="audit-no-matches">
            <AdminEmpty>{t("admin.audit.noMatches")}</AdminEmpty>
          </div>
        ) : null}
      </div>
      {hasMore ? (
        <div className="mt-2 flex justify-center">
          <Button
            size="sm"
            variant="secondary"
            onClick={() => void loadMore()}
            disabled={queryAction.pending}
            data-testid="audit-load-more"
          >
            {t("admin.audit.loadMore")}
          </Button>
        </div>
      ) : null}
      <AdminErrorNotice error={queryAction.error} />
    </AdminCard>
    </div>
  );
}
