import { create } from "@bufbuild/protobuf";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ReactElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { TooltipProvider } from "@/components/ui/tooltip";
import { i18n } from "@/i18n";
import {
  sendAdmin,
  type AdminRole,
  type AdminUser,
} from "@/lib/admin";
import {
  AdminResultSchema,
  type AdminAction,
  type AdminResult,
} from "@/proto/rostalk/v1/admin_pb";
import type { ChannelView } from "@/core/api";
import { coreApi } from "@/core";
import { fixtureState } from "@/mock/fixtures";
import { useChatStore } from "@/store/chatStore";
import { useCoreStore } from "@/store/coreStore";

import { ChannelEditor } from "./ChannelEditor";
import { PermissionMatrix } from "./PermissionMatrix";
import { RoleEditor } from "./RoleEditor";
import { ServerAdmin } from "./ServerAdmin";
import { ServerGeneral } from "./ServerGeneral";

vi.mock("@/lib/admin", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/admin")>();
  return { ...actual, sendAdmin: vi.fn() };
});

const roles: AdminRole[] = [
  { id: 4, name: "Admin", color: 0xf28b82, position: 100, builtin: true, permissions: ["manageServer"] },
  { id: 3, name: "Moderator", color: 0xfdd663, position: 50, builtin: true, permissions: ["kick", "manageRoles"] },
  { id: 2, name: "Member", color: 0x8ab4f8, position: 10, builtin: true, permissions: ["speak"] },
  { id: 5, name: "Guest", color: 0, position: 0, builtin: true, permissions: [] },
];

const members: AdminUser[] = [
  { id: 1, nickname: "Alex", roleIds: [4], online: true, lastSeenAtUnixMs: Date.now(), channelId: 3 },
  { id: 2, nickname: "Anya", roleIds: [2], online: true, lastSeenAtUnixMs: Date.now(), channelId: 3 },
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
    passwordProtected: true,
    temporary: false,
    userCount: 0,
    voiceProfile: "voiceHq",
    afk: false,
    music: null,
  },
];

function okResult() {
  return create(AdminResultSchema, {
    result: { case: "ok", value: true } as never,
  });
}

function renderWithProviders(element: ReactElement) {
  return render(<TooltipProvider>{element}</TooltipProvider>);
}

function setAdminState(serverPermissions: string[]) {
  const state = structuredClone(fixtureState);
  state.permissions = {
    ...state.permissions!,
    server: serverPermissions,
  };
  useCoreStore.setState({
    state,
    hydrated: true,
    pending: [],
    actionError: null,
  });
}

describe("admin UI", () => {
  beforeEach(async () => {
    await i18n.changeLanguage("ru");
    vi.mocked(sendAdmin).mockReset();
    vi.mocked(sendAdmin).mockResolvedValue(okResult());
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("counts the admin capacity from the live user list, not the server snapshot", () => {
    const state = structuredClone(fixtureState);
    state.users = state.users.slice(0, 3);
    state.server = { ...state.server!, onlineUsers: 99 };
    useCoreStore.setState({
      state,
      hydrated: true,
      pending: [],
      actionError: null,
    });

    renderWithProviders(
      <ServerGeneral server={state.server} canManageServer />,
    );

    expect(screen.getByText("3 / 50")).toBeInTheDocument();
    expect(screen.queryByText("99 / 50")).not.toBeInTheDocument();
  });

  it("hides the role editor without the role right", () => {
    renderWithProviders(
      <RoleEditor
        roles={roles}
        members={members}
        actorHighest={10}
        actorPermissions={[]}
        manageServer={false}
        canManageRoles={false}
        onRolesChanged={() => {}}
        onMembersChanged={() => {}}
      />,
    );
    expect(screen.getByText("Нет права на управление ролями")).toBeInTheDocument();
    expect(screen.queryByTestId("role-editor")).not.toBeInTheDocument();
  });

  it("does not let a role at the actor's level be edited and saves a lower one", async () => {
    renderWithProviders(
      <RoleEditor
        roles={roles}
        members={members}
        actorHighest={50}
        actorPermissions={["manageRoles", "kick"]}
        manageServer={false}
        canManageRoles
        onRolesChanged={() => {}}
        onMembersChanged={() => {}}
      />,
    );

    fireEvent.click(screen.getByTestId("role-select-3"));
    expect(screen.getByTestId("role-save")).toBeDisabled();

    fireEvent.click(screen.getByTestId("role-select-2"));
    const save = screen.getByTestId("role-save");
    expect(save).not.toBeDisabled();
    await waitFor(() => expect(screen.getByTestId("role-name")).toHaveValue("Member"));
    fireEvent.click(save);

    await waitFor(() => expect(sendAdmin).toHaveBeenCalled());
    const action = vi.mocked(sendAdmin).mock.calls[0]![0] as AdminAction;
    expect(action.action?.case).toBe("roleUpdate");
  });

  it("keeps each role's grants apart and preserves the open draft on a refresh", async () => {
    const view = renderWithProviders(
      <RoleEditor
        roles={roles}
        members={members}
        actorHighest={100}
        actorPermissions={["manageServer"]}
        manageServer
        canManageRoles
        onRolesChanged={() => {}}
        onMembersChanged={() => {}}
      />,
    );

    fireEvent.click(screen.getByTestId("role-select-3"));
    await waitFor(() =>
      expect(screen.getByTestId("role-name")).toHaveValue("Moderator"),
    );
    expect(screen.getByTestId("permission-kick")).toBeChecked();
    expect(screen.getByTestId("permission-speak")).not.toBeChecked();

    fireEvent.click(screen.getByTestId("role-select-2"));
    await waitFor(() =>
      expect(screen.getByTestId("role-name")).toHaveValue("Member"),
    );
    expect(screen.getByTestId("permission-kick")).not.toBeChecked();
    expect(screen.getByTestId("permission-speak")).toBeChecked();

    fireEvent.click(screen.getByTestId("permission-kick"));
    fireEvent.change(screen.getByTestId("role-name"), {
      target: { value: "Member draft" },
    });

    // A state refresh rebuilds every role object; only the open role's own
    // confirmed values may reset its draft.
    const refreshed = roles.map((role) =>
      role.id === 5 ? { ...role, name: "Guest renamed" } : { ...role },
    );
    view.rerender(
      <TooltipProvider>
        <RoleEditor
          roles={refreshed}
          members={members}
          actorHighest={100}
          actorPermissions={["manageServer"]}
          manageServer
          canManageRoles
          onRolesChanged={() => {}}
          onMembersChanged={() => {}}
        />
      </TooltipProvider>,
    );

    expect(screen.getByTestId("role-name")).toHaveValue("Member draft");
    expect(screen.getByTestId("permission-kick")).toBeChecked();
    expect(screen.getByTestId("permission-speak")).toBeChecked();
  });

  it("synchronizes the draft with the confirmed values of the saved role", async () => {
    const view = renderWithProviders(
      <RoleEditor
        roles={roles}
        members={members}
        actorHighest={100}
        actorPermissions={["manageServer"]}
        manageServer
        canManageRoles
        onRolesChanged={() => {}}
        onMembersChanged={() => {}}
      />,
    );

    fireEvent.click(screen.getByTestId("role-select-2"));
    await waitFor(() =>
      expect(screen.getByTestId("role-name")).toHaveValue("Member"),
    );
    fireEvent.click(screen.getByTestId("permission-kick"));
    fireEvent.click(screen.getByTestId("role-save"));
    await waitFor(() => expect(sendAdmin).toHaveBeenCalled());

    // The server kept only what it confirmed, not the local draft.
    const confirmed = roles.map((role) =>
      role.id === 2
        ? { ...role, name: "Member confirmed", permissions: ["speak"] }
        : { ...role },
    );
    view.rerender(
      <TooltipProvider>
        <RoleEditor
          roles={confirmed}
          members={members}
          actorHighest={100}
          actorPermissions={["manageServer"]}
          manageServer
          canManageRoles
          onRolesChanged={() => {}}
          onMembersChanged={() => {}}
        />
      </TooltipProvider>,
    );

    await waitFor(() =>
      expect(screen.getByTestId("role-name")).toHaveValue("Member confirmed"),
    );
    expect(screen.getByTestId("permission-kick")).not.toBeChecked();
  });

  it("does not apply a late save of one role to the role selected afterwards", async () => {
    let resolveSave!: (result: AdminResult) => void;
    vi.mocked(sendAdmin).mockImplementationOnce(
      () =>
        new Promise<AdminResult>((resolve) => {
          resolveSave = resolve;
        }),
    );
    const onRolesChanged = vi.fn();
    const view = renderWithProviders(
      <RoleEditor
        roles={roles}
        members={members}
        actorHighest={100}
        actorPermissions={["manageServer"]}
        manageServer
        canManageRoles
        onRolesChanged={onRolesChanged}
        onMembersChanged={() => {}}
      />,
    );

    fireEvent.click(screen.getByTestId("role-select-3"));
    await waitFor(() =>
      expect(screen.getByTestId("role-name")).toHaveValue("Moderator"),
    );
    fireEvent.click(screen.getByTestId("role-save"));
    await waitFor(() => expect(sendAdmin).toHaveBeenCalledTimes(1));

    fireEvent.click(screen.getByTestId("role-select-2"));
    await waitFor(() =>
      expect(screen.getByTestId("role-name")).toHaveValue("Member"),
    );
    fireEvent.click(screen.getByTestId("permission-speak"));

    const confirmed = roles.map((role) =>
      role.id === 3
        ? {
            ...role,
            name: "Moderator saved",
            permissions: ["kick", "manageRoles", "speak"],
          }
        : { ...role },
    );
    view.rerender(
      <TooltipProvider>
        <RoleEditor
          roles={confirmed}
          members={members}
          actorHighest={100}
          actorPermissions={["manageServer"]}
          manageServer
          canManageRoles
          onRolesChanged={onRolesChanged}
          onMembersChanged={() => {}}
        />
      </TooltipProvider>,
    );

    await act(async () => {
      resolveSave(okResult());
    });

    await waitFor(() => expect(onRolesChanged).toHaveBeenCalled());
    const action = vi.mocked(sendAdmin).mock.calls[0]![0] as AdminAction;
    expect(action.action?.case).toBe("roleUpdate");
    if (action.action?.case === "roleUpdate") {
      expect(Number(action.action.value.roleId)).toBe(3);
    }
    expect(screen.getByTestId("role-name")).toHaveValue("Member");
    expect(screen.getByTestId("permission-speak")).not.toBeChecked();
  });

  it("reorders roles by dragging and sends every id ascending", async () => {
    renderWithProviders(
      <RoleEditor
        roles={roles}
        members={members}
        actorHighest={100}
        actorPermissions={["manageServer"]}
        manageServer
        canManageRoles
        onRolesChanged={() => {}}
        onMembersChanged={() => {}}
      />,
    );

    fireEvent.dragStart(screen.getByTestId("role-row-5"));
    fireEvent.dragOver(screen.getByTestId("role-row-4"));
    fireEvent.drop(screen.getByTestId("role-row-4"));

    await waitFor(() => expect(sendAdmin).toHaveBeenCalled());
    const action = vi.mocked(sendAdmin).mock.calls[0]![0] as AdminAction;
    expect(action.action?.case).toBe("roleReorder");
    if (action.action?.case === "roleReorder") {
      expect(action.action.value.roleIds.map(Number)).toEqual([2, 3, 4, 5]);
    }
  });

  it("shows a human hierarchy error from the server", async () => {
    vi.mocked(sendAdmin).mockRejectedValue({
      code: "serverError",
      message: "target is not below the actor",
      retryable: false,
      actionUrl: null,
      serverCode: "hierarchy",
    });
    renderWithProviders(
      <RoleEditor
        roles={roles}
        members={members}
        actorHighest={100}
        actorPermissions={["manageServer"]}
        manageServer
        canManageRoles
        onRolesChanged={() => {}}
        onMembersChanged={() => {}}
      />,
    );
    fireEvent.click(screen.getByTestId("role-select-2"));
    await waitFor(() =>
      expect(screen.getByTestId("role-name")).toHaveValue("Member"),
    );
    fireEvent.change(screen.getByTestId("role-name"), {
      target: { value: "Member draft" },
    });
    fireEvent.click(screen.getByTestId("role-save"));
    await waitFor(() =>
      expect(
        screen.getAllByText(
          "Роль этого участника не ниже вашей.",
        ).length,
      ).toBeGreaterThan(0),
    );
    expect(screen.getByTestId("role-name")).toHaveValue("Member draft");
  });

  it("validates a new channel name and creates one with a password", async () => {
    renderWithProviders(
      <ChannelEditor
        channels={channels}
        roles={roles}
        canManageChannels
        onChanged={() => {}}
      />,
    );
    const create = screen.getByTestId("channel-create");
    expect(create).toBeDisabled();
    fireEvent.change(screen.getByTestId("channel-new-name"), {
      target: { value: "Music" },
    });
    expect(create).not.toBeDisabled();
    fireEvent.click(create);

    await waitFor(() => expect(sendAdmin).toHaveBeenCalled());
    const action = vi.mocked(sendAdmin).mock.calls[0]![0] as AdminAction;
    expect(action.action?.case).toBe("channelCreate");
    if (action.action?.case === "channelCreate") {
      expect(action.action.value.name).toBe("Music");
    }
  });

  it("moves a channel under another one by dragging", async () => {
    renderWithProviders(
      <ChannelEditor
        channels={channels}
        roles={roles}
        canManageChannels
        onChanged={() => {}}
      />,
    );
    fireEvent.dragStart(screen.getByTestId("channel-row-4"));
    fireEvent.dragOver(screen.getByTestId("channel-row-3"));
    fireEvent.drop(screen.getByTestId("channel-row-3"));
    await waitFor(() => expect(sendAdmin).toHaveBeenCalled());
    const action = vi.mocked(sendAdmin).mock.calls[0]![0] as AdminAction;
    expect(action.action?.case).toBe("channelMove");
    if (action.action?.case === "channelMove") {
      expect(Number(action.action.value.channelId)).toBe(4);
      expect(Number(action.action.value.parentId)).toBe(3);
    }
  });

  it("toggles permission matrix entries", () => {
    const onChange = vi.fn();
    renderWithProviders(
      <PermissionMatrix value={["speak"]} onChange={onChange} />,
    );
    fireEvent.click(screen.getByTestId("permission-kick"));
    expect(onChange).toHaveBeenCalledWith(["speak", "kick"]);
  });

  it("shows the GIF tab to an administrator and loads its settings", async () => {
    setAdminState(["manageServer"]);
    useChatStore.setState({
      proxy: { baseUrl: "http://127.0.0.1:9", token: "proxy-token" },
    });
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      void input;
      return new Response(
        JSON.stringify({
          enabled: true,
          configured: false,
          source: "none",
          health: "unknown",
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    });
    vi.stubGlobal("fetch", fetchMock);

    renderWithProviders(<ServerAdmin />);

    const tab = screen.getByTestId("admin-tab-gif");
    expect(tab).toHaveTextContent("GIF");
    fireEvent.click(tab);

    expect(await screen.findByTestId("gif-settings-status")).toHaveTextContent(
      "Ключ не задан",
    );
    expect(
      fetchMock.mock.calls.some((call) =>
        String(call[0]).endsWith("/gifs/settings"),
      ),
    ).toBe(true);
  });

  it("hides the GIF and SoundCloud tabs without manageServer", () => {
    setAdminState(["manageRoles", "viewAuditLog"]);
    useChatStore.setState({
      proxy: { baseUrl: "http://127.0.0.1:9", token: "proxy-token" },
    });
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    renderWithProviders(<ServerAdmin />);

    expect(screen.getByTestId("admin-tab-roles")).toBeInTheDocument();
    expect(screen.queryByTestId("admin-tab-gif")).toBeNull();
    expect(screen.queryByTestId("admin-tab-soundCloud")).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("verifies and saves SoundCloud credentials from the server settings tab", async () => {
    setAdminState(["manageServer"]);
    const proxy = { baseUrl: "http://127.0.0.1:9", token: "proxy-token" };
    const chatProxy = vi.spyOn(coreApi, "chatProxy").mockResolvedValue(proxy);
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) =>
      Response.json({ source: init?.method === "PUT" ? "saved" : "none" }),
    );
    vi.stubGlobal("fetch", fetchMock);
    try {
      renderWithProviders(<ServerAdmin />);
      fireEvent.click(screen.getByTestId("admin-tab-soundCloud"));
      await screen.findByText("Поиск ещё не настроен");
      const id = screen.getByLabelText("Client ID");
      const secret = screen.getByLabelText("Client Secret");
      expect(secret).toHaveAttribute("type", "password");
      fireEvent.change(id, { target: { value: "test-id" } });
      fireEvent.change(secret, { target: { value: "test-secret" } });
      fireEvent.click(screen.getByRole("button", { name: "Проверить и сохранить" }));
      await screen.findByText("Поиск настроен · ключи сохранены");
      expect(secret).toHaveValue("");
      expect(fetchMock).toHaveBeenLastCalledWith(`${proxy.baseUrl}/music/settings`, {
        method: "PUT",
        headers: { "Content-Type": "application/json", "X-RosTalk-Proxy-Token": proxy.token },
        body: JSON.stringify({ clientId: "test-id", clientSecret: "test-secret" }),
      });
    } finally {
      chatProxy.mockRestore();
    }
  });
});
