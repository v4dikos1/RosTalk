import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { MemberProfileDialog } from "@/components/profile/MemberProfileDialog";
import type { MemberView, RoleView } from "@/core/api";
import { i18n } from "@/i18n";
import { fixtureSettings, fixtureState } from "@/mock/fixtures";
import { useAppStore } from "@/store/appStore";
import { useChatStore } from "@/store/chatStore";
import { useCoreStore } from "@/store/coreStore";
import { useSettingsStore } from "@/store/settingsStore";

import { MembersPane } from "@/features/main/MembersPane";

const HOUR = 3_600_000;

function renderProfile(overrides: Partial<Parameters<typeof MemberProfileDialog>[0]> = {}) {
  const props = {
    open: true,
    onOpenChange: vi.fn(),
    user: fixtureState.users.find((user) => user.id === 2) ?? null,
    member: fixtureState.members.find((member) => member.id === 2) ?? null,
    attempt: 1,
    serverId: "fixture-server",
    roles: fixtureState.roles,
    channels: fixtureState.channels,
    locale: "ru" as const,
    ...overrides,
  };
  return render(<MemberProfileDialog {...props} />);
}

function renderPane(options: {
  users?: typeof fixtureState.users;
  members?: MemberView[];
  serverId?: string | null;
  onOpenProfile?: () => void;
} = {}) {
  const channel = fixtureState.channels.find((item) => item.id === 3);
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
    serverId: options.serverId === undefined ? "fixture-server" : options.serverId,
    connected: true,
    onClose: vi.fn(),
    onUserMenu: vi.fn(),
    onOpenProfile: options.onOpenProfile ?? vi.fn(),
  };
  return { ...render(<MembersPane {...props} />), props };
}

describe("MemberProfileDialog", () => {
  beforeEach(async () => {
    await i18n.changeLanguage("ru");
    useSettingsStore.setState({ settings: fixtureSettings, persistedNewYear: "absent" });
    useChatStore.setState({
      proxy: { baseUrl: "http://127.0.0.1:7777", token: "test-token" },
    });
    useCoreStore.setState({ state: structuredClone(fixtureState), hydrated: true, pending: [] });
    useAppStore.setState({ dmPeerId: null });
  });

  it("lists the roles by position with their colour", () => {
    const anya = structuredClone(fixtureState.users.find((user) => user.id === 2)!);
    anya.roleIds = [3, 1];
    renderProfile({ user: anya });

    const chips = within(screen.getByTestId("member-profile-roles")).getAllByTestId(
      /member-profile-role-/,
    );
    expect(chips.map((chip) => chip.textContent)).toEqual([
      "Администратор",
      "Участник",
    ]);
    expect(chips[0]?.getAttribute("style")).toContain("#f0a04b");
    expect(chips[1]?.getAttribute("style")).toContain("#8ab4f8");
  });

  it("opens a full-window avatar and returns focus to the profile on Escape", async () => {
    const user = userEvent.setup();
    const peer = structuredClone(fixtureState.users.find((entry) => entry.id === 2)!);
    peer.avatarHash = "a".repeat(64);
    renderProfile({ user: peer });

    const trigger = screen.getByRole("button", { name: "Открыть аватар" });
    await user.click(trigger);
    expect(screen.getByTestId("member-profile-avatar-full")).toBeVisible();
    await user.keyboard("{Escape}");
    expect(screen.queryByTestId("member-profile-avatar-full")).toBeNull();
    expect(screen.getByTestId("member-profile")).toBeVisible();
    expect(trigger).toHaveFocus();
  });

  it("says so when the member has no roles", () => {
    const maxim = structuredClone(fixtureState.users.find((user) => user.id === 3)!);
    maxim.roleIds = [];
    renderProfile({ user: maxim });

    expect(screen.getByTestId("member-profile-no-roles")).toHaveTextContent(
      "Без ролей",
    );
  });

  it("shows presence, channel and voice limits of an online member", () => {
    renderProfile();

    const status = screen.getByTestId("member-profile-status");
    expect(status).toHaveTextContent("В сети");
    // The status already says where the person is; the detail adds only the
    // clock, so the word "В сети" appears once.
    expect(status.textContent?.match(/В сети/g)).toHaveLength(1);
    expect(status).toHaveTextContent(/с \d{2}:\d{2}/);
    expect(screen.getByTestId("member-profile-channel")).toHaveTextContent(
      "Общий",
    );
    expect(screen.getByTestId("member-profile-dm")).toHaveTextContent("Написать");
    // Anya sits in your own channel: there is nowhere to move.
    expect(screen.queryByTestId("member-profile-join")).toBeNull();
  });

  it("offers a move only into another voice channel", () => {
    const dima = fixtureState.users.find((user) => user.id === 5)!;
    renderProfile({ user: dima });

    expect(screen.getByTestId("member-profile-status")).toHaveTextContent(
      "Отошёл",
    );
    expect(screen.getByTestId("member-profile-join")).toHaveTextContent(
      "Войти в «Игры»",
    );
  });

  it("shows the last-seen time of an offline member and keeps the message", () => {
    const now = Date.now();
    const member: MemberView = {
      id: 11,
      nickname: "Марина",
      roleIds: [3],
      color: "#8ab4f8",
      avatarHash: "",
      lastSeenAtUnixMs: now - 2 * HOUR,
    };
    renderProfile({ user: null, member });

    const status = screen.getByTestId("member-profile-status");
    expect(status).toHaveTextContent("Не в сети");
    expect(status).toHaveTextContent("2 часа назад");
    // Nobody is in a channel while offline: the administrative rows go away.
    expect(screen.queryByTestId("member-profile-channel")).toBeNull();
    expect(screen.queryByTestId("member-profile-voice")).toBeNull();
    // A direct message reaches an offline member too.
    expect(screen.getByTestId("member-profile-dm")).toHaveTextContent("Написать");
    expect(screen.queryByTestId("member-profile-join")).toBeNull();
    expect(screen.queryByTestId("member-profile-tree")).toBeNull();
  });

  it("opens a direct conversation with an offline member", async () => {
    const member: MemberView = {
      id: 11,
      nickname: "Марина",
      roleIds: [],
      color: null,
      avatarHash: "",
      lastSeenAtUnixMs: Date.now() - HOUR,
    };
    renderProfile({ user: null, member });

    await userEvent.click(screen.getByTestId("member-profile-dm"));

    expect(useAppStore.getState().dmPeerId).toBe(11);
  });

  it("has no last-seen line on a server without a member directory", () => {
    // An older server sends no `members` at all: online is all we know.
    renderProfile({ member: null });

    expect(screen.getByTestId("member-profile-status")).toHaveTextContent("В сети");
    expect(screen.queryByText(/назад/)).toBeNull();
    expect(screen.queryByText(/неизвестно/)).toBeNull();
  });

  it("fills the row with six role chips and counts the rest", () => {
    const many: RoleView[] = Array.from({ length: 8 }, (_, index) => ({
      id: 10 + index,
      name: `Role ${index}`,
      color: "",
      position: 100 - index,
      permissions: [],
      builtin: true,
    }));
    const anya = structuredClone(fixtureState.users.find((user) => user.id === 2)!);
    anya.roleIds = many.map((role) => role.id);
    renderProfile({ user: anya, roles: many });

    const row = screen.getByTestId("member-profile-roles");
    expect(within(row).getAllByTestId(/member-profile-role-/)).toHaveLength(6);
    expect(screen.getByTestId("member-profile-roles-more")).toHaveTextContent(
      "+2",
    );
  });

  it("keeps a long nickname away from the close cross", () => {
    const anya = structuredClone(fixtureState.users.find((user) => user.id === 2)!);
    anya.nickname = "ОченьДлинныйНикнеймКоторогоНеБываетВЖизни";
    renderProfile({ user: anya });

    const title = screen.getByText(anya.nickname);
    expect(title.className).toContain("truncate");
    expect(title.className).toContain("pr-8");
  });

  it("crops a picture instead of stretching it", () => {
    const anya = structuredClone(fixtureState.users.find((user) => user.id === 2)!);
    anya.avatarHash = "a".repeat(64);
    renderProfile({ user: anya });

    const picture = screen.getByTestId("member-profile-avatar");
    expect(picture.className).toContain("object-cover");
    expect(picture.className).not.toContain("object-contain");
    expect(picture.className).not.toContain("bg-background");
  });
});

describe("MembersPane member profile", () => {
  beforeEach(async () => {
    await i18n.changeLanguage("ru");
    useSettingsStore.setState({ settings: fixtureSettings, persistedNewYear: "absent" });
    useChatStore.setState({
      proxy: { baseUrl: "http://127.0.0.1:7777", token: "test-token" },
    });
    useCoreStore.setState({ state: structuredClone(fixtureState), hydrated: true, pending: [] });
  });

  it("opens the profile on a member row and returns focus on Escape", async () => {
    renderPane();
    const row = screen.getByTestId("member-pane-2");
    await userEvent.click(row);

    expect(screen.getByTestId("member-profile")).toBeInTheDocument();
    expect(screen.getByTestId("member-profile")).toHaveTextContent("Anya");

    await userEvent.keyboard("{Escape}");
    expect(screen.queryByTestId("member-profile")).toBeNull();
    expect(row).toHaveFocus();
  });

  it("opens the profile of an offline directory row", async () => {
    renderPane();
    const row = screen.getByTestId("member-pane-offline-11");
    await userEvent.click(row);

    expect(screen.getByTestId("member-profile")).toHaveTextContent("Марина");
    const status = screen.getByTestId("member-profile-status");
    expect(status).toHaveTextContent(/Не в сети/);
    // The detail is a bare relative time, so any unit the fixture lands in.
    expect(status).toHaveTextContent(
      /(назад|вчера|позавчера|на прошлой неделе|в прошлом (месяце|году))/,
    );
    // An offline directory row still gets the message action; moving does not.
    expect(screen.getByTestId("member-profile-dm")).toHaveTextContent("Написать");
    expect(screen.queryByTestId("member-profile-join")).toBeNull();

    await userEvent.keyboard("{Escape}");
    expect(row).toHaveFocus();
  });

  it("closes when the server changes and does not reopen by itself", async () => {
    const { rerender, props } = renderPane();
    const row = screen.getByTestId("member-pane-2");
    await userEvent.click(row);
    expect(screen.getByTestId("member-profile")).toBeInTheDocument();

    rerender(<MembersPane {...props} serverId="another-server" />);
    expect(screen.queryByTestId("member-profile")).toBeNull();
    expect(row).toHaveFocus();

    rerender(<MembersPane {...props} serverId="fixture-server" />);
    expect(screen.queryByTestId("member-profile")).toBeNull();
  });

  it("closes when an online member leaves", async () => {
    const { rerender, props } = renderPane();
    await userEvent.click(screen.getByTestId("member-pane-2"));
    expect(screen.getByTestId("member-profile")).toBeInTheDocument();

    rerender(
      <MembersPane
        {...props}
        users={props.users.filter((user) => user.id !== 2)}
      />,
    );
    expect(screen.queryByTestId("member-profile")).toBeNull();
  });

  it("closes when an offline member leaves the directory", async () => {
    const { rerender, props } = renderPane();
    await userEvent.click(screen.getByTestId("member-pane-offline-11"));
    expect(screen.getByTestId("member-profile")).toBeInTheDocument();

    rerender(
      <MembersPane
        {...props}
        members={props.members.filter((member) => member.id !== 11)}
      />,
    );
    expect(screen.queryByTestId("member-profile")).toBeNull();
  });

  it("keeps your own row on the settings profile", async () => {
    const onOpenProfile = vi.fn();
    renderPane({ onOpenProfile });

    await userEvent.click(screen.getByTestId("member-pane-1"));

    expect(onOpenProfile).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId("member-profile")).toBeNull();
  });
});
