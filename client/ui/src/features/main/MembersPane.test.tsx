import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { MemberView } from "@/core/api";
import { i18n } from "@/i18n";
import { fixtureState } from "@/mock/fixtures";
import { useChatStore } from "@/store/chatStore";
import { coreApi } from "@/core";
import { fixtureSettings } from "@/mock/fixtures";
import { PluginHost } from "@/plugins/new-year/PluginHost";
import { write } from "@/plugins/new-year/support";
import { useAppStore } from "@/store/appStore";
import { useCoreStore } from "@/store/coreStore";
import { useSettingsStore } from "@/store/settingsStore";
import { useVoiceStore } from "@/store/voiceStore";

import { MembersPane } from "./MembersPane";

const HASH = "a".repeat(64);

function renderPane(options: {
  channelId?: number;
  users?: typeof fixtureState.users;
  members?: MemberView[];
  serverId?: string | null;
  onOpenProfile?: () => void;
  onUserMenu?: (user: unknown, position: { x: number; y: number }) => void;
} = {}) {
  const channel = fixtureState.channels.find(
    (item) => item.id === (options.channelId ?? 4),
  );
  if (!channel) {
    throw new Error("fixture channel is missing");
  }
  const props = {
    channel,
    users: options.users ?? fixtureState.users,
    members: options.members ?? fixtureState.members,
    channels: fixtureState.channels,
    roles: fixtureState.roles,
    selfUserId: fixtureState.selfUserId,
    speakingUserIds: new Set<number>(),
    serverId:
      options.serverId === undefined ? "fixture-server" : options.serverId,
    connected: true,
    onClose: vi.fn(),
    onUserMenu: options.onUserMenu ?? vi.fn(),
    onOpenProfile: options.onOpenProfile ?? vi.fn(),
  };
  return { ...render(<MembersPane {...props} />), props };
}

describe("MembersPane", () => {
  beforeEach(async () => {
    await i18n.changeLanguage("ru");
    useSettingsStore.setState({ settings: fixtureSettings, persistedNewYear: "absent" });
    useChatStore.setState({
      proxy: { baseUrl: "http://127.0.0.1:7777", token: "test-token" },
    });
  });

  it("offers a peer's tree in the gallery and hides it before December", async () => {
    await i18n.changeLanguage("en");
    useSettingsStore.setState({ settings: { ...fixtureSettings, plugins: { newYear: "enabled" } }, persistedNewYear: "enabled" });
    useAppStore.setState({ newYearPhase: "upcoming", newYearTarget: null, avatarViewerOpen: false });
    renderPane({ channelId: 3 });
    await userEvent.click(screen.getByTestId("member-pane-2"));
    expect(screen.queryByRole("button", { name: "Open tree" })).toBeNull();
    act(() => useAppStore.getState().setNewYearPhase("gallery"));
    await userEvent.click(screen.getByRole("button", { name: "Open tree" }));
    expect(useAppStore.getState().newYearTarget).toMatchObject({ kind: "peer", userId: 2 });
  });

  it("opens a peer tree from an offline directory row", async () => {
    await i18n.changeLanguage("en");
    useSettingsStore.setState({ settings: { ...fixtureSettings, plugins: { newYear: "enabled" } }, persistedNewYear: "enabled" });
    useAppStore.setState({ newYearPhase: "gallery", newYearTarget: null, avatarViewerOpen: false });
    renderPane({ channelId: 3 });
    await userEvent.click(screen.getByTestId("member-pane-offline-11"));
    await userEvent.click(screen.getByRole("button", { name: "Open tree" }));
    expect(useAppStore.getState().newYearTarget).toMatchObject({ kind: "peer", userId: 11, nickname: "Марина" });
  });

  it("returns focus to the member after closing their tree", async () => {
    await i18n.changeLanguage("en");
    const proxy = { baseUrl: "http://127.0.0.1:7788", token: "fixture" };
    const state = structuredClone(fixtureState);
    state.server!.id = "focus-server";
    const self = state.users.find((user) => user.id === state.selfUserId)!;
    write(`rostalk.newYear.open:${state.server!.id}:${self.id}:${self.connectedAtUnixMs}:${proxy.baseUrl}`, "1");
    useCoreStore.setState({ state });
    useChatStore.setState({ proxy });
    useSettingsStore.setState({ settings: { ...fixtureSettings, plugins: { newYear: "enabled" } }, persistedNewYear: "enabled" });
    useAppStore.setState({ newYearTarget: null });
    vi.spyOn(coreApi, "chatProxy").mockResolvedValue(proxy);
    const fetch = vi.spyOn(window, "fetch").mockImplementation(async (url) => new Response(JSON.stringify(String(url).endsWith("/support") ? { apiVersion: 1, season: "2026-12", phase: "active" } : { tree: { growthDays: 1, background: "dusk", placements: [] } })));
    const view = renderPane({ channelId: 3, serverId: state.server!.id, users: state.users });
    const host = render(<PluginHost />);
    await waitFor(() => expect(fetch).toHaveBeenCalled(), { timeout: 10000 });
    const row = screen.getByTestId("member-pane-2");
    await userEvent.click(row);
    await screen.findByTestId("member-profile", {}, { timeout: 10000 });
    await userEvent.click(screen.getByRole("button", { name: "Open tree" }));
    await screen.findByTestId("new-year-game", {}, { timeout: 10000 });
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByTestId("new-year-game")).toBeNull());
    await waitFor(() => expect(row).toHaveFocus());
    host.unmount(); view.unmount();
  });

  it("defers a delayed promo until the member avatar closes", async () => {
    await i18n.changeLanguage("en");
    const proxy = { baseUrl: "http://127.0.0.1:7790", token: "fixture" };
    const state = structuredClone(fixtureState);
    state.server!.id = "avatar-promo-delay";
    useCoreStore.setState({ state }); useChatStore.setState({ proxy });
    useSettingsStore.setState({ settings: { ...fixtureSettings, plugins: { newYear: "absent" } }, persistedNewYear: "absent", newYearUpdatePending: false });
    useAppStore.setState({ newYearTarget: null, avatarViewerOpen: false });
    vi.spyOn(coreApi, "chatProxy").mockResolvedValue(proxy);
    let release!: (response: Response) => void;
    const fetch = vi.spyOn(window, "fetch").mockReturnValue(new Promise((resolve) => { release = resolve; }));
    renderPane({ channelId: 3, serverId: state.server!.id, users: state.users });
    render(<PluginHost />);
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(1), { timeout: 10000 });
    await userEvent.click(screen.getByTestId("member-pane-2"));
    expect(screen.getByTestId("member-profile")).toBeVisible();
    await waitFor(() => expect(screen.getByTestId("member-profile").contains(document.activeElement)).toBe(true));
    release(new Response(JSON.stringify({ apiVersion: 1, season: "2026-12", phase: "active" })));
    await waitFor(() => expect(useAppStore.getState().avatarViewerOpen).toBe(true));
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(screen.queryByText("Decorate a tree and collect gifts with your server.")).toBeNull();
    expect(screen.getByTestId("member-profile").contains(document.activeElement)).toBe(true);
    await userEvent.keyboard("{Escape}");
    expect(await screen.findByText("Decorate a tree and collect gifts with your server.", {}, { timeout: 10000 })).toBeVisible();
  });

  it("counts the viewers of a streamer", () => {
    renderPane();

    const count = screen.getByTestId("member-viewers-6");
    expect(count).toHaveAttribute("data-count", "2");
    expect(count).toHaveTextContent("2");
    expect(count).toHaveAttribute("aria-label", "Зрителей: 2");
    // A member who is not streaming has no audience badge.
    expect(screen.queryByTestId("member-viewers-5")).toBeNull();
  });

  it("opens the member profile on a primary click and keeps the menu on right click", async () => {
    const onUserMenu = vi.fn();
    renderPane({ channelId: 3, onUserMenu });

    await userEvent.click(screen.getByTestId("member-pane-2"));

    expect(screen.getByTestId("member-profile")).toBeInTheDocument();
    expect(screen.getByTestId("member-profile-avatar-fallback")).toHaveTextContent(
      "AN",
    );
    expect(onUserMenu).not.toHaveBeenCalled();

    // The context action still opens the user menu.
    await userEvent.keyboard("{Escape}");
    fireEvent.contextMenu(screen.getByTestId("member-pane-2"), {
      clientX: 120,
      clientY: 80,
    });
    expect(onUserMenu).toHaveBeenCalledTimes(1);
  });

  it("opens the user menu from the keyboard with Shift+F10", () => {
    const onUserMenu = vi.fn();
    renderPane({ channelId: 3, onUserMenu });
    const row = screen.getByTestId("member-pane-2");

    fireEvent.keyDown(row, { key: "F10", shiftKey: true });

    expect(onUserMenu).toHaveBeenCalledTimes(1);
    expect(onUserMenu.mock.calls[0]?.[0]).toMatchObject({ id: 2 });
    expect(screen.queryByTestId("member-profile")).toBeNull();
  });

  it("shows the stored picture, follows a new hash and restores focus on Escape", async () => {
    const users = structuredClone(fixtureState.users);
    const anya = users.find((user) => user.id === 2);
    if (anya) {
      anya.avatarHash = HASH;
    }
    const { rerender, props } = renderPane({ channelId: 3, users });
    const row = screen.getByTestId("member-pane-2");
    await userEvent.click(row);

    const image = screen.getByTestId("member-profile-avatar");
    expect(image).toHaveAttribute("src", expect.stringContaining(HASH));
    expect(image).toHaveAttribute("width", "96");

    // A failed read falls back to the initials.
    fireEvent.error(image);
    expect(screen.queryByTestId("member-profile-avatar")).toBeNull();
    expect(screen.getByTestId("member-profile-avatar-fallback")).toHaveTextContent(
      "AN",
    );

    // A fresh hash while the dialog is open swaps the picture in place.
    const changed = structuredClone(users);
    const changedAnya = changed.find((user) => user.id === 2);
    if (changedAnya) {
      changedAnya.avatarHash = "b".repeat(64);
    }
    rerender(<MembersPane {...props} users={changed} />);
    expect(screen.getByTestId("member-profile-avatar")).toHaveAttribute(
      "src",
      expect.stringContaining("b".repeat(64)),
    );

    await userEvent.keyboard("{Escape}");
    expect(screen.queryByTestId("member-profile")).toBeNull();
    expect(row).toHaveFocus();
  });

  it("closes the profile when the active server changes and never reopens it by itself", async () => {
    const { rerender, props } = renderPane({ channelId: 3 });
    const row = screen.getByTestId("member-pane-2");
    await userEvent.click(row);
    expect(screen.getByTestId("member-profile")).toBeInTheDocument();

    rerender(<MembersPane {...props} serverId="another-server" />);
    expect(screen.queryByTestId("member-profile")).toBeNull();
    // The same row still exists: focus goes back to it after the forced close.
    expect(row).toHaveFocus();

    // Returning to the previous server must not resurrect the old open state.
    rerender(<MembersPane {...props} serverId="fixture-server" />);
    expect(screen.queryByTestId("member-profile")).toBeNull();

    await userEvent.click(screen.getByTestId("member-pane-2"));
    expect(screen.getByTestId("member-profile")).toBeInTheDocument();
  });

  it("does not reopen when the same participant returns after leaving", async () => {
    const withAnya = structuredClone(fixtureState.users);
    const { rerender, props } = renderPane({ channelId: 3, users: withAnya });
    await userEvent.click(screen.getByTestId("member-pane-2"));
    expect(screen.getByTestId("member-profile")).toBeInTheDocument();

    const withoutAnya = withAnya.filter((user) => user.id !== 2);
    rerender(<MembersPane {...props} users={withoutAnya} />);
    expect(screen.queryByTestId("member-profile")).toBeNull();

    // Anya joins again; the profile must wait for another click.
    rerender(<MembersPane {...props} users={withAnya} />);
    expect(screen.getByTestId("member-pane-2")).toBeInTheDocument();
    expect(screen.queryByTestId("member-profile")).toBeNull();

    await userEvent.click(screen.getByTestId("member-pane-2"));
    expect(screen.getByTestId("member-profile")).toBeInTheDocument();
  });

  it("retries the same avatar URL after a temporary failure on a new open", async () => {
    const users = structuredClone(fixtureState.users);
    const anya = users.find((user) => user.id === 2);
    if (anya) {
      anya.avatarHash = HASH;
    }
    renderPane({ channelId: 3, users });

    await userEvent.click(screen.getByTestId("member-pane-2"));
    fireEvent.error(screen.getByTestId("member-profile-avatar"));
    expect(screen.queryByTestId("member-profile-avatar")).toBeNull();
    expect(screen.getByTestId("member-profile-avatar-fallback")).toHaveTextContent(
      "AN",
    );

    await userEvent.keyboard("{Escape}");
    await userEvent.click(screen.getByTestId("member-pane-2"));

    expect(screen.getByTestId("member-profile-avatar")).toHaveAttribute(
      "src",
      expect.stringContaining(HASH),
    );
  });

  it("opens the profile from your own row", async () => {
    const onOpenProfile = vi.fn();
    renderPane({ channelId: 3, onOpenProfile });

    await userEvent.click(screen.getByTestId("member-pane-1"));

    expect(onOpenProfile).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId("member-profile")).toBeNull();
  });

  it("shows your nickname and one avatar size across online and offline rows", () => {
    renderPane({ channelId: 3 });

    const self = screen.getByTestId("member-pane-1");
    expect(self).toHaveTextContent("Alex");
    expect(self).not.toHaveTextContent("Вы");

    // P45: the open channel, the secondary online groups and the offline
    // directory all draw the same 20 px avatar. The channel group stays the
    // most prominent one through its taller row, its heading and its role
    // line, not through a bigger picture.
    for (const testId of [
      "member-pane-1",
      "member-pane-2",
      "member-pane-5",
      "member-pane-offline-11",
    ]) {
      const avatar = screen.getByTestId(testId).querySelector(".rounded-full");
      expect(avatar).toHaveClass("size-5");
      expect(avatar).not.toHaveClass("size-7");
    }
  });

  it("lists the offline directory below the online groups, newest seen first", () => {
    const now = Date.now();
    const members: MemberView[] = [
      { id: 1, nickname: "Alex", roleIds: [1], color: "#f0a04b", avatarHash: "", lastSeenAtUnixMs: now },
      { id: 2, nickname: "Anya", roleIds: [], color: null, avatarHash: "", lastSeenAtUnixMs: now },
      { id: 11, nickname: "Марина", roleIds: [3], color: "#8ab4f8", avatarHash: "", lastSeenAtUnixMs: now - 2 * 3_600_000 },
      { id: 12, nickname: "Igor", roleIds: [], color: null, avatarHash: "", lastSeenAtUnixMs: now - 2 * 86_400_000 },
      { id: 13, nickname: "Pavel", roleIds: [], color: null, avatarHash: "", lastSeenAtUnixMs: now - 10 * 86_400_000 },
    ];
    renderPane({ channelId: 3, members });

    const offline = screen.getByTestId("members-offline");
    expect(within(offline).getByText("Не в сети")).toBeInTheDocument();
    const rows = within(offline).getAllByTestId(/member-pane-offline-/);
    expect(rows.map((row) => row.dataset.testid)).toEqual([
      "member-pane-offline-11",
      "member-pane-offline-12",
      "member-pane-offline-13",
    ]);
    // Online members stay in their own groups and are not repeated offline.
    expect(within(offline).queryByText("Alex")).toBeNull();
    // The existing online grouping is untouched.
    expect(screen.getByText("В сети на сервере")).toBeInTheDocument();
    expect(screen.getByTestId("member-pane-1")).toBeInTheDocument();
  });

  it("writes the last-seen time of an offline member in the selected language", () => {
    const now = Date.now();
    renderPane({
      channelId: 3,
      members: [
        { id: 1, nickname: "Alex", roleIds: [], color: null, avatarHash: "", lastSeenAtUnixMs: now },
        { id: 11, nickname: "Марина", roleIds: [], color: null, avatarHash: "", lastSeenAtUnixMs: now - 2 * 3_600_000 },
        { id: 12, nickname: "Igor", roleIds: [], color: null, avatarHash: "", lastSeenAtUnixMs: now - 2 * 86_400_000 },
      ],
    });

    expect(screen.getByTestId("member-pane-offline-11")).toHaveTextContent(
      "Последний раз в сети 2 часа назад",
    );
    // `numeric: "auto"` turns two days into "позавчера" in Russian.
    expect(screen.getByTestId("member-pane-offline-12")).toHaveTextContent(
      "Последний раз в сети позавчера",
    );
  });

  it("hides the offline group when every member is online", () => {
    const now = Date.now();
    renderPane({
      channelId: 3,
      members: [
        { id: 1, nickname: "Alex", roleIds: [], color: null, avatarHash: "", lastSeenAtUnixMs: now },
        { id: 2, nickname: "Anya", roleIds: [], color: null, avatarHash: "", lastSeenAtUnixMs: now },
      ],
    });

    expect(screen.queryByTestId("members-offline")).toBeNull();
  });

  it("mutes everyone in the channel from the header and marks muted members", async () => {
    const toggle = vi
      .spyOn(coreApi, "toggleChannelMute")
      .mockResolvedValue(true);
    useVoiceStore.setState({ state: voiceState([]) });
    renderPane({ channelId: 3 });

    const button = screen.getByTestId("members-mute-all");
    expect(button).toHaveAttribute("aria-pressed", "false");
    await userEvent.click(button);
    expect(toggle).toHaveBeenCalledTimes(1);

    // The engine reports the overlay: the header shows the pressed state and
    // every covered member gets the same indicator as the channel tree.
    act(() => useVoiceStore.setState({ state: voiceState([2]) }));
    expect(screen.getByTestId("members-mute-all")).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    expect(screen.getByTestId("member-local-muted-2")).toHaveAttribute(
      "aria-label",
      "Не слышать",
    );
    // The self row is never muted by the overlay.
    expect(screen.queryByTestId("member-local-muted-1")).toBeNull();
  });

  it("shows the manual mute indicator from the saved preferences", () => {
    useSettingsStore.setState({
      settings: {
        ...fixtureSettings,
        participants: [{ key: "fixture-server:2", volume: 100, muted: true }],
      },
    });
    renderPane({ channelId: 3 });

    expect(screen.getByTestId("member-local-muted-2")).toBeInTheDocument();
  });

  it("hides mute-all outside a voice channel or when you are alone", () => {
    renderPane({ channelId: 1 });
    expect(screen.queryByTestId("members-mute-all")).toBeNull();

    const self = fixtureState.users.filter(
      (user) => user.id === fixtureState.selfUserId,
    );
    renderPane({ channelId: 3, users: self });
    expect(screen.queryByTestId("members-mute-all")).toBeNull();
  });

  it("tells the user when there is nobody to mute", async () => {
    vi.spyOn(coreApi, "toggleChannelMute").mockResolvedValue(false);
    renderPane({ channelId: 3 });

    await userEvent.click(screen.getByTestId("members-mute-all"));

    expect(useChatStore.getState().notices.at(-1)?.title).toBe(
      "Некого заглушать",
    );
  });
});

function voiceState(channelMute: number[]) {
  return {
    media: "connected" as const,
    publishing: true,
    publishAllowed: true,
    channelId: 3,
    selfMuted: false,
    deafened: false,
    micTest: false,
    gate: { mode: "voiceActivation" as const, threshold_db: -45, hold_ms: 300 },
    pushToTalk: { hook: "active" as const, binding: "X1/X2", error: null },
    globalInput: {
      registered: true,
      keyboardCaptured: false,
      pushToTalk: true,
      toggleMute: false,
      toggleDeafen: false,
      muteChannel: false,
    },
    channelMute,
    inputDevice: null,
    outputDevice: null,
    error: null,
  };
}
