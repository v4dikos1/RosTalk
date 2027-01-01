import { create } from "@bufbuild/protobuf";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ServerSettingsDialog } from "@/components/servers/ServerSettingsDialog";
import { TooltipProvider } from "@/components/ui/tooltip";
import { i18n } from "@/i18n";
import {
  sendAdmin,
  type AdminAuditEntry,
  type AdminRole,
  type AdminUser,
} from "@/lib/admin";
import { namesToPermissions } from "@/lib/permissions";
import {
  AdminResultSchema,
  AuditEntrySchema,
  AuditPageSchema,
  ChannelOverrideListSchema,
  ChannelOverrideSchema,
  UserListEntrySchema,
  UserListSchema,
  type AdminAction,
  type AdminResult,
} from "@/proto/rostalk/v1/admin_pb";
import { PermissionSetSchema } from "@/proto/rostalk/v1/state_pb";
import type { ChannelView } from "@/core/api";
import { fixtureState } from "@/mock/fixtures";
import { useAppStore } from "@/store/appStore";
import { useCoreStore } from "@/store/coreStore";

import { AuditPanel } from "./AuditPanel";
import { ChannelEditor } from "./ChannelEditor";

vi.mock("@/lib/admin", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/admin")>();
  return { ...actual, sendAdmin: vi.fn() };
});

const roles: AdminRole[] = [
  { id: 4, name: "Admin", color: 0xf28b82, position: 100, builtin: true, permissions: ["manageServer"] },
  { id: 3, name: "Moderator", color: 0xfdd663, position: 50, builtin: true, permissions: ["kick", "manageRoles"] },
  { id: 2, name: "Member", color: 0x8ab4f8, position: 10, builtin: true, permissions: ["speak"] },
];

const channels: ChannelView[] = [
  {
    id: 3,
    parentId: 0,
    position: 0,
    name: "General",
    topic: "",
    kind: "voice",
    userLimit: 0,
    passwordProtected: false,
    temporary: false,
    userCount: 2,
    voiceProfile: "voice",
    afk: false,
    music: null,
  },
  {
    id: 4,
    parentId: 0,
    position: 1,
    name: "Games",
    topic: "",
    kind: "voice",
    userLimit: 6,
    passwordProtected: false,
    temporary: false,
    userCount: 0,
    voiceProfile: "voiceHq",
    afk: false,
    music: null,
  },
];

const users: AdminUser[] = [
  { id: 1, nickname: "Alex", roleIds: [4], online: true, lastSeenAtUnixMs: 1_700_000_000_000, channelId: 3 },
  { id: 2, nickname: "Anya", roleIds: [2], online: true, lastSeenAtUnixMs: 1_700_000_000_000, channelId: 3 },
  { id: 4, nickname: "Olya", roleIds: [2], online: true, lastSeenAtUnixMs: 1_700_000_000_000, channelId: 3 },
  { id: 20, nickname: "Bob", roleIds: [2], online: true, lastSeenAtUnixMs: 1_700_000_000_000, channelId: 3 },
];

const auditEntries: AdminAuditEntry[] = [
  {
    id: 7,
    actorId: 1,
    actorName: "Alex",
    action: "member.ban",
    targetUserId: 4,
    targetChannelId: 0,
    targetRoleId: 0,
    details: "spam",
    createdAtUnixMs: 1_700_000_000_000,
  },
  {
    id: 6,
    actorId: 1,
    actorName: "Alex",
    action: "role.update",
    targetUserId: 0,
    targetChannelId: 0,
    targetRoleId: 2,
    details: "Moderator",
    createdAtUnixMs: 1_699_996_400_000,
  },
  {
    id: 5,
    actorId: 0,
    actorName: "",
    action: "settings.update",
    targetUserId: 0,
    targetChannelId: 0,
    targetRoleId: 0,
    details: "name",
    createdAtUnixMs: 1_699_992_800_000,
  },
  {
    id: 4,
    actorId: 1,
    actorName: "Alex",
    action: "member.mute",
    targetUserId: 2,
    targetChannelId: 0,
    targetRoleId: 0,
    details: "muted=true",
    createdAtUnixMs: 1_699_989_200_000,
  },
];

function okResult(): AdminResult {
  return create(AdminResultSchema, {
    result: { case: "ok", value: true } as never,
  });
}

function usersResult(entries: AdminUser[]): AdminResult {
  return create(AdminResultSchema, {
    result: {
      case: "users",
      value: create(UserListSchema, {
        users: entries.map((user) =>
          create(UserListEntrySchema, {
            id: BigInt(user.id),
            nickname: user.nickname,
            roleIds: user.roleIds.map(BigInt),
            online: user.online,
            lastSeenAtUnixMs: BigInt(user.lastSeenAtUnixMs),
            channelId: BigInt(user.channelId),
          }),
        ),
      }),
    } as never,
  });
}

function auditResult(entries: AdminAuditEntry[]): AdminResult {
  return create(AdminResultSchema, {
    result: {
      case: "audit",
      value: create(AuditPageSchema, {
        entries: entries.map((entry) =>
          create(AuditEntrySchema, {
            id: BigInt(entry.id),
            actorId: BigInt(entry.actorId),
            actorName: entry.actorName,
            action: entry.action,
            targetUserId: BigInt(entry.targetUserId),
            targetChannelId: BigInt(entry.targetChannelId),
            targetRoleId: BigInt(entry.targetRoleId),
            details: entry.details,
            createdAtUnixMs: BigInt(entry.createdAtUnixMs),
          }),
        ),
        nextBeforeId: 0n,
        hasMore: false,
      }),
    } as never,
  });
}

function overridesResult(
  overrides: {
    channelId: number;
    roleId: number;
    allow?: string[];
    deny?: string[];
  }[],
): AdminResult {
  return create(AdminResultSchema, {
    result: {
      case: "overrides",
      value: create(ChannelOverrideListSchema, {
        overrides: overrides.map((override) =>
          create(ChannelOverrideSchema, {
            channelId: BigInt(override.channelId),
            roleId: BigInt(override.roleId),
            allow: create(PermissionSetSchema, {
              permissions: namesToPermissions(override.allow ?? []),
            }),
            deny: create(PermissionSetSchema, {
              permissions: namesToPermissions(override.deny ?? []),
            }),
          }),
        ),
      }),
    } as never,
  });
}

function renderWithProviders(element: ReactElement) {
  return render(<TooltipProvider>{element}</TooltipProvider>);
}

function setAdminState() {
  const state = structuredClone(fixtureState);
  useCoreStore.setState({
    state,
    hydrated: true,
    pending: [],
    actionError: null,
  });
}

function installAuditMock(entries: AdminAuditEntry[] = auditEntries) {
  vi.mocked(sendAdmin).mockImplementation(async (action: AdminAction) => {
    if (action.action?.case === "auditList") {
      const { actionPrefix, actorId } = action.action.value;
      return auditResult(
        entries.filter(
          (entry) =>
            entry.action.startsWith(actionPrefix) &&
            (actorId === 0n || BigInt(entry.actorId) === actorId),
        ),
      );
    }
    if (action.action?.case === "memberList") {
      return usersResult(users);
    }
    return okResult();
  });
}

async function openChannel(user: ReturnType<typeof userEvent.setup>, id: number) {
  await user.click(screen.getByTestId(`channel-select-${id}`));
  await waitFor(() =>
    expect(screen.getByTestId("override-role")).toHaveTextContent("Администратор"),
  );
}

async function pickOverrideRole(
  user: ReturnType<typeof userEvent.setup>,
  name: string,
) {
  await user.click(screen.getByTestId("override-role"));
  await user.click(screen.getByRole("menuitemradio", { name }));
}

function speakAllow() {
  return screen.getByRole("checkbox", { name: "Говорить Разрешить" });
}

function streamAllow() {
  return screen.getByRole("checkbox", { name: "Показ экрана Разрешить" });
}

describe("admin OCR2 fixes", () => {
  beforeEach(async () => {
    await i18n.changeLanguage("ru");
    vi.mocked(sendAdmin).mockReset();
    vi.mocked(sendAdmin).mockResolvedValue(okResult());
    useAppStore.setState({ serverSettingsOpen: false });
    window.history.replaceState({}, "", "/");
  });

  afterEach(() => {
    useAppStore.setState({ serverSettingsOpen: false });
    window.history.replaceState({}, "", "/");
  });

  it("does not apply a deferred override save to the channel selected afterwards", async () => {
    const user = userEvent.setup();
    let resolveSave!: (result: AdminResult) => void;
    const saveActions: AdminAction[] = [];
    vi.mocked(sendAdmin).mockImplementation((action: AdminAction) => {
      if (action.action?.case === "channelOverrideList") {
        return Promise.resolve(overridesResult([]));
      }
      if (action.action?.case === "channelOverrideSet") {
        saveActions.push(action);
        return new Promise<AdminResult>((resolve) => {
          resolveSave = resolve;
        });
      }
      return Promise.resolve(okResult());
    });

    renderWithProviders(
      <ChannelEditor
        channels={channels}
        roles={roles}
        canManageChannels
        onChanged={() => {}}
      />,
    );
    await openChannel(user, 3);
    await pickOverrideRole(user, "Модератор");
    await user.click(speakAllow());
    expect(speakAllow()).toBeChecked();
    await user.click(screen.getByTestId("override-save"));
    await waitFor(() => expect(saveActions).toHaveLength(1));

    await openChannel(user, 4);
    await pickOverrideRole(user, "Модератор");
    expect(speakAllow()).not.toBeChecked();

    await act(async () => {
      resolveSave(okResult());
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(speakAllow()).not.toBeChecked();
  });

  it("keeps the new role draft when an earlier override save resolves", async () => {
    const user = userEvent.setup();
    let resolveSave: ((result: AdminResult) => void) | undefined;
    vi.mocked(sendAdmin).mockImplementation((action: AdminAction) => {
      if (action.action?.case === "channelOverrideList") {
        return Promise.resolve(overridesResult([]));
      }
      if (action.action?.case === "channelOverrideSet") {
        return new Promise<AdminResult>((resolve) => {
          resolveSave = resolve;
        });
      }
      return Promise.resolve(okResult());
    });

    renderWithProviders(
      <ChannelEditor
        channels={channels}
        roles={roles}
        canManageChannels
        onChanged={() => {}}
      />,
    );
    await openChannel(user, 3);
    await pickOverrideRole(user, "Модератор");
    await user.click(speakAllow());
    await user.click(screen.getByTestId("override-save"));
    await waitFor(() => expect(resolveSave).toBeTypeOf("function"));

    await pickOverrideRole(user, "Участник");
    await user.click(streamAllow());
    expect(streamAllow()).toBeChecked();

    await act(async () => {
      resolveSave!(okResult());
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(streamAllow()).toBeChecked();
  });

  it("does not clear another channel's override when a deferred clear resolves", async () => {
    const user = userEvent.setup();
    let resolveClear!: (result: AdminResult) => void;
    vi.mocked(sendAdmin).mockImplementation((action: AdminAction) => {
      if (action.action?.case === "channelOverrideList") {
        const channelId = Number(action.action.value.channelId);
        return Promise.resolve(
          overridesResult([
            { channelId, roleId: 3, allow: ["speak"] },
          ]),
        );
      }
      if (action.action?.case === "channelOverrideClear") {
        return new Promise<AdminResult>((resolve) => {
          resolveClear = resolve;
        });
      }
      return Promise.resolve(okResult());
    });

    renderWithProviders(
      <ChannelEditor
        channels={channels}
        roles={roles}
        canManageChannels
        onChanged={() => {}}
      />,
    );
    await openChannel(user, 3);
    await pickOverrideRole(user, "Модератор");
    await waitFor(() => expect(speakAllow()).toBeChecked());
    await user.click(screen.getByRole("button", { name: "Сбросить" }));

    await openChannel(user, 4);
    await pickOverrideRole(user, "Модератор");
    await waitFor(() => expect(speakAllow()).toBeChecked());

    await act(async () => {
      resolveClear(okResult());
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(speakAllow()).toBeChecked();
  });

  it("keeps the new role draft when an earlier override clear resolves", async () => {
    const user = userEvent.setup();
    let resolveClear!: (result: AdminResult) => void;
    vi.mocked(sendAdmin).mockImplementation((action: AdminAction) => {
      if (action.action?.case === "channelOverrideList") {
        return Promise.resolve(
          overridesResult([
            { channelId: 3, roleId: 3, allow: ["speak"] },
            { channelId: 3, roleId: 2, allow: ["stream"] },
          ]),
        );
      }
      if (action.action?.case === "channelOverrideClear") {
        return new Promise<AdminResult>((resolve) => {
          resolveClear = resolve;
        });
      }
      return Promise.resolve(okResult());
    });

    renderWithProviders(
      <ChannelEditor
        channels={channels}
        roles={roles}
        canManageChannels
        onChanged={() => {}}
      />,
    );
    await openChannel(user, 3);
    await pickOverrideRole(user, "Модератор");
    await waitFor(() => expect(speakAllow()).toBeChecked());
    await user.click(screen.getByRole("button", { name: "Сбросить" }));

    await pickOverrideRole(user, "Участник");
    expect(streamAllow()).toBeChecked();
    await user.click(speakAllow());
    expect(speakAllow()).toBeChecked();

    await act(async () => {
      resolveClear(okResult());
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(streamAllow()).toBeChecked();
    expect(speakAllow()).toBeChecked();
  });

  it("loads the fallback role's existing override when the selected role disappears", async () => {
    const user = userEvent.setup();
    vi.mocked(sendAdmin).mockImplementation((action: AdminAction) => {
      if (action.action?.case === "channelOverrideList") {
        return Promise.resolve(
          overridesResult([
            { channelId: 3, roleId: 4, allow: ["speak"] },
            { channelId: 3, roleId: 3, allow: ["stream"] },
          ]),
        );
      }
      return Promise.resolve(okResult());
    });

    const view = renderWithProviders(
      <ChannelEditor
        channels={channels}
        roles={roles}
        canManageChannels
        onChanged={() => {}}
      />,
    );
    await openChannel(user, 3);
    await waitFor(() => expect(speakAllow()).toBeChecked());

    const nextRoles = roles.filter((role) => role.id !== 4);
    view.rerender(
      <TooltipProvider>
        <ChannelEditor
          channels={channels}
          roles={nextRoles}
          canManageChannels
          onChanged={() => {}}
        />
      </TooltipProvider>,
    );

    await waitFor(() =>
      expect(screen.getByTestId("override-role")).toHaveTextContent("Модератор"),
    );
    expect(streamAllow()).toBeChecked();
  });

  it("matches only exact #ID values rather than ID prefixes", async () => {
    const entries: AdminAuditEntry[] = [
      {
        id: 11,
        actorId: 3,
        actorName: "Alex",
        action: "member.kick",
        targetUserId: 2,
        targetChannelId: 0,
        targetRoleId: 0,
        details: "first",
        createdAtUnixMs: 1_700_000_000_000,
      },
      {
        id: 12,
        actorId: 3,
        actorName: "Alex",
        action: "member.kick",
        targetUserId: 20,
        targetChannelId: 0,
        targetRoleId: 0,
        details: "second",
        createdAtUnixMs: 1_699_996_400_000,
      },
    ];
    installAuditMock(entries);
    renderWithProviders(
      <AuditPanel roles={roles} channels={channels} users={users} />,
    );
    await screen.findByTestId("audit-row-11");
    const search = screen.getByTestId("audit-search");

    fireEvent.change(search, { target: { value: "#2" } });
    expect(screen.getByTestId("audit-count")).toHaveTextContent("Показано: 1 из 2");
    expect(screen.getByTestId("audit-row-11")).toBeInTheDocument();
    expect(screen.queryByTestId("audit-row-12")).not.toBeInTheDocument();

    fireEvent.change(search, { target: { value: "#20" } });
    expect(screen.getByTestId("audit-count")).toHaveTextContent("Показано: 1 из 2");
    expect(screen.getByTestId("audit-row-12")).toBeInTheDocument();
    expect(screen.queryByTestId("audit-row-11")).not.toBeInTheDocument();

    fireEvent.change(search, { target: { value: "#1" } });
    expect(screen.getByTestId("audit-count")).toHaveTextContent("Показано: 0 из 2");
    expect(screen.getByTestId("audit-no-matches")).toBeInTheDocument();
  });

  it("matches the localized server CLI actor label in both locales", async () => {
    installAuditMock();
    renderWithProviders(
      <AuditPanel roles={roles} channels={channels} users={users} />,
    );
    await screen.findByTestId("audit-row-5");
    expect(screen.getByTestId("audit-row-5")).toHaveTextContent("CLI сервера");
    const search = screen.getByTestId("audit-search");

    fireEvent.change(search, { target: { value: "сервера" } });
    expect(screen.getByTestId("audit-count")).toHaveTextContent("Показано: 1 из 4");
    expect(screen.getByTestId("audit-row-5")).toBeInTheDocument();

    fireEvent.change(search, { target: { value: "CLI" } });
    expect(screen.getByTestId("audit-count")).toHaveTextContent("Показано: 1 из 4");

    await act(async () => {
      await i18n.changeLanguage("en");
    });
    expect(screen.getByTestId("audit-row-5")).toHaveTextContent("server CLI");
    fireEvent.change(search, { target: { value: "server" } });
    expect(screen.getByTestId("audit-count")).toHaveTextContent("Showing 1 of 4");
    expect(screen.getByTestId("audit-row-5")).toBeInTheDocument();
    expect(screen.queryByTestId("audit-row-7")).not.toBeInTheDocument();
  });

  it("only clears the local query with Escape and leaves server filters intact", async () => {
    installAuditMock();
    renderWithProviders(
      <AuditPanel roles={roles} channels={channels} users={users} />,
    );
    await screen.findByTestId("audit-row-7");
    const actionInput = screen.getByTestId("audit-filter-action");
    fireEvent.change(actionInput, { target: { value: "member." } });
    await waitFor(() =>
      expect(screen.getByTestId("audit-count")).toHaveTextContent("Показано: 2 из 2"),
    );
    const calls = vi.mocked(sendAdmin).mock.calls.length;

    const search = screen.getByTestId("audit-search");
    search.focus();
    fireEvent.keyDown(search, { key: "Escape" });
    expect(actionInput).toHaveValue("member.");
    expect(screen.getByTestId("audit-count")).toHaveTextContent("Показано: 2 из 2");
    expect(vi.mocked(sendAdmin)).toHaveBeenCalledTimes(calls);

    fireEvent.change(search, { target: { value: "spam" } });
    expect(screen.getByTestId("audit-count")).toHaveTextContent("Показано: 1 из 2");
    search.focus();
    fireEvent.keyDown(search, { key: "Escape" });
    expect(search).toHaveValue("");
    expect(actionInput).toHaveValue("member.");
    expect(screen.getByTestId("audit-count")).toHaveTextContent("Показано: 2 из 2");
    expect(vi.mocked(sendAdmin)).toHaveBeenCalledTimes(calls);
  });

  it("closes the actual server settings dialog on Escape from an empty audit search", async () => {
    const user = userEvent.setup();
    installAuditMock();
    setAdminState();
    window.history.replaceState({}, "", "/?adminTab=audit");
    useAppStore.setState({ serverSettingsOpen: true });
    renderWithProviders(<ServerSettingsDialog />);
    await screen.findByTestId("audit-panel");
    await screen.findByTestId("audit-row-5");

    const actionInput = screen.getByTestId("audit-filter-action");
    fireEvent.change(actionInput, { target: { value: "member." } });
    await waitFor(() =>
      expect(screen.getByTestId("audit-count")).toHaveTextContent("Показано: 2 из 2"),
    );
    const search = screen.getByTestId("audit-search");
    fireEvent.change(search, { target: { value: "spam" } });
    expect(screen.getByTestId("audit-count")).toHaveTextContent("Показано: 1 из 2");

    await user.click(search);
    await user.keyboard("{Escape}");
    expect(search).toHaveValue("");
    expect(actionInput).toHaveValue("member.");
    expect(useAppStore.getState().serverSettingsOpen).toBe(true);
    expect(screen.getByTestId("server-settings-dialog")).toBeInTheDocument();

    await user.keyboard("{Escape}");
    await waitFor(
      () => expect(useAppStore.getState().serverSettingsOpen).toBe(false),
      { timeout: 500 },
    );
    expect(screen.queryByTestId("server-settings-dialog")).not.toBeInTheDocument();
  });

  it("keeps the dialog and query when Escape ends an IME composition", async () => {
    installAuditMock();
    setAdminState();
    window.history.replaceState({}, "", "/?adminTab=audit");
    useAppStore.setState({ serverSettingsOpen: true });
    renderWithProviders(<ServerSettingsDialog />);
    await screen.findByTestId("audit-panel");
    await screen.findByTestId("audit-row-5");

    const search = screen.getByTestId("audit-search");
    fireEvent.change(search, { target: { value: "Olya" } });
    expect(screen.getByTestId("audit-count")).toHaveTextContent("Показано: 1 из 4");

    fireEvent.keyDown(search, { key: "Escape", isComposing: true });

    expect(search).toHaveValue("Olya");
    expect(screen.getByTestId("audit-count")).toHaveTextContent("Показано: 1 из 4");
    expect(useAppStore.getState().serverSettingsOpen).toBe(true);
    expect(screen.getByTestId("server-settings-dialog")).toBeInTheDocument();
  });
});
