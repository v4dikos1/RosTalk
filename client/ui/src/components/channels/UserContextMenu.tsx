import { Ban, HeadphoneOff, Keyboard, LogIn, LogOut, MessageCircle, SlidersHorizontal, Volume1, VolumeX } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { Slider } from "@/components/ui/slider";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Popover,
  PopoverAnchor,
  PopoverContent,
} from "@/components/ui/popover";
import { Select, SelectItem } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { coreApi, type CoreState } from "@/core";
import { useAcceleratorCapture } from "@/hooks/useAcceleratorCapture";
import {
  memberBan,
  memberKick,
  memberSetDeafened,
  memberSetMuted,
  sendAdmin,
} from "@/lib/admin";
import { currentVoiceChannelId, joinVoiceChannel } from "@/lib/channels";
import { asCoreError, coreErrorText } from "@/lib/coreError";
import { hasExplicit, highestPosition } from "@/lib/permissions";
import {
  assignUserHotkey,
  formatAccelerator,
  participantKey,
  participantPreference,
  withParticipant,
} from "@/lib/settings";
import { canJoinUserChannel, userStatusLine } from "@/lib/userStatus";
import { cn } from "@/lib/utils";
import { useAppStore, type UserMenuTarget } from "@/store/appStore";
import { useChatStore } from "@/store/chatStore";
import { useCoreStore, useVoiceStore } from "@/store/coreStore";
import { useSettingsStore } from "@/store/settingsStore";

/**
 * Context menu of one user: their local volume 0–200 % and a local mute. These
 * are client-side preferences, not server moderation (design 5.4).
 *
 * Your own row shows the nickname, your state and a shortcut to the sound
 * settings: there is no point in muting yourself or changing your own volume.
 *
 * The body is keyed by the user id, so opening the menu for another person
 * starts from their saved preference without a state-resetting effect.
 */
export function UserContextMenu() {
  const target = useAppStore((state) => state.userMenu);
  if (!target) {
    return null;
  }
  return <UserContextMenuBody key={target.userId} target={target} />;
}

function isCurrentParticipant(state: CoreState | null, id: number, key: string) {
  return state?.connection === "connected" &&
    !!state.server?.id &&
    participantKey(state.server.id, id) === key &&
    state.users.some((item) => item.id === id);
}

function UserContextMenuBody({ target }: { target: UserMenuTarget }) {
  const { t } = useTranslation();
  const close = useAppStore((state) => state.closeUserMenu);
  const openSettings = useAppStore((state) => state.openSettings);
  const openDm = useAppStore((state) => state.openDm);
  const state = useCoreStore((store) => store.state);
  const settings = useSettingsStore((store) => store.settings);
  const updateVoice = useSettingsStore((store) => store.updateVoice);
  const user = state?.users.find((item) => item.id === target.userId);
  const key = user ? participantKey(state?.server?.id ?? null, user.id) : "";
  const preference = participantPreference(settings, key);
  const userHotkey = settings?.voice.userHotkeys.find((entry) => entry.key === key);
  const channelMuted = useVoiceStore(
    (store) => store.state?.channelMute.includes(target.userId) ?? false,
  );
  const muted = preference.muted || channelMuted;
  const canEdit = !!settings && !!state?.server?.id && state.connection === "connected";
  const [draft, setDraft] = useState<number | null>(null);
  const volume = draft ?? preference.volume;
  const pending = useRef<{ timer: number; commit: () => void } | null>(null);
  const [capturingKey, setCapturingKey] = useState(false);
  const [moderation, setModeration] = useState<"kick" | "ban" | null>(null);
  const [reason, setReason] = useState("");
  const [duration, setDuration] = useState(0);
  const [byKey, setByKey] = useState(true);
  const [byIp, setByIp] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ReturnType<typeof asCoreError> | null>(null);
  const sliderRef = useRef<HTMLInputElement>(null);
  const muteRef = useRef<HTMLButtonElement>(null);

  function cancelDrag() {
    if (pending.current) {
      window.clearTimeout(pending.current.timer);
      pending.current = null;
      setDraft(null);
    }
  }

  useEffect(() => {
    const id = target.userId;
    // A hotkey for somebody else also sends the entire preference list.
    const stopSettings = useSettingsStore.subscribe(({ settings }, previous) => {
      if (!pending.current) return;
      const saved = participantPreference(settings, key);
      const before = participantPreference(previous.settings, key);
      if (!settings || saved.volume !== before.volume || saved.muted !== before.muted) {
        cancelDrag();
      }
    });
    const stopVoice = useVoiceStore.subscribe(({ state }) => {
      if (pending.current && state?.channelMute.includes(id)) cancelDrag();
    });
    const stopCore = useCoreStore.subscribe(({ state }) => {
      if (!isCurrentParticipant(state, id, key)) {
        cancelDrag();
        close();
      }
    });
    return () => {
      stopSettings();
      stopVoice();
      stopCore();
      const last = pending.current;
      if (last) {
        window.clearTimeout(last.timer);
        pending.current = null;
        last.commit();
      }
    };
  }, [close, key, target.userId]);

  function saveVolume(next: number, toggleMute = false) {
    const current = useCoreStore.getState().state;
    const id = target.userId;
    if (current?.selfUserId === id || !isCurrentParticipant(current, id, key)) return;
    const { settings, applyParticipants } = useSettingsStore.getState();
    if (!settings) return;
    const saved = participantPreference(settings, key);
    const overlay = useVoiceStore.getState().state?.channelMute.includes(id);
    // The keyed command also syncs the running mixer. Passing muted=false
    // removes this user from mute-all, so only an explicit unmute may do that.
    if (!toggleMute && (overlay || saved.volume === next)) return;
    const nextMute = toggleMute ? !(saved.muted || overlay) : saved.muted;
    const optimistic = withParticipant(settings, key, next, nextMute);
    applyParticipants(optimistic);

    // A reply carries a full list. Never replay it over a newer core event
    // or a second edit, and never address an unscoped track after awaiting.
    const isLatest = () => useSettingsStore.getState().settings?.participants === optimistic;
    void coreApi.setParticipantPreference(key, next, nextMute).then(
      (list) => {
        if (isLatest()) applyParticipants(list);
      },
      (error) => {
        if (isLatest()) {
          applyParticipants(settings.participants);
          useCoreStore.getState().setActionError(asCoreError(error));
        }
      },
    );
  }

  function changeVolume(next: number) {
    cancelDrag();
    setDraft(next);
    const commit = () => saveVolume(next);
    const timer = window.setTimeout(() => {
      pending.current = null;
      setDraft(null);
      commit();
    }, 180);
    pending.current = { timer, commit };
  }

  // Radix closes on Escape at the document level; the window listener keeps
  // the same behaviour when the key event is dispatched to the window.
  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      if (event.key === "Escape") {
        close();
      }
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [close]);

  function saveUserHotkey(accelerator: string | null) {
    if (!settings || !user || !key) {
      return;
    }
    const next = assignUserHotkey(
      settings.voice,
      key,
      user.nickname,
      accelerator,
    );
    void updateVoice({
      hotkeys: next.hotkeys,
      userHotkeys: next.userHotkeys,
    });
    setCapturingKey(false);
  }

  // Capturing here swallows the keys in the capture phase, so an assigned
  // participant key cannot toggle somebody behind the menu.
  useAcceleratorCapture(capturingKey ? "menu" : null, {
    onAssign: saveUserHotkey,
    onClear: () => saveUserHotkey(null),
    onCancel: () => setCapturingKey(false),
  });

  if (!user) {
    return null;
  }

  const isSelf = user.id === state?.selfUserId;
  const serverPerms = state?.permissions?.server ?? [];
  const friendChannel =
    !isSelf && user.channelId > 0
      ? state?.channels.find((channel) => channel.id === user.channelId)
      : undefined;
  // The server still authorises the join; this only keeps a menu item that is
  // guaranteed to be rejected out of the way (stage 2.4, same rule as the tree).
  const canJoinFriend = canJoinUserChannel(user, state);
  const manageServer = hasExplicit(serverPerms, "manageServer");
  const actor = state?.users.find((item) => item.id === state?.selfUserId);
  const actorHighest = actor ? highestPosition(actor.roleIds, state?.roles ?? []) : -1;
  const targetHighest = highestPosition(user.roleIds, state?.roles ?? []);
  const canAct = !isSelf && (manageServer || targetHighest < actorHighest);
  const showKick = canAct && (manageServer || serverPerms.includes("kick"));
  const showBan = canAct && (manageServer || serverPerms.includes("ban"));
  const showMute = canAct && (manageServer || serverPerms.includes("muteMembers"));
  const showDeafen = canAct && (manageServer || serverPerms.includes("deafenMembers"));

  const width = 264;

  async function joinFriend() {
    if (!friendChannel) {
      return;
    }
    const fromId = currentVoiceChannelId();
    const fromName =
      fromId !== null
        ? state?.channels.find((channel) => channel.id === fromId)?.name
        : undefined;
    close();
    const joined = await joinVoiceChannel(friendChannel.id);
    if (
      !joined ||
      fromId === null ||
      fromId === friendChannel.id ||
      !fromName
    ) {
      return;
    }
    useChatStore.getState().pushNotice({
      key: null,
      title: t("tree.joinUserToastTitle", { channel: friendChannel.name }),
      body: t("tree.joinUserMoved", {
        from: fromName,
        to: friendChannel.name,
      }),
      mention: false,
      voice: true,
    });
  }

  async function runModeration(kind: "kick" | "ban") {
    if (busy || !user) {
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await sendAdmin(
        kind === "kick"
          ? memberKick(user.id, reason)
          : memberBan({
              userId: user.id,
              reason,
              expiresInSeconds: duration,
              byKey,
              byIp,
            }),
      );
      setModeration(null);
      setReason("");
      close();
    } catch (failure) {
      setError(asCoreError(failure));
    } finally {
      setBusy(false);
    }
  }

  const status = userStatusLine(user, settings?.locale ?? "ru", t);

  return (
    <Popover
      open
      onOpenChange={(open) => {
        if (!open) {
          close();
        }
      }}
    >
      <PopoverAnchor asChild>
        <span
          aria-hidden
          style={{
            position: "fixed",
            left: target.x,
            top: target.y,
            width: 1,
            height: 1,
          }}
        />
      </PopoverAnchor>
      <PopoverContent
        role="dialog"
        aria-label={t("userMenu.title", { name: user.nickname })}
        data-testid="user-menu"
        onOpenAutoFocus={(event) => {
          const focus = sliderRef.current?.disabled ? muteRef.current : sliderRef.current;
          if (focus && !focus.disabled) {
            event.preventDefault();
            focus.focus();
          }
        }}
        style={{ width }}
        className="flex flex-col gap-2 p-2.5"
      >
        <div className="flex items-center justify-between gap-2 border-b border-border pb-1.5">
          <span className="min-w-0">
            <span className="block truncate text-[12px] font-semibold text-foreground">
              {user.nickname}
            </span>
            {status ? (
              <span className="block truncate text-[10px] text-faint">
                {status}
              </span>
            ) : null}
          </span>
        </div>

        {isSelf ? (
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              openSettings("voice");
              close();
            }}
            data-testid="user-menu-audio-settings"
            className="flex h-8 items-center gap-2 rounded-sm px-2 text-left text-[12px] text-muted hover:bg-hover hover:text-foreground"
          >
            <SlidersHorizontal className="size-3.5" aria-hidden />
            {t("userMenu.audioSettings")}
          </button>
        ) : null}

        {showKick || showBan || showMute || showDeafen ? (
          <div className="border-b border-border pb-1.5">
            <p className="mb-1 px-1 text-[11px] font-medium text-faint">
              {t("userMenu.moderation")}
            </p>
            <div className="flex flex-wrap gap-1">
              {showMute ? (
                <Button
                  size="xs"
                  variant="ghost"
                  onClick={() => {
                    void sendAdmin(memberSetMuted(user.id, !user.voice.serverMuted))
                      .then(() => close())
                      .catch((failure) => setError(asCoreError(failure)));
                  }}
                >
                  <VolumeX className="size-3" aria-hidden />
                  {user.voice.serverMuted ? t("userMenu.unserverMute") : t("userMenu.serverMute")}
                </Button>
              ) : null}
              {showDeafen ? (
                <Button
                  size="xs"
                  variant="ghost"
                  onClick={() => {
                    void sendAdmin(memberSetDeafened(user.id, !user.voice.serverDeafened))
                      .then(() => close())
                      .catch((failure) => setError(asCoreError(failure)));
                  }}
                >
                  <HeadphoneOff className="size-3" aria-hidden />
                  {user.voice.serverDeafened ? t("userMenu.unserverDeafen") : t("userMenu.serverDeafen")}
                </Button>
              ) : null}
              {showKick ? (
                <Button
                  size="xs"
                  variant="ghost"
                  onClick={() => setModeration(moderation === "kick" ? null : "kick")}
                  data-testid="user-menu-kick"
                >
                  <LogOut className="size-3" aria-hidden />
                  {t("userMenu.kick")}
                </Button>
              ) : null}
              {showBan ? (
                <Button
                  size="xs"
                  variant="ghost"
                  className="text-danger hover:text-danger"
                  onClick={() => setModeration(moderation === "ban" ? null : "ban")}
                  data-testid="user-menu-ban"
                >
                  <Ban className="size-3" aria-hidden />
                  {t("userMenu.ban")}
                </Button>
              ) : null}
            </div>
            {moderation ? (
              <div className="mt-1 space-y-1 px-1">
                <Input
                  value={reason}
                  onChange={(event) => setReason(event.target.value)}
                  placeholder={t("userMenu.reason")}
                  maxLength={256}
                  data-testid="user-menu-reason"
                />
                {moderation === "ban" ? (
                  <div className="space-y-0.5">
                    <div className="flex h-8 items-center justify-between gap-2 text-[11px] text-muted">
                      <span>{t("userMenu.byKey")}</span>
                      <Switch
                        checked={byKey}
                        onCheckedChange={setByKey}
                        aria-label={t("userMenu.byKey")}
                        data-testid="user-menu-by-key"
                      />
                    </div>
                    <div className="flex h-8 items-center justify-between gap-2 text-[11px] text-muted">
                      <span>{t("userMenu.byIp")}</span>
                      <Switch
                        checked={byIp}
                        onCheckedChange={setByIp}
                        aria-label={t("userMenu.byIp")}
                        data-testid="user-menu-by-ip"
                      />
                    </div>
                    <div className="flex h-8 items-center justify-between gap-2 text-[11px] text-muted">
                      <span>{t("userMenu.duration")}</span>
                      <Select
                        value={duration}
                        onValueChange={(value) => setDuration(Number(value))}
                        className="h-7 w-32 text-[11px]"
                        aria-label={t("userMenu.duration")}
                      >
                        <SelectItem value={0}>{t("userMenu.permanent")}</SelectItem>
                        <SelectItem value={3600}>{t("userMenu.hour")}</SelectItem>
                        <SelectItem value={86400}>{t("userMenu.day")}</SelectItem>
                        <SelectItem value={604800}>{t("userMenu.week")}</SelectItem>
                      </Select>
                    </div>
                  </div>
                ) : null}
                <div className="flex items-center gap-1">
                  <Button
                    size="xs"
                    variant={moderation === "ban" ? "danger" : "default"}
                    disabled={busy || (moderation === "ban" && !byKey && !byIp)}
                    onClick={() => void runModeration(moderation)}
                    data-testid="user-menu-confirm"
                  >
                    {moderation === "ban" ? t("userMenu.confirmBan") : t("userMenu.confirmKick")}
                  </Button>
                  <Button size="xs" variant="ghost" onClick={() => setModeration(null)}>
                    {t("common.cancel")}
                  </Button>
                </div>
              </div>
            ) : null}
            {error ? (
              <p role="alert" className="px-1 text-[10px] text-danger" title={coreErrorText(error).detail}>
                {t(coreErrorText(error).key)}
              </p>
            ) : null}
          </div>
        ) : null}

        {canJoinFriend && friendChannel ? (
          <button
            type="button"
            role="menuitem"
            aria-label={t("tree.joinUser", { channel: friendChannel.name })}
            onClick={() => void joinFriend()}
            data-testid="user-menu-join"
            className="flex h-8 items-center gap-2 rounded-sm px-2 text-left text-[12px] text-muted hover:bg-hover hover:text-foreground"
          >
            <LogIn className="size-3.5" aria-hidden />
            {t("tree.joinUser", { channel: friendChannel.name })}
          </button>
        ) : null}

        {!isSelf ? (
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              openDm(user.id);
              close();
            }}
            data-testid="user-menu-dm"
            className="flex h-8 items-center gap-2 rounded-sm px-2 text-left text-[12px] text-muted hover:bg-hover hover:text-foreground"
          >
            <MessageCircle className="size-3.5" aria-hidden />
            {t("chat.sendDirect")}
          </button>
        ) : null}

        {!isSelf ? (
          <>
            <div className="space-y-1">
              <div className="flex items-center justify-between text-[11px]">
                <span className="flex items-center gap-1.5 text-muted">
                  <Volume1 className="size-3.5" aria-hidden />
                  {t("userMenu.volume")}
                </span>
                <span
                  className="tabular-nums text-foreground"
                  data-testid="user-menu-volume"
                >
                  {volume}%
                </span>
              </div>
              <Slider
                ref={sliderRef}
                min={0}
                max={200}
                step={5}
                value={volume}
                aria-label={t("userMenu.volume")}
                className="disabled:cursor-not-allowed"
                disabled={!canEdit || channelMuted}
                onChange={(event) => changeVolume(Number(event.target.value))}
                data-testid="user-menu-slider"
              />
              <div className="flex justify-between text-[10px] text-faint">
                <span>0%</span>
                <span>100%</span>
                <span>200%</span>
              </div>
              <p className="text-[10px] text-faint">
                {channelMuted ? t("controls.scenes.channelMuted") : t("userMenu.volumeHint")}
              </p>
            </div>

            <button
              type="button"
              ref={muteRef}
              role="menuitemcheckbox"
              aria-checked={muted}
              disabled={!canEdit}
              onClick={() => {
                cancelDrag();
                saveVolume(volume, true);
              }}
              data-testid="user-menu-mute"
              className={cn(
                "flex h-8 items-center gap-2 rounded-sm px-2 text-left text-[12px]",
                muted
                  ? "bg-danger/15 text-danger"
                  : "text-muted hover:bg-hover hover:text-foreground",
              )}
            >
              <VolumeX className="size-3.5" aria-hidden />
              {muted ? t("userMenu.unmute") : t("userMenu.mute")}
            </button>

            <div className="space-y-1">
              <span className="flex items-center gap-1.5 text-[11px] text-muted">
                <Keyboard className="size-3.5" aria-hidden />
                {t("userMenu.assignKey", { name: user.nickname })}
              </span>
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => setCapturingKey(true)}
                  data-testid="user-menu-hotkey"
                  className={cn(
                    "h-8 min-w-0 flex-1 rounded-sm border px-2 text-left text-[11px]",
                    capturingKey
                      ? "border-accent/60 bg-accent/15 text-accent"
                      : userHotkey
                        ? "border-border bg-raised text-foreground hover:bg-hover"
                        : "border-dashed border-border text-faint hover:bg-hover",
                  )}
                >
                  {capturingKey
                    ? t("voice.hotkeys.capturing")
                    : userHotkey
                      ? formatAccelerator(
                          userHotkey.accelerator,
                          t("controls.mouseSideButton"),
                        )
                      : t("voice.hotkeys.unbound")}
                </button>
                {userHotkey && !capturingKey ? (
                  <Button
                    size="xs"
                    variant="ghost"
                    onClick={() => saveUserHotkey(null)}
                    data-testid="user-menu-hotkey-clear"
                  >
                    {t("voice.hotkeys.userKeyRemove")}
                  </Button>
                ) : null}
              </div>
            </div>

            <button
              type="button"
              role="menuitem"
              disabled={!canEdit || channelMuted}
              onClick={() => {
                cancelDrag();
                saveVolume(100);
              }}
              className="flex h-8 items-center rounded-sm px-2 text-left text-[11px] text-faint enabled:hover:bg-hover enabled:hover:text-foreground disabled:opacity-50"
            >
              {t("userMenu.reset")}
            </button>
          </>
        ) : null}
      </PopoverContent>
    </Popover>
  );
}
