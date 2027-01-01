import {
  LogOut,
  MessageCircle,
  Mic,
  MicOff,
  Search,
  Settings2,
  Volume2,
  VolumeX,
  Hash,
  Server,
  ServerCog,
  Keyboard,
  Info,
  Palette,
  UserRound,
  UserPlus,
} from "lucide-react";
import type { LucideIcon } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogTitle,
} from "@/components/ui/dialog";
import { coreApi } from "@/core";
import { flattenChannels, joinVoiceChannel, selfUser } from "@/lib/channels";
import { rankCommands, splitCommandQuery, type CommandScope } from "@/lib/commandRank";
import { adminTabIds } from "@/lib/permissions";
import { cn } from "@/lib/utils";
import { useAppStore } from "@/store/appStore";
import { runCoreAction, useCoreStore } from "@/store/coreStore";
import { useSettingsStore } from "@/store/settingsStore";

interface PaletteItem {
  id: string;
  scope: CommandScope;
  group: string;
  label: string;
  hint?: string;
  icon: LucideIcon;
  run: () => void;
}

function duplicates(names: string[]) {
  const seen = new Set<string>();
  const repeated = new Set<string>();
  for (const name of names) {
    const key = name.toLowerCase();
    if (seen.has(key)) repeated.add(key);
    seen.add(key);
  }
  return repeated;
}

/** Shared keycap: the footer hints and the close hint read the same. */
const kbdClass =
  "rounded-sm border border-border px-1.5 py-0.5 text-[10px] text-faint";

/**
 * Command palette (Ctrl+K): channels, people, actions and settings in one list with
 * complete keyboard navigation (ArrowUp/Down, Home/End, Enter, Escape).
 *
 * The body mounts only while the palette is open, so every invocation starts
 * with an empty query without a state-resetting effect.
 */
export function CommandPalette() {
  const open = useAppStore((state) => state.paletteOpen);
  if (!open) {
    return null;
  }
  return <CommandPaletteBody />;
}

function CommandPaletteBody() {
  const { t } = useTranslation();
  const close = useAppStore((state) => state.closePalette);
  const openSettings = useAppStore((state) => state.openSettings);
  const openServerSettings = useAppStore((state) => state.openServerSettings);
  const openServerList = useAppStore((state) => state.openServerList);
  const openInvite = useAppStore((state) => state.openInvite);
  const selectChannel = useAppStore((state) => state.selectChannel);
  const setView = useAppStore((state) => state.setView);
  const openDm = useAppStore((state) => state.openDm);
  const core = useCoreStore((state) => state.state);
  const settings = useSettingsStore((state) => state.settings);
  const [query, setQuery] = useState("");
  const inputRef = useRef<HTMLInputElement>(null);
  const previousFocus = useRef<HTMLElement | null>(null);
  const listRef = useRef<HTMLDivElement>(null);

  const items = useMemo<PaletteItem[]>(() => {
    const list: PaletteItem[] = [];
    const session = core?.connection === "connected" ? core : null;
    const channels = flattenChannels(session?.channels ?? []);
    const names = new Map(channels.map(({ channel }) => [channel.id, channel.name]));
    const repeated = duplicates([...names.values()]);
    const path: string[] = [];
    for (const { channel, depth } of channels) {
      path.length = depth;
      const hint = channel.topic ||
        (channel.kind === "voice" ? t("palette.voiceChannel") : t("palette.textChannel"));
      list.push({
        id: `channel-${channel.id}`,
        scope: "#",
        group: t("palette.groups.channels"),
        label: `${"\u00a0".repeat(depth * 2)}${channel.name}`,
        hint: repeated.has(channel.name.toLowerCase())
          ? [`#${channel.id}`, path.join(" / "), hint].filter(Boolean).join(" · ")
          : hint,
        icon: channel.kind === "voice" ? Volume2 : Hash,
        run: () => {
          selectChannel(channel.id);
          setView("chat");
          if (channel.kind === "voice") {
            void joinVoiceChannel(channel.id);
          }
          close();
        },
      });
      path.push(channel.name);
    }

    const self = selfUser(session);
    if (self) {
      const idle = session?.channels.some(
        (channel) => channel.id === self.channelId && channel.afk,
      );
      if (!self.voice.serverMuted && !idle) {
        list.push({
          id: self.voice.selfMuted ? "action-unmute" : "action-mic",
          scope: ">",
          group: t("palette.groups.actions"),
          label: self.voice.selfMuted ? t("palette.unmute") : t("palette.mute"),
          icon: self.voice.selfMuted ? Mic : MicOff,
          run: () => {
            void runCoreAction(() => coreApi.toggleVoiceState("mute"));
            close();
          },
        });
      }
      if (!self.voice.serverDeafened) {
        list.push({
          id: self.voice.selfDeafened ? "action-undeafen" : "action-sound",
          scope: ">",
          group: t("palette.groups.actions"),
          label: self.voice.selfDeafened ? t("palette.undeafen") : t("palette.deafen"),
          icon: self.voice.selfDeafened ? Volume2 : VolumeX,
          run: () => {
            void runCoreAction(() => coreApi.toggleVoiceState("deafen"));
            close();
          },
        });
      }
      if (self.channelId !== 0) {
        list.push({
          id: "action-leave",
          scope: ">",
          group: t("palette.groups.actions"),
          label: t("palette.leave"),
          icon: LogOut,
          run: () => {
            void runCoreAction(() => coreApi.leaveChannel());
            close();
          },
        });
      }
      list.push({
        id: "action-disconnect",
        scope: ">",
        group: t("palette.groups.actions"),
        label: t("main.disconnect"),
        icon: LogOut,
        run: () => {
          void runCoreAction(() => coreApi.disconnect());
          close();
        },
      });
    }

    for (const section of [
      { id: "profile", label: t("settings.tabs.profile"), icon: UserRound },
      { id: "appearance", label: t("settings.tabs.appearance"), icon: Palette },
      { id: "voice", label: t("settings.tabs.voice"), icon: Settings2 },
      { id: "hotkeys", label: t("settings.tabs.hotkeys"), icon: Keyboard },
      { id: "general", label: t("settings.tabs.general"), icon: Settings2 },
      { id: "about", label: t("settings.about.title"), icon: Info },
    ] as const) {
      list.push({
        id: `settings-${section.id}`,
        scope: ">",
        group: t("palette.groups.settings"),
        label: section.label,
        hint: t("palette.openSettings"),
        icon: section.icon,
        run: () => {
          openSettings(section.id);
          close();
        },
      });
    }

    if (session) {
      list.push({
        id: "action-invite",
        scope: ">",
        group: t("palette.groups.server"),
        label: t("serverMenu.invite"),
        icon: UserPlus,
        run: () => {
          openInvite();
          close();
        },
      });
    }
    if (adminTabIds(session?.permissions?.server).length > 0) {
      list.push({
        id: "action-server-settings",
        scope: ">",
        group: t("palette.groups.server"),
        label: t("serverMenu.settings"),
        icon: ServerCog,
        run: () => {
          openServerSettings();
          close();
        },
      });
    }
    list.push({
      id: "action-switch-server",
      scope: ">",
      group: t("palette.groups.server"),
      label: t("profileMenu.switchServer"),
      icon: Server,
      run: () => {
        openServerList();
        close();
      },
    });

    for (const server of core?.servers ?? []) {
      if (server.id === core?.activeServerId) {
        continue;
      }
      list.push({
        id: `server-${server.id}`,
        scope: ">",
        group: t("palette.groups.servers"),
        label: server.name,
        hint: server.host,
        icon: Server,
        run: () => {
          if (settings?.nickname) {
            void runCoreAction(() =>
              coreApi.connect({
                target: { mode: "link", link: server.link },
                nickname: settings.nickname,
              }),
            );
          } else {
            useAppStore.getState().openConnect(server.link);
          }
          close();
        },
      });
    }
    if (session) {
      // Older servers only supply online users. Prefer live nicknames when
      // both the roster and presence snapshot contain the same member.
      const peers = new Map(session.members.map(({ id, nickname }) => [id, nickname]));
      for (const user of session.users) peers.set(user.id, user.nickname);
      peers.delete(session.selfUserId);
      const online = new Map(session.users.map((user) => [user.id, user.channelId]));
      const shared = duplicates([...peers.values()]);
      for (const [id, nickname] of peers) {
        const room = online.get(id);
        const presence = room === undefined
          ? t("users.offline")
          : names.get(room) ?? t("users.online");
        list.push({
          id: `peer-${id}`,
          scope: "@",
          group: t("palette.groups.people"),
          label: nickname,
          hint: shared.has(nickname.toLowerCase())
            ? `#${id} · ${presence}`
            : presence,
          icon: MessageCircle,
          run: () => {
            openDm(id);
            close();
          },
        });
      }
    }
    return list;
  }, [
    openDm,
    core,
    close,
    openSettings,
    openServerSettings,
    openServerList,
    openInvite,
    selectChannel,
    setView,
    settings,
    t,
  ]);

  // A server can reuse another server's channel and member ids.
  useEffect(() => useCoreStore.subscribe(({ state }, previous) => {
    if (
      state?.connection !== previous.state?.connection ||
      state?.server?.id !== previous.state?.server?.id ||
      state?.selfUserId !== previous.state?.selfUserId
    ) {
      close();
    }
  }), [close]);

  const { scope, term } = splitCommandQuery(query);
  const { items: filtered, correction } = useMemo(
    () => rankCommands(items, query),
    [items, query],
  );
  // Start each search on its best match. A live update must never move
  // Enter to another target, even if the highlighted row disappeared.
  const [selection, setSelection] = useState({ query, id: filtered[0]?.id });
  const activeIndex = filtered.findIndex((item) => item.id === selection.id);
  const activeId = filtered[activeIndex]?.id;
  if (selection.query !== query) {
    setSelection({ query, id: filtered[0]?.id });
  } else if (selection.id !== activeId) {
    setSelection({ query, id: undefined });
  }

  const groups = useMemo(() => {
    const result: { name: string; items: { item: PaletteItem; index: number }[] }[] =
      [];
    filtered.forEach((item, index) => {
      const last = result.at(-1);
      if (last && last.name === item.group) {
        last.items.push({ item, index });
      } else {
        result.push({ name: item.group, items: [{ item, index }] });
      }
    });
    return result;
  }, [filtered]);

  useEffect(() => {
    const node = listRef.current?.querySelector<HTMLElement>(
      `[data-index="${activeIndex}"]`,
    );
    node?.scrollIntoView({ block: "nearest" });
  }, [activeIndex, activeId]);

  function runAt(index: number) {
    const item = filtered[index];
    if (item) {
      item.run();
    }
  }

  function highlight(index: number) {
    const id = filtered[index]?.id;
    if (id !== activeId) setSelection({ query, id });
  }

  function onKeyDown(event: React.KeyboardEvent<HTMLInputElement>) {
    if (event.nativeEvent.isComposing || !filtered.length) return;
    if (event.key === "ArrowDown") {
      event.preventDefault();
      highlight((activeIndex + 1) % filtered.length);
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      highlight(activeIndex <= 0 ? filtered.length - 1 : activeIndex - 1);
    } else if (event.key === "Home") {
      event.preventDefault();
      highlight(0);
    } else if (event.key === "End") {
      event.preventDefault();
      highlight(filtered.length - 1);
    } else if (event.key === "Enter") {
      event.preventDefault();
      runAt(activeIndex);
    }
  }

  return (
    <Dialog open onOpenChange={(next) => !next && close()}>
      <DialogContent
        showClose={false}
        className="top-[18%] w-[min(600px,94vw)] translate-y-0"
        data-testid="command-palette"
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          previousFocus.current = document.activeElement instanceof HTMLElement
            ? document.activeElement : null;
          inputRef.current?.focus();
        }}
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          if (document.activeElement === document.body) previousFocus.current?.focus();
        }}
        onEscapeKeyDown={(event) => {
          if (event.isComposing) event.preventDefault();
        }}
        aria-describedby={undefined}
      >
        <DialogTitle className="sr-only">{t("palette.title")}</DialogTitle>
        <div className="flex items-center gap-2 border-b border-border px-3">
          <Search className="size-4 shrink-0 text-faint" aria-hidden />
          <input
            ref={inputRef}
            aria-label={t("palette.title")}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={onKeyDown}
            placeholder={t("palette.search")}
            role="combobox"
            aria-expanded
            aria-controls="palette-list"
            aria-activedescendant={activeId}
            aria-autocomplete="list"
            data-testid="palette-input"
            className="h-11 min-w-0 flex-1 bg-transparent text-[13px] text-foreground placeholder:text-faint focus:outline-none"
          />
          <kbd className={kbdClass}>Esc</kbd>
        </div>

        <div className="flex items-center gap-1 border-b border-border px-2 py-1.5">
          {([
            ["#", t("palette.groups.channels")],
            ["@", t("palette.groups.people")],
            [">", t("palette.commands")],
          ] as const).map(([prefix, label]) => (
            <Button
              key={prefix}
              variant="ghost"
              size="xs"
              aria-pressed={scope === prefix}
              className="aria-pressed:bg-active aria-pressed:text-foreground"
              onClick={() => {
                setQuery(scope === prefix ? term : prefix + term);
                inputRef.current?.focus();
              }}
            >
              <span className="text-accent">{prefix}</span>
              {label}
            </Button>
          ))}
          <span role="status" className="ml-auto truncate pr-1 text-[11px] text-muted">
            {correction && t("palette.layout", { term: correction })}
          </span>
        </div>

        <div
          ref={listRef}
          id="palette-list"
          role="listbox"
          aria-label={t("palette.title")}
          className="max-h-[360px] min-h-[120px] overflow-y-auto p-1.5"
        >
          {filtered.length === 0 ? (
            <p className="px-2 py-6 text-center text-[12px] text-faint">
              {t("palette.empty")}
            </p>
          ) : (
            groups.map((group) => (
              <div
                key={group.name}
                role="group"
                aria-label={group.name}
                data-testid={`palette-group-${group.name}`}
              >
                <p
                  aria-hidden
                  className="px-2 pb-1 pt-2 text-[11px] font-medium text-faint"
                >
                  {group.name}
                </p>
                {group.items.map(({ item, index }) => {
                  const Icon = item.icon;
                  return (
                    <div key={item.id} role="presentation">
                      <button
                        type="button"
                        id={item.id}
                        role="option"
                        aria-label={[item.label.trim(), item.hint].join(" ").trim()}
                        aria-selected={index === activeIndex}
                        data-index={index}
                        tabIndex={-1}
                        onMouseMove={() => highlight(index)}
                        onClick={() => runAt(index)}
                        className={cn(
                          "flex w-full items-center gap-2 rounded-sm px-2 py-1.5 text-left",
                          index === activeIndex
                            ? "bg-active text-foreground"
                            : "text-muted hover:bg-hover",
                        )}
                      >
                        <Icon
                          className={cn(
                            "size-4 shrink-0",
                            index === activeIndex ? "text-accent" : "text-faint",
                          )}
                          aria-hidden
                        />
                        <span className="min-w-0 flex-1 truncate text-[13px]">
                          {item.label}
                        </span>
                        {item.hint ? (
                          <span className="max-w-[45%] truncate text-[11px] text-faint">
                            {item.hint}
                          </span>
                        ) : null}
                      </button>
                    </div>
                  );
                })}
              </div>
            ))
          )}
        </div>

        <footer className="flex items-center gap-3 border-t border-border px-3 py-2 text-[10px] text-faint">
          <span className="flex items-center gap-1">
            <kbd className={kbdClass}>↑↓</kbd>
            {t("palette.hintMove")}
          </span>
          <span className="flex items-center gap-1">
            <kbd className={kbdClass}>↵</kbd>
            {filtered[activeIndex]?.scope === "@" ? t("palette.openDm") : t("palette.hintRun")}
          </span>
          <span className="flex items-center gap-1">
            <kbd className={kbdClass}>Esc</kbd>
            {t("palette.hintClose")}
          </span>
        </footer>
      </DialogContent>
    </Dialog>
  );
}
