import { describe, expect, it } from "vitest";

import type { DeviceList, VoiceState } from "@/core/api";
import { i18n } from "@/i18n";

import {
  describeAudioDeviceIssue,
  summarizeAudioDevices,
} from "./audioDevices";

const DEVICES: DeviceList = {
  inputs: [
    {
      id: "mic-default",
      name: "Built-in Mic",
      isDefault: true,
      channels: 1,
      sampleRate: 48_000,
      sampleFormat: "F32",
    },
    {
      id: "mic-usb",
      name: "USB Studio Mic",
      isDefault: false,
      channels: 1,
      sampleRate: 48_000,
      sampleFormat: "F32",
    },
  ],
  outputs: [
    {
      id: "out-default",
      name: "Headphones",
      isDefault: true,
      channels: 2,
      sampleRate: 48_000,
      sampleFormat: "F32",
    },
    {
      id: "out-speakers",
      name: "Desk Speakers",
      isDefault: false,
      channels: 2,
      sampleRate: 48_000,
      sampleFormat: "F32",
    },
  ],
  defaultInput: "mic-default",
  defaultOutput: "out-default",
};

function makeVoiceState(overrides: Partial<VoiceState> = {}): VoiceState {
  return {
    media: "connected",
    publishing: true,
    publishAllowed: true,
    channelId: 3,
    selfMuted: false,
    deafened: false,
    micTest: false,
    gate: { mode: "voiceActivation", threshold_db: -45, hold_ms: 300 },
    pushToTalk: { hook: "active", binding: "X1/X2", error: null },
    globalInput: {
      registered: true,
      keyboardCaptured: false,
      pushToTalk: true,
      toggleMute: false,
      toggleDeafen: false,
      muteChannel: false,
    },
    channelMute: [],
    inputDevice: "mic-default",
    outputDevice: "out-default",
    error: null,
    ...overrides,
  };
}

describe("summarizeAudioDevices", () => {
  it("reports unknown and no issue before device enumeration arrives", () => {
    const summary = summarizeAudioDevices(
      { inputDevice: "mic-missing", outputDevice: null },
      makeVoiceState(),
      null,
    );

    expect(summary.input.kind).toBe("unknown");
    expect(summary.output.kind).toBe("unknown");
    expect(summary.hasIssue).toBe(false);
    expect(summary.recoverableToDefault).toEqual([]);
  });

  it("distinguishes active fallback from an unconfirmed missing device", async () => {
    await i18n.changeLanguage("en");
    const fallback = summarizeAudioDevices(
      { inputDevice: "usb-unplugged", outputDevice: null },
      makeVoiceState({ inputDevice: "mic-default" }),
      DEVICES,
    );
    expect(fallback.input.kind).toBe("fallback");
    expect(fallback.input.activeDevice?.name).toBe("Built-in Mic");
    expect(fallback.recoverableToDefault).toEqual(["input"]);
    expect(describeAudioDeviceIssue(fallback, i18n.t)).toEqual({
      title: "Microphone unavailable",
      detail: "Currently using: Built-in Mic",
    });

    const missing = summarizeAudioDevices(
      { inputDevice: "usb-unplugged", outputDevice: null },
      makeVoiceState({ inputDevice: "usb-unplugged" }),
      DEVICES,
    );
    expect(missing.input.kind).toBe("missing");
    expect(missing.input.activeDevice).toBeNull();
    expect(describeAudioDeviceIssue(missing, i18n.t)).toEqual({
      title: "Microphone unavailable",
      detail: "Device disconnected. System default available: Built-in Mic",
    });
  });

  it("reports none without offering system default when no devices exist", () => {
    const empty: DeviceList = {
      inputs: [],
      outputs: [],
      defaultInput: null,
      defaultOutput: null,
    };
    const summary = summarizeAudioDevices(
      { inputDevice: "usb-unplugged", outputDevice: null },
      makeVoiceState({ inputDevice: null, outputDevice: null }),
      empty,
    );

    expect(summary.input.kind).toBe("none");
    expect(summary.output.kind).toBe("none");
    expect(summary.hasIssue).toBe(true);
    expect(summary.recoverableToDefault).toEqual([]);
  });

  it("detects when a saved device is present again while the engine uses another device", () => {
    const summary = summarizeAudioDevices(
      { inputDevice: "mic-usb", outputDevice: "out-default" },
      makeVoiceState({ inputDevice: "mic-default", outputDevice: "out-default" }),
      DEVICES,
    );

    expect(summary.input.kind).toBe("mismatch");
    expect(summary.output.kind).toBe("ok");
    expect(summary.reapplyable).toEqual(["input"]);
    expect(summary.recoverableToDefault).toEqual([]);
  });

  it("ignores legacy voice errors when a mediaIssue explains the outage", () => {
    const summary = summarizeAudioDevices(
      { inputDevice: null, outputDevice: null },
      makeVoiceState({
        error: "room unreachable",
        mediaIssue: {
          kind: "unreachable",
          attempt: 1,
          maxAttempts: 8,
          retryInMs: 4000,
        },
      }),
      DEVICES,
    );

    expect(summary.deviceError).toBeNull();
    expect(summary.hasIssue).toBe(false);
  });

  it("describes mixed missing and reconnected roles truthfully without claiming both are unavailable", async () => {
    await i18n.changeLanguage("en");
    const missingInputReconnectedOutput = summarizeAudioDevices(
      { inputDevice: "usb-unplugged", outputDevice: "out-speakers" },
      makeVoiceState({ inputDevice: "mic-default", outputDevice: "out-default" }),
      DEVICES,
    );
    expect(missingInputReconnectedOutput.recoverableToDefault).toEqual(["input"]);
    expect(missingInputReconnectedOutput.reapplyable).toEqual(["output"]);
    const msg1 = describeAudioDeviceIssue(missingInputReconnectedOutput, i18n.t);
    expect(msg1).toEqual({
      title: "Microphone unavailable · Output device switched",
      detail: "Check microphone and output selection in settings",
    });
    expect(msg1?.title).not.toBe(i18n.t("voice.deviceStatus.bothUnavailableTitle"));

    const reconnectedInputMissingOutput = summarizeAudioDevices(
      { inputDevice: "mic-usb", outputDevice: "headset-unplugged" },
      makeVoiceState({ inputDevice: "mic-default", outputDevice: "headset-unplugged" }),
      DEVICES,
    );
    expect(reconnectedInputMissingOutput.recoverableToDefault).toEqual(["output"]);
    expect(reconnectedInputMissingOutput.reapplyable).toEqual(["input"]);
    const msg2 = describeAudioDeviceIssue(reconnectedInputMissingOutput, i18n.t);
    expect(msg2).toEqual({
      title: "Microphone switched · Output device unavailable",
      detail: "Check microphone and output selection in settings",
    });
    expect(msg2?.title).not.toBe(i18n.t("voice.deviceStatus.bothUnavailableTitle"));

    await i18n.changeLanguage("ru");
    expect(
      describeAudioDeviceIssue(missingInputReconnectedOutput, i18n.t),
    ).toEqual({
      title: "Микрофон недоступен · Устройство вывода переключилось",
      detail: "Проверьте выбор микрофона и вывода в настройках",
    });
    expect(
      describeAudioDeviceIssue(reconnectedInputMissingOutput, i18n.t),
    ).toEqual({
      title: "Микрофон переключился · Устройство вывода недоступно",
      detail: "Проверьте выбор микрофона и вывода в настройках",
    });
  });
});
