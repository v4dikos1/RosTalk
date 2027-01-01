import {
  AlertTriangle,
  Bell,
  Download,
  Fingerprint,
  Info,
  Keyboard,
  Loader2,
  Mic,
  Palette,
  Play,
  RefreshCw,
  ScrollText,
  Search,
  Settings2,
  ShieldCheck,
  Upload,
  UserRound,
  Volume2,
} from "lucide-react";
import {
  useEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
} from "react";
import { useTranslation } from "react-i18next";

import { UserAvatar } from "@/components/common/UserAvatar";
import { AvatarDialog } from "@/components/profile/AvatarDialog";
import { AppearanceSection } from "@/components/settings/AppearanceSection";
import {
  SCOPED_ACTIONS,
  hotkeyScope,
  isScopedAction,
  isUsableAccelerator,
  type HotkeyScope,
  type ScopedHotkeyAction,
} from "@/components/settings/hotkeyScope";
import { PluginSettings } from "@/plugins/new-year/PluginSettings";
import { DiagnosticsSection } from "@/components/settings/DiagnosticsSection";
import { NotificationsSection } from "@/components/settings/NotificationsSection";
import {
  SettingRow,
  SectionTitle,
  SettingsGroups,
} from "@/components/settings/SettingsPrimitives";
import { LevelMeter } from "@/components/voice/LevelMeter";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Segmented } from "@/components/ui/segmented";
import { Select, SelectItem } from "@/components/ui/select";
import { Slider } from "@/components/ui/slider";
import { Switch } from "@/components/ui/switch";
import { coreApi } from "@/core";
import type {
  CoreError,
  CustomSound,
  CustomSoundError,
  HotkeyAction,
  LocalePreference,
  PingReply,
  SoundEvent,
  UpdateCheck,
  UpdateProgress,
} from "@/core/api";
import { useAcceleratorCapture } from "@/hooks/useAcceleratorCapture";
import {
  describeAudioDeviceIssue,
  summarizeAudioDevices,
  type DeviceRoleStatus,
} from "@/lib/audioDevices";
import { asCoreError, coreErrorKey, coreErrorText } from "@/lib/coreError";
import { readDebugFlags } from "@/lib/debug";
import { defaultUpdateSource, RELEASES_URL } from "@/lib/release";
import { roleName, roleNameStyle } from "@/lib/roles";
import {
  HOTKEY_ACTIONS,
  assignHotkey,
  assignUserHotkey,
  formatAccelerator,
  markOnboardingReset,
  searchSettings,
  withoutConflictingUserHotkeys,
  type SettingsSearchHit,
  type SettingsSearchSection,
} from "@/lib/settings";
import { cn } from "@/lib/utils";
import {
  useAppStore,
  type SettingsSection,
} from "@/store/appStore";
import { runCoreAction, useCoreStore } from "@/store/coreStore";
import { useSettingsStore } from "@/store/settingsStore";
import { useVoiceStore } from "@/store/voiceStore";

const sections: {
  id: SettingsSection;
  icon: typeof Settings2;
}[] = [
  { id: "profile", icon: UserRound },
  { id: "general", icon: Settings2 },
  { id: "appearance", icon: Palette },
  { id: "notifications", icon: Bell },
  { id: "voice", icon: Mic },
  { id: "hotkeys", icon: Keyboard },
  { id: "identity", icon: Fingerprint },
  { id: "diagnostics", icon: ScrollText },
  { id: "updates", icon: Download },
  { id: "plugins", icon: Play },
  { id: "about", icon: Info },
];

const FOCUSABLE_SELECTOR = [
  "input:not([disabled]):not([type='hidden'])",
  "button:not([disabled])",
  "select:not([disabled])",
  "textarea:not([disabled])",
  "[href]",
  "[tabindex]:not([tabindex='-1'])",
].join(",");

function sectionLabelKey(
  section: SettingsSection | SettingsSearchSection,
): string {
  if (section === "plugins") {
    return "newYearShell.plugins";
  }
  return `settings.tabs.${section}`;
}

/** Focuses the control of one indexed setting after its section mounts. */
function focusSettingIn(content: HTMLElement | null, id: string): boolean {
  if (!content) {
    return false;
  }
  const anchor = content.querySelector<HTMLElement>(
    `[data-setting-id="${id}"]`,
  );
  if (!anchor) {
    return false;
  }
  const control = anchor.querySelector<HTMLElement>("[data-setting-control]");
  const scope = control ?? anchor;
  const target =
    (scope.matches(FOCUSABLE_SELECTOR)
      ? scope
      : scope.querySelector<HTMLElement>(FOCUSABLE_SELECTOR)) ?? anchor;
  if (!target.matches(FOCUSABLE_SELECTOR) && !target.hasAttribute("tabindex")) {
    target.tabIndex = -1;
  }
  target.scrollIntoView?.({ block: "center" });
  target.focus({ preventScroll: true });
  return true;
}

/**
 * Profile: how other members see you, then the nickname. The default channel
 * stays in the general section; the server is the authority for the nickname,
 * so saving while connected also sends it to the server. The avatar is edited
 * here: the picture opens the existing crop dialog.
 */
function ProfileSection() {
  const { t } = useTranslation();
  const settings = useSettingsStore((store) => store.settings);
  const update = useSettingsStore((store) => store.update);
  const state = useCoreStore((store) => store.state);
  const [nicknameDraft, setNicknameDraft] = useState<string | null>(null);
  const [avatarOpen, setAvatarOpen] = useState(false);
  const nickname = nicknameDraft ?? settings?.nickname ?? "";

  if (!settings) {
    return null;
  }
  const self = state?.users.find((user) => user.id === state.selfUserId);
  const roles =
    state && self
      ? state.roles
          .filter((role) => self.roleIds.includes(role.id))
          .sort(
            (a, b) => b.position - a.position || a.name.localeCompare(b.name),
          )
      : [];
  const shownName = self?.nickname || settings.nickname || "?";
  const trimmed = nickname.trim();
  const nicknameChanged =
    trimmed !== settings.nickname && trimmed.length >= 2;

  async function saveNickname() {
    const value = nickname.trim();
    if (value.length < 2 || value === settings?.nickname) {
      return;
    }
    await update({ nickname: value });
    setNicknameDraft(null);
    if (state?.connection === "connected" && state.nickname !== value) {
      await runCoreAction(() => coreApi.setNickname(value));
    }
  }

  return (
    <div className="max-w-[620px]">
      <div className="w-full max-w-[480px] rounded-md border border-border p-4">
        <SettingsGroups>
          <div data-setting-id="profile.avatar">
            <SectionTitle>{t("settings.general.avatarPreview")}</SectionTitle>
            <div className="flex items-start gap-4">
              <button
                type="button"
                onClick={() => setAvatarOpen(true)}
                aria-label={t("avatar.change")}
                title={t("avatar.change")}
                data-testid="settings-avatar-preview"
                className="shrink-0 rounded-full transition-opacity duration-150 hover:opacity-90"
              >
                <UserAvatar
                  name={shownName}
                  color={self?.color ?? null}
                  serverId={state?.server?.id ?? null}
                  userId={self?.id}
                  avatarHash={self?.avatarHash ?? ""}
                  size="xl"
                />
              </button>
              <div className="min-w-0 flex-1 pt-0.5">
                <p
                  className="truncate text-[14px] font-medium"
                  style={roleNameStyle(roles[0]?.color)}
                  data-testid="settings-avatar-name"
                >
                  {shownName}
                </p>
                {roles.length > 0 ? (
                  <div
                    className="mt-1.5 flex flex-wrap gap-1"
                    data-testid="settings-avatar-roles"
                  >
                    {roles.map((role) => (
                      <span
                        key={role.id}
                        data-testid={`settings-avatar-role-${role.id}`}
                        className="rounded-sm bg-raised px-1.5 py-0.5 text-[11px]"
                        style={roleNameStyle(role.color)}
                      >
                        {roleName(role, t)}
                      </span>
                    ))}
                  </div>
                ) : null}
                <Button
                  size="sm"
                  variant="secondary"
                  className="mt-3"
                  onClick={() => setAvatarOpen(true)}
                  data-testid="settings-avatar-change"
                >
                  {t("avatar.change")}
                </Button>
              </div>
            </div>
          </div>
          <div data-setting-id="profile.nickname">
            <SectionTitle>{t("settings.general.nickname")}</SectionTitle>
            <div className="flex items-center gap-2">
              <div className="w-[320px] shrink-0">
                <Input
                  value={nickname}
                  onChange={(event) => setNicknameDraft(event.target.value)}
                  maxLength={32}
                  aria-label={t("settings.general.nickname")}
                  data-testid="settings-nickname"
                />
              </div>
              <Button
                size="sm"
                variant="secondary"
                disabled={!nicknameChanged}
                onClick={() => void saveNickname()}
              >
                {t("common.save")}
              </Button>
            </div>
          </div>
        </SettingsGroups>
      </div>
      <AvatarDialog open={avatarOpen} onOpenChange={setAvatarOpen} />
    </div>
  );
}

function GeneralSection() {
  const { t } = useTranslation();
  const settings = useSettingsStore((store) => store.settings);
  const update = useSettingsStore((store) => store.update);
  const closeSettings = useAppStore((store) => store.closeSettings);
  const [minutesDraft, setMinutesDraft] = useState<string | null>(null);

  if (!settings) {
    return null;
  }

  return (
    <SettingsGroups className="max-w-[620px]">
      <div>
        <SectionTitle>{t("settings.general.interface")}</SectionTitle>
        <SettingRow
          label={t("settings.general.language")}
          settingId="general.language"
        >
          <Segmented<LocalePreference>
            value={settings.locale}
            onChange={(locale) => void update({ locale })}
            label={t("settings.general.language")}
            options={[
              { value: "ru", label: "Русский" },
              { value: "en", label: "English" },
            ]}
          />
        </SettingRow>
      </div>

      <div>
        <SectionTitle>{t("settings.general.window")}</SectionTitle>
        <SettingRow
          label={t("settings.general.closeToTray")}
          hint={t("settings.general.closeToTrayHint")}
          settingId="general.closeToTray"
        >
          <Switch
            checked={settings.closeToTray}
            onCheckedChange={(closeToTray) => void update({ closeToTray })}
            aria-label={t("settings.general.closeToTray")}
          />
        </SettingRow>
        <SettingRow
          label={t("settings.general.economyMode")}
          hint={t("settings.general.economyModeHint")}
          settingId="general.economyMode"
        >
          <Switch
            checked={settings.economyMode}
            onCheckedChange={(economyMode) => void update({ economyMode })}
            aria-label={t("settings.general.economyMode")}
          />
        </SettingRow>
        <SettingRow
          label={t("settings.general.economyMinutes")}
          hint={t("settings.general.economyMinutesHint")}
          settingId="general.economyMinutes"
        >
          <Input
            type="number"
            min={1}
            max={240}
            value={minutesDraft ?? settings.economyModeIdleMinutes}
            disabled={!settings.economyMode}
            onChange={(event) => {
              const raw = event.target.value;
              setMinutesDraft(raw);
              const minutes = Number.parseInt(raw, 10);
              if (Number.isFinite(minutes)) {
                void update({
                  economyModeIdleMinutes: Math.min(240, Math.max(1, minutes)),
                });
              }
            }}
            onBlur={() => {
              const minutes = Number.parseInt(minutesDraft ?? "", 10);
              if (Number.isFinite(minutes)) {
                void update({
                  economyModeIdleMinutes: Math.min(240, Math.max(1, minutes)),
                });
              }
              setMinutesDraft(null);
            }}
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                event.currentTarget.blur();
              }
            }}
            className="w-24"
            aria-label={t("settings.general.economyMinutes")}
            data-testid="settings-economy-minutes"
          />
        </SettingRow>
      </div>

      <div>
        <SectionTitle>{t("settings.general.onboarding")}</SectionTitle>
        <div
          className="flex flex-wrap items-center gap-2 py-2"
          data-setting-id="general.restartOnboarding"
        >
          <Button
            size="sm"
            variant="secondary"
            onClick={() => {
              // Defer the reset to the next launch so the wizard never opens
              // behind this still-mounted dialog.
              markOnboardingReset();
              closeSettings();
            }}
            data-testid="restart-onboarding"
          >
            <UserRound className="size-3.5" aria-hidden />
            {t("settings.general.restartOnboarding")}
          </Button>
          <p className="text-[11px] text-faint">
            {t("settings.general.restartOnboardingHint")}
          </p>
        </div>
      </div>
    </SettingsGroups>
  );
}

// The core has a single loopback. A command from a reopened Voice section
// supersedes any cleanup still waiting on the previous section's IPC.
let micTestGeneration = 0;
type MicTestCleanup = "none" | "stop" | "retry";

async function stopMicTestOnExit(
  pending: MicTestCleanup | Promise<MicTestCleanup>,
) {
  const generation = micTestGeneration;
  const action = await pending;
  if (action === "none" || generation !== micTestGeneration) return;

  try {
    await coreApi.setVoiceMicTest(false);
  } catch {
    // Allow one retry in total, including a failed manual stop.
    if (action === "stop" && generation === micTestGeneration) {
      await coreApi.setVoiceMicTest(false).catch(() => {});
    }
  }
}

function VoiceSection() {
  const { t } = useTranslation();
  const settings = useSettingsStore((store) => store.settings);
  const updateVoice = useSettingsStore((store) => store.updateVoice);
  const devices = useVoiceStore((store) => store.devices);
  const refreshing = useVoiceStore((store) => store.refreshing);
  const voiceState = useVoiceStore((store) => store.state);
  const levelDb = useVoiceStore((store) => store.levels?.selfLevelDb ?? -100);
  const [importingSound, setImportingSound] = useState<
    SoundEvent | "all" | null
  >(null);
  const [soundError, setSoundError] = useState<{
    event: SoundEvent | null;
    key: string;
  } | null>(null);
  const [recoveringDevice, setRecoveringDevice] = useState(false);
  const recoveringDeviceRef = useRef(false);
  const [micTestErrorContext, setMicTestErrorContext] = useState<string | null>(
    null,
  );

  useEffect(() => {
    void useVoiceStore.getState().refresh();
  }, []);

  const testing = voiceState?.micTest === true;
  const micTestContext = `${testing}:${settings?.voice.inputDevice ?? ""}:${settings?.voice.outputDevice ?? ""}`;
  const micTestError = micTestErrorContext === micTestContext;
  const micTestCleanup = useRef<MicTestCleanup | Promise<MicTestCleanup>>(
    testing ? "stop" : "none",
  );
  useEffect(() => {
    micTestCleanup.current = testing ? "stop" : "none";
  }, [testing]);
  useEffect(
    () => () => {
      void stopMicTestOnExit(micTestCleanup.current);
    },
    [],
  );

  function toggleMicTest() {
    setMicTestErrorContext(null);
    const contextAtCall = micTestContext;
    micTestGeneration++;
    // A snapshot may lag behind the command. Wait for its outcome on exit
    // so a late start cannot overtake cleanup or a failed stop escape it.
    const previous = micTestCleanup.current;
    micTestCleanup.current = coreApi.setVoiceMicTest(!testing).then(
      () => (testing ? "none" : "stop"),
      () => {
        setMicTestErrorContext(contextAtCall);
        return testing ? "retry" : previous;
      },
    );
  }

  if (!settings) {
    return null;
  }
  const voice = settings.voice;
  const customSounds = voice.customSounds;
  const soundBusy = importingSound !== null;

  const chooseSound = async (event: SoundEvent) => {
    setSoundError(null);
    setImportingSound(event);
    try {
      const entry = await coreApi.pickCustomSound(event);
      if (!entry) {
        return;
      }
      const current =
        useSettingsStore.getState().settings?.voice.customSounds ?? [];
      const next: CustomSound[] = [
        ...current.filter((item) => item.event !== event),
        entry,
      ];
      await updateVoice({ customSounds: next });
    } catch (error) {
      setSoundError({ event, key: customSoundErrorKey(error) });
    } finally {
      setImportingSound(null);
    }
  };

  const resetSound = async (event: SoundEvent) => {
    setSoundError(null);
    setImportingSound(event);
    try {
      const next = await coreApi.clearCustomSound(event);
      await updateVoice({ customSounds: next });
    } catch (error) {
      setSoundError({ event, key: customSoundErrorKey(error) });
    } finally {
      setImportingSound(null);
    }
  };

  const resetAllSounds = async () => {
    setSoundError(null);
    setImportingSound("all");
    try {
      const next = await coreApi.clearAllCustomSounds();
      await updateVoice({ customSounds: next });
    } catch (error) {
      setSoundError({ event: null, key: customSoundErrorKey(error) });
    } finally {
      setImportingSound(null);
    }
  };
  const available = (devices?.inputs.length ?? 0) > 0;
  const deviceSummary = summarizeAudioDevices(voice, voiceState, devices);
  const deviceIssue = describeAudioDeviceIssue(deviceSummary, t);
  const roleHint = (status: DeviceRoleStatus): string | undefined => {
    switch (status.kind) {
      case "fallback":
        return status.activeDevice
          ? t("voice.deviceStatus.fallbackHint", {
              device: status.activeDevice.name,
            })
          : t("voice.deviceStatus.missingHint");
      case "missing":
        return t("voice.deviceStatus.missingHint");
      case "none":
        return t(
          status.role === "input"
            ? "voice.deviceStatus.noneInputHint"
            : "voice.deviceStatus.noneOutputHint",
        );
      case "mismatch":
        return status.activeDevice
          ? t("voice.deviceStatus.mismatchHint", {
              device: status.activeDevice.name,
            })
          : undefined;
      case "ok":
        return status.savedId === null && status.defaultDevice
          ? t("voice.deviceStatus.defaultDeviceHint", {
              device: status.defaultDevice.name,
            })
          : undefined;
      default:
        return undefined;
    }
  };

  async function switchToDefaultDevices() {
    if (
      recoveringDeviceRef.current ||
      deviceSummary.recoverableToDefault.length === 0
    ) {
      return;
    }
    recoveringDeviceRef.current = true;
    setRecoveringDevice(true);
    try {
      const patch: { inputDevice?: null; outputDevice?: null } = {};
      if (deviceSummary.recoverableToDefault.includes("input")) {
        patch.inputDevice = null;
      }
      if (deviceSummary.recoverableToDefault.includes("output")) {
        patch.outputDevice = null;
      }
      await updateVoice(patch);
    } finally {
      recoveringDeviceRef.current = false;
      setRecoveringDevice(false);
    }
  }

  async function reapplySavedDevices() {
    if (recoveringDeviceRef.current || deviceSummary.reapplyable.length === 0) {
      return;
    }
    recoveringDeviceRef.current = true;
    setRecoveringDevice(true);
    try {
      if (
        deviceSummary.reapplyable.includes("input") &&
        deviceSummary.input.savedId
      ) {
        await runCoreAction(() =>
          coreApi.setVoiceInputDevice(deviceSummary.input.savedId),
        );
      }
      if (
        deviceSummary.reapplyable.includes("output") &&
        deviceSummary.output.savedId
      ) {
        await runCoreAction(() =>
          coreApi.setVoiceOutputDevice(deviceSummary.output.savedId),
        );
      }
      await useVoiceStore.getState().refresh();
    } finally {
      recoveringDeviceRef.current = false;
      setRecoveringDevice(false);
    }
  }

  const inputHint = roleHint(deviceSummary.input);
  const outputHint = roleHint(deviceSummary.output);
  const threshold =
    voice.gate.mode === "voiceActivation"
      ? voice.gate.threshold_db ?? voice.activationThresholdDb ?? -45
      : voice.activationThresholdDb ?? -45;
  const speaking =
    voice.gate.mode === "voiceActivation" &&
    ((voiceState?.publishing ?? false) || levelDb > threshold);

  return (
    <SettingsGroups className="max-w-[620px]">
      <div>
        <div className="mb-1 flex items-center justify-between">
          <SectionTitle>{t("voice.devices")}</SectionTitle>
          <Button
            size="xs"
            variant="ghost"
            disabled={refreshing}
            aria-busy={refreshing}
            data-testid="settings-devices-refresh"
            onClick={() => void useVoiceStore.getState().refresh()}
          >
            <RefreshCw className="size-3" aria-hidden />
            {t("voice.refresh")}
          </Button>
        </div>
        {deviceIssue ? (
          <div
            data-testid="settings-device-status"
            className="mb-2 flex flex-wrap items-center justify-between gap-2 rounded-md border border-warning/30 bg-warning/10 px-3 py-2"
          >
            <div className="flex min-w-0 items-start gap-2">
              <AlertTriangle
                className="mt-0.5 size-3.5 shrink-0 text-warning"
                aria-hidden
              />
              <div className="min-w-0">
                <p
                  role="status"
                  data-testid="settings-device-status-title"
                  className="text-[12px] font-medium text-foreground"
                >
                  {deviceIssue.title}
                </p>
                <p
                  data-testid="settings-device-status-detail"
                  className="text-[11px] text-muted"
                >
                  {deviceIssue.detail}
                </p>
              </div>
            </div>
            <div className="flex shrink-0 items-center gap-1.5">
              {deviceSummary.recoverableToDefault.length > 0 ? (
                <Button
                  size="xs"
                  variant="secondary"
                  disabled={recoveringDevice}
                  aria-busy={recoveringDevice}
                  data-testid="settings-device-use-default"
                  onClick={() => void switchToDefaultDevices()}
                >
                  {t("voice.deviceStatus.useSystemDefault")}
                </Button>
              ) : null}
              {deviceSummary.reapplyable.length > 0 ? (
                <Button
                  size="xs"
                  variant="secondary"
                  disabled={recoveringDevice}
                  aria-busy={recoveringDevice}
                  data-testid="settings-device-apply"
                  onClick={() => void reapplySavedDevices()}
                >
                  {t("voice.deviceStatus.applySelected")}
                </Button>
              ) : null}
              {deviceSummary.recoverableToDefault.length === 0 &&
              deviceSummary.reapplyable.length === 0 ? (
                <Button
                  size="xs"
                  variant="ghost"
                  disabled={refreshing}
                  aria-busy={refreshing}
                  data-testid="settings-device-status-refresh"
                  onClick={() => void useVoiceStore.getState().refresh()}
                >
                  <RefreshCw className="size-3" aria-hidden />
                  {t("voice.refresh")}
                </Button>
              ) : null}
            </div>
          </div>
        ) : null}
        <SettingRow
          label={t("voice.inputDevice")}
          {...(inputHint ? { hint: inputHint } : {})}
          settingId="voice.inputDevice"
        >
          <Select
            value={voice.inputDevice ?? "default"}
            onValueChange={(value) =>
              void updateVoice({
                inputDevice: value === "default" ? null : value,
              })
            }
            data-testid="settings-input-device"
          >
            <SelectItem value="default">{t("voice.systemDefault")}</SelectItem>
            {voice.inputDevice !== null && !deviceSummary.input.savedDevice ? (
              <SelectItem value={voice.inputDevice}>
                {devices === null
                  ? voice.inputDevice
                  : t("voice.deviceStatus.unavailableOption", {
                      device: voice.inputDevice,
                    })}
              </SelectItem>
            ) : null}
            {devices?.inputs.map((device) => (
              <SelectItem key={device.id} value={device.id}>
                {device.name}
              </SelectItem>
            ))}
          </Select>
        </SettingRow>
        <SettingRow
          label={t("voice.outputDevice")}
          {...(outputHint ? { hint: outputHint } : {})}
          settingId="voice.outputDevice"
        >
          <Select
            value={voice.outputDevice ?? "default"}
            onValueChange={(value) =>
              void updateVoice({
                outputDevice: value === "default" ? null : value,
              })
            }
            data-testid="settings-output-device"
          >
            <SelectItem value="default">{t("voice.systemDefault")}</SelectItem>
            {voice.outputDevice !== null && !deviceSummary.output.savedDevice ? (
              <SelectItem value={voice.outputDevice}>
                {devices === null
                  ? voice.outputDevice
                  : t("voice.deviceStatus.unavailableOption", {
                      device: voice.outputDevice,
                    })}
              </SelectItem>
            ) : null}
            {devices?.outputs.map((device) => (
              <SelectItem key={device.id} value={device.id}>
                {device.name}
              </SelectItem>
            ))}
          </Select>
        </SettingRow>

        <div
          className="rounded-md border border-border bg-raised p-3"
          data-setting-id="voice.level"
        >
          <div className="flex items-center justify-between gap-3">
            <span className="flex items-center gap-2 text-[12px] font-medium text-foreground">
              <Volume2 className="size-4 text-accent" aria-hidden />
              {t("voice.level")}
            </span>
            <span className="tabular-nums text-[11px] text-muted">
              {Math.round(levelDb)} dB
            </span>
          </div>
          <LevelMeter
            className="mt-2"
            levelDb={levelDb}
            thresholdDb={
              voice.gate.mode === "voiceActivation"
                ? voice.gate.threshold_db
                : null
            }
            active={speaking}
            label={t("voice.level")}
          />
          <div className="mt-2 flex items-center justify-between gap-2">
            <p className="text-[11px] text-faint">
              {testing
                ? available
                  ? t("voice.testRunning")
                  : t("voice.deviceStatus.testNoInput")
                : available
                  ? t("voice.testHint")
                  : t("voice.noDevices")}
            </p>
            <Button
              size="xs"
              variant={testing ? "secondary" : "outline"}
              disabled={!available && !testing}
              onClick={toggleMicTest}
              data-testid="settings-mic-test"
            >
              {testing ? t("voice.testStop") : t("voice.testStart")}
            </Button>
          </div>
          {micTestError ? (
            <p
              role="alert"
              data-testid="settings-mic-test-error"
              className="mt-2 text-[11px] text-danger"
            >
              {t("voice.deviceStatus.testFailed")}
            </p>
          ) : null}
          {voiceState?.error &&
          !voiceState.mediaIssue &&
          deviceIssue?.detail !== t("voice.deviceError") ? (
            <p className="mt-2 text-[11px] text-danger">
              {t("voice.deviceError")}
            </p>
          ) : null}
        </div>
      </div>

      <div>
        <SectionTitle>{t("voice.transmission")}</SectionTitle>
        <SettingRow label={t("voice.mode")} settingId="voice.mode">
          <Segmented
            value={voice.gate.mode}
            onChange={(mode) =>
              void updateVoice({
                // Keep the calibrated threshold across PTT/continuous: the
                // gate enum itself only carries it in voice activation (P25).
                activationThresholdDb: threshold,
                gate:
                  mode === "voiceActivation"
                    ? {
                        mode: "voiceActivation",
                        threshold_db: threshold,
                        hold_ms: 300,
                      }
                    : { mode },
              })
            }
            label={t("voice.mode")}
            options={[
              { value: "pushToTalk", label: t("voice.gate.pushToTalk") },
              {
                value: "voiceActivation",
                label: t("voice.gate.voiceActivation"),
              },
              { value: "continuous", label: t("voice.gate.continuous") },
            ]}
          />
        </SettingRow>
        {voice.gate.mode === "voiceActivation" ? (
          <div className="py-2" data-setting-id="voice.threshold">
            <div className="flex items-center justify-between text-[11px] text-muted">
              <span>{t("voice.threshold")}</span>
              <span className="tabular-nums text-foreground">
                {threshold} dB
              </span>
            </div>
            <Slider
              min={-80}
              max={0}
              step={1}
              value={threshold}
              aria-label={t("voice.threshold")}
              onChange={(event) =>
                void updateVoice({
                  activationThresholdDb: Number(event.target.value),
                  gate: {
                    mode: "voiceActivation",
                    threshold_db: Number(event.target.value),
                    hold_ms:
                      voice.gate.mode === "voiceActivation"
                        ? voice.gate.hold_ms
                        : 300,
                  },
                })
              }
              data-testid="settings-threshold"
            />
            <p className="text-[11px] text-faint">{t("voice.thresholdHint")}</p>
          </div>
        ) : null}
        {voice.gate.mode === "pushToTalk" ? (
          <p className="py-1 text-[11px] text-muted">
            {t("voice.pttHint")}
          </p>
        ) : null}
      </div>

      <div>
        <SectionTitle>{t("voice.processing")}</SectionTitle>
        <SettingRow
          label={t("voice.noiseModel")}
          help={t("voice.help.noiseModel")}
          settingId="voice.noiseModel"
        >
          <Select
            value={voice.processing.noiseModel}
            onValueChange={(value) =>
              void updateVoice({
                processing: {
                  ...voice.processing,
                  noiseModel: value as
                    | "off"
                    | "webRtc"
                    | "rnNoise"
                    | "deepFilter",
                },
              })
            }
            data-testid="settings-noise-model"
          >
            <SelectItem value="rnNoise">{t("voice.noise.rnNoise")}</SelectItem>
            <SelectItem value="webRtc">{t("voice.noise.webRtc")}</SelectItem>
            <SelectItem value="off">{t("voice.noise.off")}</SelectItem>
          </Select>
        </SettingRow>
        {(
          [
            "echoCancellation",
            "noiseSuppression",
            "gainControl",
            "highPassFilter",
          ] as const
        ).map((stage) => (
          <SettingRow
            key={stage}
            label={t(`voice.stages.${stage}`)}
            help={t(`voice.help.${stage}`)}
            settingId={`voice.${stage}`}
          >
            <Switch
              checked={voice.processing[stage]}
              onCheckedChange={(checked) =>
                void updateVoice({
                  processing: { ...voice.processing, [stage]: checked },
                })
              }
              aria-label={t(`voice.stages.${stage}`)}
            />
          </SettingRow>
        ))}
      </div>

      <div>
        <SectionTitle>{t("voice.soundSection")}</SectionTitle>
        <SettingRow
          label={t("voice.outputVolume")}
          settingId="voice.outputVolume"
        >
          <div className="flex items-center gap-2">
            <Slider
              className="w-40"
              min={0}
              max={200}
              step={5}
              value={voice.outputVolume}
              aria-label={t("voice.outputVolume")}
              onChange={(event) =>
                void updateVoice({
                  outputVolume: Number(event.target.value),
                })
              }
            />
            <span className="w-10 text-right text-[11px] tabular-nums text-muted">
              {voice.outputVolume}%
            </span>
          </div>
        </SettingRow>
        <SettingRow
          label={t("voice.levelVoices")}
          hint={t("voice.levelVoicesHint")}
          settingId="voice.levelVoices"
        >
          <Switch
            checked={voice.levelVoices}
            onCheckedChange={(levelVoices) =>
              void updateVoice({ levelVoices })
            }
            aria-label={t("voice.levelVoices")}
            data-testid="settings-level-voices"
          />
        </SettingRow>
        <SettingRow
          label={t("voice.soundsEnabled")}
          settingId="voice.soundsEnabled"
        >
          <Switch
            checked={voice.sounds.enabled}
            onCheckedChange={(enabled) =>
              void updateVoice({
                sounds: { ...voice.sounds, enabled },
              })
            }
            aria-label={t("voice.soundsEnabled")}
          />
        </SettingRow>
        <SettingRow
          label={t("voice.soundsVolume")}
          settingId="voice.soundsVolume"
        >
          <div className="flex items-center gap-2">
            <Slider
              className="w-40"
              min={0}
              max={100}
              step={5}
              value={voice.sounds.volume}
              disabled={!voice.sounds.enabled}
              aria-label={t("voice.soundsVolume")}
              onChange={(event) =>
                void updateVoice({
                  sounds: {
                    ...voice.sounds,
                    volume: Number(event.target.value),
                  },
                })
              }
            />
            <span className="w-10 text-right text-[11px] tabular-nums text-muted">
              {voice.sounds.volume}%
            </span>
          </div>
        </SettingRow>
        <div className="rounded-md border border-border">
          {SOUND_GROUPS.map(([group, events, hint]) => (
            <div
              key={group}
              className="border-b border-border last:border-b-0"
              data-setting-id={`voice.soundGroup.${group}`}
            >
              <div className="flex items-center justify-between gap-3 px-3 py-2">
                <div className="min-w-0">
                  <span className="block text-[12px] font-medium text-foreground">
                    {t(`voice.soundGroups.${group}`)}
                  </span>
                  {hint ? (
                    <span className="block text-[11px] text-muted">
                      {t(hint)}
                    </span>
                  ) : null}
                </div>
                <Switch
                  checked={voice.sounds[group]}
                  disabled={!voice.sounds.enabled}
                  onCheckedChange={(checked) =>
                    void updateVoice({
                      sounds: { ...voice.sounds, [group]: checked },
                    })
                  }
                  aria-label={t(`voice.soundGroups.${group}`)}
                />
              </div>
              <div className="grid grid-cols-2 gap-x-4 gap-y-1 px-3 pb-2">
                {events.map((event) => {
                  const custom = customSounds.find(
                    (item) => item.event === event,
                  );
                  const error =
                    soundError?.event === event ? soundError.key : null;
                  return (
                    <div
                      key={event}
                      className="flex min-w-0 flex-col gap-0.5 py-0.5"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="truncate text-[11px] text-muted">
                          {t(`voice.soundEvents.${event}`)}
                        </span>
                        <div className="flex shrink-0 items-center gap-1">
                          {custom ? (
                            <Button
                              variant="ghost"
                              size="xs"
                              disabled={soundBusy}
                              aria-busy={importingSound === event}
                              data-testid={`settings-custom-reset-${event}`}
                              onClick={() => void resetSound(event)}
                            >
                              {t("voice.customSound.reset")}
                            </Button>
                          ) : (
                            <Button
                              variant="ghost"
                              size="xs"
                              disabled={soundBusy}
                              aria-busy={importingSound === event}
                              data-testid={`settings-custom-choose-${event}`}
                              onClick={() => void chooseSound(event)}
                            >
                              {importingSound === event ? (
                                <Loader2 className="animate-spin" aria-hidden />
                              ) : null}
                              {t("voice.customSound.choose")}
                            </Button>
                          )}
                          <Button
                            variant="ghost"
                            size="icon-sm"
                            aria-label={t("voice.soundPreview", {
                              name: t(`voice.soundEvents.${event}`),
                            })}
                            title={t("voice.soundPreview", {
                              name: t(`voice.soundEvents.${event}`),
                            })}
                            data-testid={`settings-sound-preview-${event}`}
                            onClick={() => void coreApi.previewVoiceSound(event)}
                          >
                            <Play aria-hidden />
                          </Button>
                        </div>
                      </div>
                      {custom ? (
                        <span
                          className="truncate text-[10px] text-faint"
                          title={custom.name}
                        >
                          {t("voice.customSound.file", {
                            name: custom.name,
                            seconds: (custom.durationMs / 1000).toFixed(1),
                          })}
                        </span>
                      ) : null}
                      {error ? (
                        <span
                          role="alert"
                          className="text-[10px] text-danger"
                        >
                          {t(error)}
                        </span>
                      ) : null}
                    </div>
                  );
                })}
              </div>
            </div>
          ))}
        </div>
        {customSounds.length > 0 || soundError?.event === null ? (
          <div className="flex flex-col items-end gap-1">
            {customSounds.length > 0 ? (
              <Button
                variant="ghost"
                size="xs"
                disabled={soundBusy}
                aria-busy={soundBusy}
                data-testid="settings-custom-sounds-reset-all"
                onClick={() => void resetAllSounds()}
              >
                {t("voice.customSound.resetAll")}
              </Button>
            ) : null}
            {soundError?.event === null ? (
              <span role="alert" className="text-[10px] text-danger">
                {t(soundError.key)}
              </span>
            ) : null}
          </div>
        ) : null}
      </div>
    </SettingsGroups>
  );
}

type SoundGroupKey =
  | "channel"
  | "microphone"
  | "sound"
  | "streams"
  | "messages"
  | "mentions"
  | "connection"
  | "pushToTalk";

/** One group switch, its events, and an optional clarifying line. */
type SoundGroup = [SoundGroupKey, SoundEvent[], string?];

const SOUND_GROUPS: SoundGroup[] = [
  ["channel", ["selfJoin", "selfLeave", "userJoin", "userLeave"]],
  ["microphone", ["micOff", "micOn"]],
  ["sound", ["soundOff", "soundOn"]],
  [
    "streams",
    ["streamStarted", "selfStreamStarted", "selfStreamEnded", "streamViewerJoined"],
  ],
  ["messages", ["directMessage"], "voice.soundGroups.messagesHint"],
  ["mentions", ["mention"], "voice.soundGroups.mentionsHint"],
  ["connection", ["connectionLost", "connectionRestored"]],
  ["pushToTalk", ["pttDown", "pttUp"]],
];

/** Every import rejection reason the core can return. */
const CUSTOM_SOUND_ERRORS: ReadonlySet<CustomSoundError> = new Set([
  "tooLarge",
  "unsupportedFormat",
  "tooLong",
  "silent",
  "unreadable",
  "busy",
]);

/**
 * i18n key for a refused import. The shell rejects with the bare code; any
 * other failure falls back to the ordinary core error text.
 */
function customSoundErrorKey(error: unknown): string {
  if (
    typeof error === "string" &&
    CUSTOM_SOUND_ERRORS.has(error as CustomSoundError)
  ) {
    return `voice.customSound.errors.${error}`;
  }
  return coreErrorKey(asCoreError(error));
}

const hotkeyLabelKey: Record<HotkeyAction, string> = {
  pushToTalk: "voice.hotkeys.pushToTalk",
  toggleMute: "voice.hotkeys.toggleMute",
  toggleDeafen: "voice.hotkeys.toggleDeafen",
  muteChannel: "voice.hotkeys.muteChannel",
  commandPalette: "voice.hotkeys.commandPalette",
  openSettings: "voice.hotkeys.openSettings",
  leaveChannel: "voice.hotkeys.leaveChannel",
};

const scopeBadgeClass: Record<HotkeyScope, string> = {
  global: "border-success/40 bg-success/10 text-success",
  window: "border-warning/40 bg-warning/10 text-warning",
  unset: "border-border text-faint",
  unavailable: "border-danger/40 bg-danger/10 text-danger",
};

/**
 * Effective scope of one background action (P33). The `title` carries the
 * concise explanation, or the core's own reason when the action cannot run.
 */
function HotkeyScopeBadge({
  action,
  scope,
  reason,
}: {
  action: ScopedHotkeyAction;
  scope: HotkeyScope;
  reason?: string | undefined;
}) {
  const { t } = useTranslation();
  return (
    <Badge
      variant="outline"
      data-testid={`hotkey-scope-${action}`}
      data-scope={scope}
      title={reason ?? t(`voice.hotkeys.scope.${scope}Hint`)}
      className={cn("shrink-0", scopeBadgeClass[scope])}
    >
      {t(`voice.hotkeys.scope.${scope}`)}
    </Badge>
  );
}

function HotkeysSection() {
  const { t } = useTranslation();
  const settings = useSettingsStore((store) => store.settings);
  const updateVoice = useSettingsStore((store) => store.updateVoice);
  const voice = useVoiceStore((store) => store.state);
  // One capture slot for both lists: `action:<id>` and `user:<key>`.
  const [capturing, setCapturing] = useState<string | null>(null);
  const capturingAction = capturing?.startsWith("action:")
    ? (capturing.slice("action:".length) as HotkeyAction)
    : null;
  const capturingUser = capturing?.startsWith("user:")
    ? capturing.slice("user:".length)
    : null;

  /**
   * Saves a captured binding. Both lists share "last edit wins": an action
   * takes the input from participants, a participant takes it from the
   * actions and from other participants.
   */
  function save(accelerator: string | null) {
    if (!settings) {
      return;
    }
    if (capturingAction) {
      void updateVoice({
        hotkeys: assignHotkey(
          settings.voice.hotkeys,
          capturingAction,
          accelerator,
        ),
        userHotkeys: withoutConflictingUserHotkeys(
          settings.voice.userHotkeys,
          accelerator,
        ),
      });
    } else if (capturingUser) {
      const entry = settings.voice.userHotkeys.find(
        (item) => item.key === capturingUser,
      );
      const next = assignUserHotkey(
        settings.voice,
        capturingUser,
        entry?.name ?? "",
        accelerator,
      );
      void updateVoice({
        hotkeys: next.hotkeys,
        userHotkeys: next.userHotkeys,
      });
    }
    setCapturing(null);
  }

  useAcceleratorCapture(capturing, {
    onAssign: save,
    onClear: () => save(null),
    onCancel: () => setCapturing(null),
  });

  function removeUserHotkey(key: string) {
    if (!settings) {
      return;
    }
    const entry = settings.voice.userHotkeys.find((item) => item.key === key);
    const next = assignUserHotkey(
      settings.voice,
      key,
      entry?.name ?? "",
      null,
    );
    void updateVoice({
      hotkeys: next.hotkeys,
      userHotkeys: next.userHotkeys,
    });
    setCapturing(null);
  }

  if (!settings) {
    return null;
  }

  const hotkeyBindings = settings.voice.hotkeys;
  const scoped = SCOPED_ACTIONS.map((action) => {
    const accelerator =
      hotkeyBindings.find((binding) => binding.action === action)?.accelerator ??
      null;
    const scope = hotkeyScope({
      action,
      accelerator,
      globalInput: voice?.globalInput,
      backgroundKeyboard: settings.voice.backgroundKeyboard,
    });
    let reason: string | undefined;
    if (scope === "unavailable") {
      if (!isUsableAccelerator(accelerator)) {
        reason = t("voice.hotkeys.scope.invalidReason");
      } else if (action === "pushToTalk" && voice?.pushToTalk.error) {
        reason = voice.pushToTalk.error;
      } else if (
        action === "pushToTalk" &&
        voice?.pushToTalk.hook === "unsupported"
      ) {
        reason = t("voice.hotkeys.scope.unsupportedReason");
      } else {
        reason = t("voice.hotkeys.scope.unavailableReason");
      }
    }
    return { action, accelerator, scope, reason };
  });
  const scopeOf = new Map(scoped.map((item) => [item.action, item]));
  const windowOnly = scoped.filter((item) => item.scope === "window");
  const pttUnavailable = scoped.some(
    (item) => item.action === "pushToTalk" && item.scope === "unavailable",
  );
  // Participant keys ride the same registration as the actions above (P36):
  // with background keyboard capture on they work in the background, with the
  // master switch off they are window-only like the fixed toggles.
  const userKeysScope: HotkeyScope =
    settings.voice.backgroundKeyboard === false
      ? "window"
      : voice?.globalInput.registered === true
        ? "global"
        : "window";

  return (
    <div>
      <SectionTitle>{t("voice.hotkeys.title")}</SectionTitle>
      <p className="mb-1 text-[11px] text-muted">{t("voice.hotkeys.hint")}</p>
      <p className="mb-2 text-[11px] text-faint">
        {t("voice.hotkeys.globalHint")}
      </p>
      <SettingRow
        label={t("voice.hotkeys.background")}
        hint={t("voice.hotkeys.backgroundHint")}
        settingId="hotkeys.background"
      >
        <Switch
          // The owner's wording is the master switch: checked means "do not
          // capture the keyboard in the background".
          checked={!settings.voice.backgroundKeyboard}
          onCheckedChange={(blocked) =>
            void updateVoice({ backgroundKeyboard: !blocked })
          }
          aria-label={t("voice.hotkeys.background")}
          data-testid="settings-background-keyboard"
        />
      </SettingRow>
      {voice?.pushToTalk.hook === "unavailable" && voice.pushToTalk.error ? (
        <p
          role="alert"
          className="mb-2 text-[11px] text-danger"
          data-testid="hotkeys-registration-error"
        >
          {voice.globalInput.registered
            ? t("voice.hotkeys.pttError", {
                error: voice.pushToTalk.error,
              })
            : t("voice.hotkeys.registrationError", {
                error: voice.pushToTalk.error,
              })}
        </p>
      ) : null}
      <div className="divide-y divide-border rounded-md border border-border">
        {HOTKEY_ACTIONS.map((action) => {
          const binding = hotkeyBindings.find(
            (item) => item.action === action,
          );
          const scopeItem = isScopedAction(action)
            ? scopeOf.get(action)
            : undefined;
          return (
            <div
              key={action}
              className="flex items-center justify-between gap-3 px-3 py-2"
              data-setting-id={`hotkey.${action}`}
            >
              <span className="flex min-w-0 items-center gap-2">
                <span className="truncate text-[12px] text-foreground">
                  {t(hotkeyLabelKey[action])}
                </span>
                {scopeItem ? (
                  <HotkeyScopeBadge
                    action={scopeItem.action}
                    scope={scopeItem.scope}
                    reason={scopeItem.reason}
                  />
                ) : null}
              </span>
              <button
                type="button"
                onClick={() => setCapturing(`action:${action}`)}
                data-testid={`hotkey-${action}`}
                className={cn(
                  "min-w-[132px] rounded-sm border px-2 py-1 text-[11px] tabular-nums",
                  capturingAction === action
                    ? "border-accent/60 bg-accent/15 text-accent"
                    : binding?.accelerator
                      ? "border-border bg-raised text-foreground hover:bg-hover"
                      : "border-dashed border-border text-faint hover:bg-hover",
                )}
              >
                {capturingAction === action
                  ? t("voice.hotkeys.capturing")
                  : binding?.accelerator
                    ? formatAccelerator(
                        binding.accelerator,
                        t("controls.mouseSideButton"),
                      )
                    : t("voice.hotkeys.unbound")}
              </button>
            </div>
          );
        })}
      </div>
      {windowOnly.length > 0 || pttUnavailable ? (
        <p
          role="note"
          data-testid="hotkeys-window-only-warning"
          className="mt-2 flex items-start gap-1.5 text-[11px] text-muted"
        >
          <AlertTriangle
            className="mt-0.5 size-3.5 shrink-0 text-warning"
            aria-hidden
          />
          <span>{t("voice.hotkeys.windowOnlyWarning")}</span>
        </p>
      ) : null}
      <div className="mt-2 flex items-center gap-2">
        <Button
          size="sm"
          variant="secondary"
          onClick={() =>
            void updateVoice({
              hotkeys: [
                { action: "pushToTalk", accelerator: "X1/X2" },
                { action: "toggleMute", accelerator: "Ctrl+Shift+M" },
                { action: "toggleDeafen", accelerator: "Ctrl+Shift+D" },
                { action: "muteChannel", accelerator: null },
                { action: "commandPalette", accelerator: "Ctrl+K" },
                { action: "openSettings", accelerator: "Ctrl+Comma" },
                { action: "leaveChannel", accelerator: "Ctrl+Shift+L" },
              ],
            })
          }
        >
          {t("voice.hotkeys.reset")}
        </Button>
      </div>

      <div className="mt-4" data-testid="user-hotkeys">
        <div className="mb-2 flex items-center gap-2">
          <span className="text-[12px] font-medium text-foreground">
            {t("voice.hotkeys.userKeys")}
          </span>
          {settings.voice.userHotkeys.length > 0 ? (
            <Badge
              variant="outline"
              data-testid="user-hotkeys-scope"
              data-scope={userKeysScope}
              title={t(`voice.hotkeys.scope.${userKeysScope}Hint`)}
              className={cn("shrink-0", scopeBadgeClass[userKeysScope])}
            >
              {t(`voice.hotkeys.scope.${userKeysScope}`)}
            </Badge>
          ) : null}
        </div>
        {settings.voice.userHotkeys.length === 0 ? (
          <p
            className="text-[11px] text-faint"
            data-testid="user-hotkeys-empty"
          >
            {t("voice.hotkeys.userKeysEmpty")}
          </p>
        ) : (
          <div className="divide-y divide-border rounded-md border border-border">
            {settings.voice.userHotkeys.map((entry) => (
              <div
                key={entry.key}
                className="flex items-center justify-between gap-3 px-3 py-2"
              >
                <span
                  className="min-w-0 truncate text-[12px] text-foreground"
                  data-testid={`user-hotkey-name-${entry.key}`}
                >
                  {entry.name || entry.key}
                </span>
                <span className="flex items-center gap-1">
                  <button
                    type="button"
                    onClick={() => setCapturing(`user:${entry.key}`)}
                    data-testid={`user-hotkey-${entry.key}`}
                    className={cn(
                      "min-w-[112px] rounded-sm border px-2 py-1 text-[11px] tabular-nums",
                      capturingUser === entry.key
                        ? "border-accent/60 bg-accent/15 text-accent"
                        : "border-border bg-raised text-foreground hover:bg-hover",
                    )}
                  >
                    {capturingUser === entry.key
                      ? t("voice.hotkeys.capturing")
                      : formatAccelerator(
                          entry.accelerator,
                          t("controls.mouseSideButton"),
                        )}
                  </button>
                  <Button
                    size="xs"
                    variant="ghost"
                    onClick={() => removeUserHotkey(entry.key)}
                    data-testid={`user-hotkey-remove-${entry.key}`}
                  >
                    {t("voice.hotkeys.userKeyRemove")}
                  </Button>
                </span>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

function IdentitySection() {
  const { t } = useTranslation();
  const [fingerprint, setFingerprint] = useState<string | null>(null);
  const [password, setPassword] = useState("");
  const [path, setPath] = useState<string | null>(null);
  const [mode, setMode] = useState<"export" | "import">("export");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<CoreError | null>(null);
  const [done, setDone] = useState<string | null>(null);

  useEffect(() => {
    void coreApi
      .identityInfo()
      .then((info) => setFingerprint(info.fingerprint))
      .catch(() => setFingerprint(null));
  }, []);

  async function chooseFile() {
    try {
      const picked = await coreApi.pickIdentityPath(
        mode === "export" ? "save" : "open",
      );
      if (picked) {
        setPath(picked);
      }
    } catch (reason) {
      setError(asCoreError(reason));
    }
  }

  async function submit() {
    if (!path || password.length === 0 || busy) {
      return;
    }
    setBusy(true);
    setError(null);
    setDone(null);
    try {
      if (mode === "export") {
        await coreApi.exportIdentity(path, password);
        setDone(t("settings.identity.exported"));
      } else {
        const info = await coreApi.importIdentity(path, password);
        setFingerprint(info.fingerprint);
        setDone(t("settings.identity.imported"));
      }
      setPassword("");
    } catch (reason) {
      setError(asCoreError(reason));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="max-w-[620px] space-y-3">
      <div className="rounded-md border border-border bg-raised p-3">
        <div className="flex items-center gap-2">
          <ShieldCheck className="size-4 text-accent" aria-hidden />
          <h3 className="text-[13px] font-semibold text-foreground">
            {t("settings.identity.title")}
          </h3>
        </div>
        <p className="mt-1 text-[11px] text-muted">
          {t("settings.identity.hint")}
        </p>
        <p
          className="mt-2 break-all font-mono text-[11px] text-muted select-text"
          data-testid="identity-fingerprint"
        >
          {fingerprint ?? t("settings.identity.loading")}
        </p>
      </div>

      <div className="rounded-md border border-border p-3">
        <div className="flex items-center justify-between gap-3">
          <h3 className="text-[13px] font-semibold text-foreground">
            {t("settings.identity.transfer")}
          </h3>
          <Segmented
            value={mode}
            onChange={(value) => {
              setMode(value);
              setPath(null);
              setPassword("");
              setDone(null);
              setError(null);
            }}
            options={[
              { value: "export", label: t("settings.identity.export") },
              { value: "import", label: t("settings.identity.import") },
            ]}
          />
        </div>
        <p className="mt-1 text-[11px] text-muted">
          {t("settings.identity.transferHint")}
        </p>
        <div className="mt-2 flex items-center gap-1.5">
          <Button
            size="sm"
            variant="secondary"
            onClick={() => void chooseFile()}
            data-setting-id="identity.chooseFile"
          >
            {mode === "export" ? (
              <Download className="size-3.5" aria-hidden />
            ) : (
              <Upload className="size-3.5" aria-hidden />
            )}
            {t("settings.identity.chooseFile")}
          </Button>
          <span
            className="min-w-0 flex-1 truncate font-mono text-[11px] text-faint"
            title={path ?? undefined}
          >
            {path ?? t("settings.identity.noFile")}
          </span>
        </div>
        <label className="mt-2 block space-y-1">
          <span className="text-[11px] text-muted">
            {t("settings.identity.password")}
          </span>
          <Input
            type="password"
            value={password}
            onChange={(event) => setPassword(event.target.value)}
            autoComplete="new-password"
            data-testid="identity-password"
            data-setting-id="identity.password"
          />
        </label>
        <div className="mt-2 flex items-center gap-2">
          <Button
            size="sm"
            disabled={!path || password.length === 0 || busy}
            onClick={() => void submit()}
            data-testid="identity-submit"
          >
            {busy ? (
              <Loader2 className="size-3.5 animate-spin" aria-hidden />
            ) : mode === "export" ? (
              <Download className="size-3.5" aria-hidden />
            ) : (
              <Upload className="size-3.5" aria-hidden />
            )}
            {mode === "export"
              ? t("settings.identity.export")
              : t("settings.identity.import")}
          </Button>
          {done ? (
            <span role="status" className="text-[11px] text-success">
              {done}
            </span>
          ) : null}
        </div>
        {error ? (
          <p role="alert" className="mt-2 text-[11px] text-danger" title={coreErrorText(error).detail}>
            {t(coreErrorText(error).key)}
          </p>
        ) : null}
      </div>
    </div>
  );
}

function UpdatesSection() {
  const { t } = useTranslation();
  const settings = useSettingsStore((store) => store.settings);
  const update = useSettingsStore((store) => store.update);
  const [source, setSource] = useState(settings?.updateSource ?? "");
  const [check, setCheck] = useState<UpdateCheck | null>(null);
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState<"check" | "install" | null>(null);
  const [progress, setProgress] = useState<UpdateProgress | null>(null);
  const [currentVersion, setCurrentVersion] = useState<string | null>(null);

  useEffect(
    () => coreApi.subscribeUpdateProgress((event) => setProgress(event)),
    [],
  );

  useEffect(() => {
    void coreApi
      .ping()
      .then((reply) => setCurrentVersion(reply.clientVersion))
      .catch(() => {});
  }, []);

  if (!settings) {
    return null;
  }

  async function saveSource() {
    setCheck(null);
    setFailed(false);
    await update({ updateSource: source.trim() || null });
  }

  async function checkNow() {
    if (busy) {
      return;
    }
    setBusy("check");
    setFailed(false);
    setCheck(null);
    try {
      setCheck(await coreApi.checkForUpdate());
    } catch {
      setFailed(true);
    } finally {
      setBusy(null);
    }
  }

  async function installNow() {
    if (busy) {
      return;
    }
    setBusy("install");
    setFailed(false);
    setProgress(null);
    try {
      // On Windows the core starts the installer and exits; the installer
      // restarts the client. If it returns, show the error.
      await coreApi.installUpdate();
    } catch {
      setFailed(true);
      setBusy(null);
    }
  }

  const percent =
    progress?.total && progress.total > 0
      ? Math.min(100, Math.round((progress.downloaded / progress.total) * 100))
      : null;

  return (
    <SettingsGroups className="max-w-[620px]">
      <div>
        <SectionTitle>{t("settings.updates.startup")}</SectionTitle>
        <SettingRow
          label={t("settings.updates.autostart")}
          hint={t("settings.updates.autostartHint")}
          settingId="updates.autostart"
        >
          <Switch
            checked={settings.autostart}
            onCheckedChange={(autostart) => void update({ autostart })}
            aria-label={t("settings.updates.autostart")}
            data-testid="settings-autostart"
          />
        </SettingRow>
      </div>

      <div>
        <SectionTitle>{t("settings.updates.source")}</SectionTitle>
        <p className="mb-2 text-[11px] text-muted">
          {t("settings.updates.sourceHint")}
        </p>
        <div className="flex items-center gap-1.5">
          <Input
            value={source}
            onChange={(event) => setSource(event.target.value)}
            placeholder={defaultUpdateSource()}
            className="min-w-0 flex-1"
            spellCheck={false}
            data-testid="settings-update-source"
            data-setting-id="updates.source"
          />
          <Button
            size="sm"
            variant="secondary"
            disabled={source.trim() === (settings.updateSource ?? "")}
            onClick={() => void saveSource()}
          >
            {t("common.save")}
          </Button>
        </div>
        <p className="mt-1 text-[11px] text-faint">
          {t("settings.updates.sourceEnv")}
        </p>
      </div>

      <div>
        <SectionTitle>{t("settings.updates.check")}</SectionTitle>
        <div className="flex flex-wrap items-center gap-2 py-1">
          <Button
            size="sm"
            variant="secondary"
            disabled={busy !== null}
            onClick={() => void checkNow()}
            data-testid="settings-check-updates"
            data-setting-id="updates.checkNow"
          >
            {busy === "check" ? (
              <Loader2 className="size-3.5 animate-spin" aria-hidden />
            ) : (
              <RefreshCw className="size-3.5" aria-hidden />
            )}
            {t("settings.updates.checkNow")}
          </Button>
          <span className="text-[11px] text-faint">
            {t("settings.updates.current", {
              version: check?.currentVersion ?? currentVersion ?? "…",
            })}
          </span>
        </div>

        {failed ? (
          <p role="alert" className="mt-2 text-[11px] text-danger">
            {t("settings.updates.failed")}
          </p>
        ) : null}

        {check && !check.configured ? (
          <p className="mt-2 text-[11px] text-muted">
            {t("settings.updates.notConfigured")}
          </p>
        ) : null}

        {check?.configured && !check.available ? (
          <p role="status" className="mt-2 text-[11px] text-success">
            {t("settings.updates.upToDate", { version: check.currentVersion })}
          </p>
        ) : null}

        {check?.available ? (
          <div className="mt-2 rounded-md border border-accent/40 bg-accent/10 p-3">
            <p className="text-[13px] font-semibold text-foreground">
              {t("settings.updates.available", {
                version: check.available.version,
              })}
            </p>
            {check.available.date ? (
              <p className="mt-0.5 text-[11px] text-faint">
                {new Date(check.available.date).toLocaleDateString()}
              </p>
            ) : null}
            {check.available.notes ? (
              <p className="mt-1 whitespace-pre-line text-[11px] text-muted">
                {check.available.notes}
              </p>
            ) : null}
            <p className="mt-2 text-[11px] text-faint">
              {t("settings.updates.restartHint")}
            </p>
            {busy === "install" ? (
              <p className="mt-2 text-[11px] text-muted" role="status">
                {percent === null
                  ? t("settings.updates.downloading")
                  : t("settings.updates.downloadingPercent", { percent })}
              </p>
            ) : null}
            <div className="mt-2 flex flex-wrap items-center gap-2">
              <Button
                size="sm"
                disabled={busy !== null}
                onClick={() => void installNow()}
                data-testid="settings-install-update"
              >
                <Download className="size-3.5" aria-hidden />
                {t("settings.updates.installAndRestart")}
              </Button>
              <Button
                size="sm"
                variant="ghost"
                disabled={busy !== null}
                onClick={() =>
                  setCheck(check ? { ...check, available: null } : check)
                }
              >
                {t("settings.updates.later")}
              </Button>
            </div>
          </div>
        ) : null}
        <p className="mt-2 text-[11px] leading-snug text-faint">
          {t("settings.updates.manualHint", { url: RELEASES_URL })}
        </p>
      </div>
    </SettingsGroups>
  );
}

function AboutSection() {
  const { t } = useTranslation();
  const closeSettings = useAppStore((store) => store.closeSettings);
  const state = useCoreStore((store) => store.state);
  const [ping, setPing] = useState<PingReply | null>(null);
  const [failure, setFailure] = useState(false);

  useEffect(() => {
    let cancelled = false;
    void coreApi
      .ping()
      .then((reply) => {
        if (!cancelled) {
          setPing(reply);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setFailure(true);
        }
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const showGallery = readDebugFlags().gallery;

  function openGallery() {
    closeSettings();
    window.location.hash = "#/gallery";
  }

  return (
    <div className="max-w-[620px] space-y-3">
      <dl className="grid grid-cols-[max-content_1fr] gap-x-6 gap-y-1.5 rounded-md border border-border bg-raised p-3 text-[12px]">
        <dt className="text-muted">{t("settings.about.version")}</dt>
        <dd className="text-foreground" data-testid="about-version">
          {ping ? `v${ping.clientVersion}` : failure ? t("common.unknown") : "…"}
        </dd>
        <dt className="text-muted">{t("settings.about.protocol")}</dt>
        <dd className="text-foreground">
          v{ping?.protocolVersion ?? state?.protocolVersion ?? "—"}
        </dd>
        <dt className="text-muted">{t("settings.about.server")}</dt>
        <dd className="text-foreground">
          {state?.server
            ? `${state.server.name} · v${state.server.version}`
            : t("main.notConnected")}
        </dd>
        <dt className="text-muted">{t("settings.about.build")}</dt>
        <dd className="text-foreground">{t("settings.about.buildValue")}</dd>
      </dl>

      {showGallery ? (
        <section className="rounded-md border border-border p-3">
          <h3 className="text-[13px] font-semibold text-foreground">
            {t("settings.about.gallery")}
          </h3>
          <p className="mt-0.5 text-[12px] text-muted">
            {t("settings.about.galleryHint")}
          </p>
          <Button
            className="mt-2"
            size="sm"
            variant="outline"
            onClick={openGallery}
          >
            {t("settings.about.gallery")}
          </Button>
        </section>
      ) : null}

      <p className="text-[11px] leading-snug text-faint">
        {t("settings.about.legal")}
      </p>
    </div>
  );
}

export function SettingsDialog() {
  const { t } = useTranslation();
  const open = useAppStore((state) => state.settingsOpen);
  const section = useAppStore((state) => state.settingsSection);
  const closeSettings = useAppStore((state) => state.closeSettings);
  const setSection = useAppStore((state) => state.setSettingsSection);
  const settings = useSettingsStore((state) => state.settings);
  const contentRef = useRef<HTMLDivElement>(null);
  const pendingFocusRef = useRef<string | null>(null);
  const [query, setQuery] = useState("");
  const [activeIndex, setActiveIndex] = useState(0);
  const [focusTick, setFocusTick] = useState(0);

  const hasQuery = query.trim().length > 0;
  const results = hasQuery
    ? searchSettings(query, (key) => t(key), settings ?? undefined)
    : [];
  const active =
    results.length > 0 ? Math.min(activeIndex, results.length - 1) : -1;

  // Each section starts at its own top instead of inheriting the previous
  // section's scroll offset.
  useEffect(() => {
    const node = contentRef.current;
    if (node) {
      node.scrollTop = 0;
    }
  }, [section, open]);

  useEffect(() => {
    const id = pendingFocusRef.current;
    if (!id) {
      return;
    }
    pendingFocusRef.current = null;
    const focused = focusSettingIn(contentRef.current, id);
    if (!focused) {
      contentRef.current?.focus();
    }
  }, [focusTick, section]);

  function resetSearch() {
    pendingFocusRef.current = null;
    setQuery("");
    setActiveIndex(0);
  }

  function jumpTo(hit: SettingsSearchHit) {
    pendingFocusRef.current = hit.id;
    setSection(hit.section as SettingsSection);
    setQuery("");
    setActiveIndex(0);
    setFocusTick((tick) => tick + 1);
  }

  function handleSearchKeyDown(event: ReactKeyboardEvent<HTMLInputElement>) {
    if (event.nativeEvent.isComposing) {
      return;
    }
    if (event.key === "Escape") {
      if (query.length > 0) {
        event.preventDefault();
        event.stopPropagation();
        resetSearch();
      }
      return;
    }
    if (results.length === 0) {
      return;
    }
    if (event.key === "ArrowDown") {
      event.preventDefault();
      setActiveIndex((active + 1) % results.length);
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      setActiveIndex((active - 1 + results.length) % results.length);
    } else if (event.key === "Enter") {
      const hit = results[active];
      if (hit) {
        event.preventDefault();
        jumpTo(hit);
      }
    }
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) {
          resetSearch();
          closeSettings();
        }
      }}
    >
      {/* One outer height for every section (P33): the header and the tab
          column are fixed, only the section body scrolls. The height is
          divided by the interface scale for the same reason as the shared
          dialog max-height: the desktop shell zooms WebView2 natively. */}
      <DialogContent
        closeLabel={t("settings.close")}
        className="h-[min(720px,calc((100vh-96px)/var(--fixed-scale)))] max-h-none w-[min(920px,94vw)]"
        data-testid="settings-dialog"
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          resetSearch();
          contentRef.current?.focus();
        }}
        onEscapeKeyDown={(event) => {
          if (query.length > 0) {
            event.preventDefault();
            resetSearch();
          }
        }}
      >
        <header className="flex h-14 shrink-0 items-center gap-2.5 border-b border-border px-4 pr-12">
          <span className="flex size-8 items-center justify-center rounded-md border border-border bg-raised text-muted">
            <Settings2 className="size-4" aria-hidden />
          </span>
          <div>
            <DialogTitle className="text-[14px] font-semibold">
              {t("settings.title")}
            </DialogTitle>
            <DialogDescription className="text-[12px] text-muted">
              {t("settings.subtitle")}
            </DialogDescription>
          </div>
        </header>

        <div className="flex min-h-0 flex-1">
          <nav
            aria-label={t("settings.title")}
            className="flex w-44 shrink-0 flex-col gap-0.5 border-r border-border p-2"
          >
            <div className="relative mb-1">
              <Search
                className="pointer-events-none absolute left-2 top-1/2 size-3.5 -translate-y-1/2 text-faint"
                aria-hidden
              />
              <Input
                data-testid="settings-search"
                role="combobox"
                aria-label={t("settings.search.label")}
                aria-expanded={hasQuery}
                aria-controls={hasQuery ? "settings-search-results" : undefined}
                aria-activedescendant={
                  active >= 0 ? `settings-search-option-${active}` : undefined
                }
                aria-autocomplete="list"
                autoComplete="off"
                spellCheck={false}
                placeholder={t("settings.search.placeholder")}
                value={query}
                onChange={(event) => {
                  setQuery(event.target.value);
                  setActiveIndex(0);
                }}
                onKeyDown={handleSearchKeyDown}
                className="h-7 pl-7 pr-2 text-[12px]"
              />
            </div>
            {hasQuery ? (
              <div
                id="settings-search-results"
                data-testid="settings-search-results"
                role={results.length > 0 ? "listbox" : undefined}
                aria-label={
                  results.length > 0 ? t("settings.search.results") : undefined
                }
                className="flex min-h-0 flex-1 flex-col gap-0.5 overflow-y-auto"
              >
                {results.length === 0 ? (
                  <p
                    role="status"
                    data-testid="settings-search-empty"
                    className="px-2 py-1 text-[11px] leading-snug text-faint"
                  >
                    {t("settings.search.noResults")}
                  </p>
                ) : (
                  results.map((hit, index) => (
                    <button
                      key={hit.id}
                      id={`settings-search-option-${index}`}
                      type="button"
                      role="option"
                      tabIndex={-1}
                      aria-selected={index === active}
                      title={hit.hint || undefined}
                      data-testid={`settings-search-result-${hit.id}`}
                      onMouseDown={(event) => event.preventDefault()}
                      onMouseEnter={() => setActiveIndex(index)}
                      onClick={() => jumpTo(hit)}
                      className={cn(
                        "flex min-w-0 flex-col rounded-sm px-2 py-1 text-left",
                        index === active
                          ? "bg-active text-foreground"
                          : "text-muted hover:bg-hover hover:text-foreground",
                      )}
                    >
                      <span className="truncate text-[12px]">{hit.label}</span>
                      <span className="truncate text-[10px] text-faint">
                        {t(sectionLabelKey(hit.section))}
                      </span>
                    </button>
                  ))
                )}
              </div>
            ) : (
              sections.map((item) => {
                const Icon = item.icon;
                const selected = section === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    aria-current={selected ? "page" : undefined}
                    data-testid={`settings-tab-${item.id}`}
                    onClick={() => setSection(item.id)}
                    className={cn(
                      "flex h-8 items-center gap-2 rounded-sm px-2 text-left text-[13px] whitespace-nowrap",
                      selected
                        ? "bg-active text-foreground"
                        : "text-muted hover:bg-hover hover:text-foreground",
                    )}
                  >
                    <Icon
                      className={cn(
                        "size-4",
                        selected ? "text-accent" : "text-faint",
                      )}
                      aria-hidden
                    />
                    {t(sectionLabelKey(item.id))}
                  </button>
                );
              })
            )}
            <p className="mt-auto px-2 py-2 text-[10px] leading-snug text-faint">
              {t("settings.about.buildValue")}
            </p>
          </nav>

          <div
            ref={contentRef}
            tabIndex={-1}
            data-testid="settings-content"
            className="min-h-0 min-w-0 flex-1 overflow-y-auto p-4 focus:outline-none"
          >
            {section === "profile" ? <ProfileSection /> : null}
            {section === "general" ? <GeneralSection /> : null}
            {section === "appearance" ? <AppearanceSection /> : null}
            {section === "notifications" ? <NotificationsSection /> : null}
            {section === "voice" ? <VoiceSection /> : null}
            {section === "hotkeys" ? <HotkeysSection /> : null}
            {section === "identity" ? <IdentitySection /> : null}
            {section === "diagnostics" ? <DiagnosticsSection /> : null}
            {section === "updates" ? <UpdatesSection /> : null}
            {section === "plugins" ? <PluginSettings /> : null}
            {section === "about" ? <AboutSection /> : null}
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
