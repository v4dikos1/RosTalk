import { create } from "@bufbuild/protobuf";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { TooltipProvider } from "@/components/ui/tooltip";
import { i18n } from "@/i18n";
import {
  sendAdmin,
  type AdminAuditEntry,
  type AdminInvite,
  type AdminRole,
  type AdminUser,
} from "@/lib/admin";
import {
  AdminResultSchema,
  AuditEntrySchema,
  AuditPageSchema,
  BanListSchema,
  InviteListSchema,
  InviteSchema,
  UserListEntrySchema,
  UserListSchema,
  type AdminAction,
  type AdminResult,
} from "@/proto/rostalk/v1/admin_pb";
import type { ChannelView } from "@/core/api";

import { AuditPanel } from "./AuditPanel";
import { ChannelEditor } from "./ChannelEditor";
import { InvitesPanel } from "./InvitesPanel";
import { MembersPanel } from "./MembersPanel";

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
    passwordProtected: true,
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
];

const auditEntries: AdminAuditEntry[] = [
  {
    id: 5,
    actorId: 1,
    actorName: "Alex",
    action: "member.kick",
    targetUserId: 4,
    targetChannelId: 0,
    targetRoleId: 0,
    details: "AFK",
    createdAtUnixMs: 1_700_000_000_000,
  },
  {
    id: 4,
    actorId: 1,
    actorName: "Alex",
    action: "role.update",
    targetUserId: 0,
    targetChannelId: 0,
    targetRoleId: 2,
    details: "Moderator",
    createdAtUnixMs: 1_699_996_400_000,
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

function invitesResult(entries: AdminInvite[]): AdminResult {
  return create(AdminResultSchema, {
    result: {
      case: "invites",
      value: create(InviteListSchema, {
        invites: entries.map((invite) =>
          create(InviteSchema, {
            id: BigInt(invite.id),
            roleId: BigInt(invite.roleId),
            createdBy: BigInt(invite.createdBy),
            createdAtUnixMs: BigInt(invite.createdAtUnixMs),
            expiresAtUnixMs: BigInt(invite.expiresAtUnixMs),
            maxUses: invite.maxUses,
            usedCount: invite.usedCount,
            revokedAtUnixMs: BigInt(invite.revokedAtUnixMs),
            url: invite.url,
          }),
        ),
      }),
    } as never,
  });
}

function bansResult(): AdminResult {
  return create(AdminResultSchema, {
    result: { case: "bans", value: create(BanListSchema, { bans: [] }) } as never,
  });
}

function renderWithProviders(element: ReactElement) {
  return render(<TooltipProvider>{element}</TooltipProvider>);
}

describe("admin regressions", () => {
  beforeEach(async () => {
    await i18n.changeLanguage("ru");
    vi.mocked(sendAdmin).mockReset();
    vi.mocked(sendAdmin).mockResolvedValue(okResult());
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("reloads the audit log for a new filter while an older request is pending", async () => {
    let resolveInitial!: (result: AdminResult) => void;
    let calls = 0;
    vi.mocked(sendAdmin).mockImplementation((action: AdminAction) => {
      calls += 1;
      if (calls === 1) {
        return new Promise<AdminResult>((resolve) => {
          resolveInitial = resolve;
        });
      }
      if (action.action?.case === "auditList" && action.action.value.actionPrefix === "member.") {
        return Promise.resolve(auditResult([auditEntries[0]!]));
      }
      return Promise.resolve(auditResult(auditEntries));
    });

    renderWithProviders(
      <AuditPanel roles={roles} channels={channels} users={users} />,
    );
    await waitFor(() => expect(calls).toBe(1));

    fireEvent.change(screen.getByTestId("audit-filter-action"), {
      target: { value: "member." },
    });
    await act(async () => {
      resolveInitial(auditResult(auditEntries));
    });

    await waitFor(() =>
      expect(screen.getByTestId("audit-row-5")).toBeInTheDocument(),
    );
    expect(screen.queryByTestId("audit-row-4")).not.toBeInTheDocument();
  });

  it("refreshes the member list after a successful disconnect", async () => {
    let visible = [users[1]!, users[2]!];
    vi.mocked(sendAdmin).mockImplementation(async (action: AdminAction) => {
      if (action.action?.case === "memberList") {
        return usersResult(visible);
      }
      if (action.action?.case === "banList") {
        return bansResult();
      }
      if (action.action?.case === "memberKick") {
        visible = visible.filter((user) => user.id !== 4);
        return okResult();
      }
      return okResult();
    });

    renderWithProviders(
      <MembersPanel
        roles={roles}
        channels={channels}
        actor={{ selfId: 1, highest: 100, permissions: ["kick"], manageServer: true }}
        canManageRoles={false}
        onChanged={() => {}}
      />,
    );
    await screen.findByTestId("member-row-4");
    fireEvent.click(screen.getByTestId("member-kick-4"));
    fireEvent.click(screen.getByTestId("member-confirm"));
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(screen.queryByTestId("member-row-4")).not.toBeInTheDocument();
  });

  it("marks an invite expired when its lifetime ends while the panel stays open", async () => {
    const now = Date.UTC(2026, 11, 31, 12, 0, 0);
    vi.useFakeTimers();
    vi.setSystemTime(now);
    vi.mocked(sendAdmin).mockImplementation(async (action: AdminAction) => {
      if (action.action?.case === "inviteList") {
        return invitesResult([
          {
            id: 1,
            roleId: 0,
            createdBy: 1,
            createdAtUnixMs: now,
            expiresAtUnixMs: now + 60_000,
            maxUses: 5,
            usedCount: 0,
            revokedAtUnixMs: 0,
            url: "",
          },
        ]);
      }
      return okResult();
    });

    renderWithProviders(
      <InvitesPanel
        roles={roles}
        actor={{ highest: 100, permissions: ["manageInvites"], manageServer: true }}
      />,
    );
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    const row = screen.getByTestId("invite-row-1");
    expect(within(row).queryByText("активно")).not.toBeNull();

    await act(async () => {
      vi.advanceTimersByTime(60_001);
    });

    expect(within(row).queryByText("истекло")).not.toBeNull();
    expect(screen.getByTestId("invite-revoke-1")).toBeDisabled();
  });

  it("keeps unsaved channel edits when the channel list refreshes", async () => {
    const view = renderWithProviders(
      <ChannelEditor
        channels={channels}
        roles={roles}
        canManageChannels
        onChanged={() => {}}
      />,
    );
    fireEvent.click(screen.getByTestId("channel-select-3"));
    const nameInput = await screen.findByDisplayValue("General");
    fireEvent.change(nameInput, { target: { value: "General draft" } });
    expect(nameInput).toHaveValue("General draft");

    const refreshed = channels.map((channel) => ({
      ...channel,
      userCount: channel.id === 3 ? 5 : channel.userCount,
    }));
    view.rerender(
      <TooltipProvider>
        <ChannelEditor
          channels={refreshed}
          roles={roles}
          canManageChannels
          onChanged={() => {}}
        />
      </TooltipProvider>,
    );

    expect(screen.queryByDisplayValue("General draft")).not.toBeNull();
  });

  it("resets the add-role selector after granting a role", async () => {
    const user = userEvent.setup();
    vi.mocked(sendAdmin).mockImplementation(async (action: AdminAction) => {
      if (action.action?.case === "memberList") {
        return usersResult([users[1]!]);
      }
      if (action.action?.case === "banList") {
        return bansResult();
      }
      return okResult();
    });

    renderWithProviders(
      <MembersPanel
        roles={roles}
        channels={channels}
        actor={{ selfId: 1, highest: 100, permissions: ["manageRoles"], manageServer: true }}
        canManageRoles
        onChanged={() => {}}
      />,
    );
    const row = await screen.findByTestId("member-row-2");
    const trigger = within(row).getByLabelText(/Добавить роль/);
    await user.click(trigger);
    await user.click(screen.getByRole("menuitemradio", { name: "Модератор" }));
    await waitFor(() =>
      expect(
        vi.mocked(sendAdmin).mock.calls.some(
          ([action]) => (action as AdminAction).action?.case === "roleAssign",
        ),
      ).toBe(true),
    );

    expect(trigger.getAttribute("aria-label")).not.toContain("Модератор");
  });
});
