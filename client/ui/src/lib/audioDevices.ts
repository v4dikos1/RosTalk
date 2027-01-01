import type { TFunction } from "i18next";

import type {
  DeviceInfo,
  DeviceList,
  VoiceSettings,
  VoiceState,
} from "@/core/api";

export type DeviceRole = "input" | "output";

export type DeviceRoleStatusKind =
  | "unknown"
  | "none"
  | "fallback"
  | "missing"
  | "mismatch"
  | "ok";

export interface DeviceRoleStatus {
  role: DeviceRole;
  kind: DeviceRoleStatusKind;
  savedId: string | null;
  activeId: string | null;
  activeDevice: DeviceInfo | null;
  defaultDevice: DeviceInfo | null;
  savedDevice: DeviceInfo | null;
  hasDevices: boolean;
  canUseDefault: boolean;
  canReapplySaved: boolean;
}

export interface AudioDeviceSummary {
  input: DeviceRoleStatus;
  output: DeviceRoleStatus;
  deviceError: string | null;
  hasIssue: boolean;
  recoverableToDefault: DeviceRole[];
  reapplyable: DeviceRole[];
}

function findDefault(
  list: DeviceInfo[],
  defaultId: string | null,
): DeviceInfo | null {
  return (
    (defaultId ? list.find((device) => device.id === defaultId) : undefined) ??
    list.find((device) => device.isDefault) ??
    null
  );
}

function assessRole(
  role: DeviceRole,
  savedId: string | null,
  activeId: string | null,
  list: DeviceInfo[] | null,
  defaultId: string | null,
): DeviceRoleStatus {
  if (list === null) {
    return {
      role,
      kind: "unknown",
      savedId,
      activeId,
      activeDevice: null,
      defaultDevice: null,
      savedDevice: null,
      hasDevices: false,
      canUseDefault: false,
      canReapplySaved: false,
    };
  }

  const defaultDevice = findDefault(list, defaultId);
  const activeDevice = activeId
    ? (list.find((device) => device.id === activeId) ?? null)
    : null;
  const savedDevice = savedId
    ? (list.find((device) => device.id === savedId) ?? null)
    : null;

  if (list.length === 0) {
    return {
      role,
      kind: "none",
      savedId,
      activeId,
      activeDevice: null,
      defaultDevice: null,
      savedDevice: null,
      hasDevices: false,
      canUseDefault: false,
      canReapplySaved: false,
    };
  }

  if (savedId !== null && !savedDevice) {
    return {
      role,
      kind: activeDevice ? "fallback" : "missing",
      savedId,
      activeId,
      activeDevice,
      defaultDevice,
      savedDevice: null,
      hasDevices: true,
      canUseDefault: true,
      canReapplySaved: false,
    };
  }

  if (savedId !== null && savedDevice !== null) {
    const mismatch = activeDevice !== null && activeDevice.id !== savedDevice.id;
    return {
      role,
      kind: mismatch ? "mismatch" : "ok",
      savedId,
      activeId,
      activeDevice,
      defaultDevice,
      savedDevice,
      hasDevices: true,
      canUseDefault: false,
      canReapplySaved: mismatch,
    };
  }

  return {
    role,
    kind: "ok",
    savedId: null,
    activeId,
    activeDevice,
    defaultDevice,
    savedDevice: null,
    hasDevices: true,
    canUseDefault: false,
    canReapplySaved: false,
  };
}

function isProblem(status: DeviceRoleStatus): boolean {
  return status.kind !== "ok" && status.kind !== "unknown";
}

/**
 * Derives truthful audio device availability and fallback status from
 * existing settings, voice state, and enumerated devices.
 *
 * When `devices` is `null` (not loaded yet), roles stay `"unknown"` so the UI
 * never falsely claims devices are missing before enumeration completes.
 */
export function summarizeAudioDevices(
  voiceSettings: Pick<VoiceSettings, "inputDevice" | "outputDevice"> | null,
  voiceState: VoiceState | null,
  devices: DeviceList | null,
): AudioDeviceSummary {
  const input = assessRole(
    "input",
    voiceSettings?.inputDevice ?? null,
    voiceState?.inputDevice ?? null,
    devices ? devices.inputs : null,
    devices?.defaultInput ?? null,
  );
  const output = assessRole(
    "output",
    voiceSettings?.outputDevice ?? null,
    voiceState?.outputDevice ?? null,
    devices ? devices.outputs : null,
    devices?.defaultOutput ?? null,
  );
  const deviceError =
    voiceState?.error && !voiceState.mediaIssue ? voiceState.error : null;

  const recoverableToDefault: DeviceRole[] = [];
  if (input.canUseDefault) {
    recoverableToDefault.push("input");
  }
  if (output.canUseDefault) {
    recoverableToDefault.push("output");
  }

  const reapplyable: DeviceRole[] = [];
  if (input.canReapplySaved) {
    reapplyable.push("input");
  }
  if (output.canReapplySaved) {
    reapplyable.push("output");
  }

  return {
    input,
    output,
    deviceError,
    hasIssue: isProblem(input) || isProblem(output) || deviceError !== null,
    recoverableToDefault,
    reapplyable,
  };
}

export interface DeviceStatusMessage {
  title: string;
  detail: string;
}

/**
 * Concise, truthful user-facing title and detail for an audio device issue,
 * clearly distinguishing unavailable saved devices, active fallbacks, and
 * system defaults.
 */
export function describeAudioDeviceIssue(
  summary: AudioDeviceSummary,
  t: TFunction,
): DeviceStatusMessage | null {
  if (!summary.hasIssue) {
    return null;
  }

  const inputProblem = isProblem(summary.input);
  const outputProblem = isProblem(summary.output);

  if (summary.input.kind === "none" && summary.output.kind === "none") {
    return {
      title: t("voice.deviceStatus.noneBothTitle"),
      detail: t("voice.deviceStatus.connectAndRefresh"),
    };
  }

  if (inputProblem && outputProblem) {
    if (
      summary.recoverableToDefault.includes("input") &&
      summary.recoverableToDefault.includes("output")
    ) {
      const hasActiveFallback =
        summary.input.kind === "fallback" || summary.output.kind === "fallback";
      return {
        title: t("voice.deviceStatus.bothUnavailableTitle"),
        detail: t(
          hasActiveFallback
            ? "voice.deviceStatus.bothFallbackDetail"
            : "voice.deviceStatus.bothMissingDetail",
        ),
      };
    }
    if (
      summary.reapplyable.includes("input") &&
      summary.reapplyable.includes("output")
    ) {
      return {
        title: t("voice.deviceStatus.bothMismatchTitle"),
        detail: t("voice.deviceStatus.bothMismatchDetail"),
      };
    }
    const inputMessage = describeSingleRole(summary.input, t);
    const outputMessage = describeSingleRole(summary.output, t);
    return {
      title: `${inputMessage.title} · ${outputMessage.title}`,
      detail: t("voice.deviceStatus.checkSettingsDetail"),
    };
  }

  if (inputProblem) {
    return describeSingleRole(summary.input, t);
  }
  if (outputProblem) {
    return describeSingleRole(summary.output, t);
  }

  return {
    title: t("voice.deviceStatus.errorTitle"),
    detail: t("voice.deviceError"),
  };
}

function describeSingleRole(
  status: DeviceRoleStatus,
  t: TFunction,
): DeviceStatusMessage {
  const prefix = status.role === "input" ? "input" : "output";
  switch (status.kind) {
    case "none":
      return {
        title: t(`voice.deviceStatus.${prefix}NoneTitle`),
        detail: t("voice.deviceStatus.connectAndRefresh"),
      };
    case "fallback":
      return {
        title: t(`voice.deviceStatus.${prefix}UnavailableTitle`),
        detail: t("voice.deviceStatus.fallbackUsing", {
          device: status.activeDevice?.name ?? t("voice.systemDefault"),
        }),
      };
    case "missing":
      return {
        title: t(`voice.deviceStatus.${prefix}UnavailableTitle`),
        detail: status.defaultDevice
          ? t("voice.deviceStatus.missingWithDefault", {
              device: status.defaultDevice.name,
            })
          : t("voice.deviceStatus.missingDetail"),
      };
    case "mismatch":
      return {
        title: t(`voice.deviceStatus.${prefix}MismatchTitle`),
        detail: t("voice.deviceStatus.mismatchDetail", {
          saved: status.savedDevice?.name ?? status.savedId ?? "",
          active: status.activeDevice?.name ?? t("voice.systemDefault"),
        }),
      };
    default:
      return {
        title: t("voice.deviceStatus.errorTitle"),
        detail: t("voice.deviceError"),
      };
  }
}
