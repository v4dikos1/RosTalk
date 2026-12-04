import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, it, vi } from "vitest";
import { coreApi } from "@/core";
import { i18n } from "@/i18n";
import { fixtureSettings, fixtureState } from "@/mock/fixtures";
import { useChatStore } from "@/store/chatStore";
import { useCoreStore } from "@/store/coreStore";
import { useSettingsStore } from "@/store/settingsStore";
import { useAppStore } from "@/store/appStore";
import { PluginHost } from "./PluginHost";
import { PluginSettings } from "./PluginSettings";
import { support, write } from "./support";
import { newYearManifest } from "./manifest";

it("does no network work while disabled", () => {
  const fetch = vi.spyOn(window, "fetch");
  useCoreStore.setState({ state: fixtureState });
  useChatStore.getState().setProxy({ baseUrl: "http://localhost:1", token: "test" });
  useSettingsStore.setState({ settings: { ...fixtureSettings, plugins: { newYear: "disabled" } }, persistedNewYear: "disabled" });
  render(<PluginHost />);
  expect(fetch).not.toHaveBeenCalled();
  expect(newYearManifest).toEqual({ id: "new-year", version: "1.0.0", apiVersion: 1, delivery: "builtin" });
});

it("does not discover during or after a deferred uninstall of a disabled plugin", async () => {
  await i18n.changeLanguage("en");
  const state = structuredClone(fixtureState);
  state.server!.id = "uninstall-deferred";
  const proxy = { baseUrl: "http://localhost:61", token: "fixture" };
  useCoreStore.setState({ state }); useChatStore.setState({ proxy });
  useSettingsStore.setState({ settings: { ...fixtureSettings, plugins: { newYear: "disabled" } }, persistedNewYear: "disabled", newYearUpdatePending: false, error: null });
  useAppStore.setState({ newYearTarget: null, avatarViewerOpen: false, settingsOpen: true, newYearUninstalling: false });
  let finish!: (settings: typeof fixtureSettings) => void;
  const save = vi.spyOn(coreApi, "updateSettings").mockReturnValue(new Promise((resolve) => { finish = resolve; }));
  const fetch = vi.spyOn(window, "fetch");
  const verify = vi.spyOn(coreApi, "chatProxy");
  render(<><PluginHost /><PluginSettings /></>);
  await userEvent.click(screen.getByRole("button", { name: "Uninstall" }));
  await waitFor(() => expect(save).toHaveBeenCalledOnce());
  expect(useAppStore.getState().newYearUninstalling).toBe(true);
  expect(fetch).not.toHaveBeenCalled();
  expect(verify).not.toHaveBeenCalled();
  await act(async () => { finish({ ...fixtureSettings, plugins: { newYear: "absent" } }); });
  await waitFor(() => expect(useAppStore.getState().newYearUninstalling).toBe(false));
  act(() => useAppStore.setState({ settingsOpen: false }));
  await Promise.resolve();
  expect(fetch).not.toHaveBeenCalled();
  expect(verify).not.toHaveBeenCalled();
});

it.each(["seen", "uninstalled"] as const)("does not probe after %s in this connection", async (reason) => {
  const state = structuredClone(fixtureState);
  state.server!.id = `host-no-probe-${reason}`;
  const proxy = { baseUrl: "http://localhost:51", token: "fixture" };
  const self = state.users.find((user) => user.id === state.selfUserId)!;
  const scope = `${state.server!.id}:${self.id}:${self.connectedAtUnixMs}:${proxy.baseUrl}`;
  write(reason === "seen" ? `rostalk.newYear.seen:${state.server!.id}:2026-12` : `rostalk.newYear.uninstalled:${scope}`, "1");
  useCoreStore.setState({ state }); useChatStore.setState({ proxy });
  useSettingsStore.setState({ settings: { ...fixtureSettings, plugins: { newYear: "absent" } }, persistedNewYear: "absent" });
  const fetch = vi.spyOn(window, "fetch");
  const verify = vi.spyOn(coreApi, "chatProxy");
  render(<PluginHost />);
  await Promise.resolve();
  expect(fetch).not.toHaveBeenCalled();
  expect(verify).not.toHaveBeenCalled();
});

it("retries an interrupted discovery in a new module while the proxy coalesces upstream", async () => {
  const proxy = { baseUrl: "http://localhost:52", token: "fixture" };
  let release!: (response: Response) => void;
  const upstream = vi.fn(() => new Promise<Response>((resolve) => { release = resolve; }));
  let flight: Promise<Response> | null = null;
  const fetch = vi.spyOn(window, "fetch").mockImplementation(() => { flight ??= upstream(); return flight.then((response) => response.clone()); });
  const first = support(proxy, "recreated-scope");
  expect(JSON.parse(localStorage.getItem("rostalk.newYear.probe")!).pending).toBe(true);
  vi.resetModules();
  const recreated = await import("./support");
  const second = recreated.support(proxy, "recreated-scope");
  expect(fetch).toHaveBeenCalledTimes(2);
  expect(upstream).toHaveBeenCalledTimes(1);
  release(new Response(JSON.stringify({ apiVersion: 1, season: "2026-12", phase: "active" })));
  expect(await first).toMatchObject({ apiVersion: 1 });
  expect(await second).toMatchObject({ apiVersion: 1 });
  expect(JSON.parse(localStorage.getItem("rostalk.newYear.probe")!).pending).toBe(false);
});

it("coalesces a connected unseen probe through strict mode", async () => {
  localStorage.clear();
  const proxy = { baseUrl: "http://localhost:3", token: "test" };
  useChatStore.getState().setProxy(proxy);
  useSettingsStore.setState({ settings: { ...fixtureSettings, plugins: { newYear: "absent" } }, persistedNewYear: "absent" });
  vi.spyOn(coreApi, "chatProxy").mockResolvedValue(proxy);
  const fetch = vi.spyOn(window, "fetch").mockImplementation(async () => new Response(JSON.stringify({ apiVersion: 1, season: "2026-12", phase: "active" })));
  render(<PluginHost />, { reactStrictMode: true });
  await waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
  await waitFor(() => expect(document.querySelector('[role="dialog"]')).not.toBeNull());
});

it("coalesces support requests and rejects oversized responses", async () => {
  const fetch = vi.spyOn(window, "fetch").mockResolvedValue(new Response(JSON.stringify({ apiVersion: 1, season: "2026-12", phase: "active" })));
  const proxy = { baseUrl: "http://localhost:1", token: "test" };
  const [a, b] = await Promise.all([support(proxy, "scope-a"), support(proxy, "scope-a")]);
  expect(a?.apiVersion).toBe(1);
  expect(b).toEqual(a);
  expect(fetch).toHaveBeenCalledTimes(1);
  fetch.mockResolvedValueOnce(new Response("x".repeat(257)));
  expect(await support(proxy, "scope-b")).toBeNull();
});

it("shows the promo once per server and probes only support while absent", async () => {
  const proxy = { baseUrl: "http://localhost:41", token: "test" };
  const state = structuredClone(fixtureState);
  state.server!.id = "promo-server-a";
  useCoreStore.setState({ state });
  useChatStore.getState().setProxy(proxy);
  useSettingsStore.setState({ settings: { ...fixtureSettings, plugins: { newYear: "absent" } }, persistedNewYear: "absent" });
  vi.spyOn(coreApi, "chatProxy").mockResolvedValue(proxy);
  const fetch = vi.spyOn(window, "fetch").mockImplementation(async () => new Response(JSON.stringify({ apiVersion: 1, season: "2026-12", phase: "active" })));
  const view = render(<PluginHost />);
  await screen.findByRole("dialog");
  await userEvent.click(screen.getByRole("button", { name: /Later|Позже/ }));
  view.unmount();
  const again = render(<PluginHost />);
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(fetch).toHaveBeenCalledTimes(1);
  const other = structuredClone(state);
  other.server!.id = "promo-server-b";
  act(() => useCoreStore.setState({ state: other }));
  await screen.findByRole("dialog");
  expect(fetch).toHaveBeenCalledTimes(2);
  expect(fetch.mock.calls.map(([url]) => String(url))).toEqual([`${proxy.baseUrl}/events/new-year/support`, `${proxy.baseUrl}/events/new-year/support`]);
  again.unmount();
});

it("does not offer the game before December 1", async () => {
  const proxy = { baseUrl: "http://localhost:42", token: "test" };
  const state = structuredClone(fixtureState);
  state.server!.id = "phase-upcoming";
  useCoreStore.setState({ state });
  useChatStore.getState().setProxy(proxy);
  useSettingsStore.setState({ settings: { ...fixtureSettings, plugins: { newYear: "absent" } }, persistedNewYear: "absent" });
  useAppStore.setState({ newYearTarget: null, newYearPhase: null });
  vi.spyOn(coreApi, "chatProxy").mockResolvedValue(proxy);
  const fetch = vi.spyOn(window, "fetch").mockImplementation(async () => new Response(JSON.stringify({ apiVersion: 1, season: "2026-12", phase: "upcoming" })));
  const absent = render(<PluginHost />);
  await waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
  await waitFor(() => expect(useAppStore.getState().newYearPhase).toBe("upcoming"));
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(screen.queryByRole("dialog")).toBeNull();
  absent.unmount();

  useSettingsStore.setState({ settings: { ...fixtureSettings, plugins: { newYear: "enabled" } }, persistedNewYear: "enabled" });
  const enabled = render(<PluginHost />);
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(screen.queryByTestId("new-year-game")).toBeNull();
  expect(useAppStore.getState().newYearTarget).toBeNull();
  enabled.unmount();
});

it("opens the game once and keeps it closed after a reconnect", async () => {
  const state = structuredClone(fixtureState);
  state.server!.id = "reconnect-scope";
  const proxy = { baseUrl: "http://localhost:63", token: "test" };
  useCoreStore.setState({ state });
  useChatStore.setState({ proxy });
  useSettingsStore.setState({ settings: { ...fixtureSettings, plugins: { newYear: "enabled" } }, persistedNewYear: "enabled", newYearUpdatePending: false });
  useAppStore.setState({ newYearTarget: null, newYearPhase: null, settingsOpen: false, avatarViewerOpen: false, newYearUninstalling: false });
  vi.spyOn(coreApi, "chatProxy").mockResolvedValue(proxy);
  vi.spyOn(window, "fetch").mockImplementation(async () => new Response(JSON.stringify({ apiVersion: 1, season: "2026-12", phase: "active" })));
  const first = render(<PluginHost />);
  await waitFor(() => expect(useAppStore.getState().newYearTarget).toEqual({ kind: "self" }));
  first.unmount();

  // A reconnect changes the connection clock and the proxy address; the same
  // reader on the same server must not get the tree thrown at them again.
  const reconnected = structuredClone(state);
  reconnected.users.find((user) => user.id === reconnected.selfUserId)!.connectedAtUnixMs += 60_000;
  const nextProxy = { baseUrl: "http://localhost:64", token: "test" };
  act(() => {
    useCoreStore.setState({ state: reconnected });
    useChatStore.setState({ proxy: nextProxy });
    // The reader closed the tree before the connection dropped.
    useAppStore.setState({ newYearTarget: null, newYearPhase: null });
  });
  vi.spyOn(coreApi, "chatProxy").mockResolvedValue(nextProxy);
  render(<PluginHost />);
  await waitFor(() => expect(useAppStore.getState().newYearPhase).toBe("active"));
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(useAppStore.getState().newYearTarget).toBeNull();
});

it("keeps a peer tree open for an offline roster member", async () => {
  await i18n.changeLanguage("en");
  const proxy = { baseUrl: "http://localhost:62", token: "test" };
  const state = structuredClone(fixtureState);
  state.server!.id = "offline-peer";
  useCoreStore.setState({ state });
  useChatStore.setState({ proxy });
  useSettingsStore.setState({ settings: { ...fixtureSettings, plugins: { newYear: "enabled" } }, persistedNewYear: "enabled", newYearUpdatePending: false });
  useAppStore.setState({ newYearTarget: { kind: "peer", userId: 11, nickname: "Марина" }, settingsOpen: true, avatarViewerOpen: false, newYearUninstalling: false });
  vi.spyOn(coreApi, "chatProxy").mockResolvedValue(proxy);
  vi.spyOn(window, "fetch").mockResolvedValue(new Response(JSON.stringify({ apiVersion: 1, season: "2026-12", phase: "active" })));
  render(<PluginHost />);
  await waitFor(() => expect(useAppStore.getState().newYearPhase).toBe("active"));
  expect(useAppStore.getState().newYearTarget).toMatchObject({ kind: "peer", userId: 11 });
  act(() => useAppStore.setState({ newYearTarget: null, settingsOpen: false }));
});

it("reads support once at each boundary and cancels the next read when disabled", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
  try {
    const proxy = { baseUrl: "http://localhost:54", token: "fixture" };
    const state = structuredClone(fixtureState);
    state.server!.id = "phase-timer";
    useCoreStore.setState({ state });
    useChatStore.setState({ proxy });
    useSettingsStore.setState({ settings: { ...fixtureSettings, plugins: { newYear: "enabled" } }, persistedNewYear: "enabled" });
    useAppStore.setState({ settingsOpen: true, newYearTarget: null, newYearPhase: null });
    vi.spyOn(coreApi, "chatProxy").mockResolvedValue(proxy);
    const reply = (phase: string) => new Response(JSON.stringify({ apiVersion: 1, season: "2026-12", phase, phaseEndsInMs: 60_000 }));
    const fetch = vi.spyOn(window, "fetch")
      .mockResolvedValueOnce(reply("upcoming"))
      .mockResolvedValueOnce(reply("active"))
      .mockResolvedValueOnce(reply("gallery"));
    render(<PluginHost />);
    const advance = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));
    await advance(0);
    expect(useAppStore.getState().newYearPhase).toBe("upcoming");
    await advance(59_999);
    expect(fetch).toHaveBeenCalledTimes(1);
    await advance(1);
    expect(useAppStore.getState().newYearPhase).toBe("active");
    await advance(60_000);
    expect(useAppStore.getState().newYearPhase).toBe("gallery");
    expect(fetch).toHaveBeenCalledTimes(3);
    act(() => useSettingsStore.setState({ settings: { ...fixtureSettings, plugins: { newYear: "disabled" } }, persistedNewYear: "disabled" }));
    await advance(60_000);
    expect(fetch).toHaveBeenCalledTimes(3);
  } finally {
    act(() => useAppStore.setState({ settingsOpen: false }));
    vi.useRealTimers();
  }
});

it("suppresses the promo for a 404 and leaves the chat UI usable", async () => {
  const proxy = { baseUrl: "http://localhost:42", token: "test" };
  const state = structuredClone(fixtureState);
  state.server!.id = "unsupported-server";
  useCoreStore.setState({ state });
  useChatStore.getState().setProxy(proxy);
  useSettingsStore.setState({ settings: { ...fixtureSettings, plugins: { newYear: "absent" } }, persistedNewYear: "absent" });
  useAppStore.setState({ newYearTarget: null });
  vi.spyOn(coreApi, "chatProxy").mockResolvedValue(proxy);
  const fetch = vi.spyOn(window, "fetch").mockResolvedValue(new Response("not found", { status: 404 }));
  const chat = vi.fn();
  render(<><button onClick={chat}>Chat</button><PluginHost /></>);
  await waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
  await userEvent.click(screen.getByRole("button", { name: "Chat" }));
  expect(chat).toHaveBeenCalledOnce();
  expect(screen.queryByRole("dialog")).toBeNull();
});

it("localizes the promo close button", async () => {
  await i18n.changeLanguage("ru");
  const state = structuredClone(fixtureState);
  state.server!.id = "promo-close-russian";
  const proxy = { baseUrl: "http://localhost:53", token: "fixture" };
  useCoreStore.setState({ state }); useChatStore.setState({ proxy });
  useSettingsStore.setState({ settings: { ...fixtureSettings, plugins: { newYear: "absent" } }, persistedNewYear: "absent" });
  useAppStore.setState({ newYearTarget: null, avatarViewerOpen: false });
  vi.spyOn(coreApi, "chatProxy").mockResolvedValue(proxy);
  vi.spyOn(window, "fetch").mockResolvedValue(new Response(JSON.stringify({ apiVersion: 1, season: "2026-12", phase: "active" })));
  render(<PluginHost />);
  expect(await screen.findByRole("button", { name: "Закрыть" })).toBeVisible();
});

it("keeps the promo and reports a failed install without opening the game", async () => {
  await i18n.changeLanguage("ru");
  const proxy = { baseUrl: "http://localhost:43", token: "test" };
  const state = structuredClone(fixtureState);
  state.server!.id = "promo-failed-install";
  useCoreStore.setState({ state });
  useChatStore.getState().setProxy(proxy);
  const settings = { ...fixtureSettings, locale: "ru" as const, plugins: { newYear: "absent" as const } };
  useSettingsStore.setState({ settings, persistedNewYear: "absent", newYearUpdatePending: false, error: null });
  useAppStore.setState({ newYearTarget: null });
  vi.spyOn(coreApi, "chatProxy").mockResolvedValue(proxy);
  vi.spyOn(coreApi, "updateSettings").mockRejectedValue(new Error("write failed"));
  vi.spyOn(coreApi, "getSettings").mockResolvedValue(settings);
  const fetch = vi.spyOn(window, "fetch").mockResolvedValue(new Response(JSON.stringify({ apiVersion: 1, season: "2026-12", phase: "active" })));
  render(<PluginHost />);
  await screen.findByRole("dialog");
  await userEvent.click(screen.getByRole("button", { name: "Установить" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("Не удалось сохранить настройки.");
  expect(screen.getByRole("dialog")).toBeVisible();
  expect(useSettingsStore.getState().persistedNewYear).toBe("absent");
  expect(screen.queryByTestId("new-year-game")).toBeNull();
  expect(fetch).toHaveBeenCalledTimes(1);
});
