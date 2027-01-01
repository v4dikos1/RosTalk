/* eslint-disable react-hooks/set-state-in-effect -- reset the popover state when the switcher closes */
import {
  Check,
  ChevronsUpDown,
  LogOut,
  Plus,
  Search,
  Trash2,
  X,
} from "lucide-react";
import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
} from "react";
import { useTranslation } from "react-i18next";

import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { coreApi } from "@/core";
import type { ServerBookmark } from "@/core/api";
import { normalizeMemberSearch } from "@/lib/memberDirectory";
import { formatRelative } from "@/lib/time";
import { cn } from "@/lib/utils";
import { useAppStore } from "@/store/appStore";
import { onlineCount, runCoreAction, useCoreStore } from "@/store/coreStore";
import { useSettingsStore } from "@/store/settingsStore";

import { ServerIcon } from "./ServerIcon";

const EMPTY_SERVERS: ServerBookmark[] = [];

type PendingFocus =
  | { kind: "option"; id: string }
  | { kind: "add" };

/**
 * Current server identity and the saved-server list.
 *
 * The name opens the server actions menu (invite, server settings, leave).
 * The chevron opens the bookmark list; the profile menu reaches the same list
 * as "Сменить сервер". Switching reconnects with the server's remembered
 * nickname. The list has a local search over saved names and hosts with
 * keyboard selection; nothing is persisted and no server connects until the
 * user explicitly activates one.
 */
export function ServerSwitcher() {
  const { t } = useTranslation();
  const state = useCoreStore((store) => store.state);
  const settings = useSettingsStore((store) => store.settings);
  const openConnect = useAppStore((store) => store.openConnect);
  const openServerMenu = useAppStore((store) => store.openServerMenu);
  const open = useAppStore((store) => store.serverListOpen);
  const openList = useAppStore((store) => store.openServerList);
  const closeList = useAppStore((store) => store.closeServerList);
  const pushDelta = useCoreStore((store) => store.delta);
  const [forgetId, setForgetId] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [highlight, setHighlight] = useState(0);
  const searchRef = useRef<HTMLInputElement>(null);
  const addRef = useRef<HTMLButtonElement>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);
  const connectingRef = useRef(false);
  const forgettingRef = useRef<Set<string>>(new Set());
  const pendingFocusRef = useRef<PendingFocus | null>(null);

  const active = state?.servers.find(
    (server) => server.id === state?.activeServerId,
  );
  const connected = state?.connection === "connected";
  const servers = state?.servers ?? EMPTY_SERVERS;
  const serverName = state?.server?.name ?? active?.name ?? t("app.name");
  const subtitle = connected
    ? t("main.onlineCount", { count: onlineCount(state) })
    : state?.connection === "reconnecting"
      ? t("connection.reconnecting")
      : active
        ? active.host
        : t("connection.disconnected");
  const locale = settings?.locale ?? "ru";
  const normalizedQuery = normalizeMemberSearch(query, locale);
  const filtered = useMemo(() => {
    if (!normalizedQuery) {
      return servers;
    }
    const tokens = normalizedQuery.split(/\s+/u).filter(Boolean);
    return servers.filter((server) => {
      const haystack = normalizeMemberSearch(
        `${server.name} ${server.host}`,
        locale,
      );
      return tokens.every((token) => haystack.includes(token));
    });
  }, [locale, normalizedQuery, servers]);
  const selectedIndex =
    filtered.length === 0 ? -1 : Math.min(highlight, filtered.length - 1);
  const selectedServer =
    selectedIndex >= 0 ? filtered[selectedIndex] : undefined;

  useEffect(() => {
    if (open) {
      return;
    }
    setQuery("");
    setHighlight(0);
    setForgetId(null);
    pendingFocusRef.current = null;
  }, [open]);

  useEffect(() => {
    if (forgetId) {
      cancelRef.current?.focus();
    }
  }, [forgetId]);

  useEffect(() => {
    const pending = pendingFocusRef.current;
    if (!pending || forgetId !== null) {
      return;
    }
    pendingFocusRef.current = null;
    if (pending.kind === "add") {
      addRef.current?.focus();
      return;
    }
    const target = document.getElementById(`server-option-${pending.id}`);
    if (target instanceof HTMLElement) {
      target.focus();
    } else {
      addRef.current?.focus();
    }
  }, [forgetId, servers]);

  async function connect(server: ServerBookmark) {
    if (connectingRef.current) {
      return;
    }
    connectingRef.current = true;
    const nickname = (server.nickname || settings?.nickname || "").trim();
    closeList();
    try {
      if (nickname) {
        await runCoreAction(() =>
          coreApi.connect({
            target: { mode: "link", link: server.link },
            nickname,
          }),
        );
      } else {
        openConnect(server.link);
      }
    } finally {
      connectingRef.current = false;
    }
  }

  async function forget(server: ServerBookmark) {
    if (forgettingRef.current.has(server.id)) {
      return;
    }
    forgettingRef.current.add(server.id);
    let focusTarget: PendingFocus = { kind: "option", id: server.id };
    try {
      const remaining = await coreApi.removeServer(server.id);
      const index = filtered.findIndex((item) => item.id === server.id);
      const remainingFiltered = filtered.filter(
        (item) => item.id !== server.id,
      );
      const next = remainingFiltered[Math.min(index, remainingFiltered.length - 1)];
      if (next) {
        focusTarget = { kind: "option", id: next.id };
        setHighlight(Math.max(0, Math.min(index, remainingFiltered.length - 1)));
      } else {
        const fallback = remaining.find((item) => item.id !== server.id);
        focusTarget = fallback
          ? { kind: "option", id: fallback.id }
          : { kind: "add" };
        setHighlight(0);
      }
      pendingFocusRef.current = focusTarget;
      pushDelta({ type: "bookmarks", payload: remaining });
    } catch {
      // remove_server failures surface through the core notice strip.
      setHighlight(Math.max(0, filtered.findIndex((item) => item.id === server.id)));
      focusTarget = { kind: "option", id: server.id };
    } finally {
      forgettingRef.current.delete(server.id);
      pendingFocusRef.current = focusTarget;
      setForgetId(null);
    }
  }

  function cancelForget(server: ServerBookmark) {
    const index = filtered.findIndex((item) => item.id === server.id);
    if (index >= 0) {
      setHighlight(index);
    }
    pendingFocusRef.current = { kind: "option", id: server.id };
    setForgetId(null);
  }

  function clearQuery() {
    setQuery("");
    setHighlight(0);
    searchRef.current?.focus();
  }

  function onSearchKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.nativeEvent.isComposing) {
      return;
    }
    if (filtered.length === 0) {
      return;
    }
    if (event.key === "ArrowDown") {
      event.preventDefault();
      setHighlight((selectedIndex + 1) % filtered.length);
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      setHighlight(selectedIndex <= 0 ? filtered.length - 1 : selectedIndex - 1);
    } else if (event.key === "Home") {
      event.preventDefault();
      setHighlight(0);
    } else if (event.key === "End") {
      event.preventDefault();
      setHighlight(filtered.length - 1);
    } else if (event.key === "Enter") {
      event.preventDefault();
      if (selectedServer) {
        void connect(selectedServer);
      }
    }
  }

  function openActions(event: React.MouseEvent<HTMLButtonElement>) {
    const rect = event.currentTarget.getBoundingClientRect();
    openServerMenu(rect.left, rect.bottom + 4);
  }

  return (
    <Popover
      open={open}
      onOpenChange={(value) => (value ? openList() : closeList())}
    >
      <div className="flex min-w-0 flex-1 items-center gap-0.5">
        <button
          type="button"
          onClick={openActions}
          aria-haspopup="menu"
          data-testid="server-name"
          title={`${serverName} · ${subtitle}`}
          className="flex min-w-0 flex-1 items-center gap-1.5 rounded-sm px-0.5 py-0.5 text-left hover:bg-hover"
        >
          <ServerIcon
            name={serverName}
            iconHash={state?.server?.iconHash ?? null}
            size="sm"
          />
          <span className="min-w-0 flex-1">
            <span className="block truncate text-[14px] font-semibold text-foreground">
              {serverName}
            </span>
            <span className="block truncate text-[11px] text-muted">
              {subtitle}
            </span>
          </span>
        </button>
        <PopoverTrigger asChild>
          <button
            type="button"
            aria-label={t("servers.title")}
            data-testid="server-switcher"
            className="inline-flex size-6 shrink-0 items-center justify-center rounded-sm text-faint hover:bg-hover hover:text-foreground"
          >
            <ChevronsUpDown className="size-3.5" aria-hidden />
          </button>
        </PopoverTrigger>
      </div>

      <PopoverContent
        role="dialog"
        aria-label={t("servers.title")}
        data-testid="server-menu"
        align="start"
        className="w-80 p-1.5"
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          (searchRef.current ?? addRef.current)?.focus();
        }}
        onEscapeKeyDown={(event) => {
          if (event.isComposing) {
            event.preventDefault();
            return;
          }
          if (forgetId !== null) {
            event.preventDefault();
            const server = servers.find((item) => item.id === forgetId);
            if (server) {
              cancelForget(server);
            } else {
              setForgetId(null);
            }
            return;
          }
          if (query !== "") {
            event.preventDefault();
            setQuery("");
            setHighlight(0);
            searchRef.current?.focus();
          }
        }}
      >
        <div className="flex items-center justify-between px-1.5 pb-1">
          <p className="text-[11px] font-medium text-faint">
            {t("servers.title")}
          </p>
          <button
            type="button"
            aria-label={t("common.close")}
            onClick={closeList}
            className="inline-flex size-5 items-center justify-center rounded-sm text-muted hover:bg-hover hover:text-foreground"
          >
            <X className="size-3" aria-hidden />
          </button>
        </div>

        {servers.length === 0 ? (
          <div
            data-testid="servers-empty"
            className="px-2 py-4 text-center"
          >
            <p className="text-[12px] text-muted">{t("servers.empty")}</p>
            <p className="mt-0.5 text-[11px] text-faint">
              {t("servers.emptyHint")}
            </p>
          </div>
        ) : (
          <>
            <div className="flex items-center gap-1.5 rounded-sm border border-border bg-background px-2">
              <Search className="size-3.5 shrink-0 text-faint" aria-hidden />
              <input
                ref={searchRef}
                type="text"
                value={query}
                onChange={(event) => {
                  setQuery(event.target.value);
                  setHighlight(0);
                }}
                onKeyDown={onSearchKeyDown}
                placeholder={t("servers.searchPlaceholder")}
                aria-label={t("servers.search")}
                role="combobox"
                aria-expanded={true}
                aria-haspopup="listbox"
                aria-controls="server-listbox"
                aria-activedescendant={
                  selectedServer
                    ? `server-option-${selectedServer.id}`
                    : undefined
                }
                aria-autocomplete="list"
                autoComplete="off"
                spellCheck={false}
                data-testid="server-search"
                className="h-7 min-w-0 flex-1 bg-transparent text-[12px] text-foreground placeholder:text-faint focus:outline-none"
              />
              {query ? (
                <button
                  type="button"
                  aria-label={t("servers.clearSearch")}
                  onClick={clearQuery}
                  data-testid="server-search-clear"
                  className="inline-flex size-5 shrink-0 items-center justify-center rounded-sm text-muted hover:bg-hover hover:text-foreground"
                >
                  <X className="size-3" aria-hidden />
                </button>
              ) : null}
            </div>

            <div
              id="server-listbox"
              role="listbox"
              aria-label={t("servers.title")}
              data-testid="server-list"
              className="mt-1 max-h-[260px] space-y-0.5 overflow-y-auto"
            >
              {filtered.length === 0 ? (
                <div
                  role="status"
                  data-testid="servers-no-match"
                  className="px-2 py-4 text-center"
                >
                  <p className="text-[12px] text-muted">
                    {t("servers.noMatches")}
                  </p>
                  <p className="mt-0.5 text-[11px] text-faint">
                    {t("servers.noMatchesHint")}
                  </p>
                  <button
                    type="button"
                    onClick={clearQuery}
                    className="mt-2 rounded-sm px-1.5 py-0.5 text-[11px] text-accent hover:bg-hover"
                  >
                    {t("servers.clearSearch")}
                  </button>
                </div>
              ) : (
                filtered.map((server, index) => {
                  const isActive =
                    server.id === state?.activeServerId ||
                    server.id === active?.id;
                  const isHighlighted = index === selectedIndex;
                  if (forgetId === server.id) {
                    return (
                      <div
                        key={server.id}
                        className="flex items-center gap-1 rounded-sm bg-danger/10 px-2 py-1.5"
                        data-testid={`server-forget-confirm-${server.id}`}
                      >
                        <span className="min-w-0 flex-1 truncate text-[11px] text-foreground">
                          {t("servers.forgetConfirm", { name: server.name })}
                        </span>
                        <button
                          type="button"
                          onClick={() => void forget(server)}
                          className="rounded-sm bg-danger px-1.5 py-0.5 text-[10px] font-medium text-white"
                        >
                          {t("servers.forgetAction")}
                        </button>
                        <button
                          ref={cancelRef}
                          type="button"
                          onClick={() => cancelForget(server)}
                          className="rounded-sm px-1.5 py-0.5 text-[10px] text-muted hover:bg-hover"
                        >
                          {t("common.cancel")}
                        </button>
                      </div>
                    );
                  }
                  return (
                    <div
                      key={server.id}
                      className={cn(
                        "flex items-center gap-1 rounded-sm",
                        isActive
                          ? "bg-active"
                          : isHighlighted
                            ? "bg-hover"
                            : "hover:bg-hover",
                      )}
                    >
                      <button
                        type="button"
                        id={`server-option-${server.id}`}
                        role="option"
                        aria-selected={isHighlighted}
                        aria-current={isActive ? "true" : undefined}
                        data-testid={`server-option-${server.id}`}
                        data-active={isActive ? "true" : undefined}
                        tabIndex={-1}
                        onClick={() => void connect(server)}
                        onMouseMove={() => setHighlight(index)}
                        className="flex min-w-0 flex-1 items-center gap-2 px-2 py-1.5 text-left focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-accent"
                      >
                        <span className="flex w-3 shrink-0 justify-center">
                          {isActive ? (
                            <Check
                              className="size-3 text-accent"
                              aria-hidden
                            />
                          ) : null}
                        </span>
                        <ServerIcon
                          name={server.name}
                          iconHash={
                            isActive ? (state?.server?.iconHash ?? null) : null
                          }
                          size="sm"
                        />
                        <span className="min-w-0 flex-1">
                          <span className="block truncate text-[12px] font-medium text-foreground">
                            {server.name}
                          </span>
                          <span className="block truncate text-[10px] text-faint">
                            {server.host}
                            {server.lastConnectedUnixMs > 0 && settings
                              ? ` · ${formatRelative(
                                  server.lastConnectedUnixMs,
                                  settings.locale,
                                )}`
                              : ""}
                          </span>
                        </span>
                      </button>
                      <button
                        type="button"
                        aria-label={t("servers.forget", {
                          name: server.name,
                        })}
                        onClick={() => setForgetId(server.id)}
                        className="mr-1 inline-flex size-6 shrink-0 items-center justify-center rounded-sm text-faint hover:bg-danger/15 hover:text-danger"
                      >
                        <Trash2 className="size-3.5" aria-hidden />
                      </button>
                    </div>
                  );
                })
              )}
            </div>
          </>
        )}

        <div className="mt-1 space-y-0.5 border-t border-border pt-1">
          <button
            ref={addRef}
            type="button"
            onClick={() => {
              closeList();
              openConnect();
            }}
            data-testid="server-add"
            className="flex w-full items-center gap-2 rounded-sm px-2 py-1.5 text-left text-[12px] text-muted hover:bg-hover hover:text-foreground"
          >
            <Plus className="size-3.5" aria-hidden />
            {t("servers.add")}
          </button>
          {connected ? (
            <button
              type="button"
              onClick={() => {
                closeList();
                void runCoreAction(() => coreApi.disconnect());
              }}
              className="flex w-full items-center gap-2 rounded-sm px-2 py-1.5 text-left text-[12px] text-muted hover:bg-hover hover:text-foreground"
            >
              <LogOut className="size-3.5" aria-hidden />
              {t("main.disconnect")}
            </button>
          ) : null}
        </div>
      </PopoverContent>
    </Popover>
  );
}
