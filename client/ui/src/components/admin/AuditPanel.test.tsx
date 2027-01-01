import { create } from "@bufbuild/protobuf";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { TooltipProvider } from "@/components/ui/tooltip";
import { i18n } from "@/i18n";
import { sendAdmin, type AdminAuditEntry, type AdminRole, type AdminUser } from "@/lib/admin";
import {
  AdminResultSchema,
  AuditEntrySchema,
  AuditPageSchema,
  type AdminAction,
  type AdminResult,
} from "@/proto/rostalk/v1/admin_pb";
import type { ChannelView } from "@/core/api";

import { AuditPanel } from "./AuditPanel";

vi.mock("@/lib/admin", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/admin")>();
  return { ...actual, sendAdmin: vi.fn() };
});

const roles: AdminRole[] = [
  { id: 4, name: "Admin", color: 0xf28b82, position: 100, builtin: true, permissions: ["manageServer"] },
  { id: 2, name: "Moderator", color: 0xfdd663, position: 50, builtin: true, permissions: ["kick", "manageRoles"] },
  { id: 3, name: "Member", color: 0x8ab4f8, position: 10, builtin: true, permissions: ["speak"] },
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
  { id: 2, nickname: "Anya", roleIds: [3], online: true, lastSeenAtUnixMs: 1_700_000_000_000, channelId: 3 },
  { id: 4, nickname: "Olya", roleIds: [3], online: true, lastSeenAtUnixMs: 1_700_000_000_000, channelId: 3 },
];

const entries: AdminAuditEntry[] = [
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
    action: "channel.update",
    targetUserId: 0,
    targetChannelId: 4,
    targetRoleId: 0,
    details: "topic",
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

function auditResult(
  pageEntries: AdminAuditEntry[],
  options: { hasMore?: boolean; nextBeforeId?: number } = {},
): AdminResult {
  return create(AdminResultSchema, {
    result: {
      case: "audit",
      value: create(AuditPageSchema, {
        entries: pageEntries.map((entry) =>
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
        nextBeforeId: BigInt(options.nextBeforeId ?? 0),
        hasMore: options.hasMore ?? false,
      }),
    } as never,
  });
}

function renderPanel() {
  return render(
    <TooltipProvider>
      <AuditPanel roles={roles} channels={channels} users={users} />
    </TooltipProvider>,
  );
}

describe("AuditPanel investigation", () => {
  beforeEach(async () => {
    await i18n.changeLanguage("ru");
    vi.mocked(sendAdmin).mockReset();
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
      return create(AdminResultSchema, {
        result: { case: "ok", value: true } as never,
      });
    });
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  it("filters loaded audit events by name, localized action, machine action and ids without new requests", async () => {
    renderPanel();
    await screen.findByTestId("audit-row-7");
    const search = screen.getByTestId("audit-search");
    expect(search).toHaveAccessibleName("Поиск по загруженным записям");
    expect(screen.getByTestId("audit-count")).toHaveTextContent("Показано: 4 из 4");
    expect(screen.getByTestId("audit-row-7")).toHaveTextContent("Olya · #4");
    expect(screen.getByTestId("audit-row-5")).toHaveTextContent("CLI сервера");
    expect(vi.mocked(sendAdmin)).toHaveBeenCalledTimes(1);

    fireEvent.change(search, { target: { value: "Olya" } });
    expect(screen.getByTestId("audit-count")).toHaveTextContent("Показано: 1 из 4");
    expect(screen.getByTestId("audit-row-7")).toBeInTheDocument();
    expect(screen.queryByTestId("audit-row-6")).not.toBeInTheDocument();

    fireEvent.change(search, { target: { value: "#2" } });
    expect(screen.getByTestId("audit-count")).toHaveTextContent("Показано: 2 из 4");
    expect(screen.getByTestId("audit-row-6")).toBeInTheDocument();
    expect(screen.getByTestId("audit-row-4")).toBeInTheDocument();

    fireEvent.change(search, { target: { value: "Блокировка" } });
    expect(screen.getByTestId("audit-count")).toHaveTextContent("Показано: 1 из 4");
    expect(screen.getByTestId("audit-row-7")).toBeInTheDocument();

    fireEvent.change(search, { target: { value: "member mute" } });
    expect(screen.getByTestId("audit-count")).toHaveTextContent("Показано: 1 из 4");
    expect(screen.getByTestId("audit-row-4")).toBeInTheDocument();

    fireEvent.change(search, { target: { value: "нет такого" } });
    expect(screen.getByTestId("audit-count")).toHaveTextContent("Показано: 0 из 4");
    expect(screen.getByTestId("audit-no-matches")).toHaveTextContent(
      "По запросу ничего не найдено",
    );
    expect(vi.mocked(sendAdmin)).toHaveBeenCalledTimes(1);
  });

  it("clears the local search with Escape and keeps focus in the field", async () => {
    const user = userEvent.setup();
    renderPanel();
    await screen.findByTestId("audit-row-7");
    const search = screen.getByTestId("audit-search");
    await user.click(search);
    await user.keyboard("Olya");
    expect(screen.getByTestId("audit-count")).toHaveTextContent("Показано: 1 из 4");

    await user.keyboard("{Escape}");

    expect(search).toHaveValue("");
    expect(search).toHaveFocus();
    expect(screen.getByTestId("audit-count")).toHaveTextContent("Показано: 4 из 4");
    expect(screen.getByTestId("audit-row-6")).toBeInTheDocument();
    expect(vi.mocked(sendAdmin)).toHaveBeenCalledTimes(1);
  });

  it("clears local and server filters in one action and reloads once", async () => {
    renderPanel();
    await screen.findByTestId("audit-row-7");
    fireEvent.change(screen.getByTestId("audit-filter-action"), {
      target: { value: "member." },
    });
    await waitFor(() =>
      expect(screen.getByTestId("audit-count")).toHaveTextContent("Показано: 2 из 2"),
    );
    fireEvent.change(screen.getByTestId("audit-search"), {
      target: { value: "spam" },
    });
    expect(screen.getByTestId("audit-count")).toHaveTextContent("Показано: 1 из 2");
    expect(screen.getByTestId("audit-clear-filters")).toBeInTheDocument();

    fireEvent.click(screen.getByTestId("audit-clear-filters"));

    await waitFor(() =>
      expect(screen.getByTestId("audit-count")).toHaveTextContent("Показано: 4 из 4"),
    );
    expect(screen.getByTestId("audit-search")).toHaveValue("");
    expect(screen.getByTestId("audit-filter-action")).toHaveValue("");
    expect(screen.getByTestId("audit-search")).toHaveFocus();
    expect(vi.mocked(sendAdmin)).toHaveBeenCalledTimes(3);
    const last = vi.mocked(sendAdmin).mock.calls.at(-1)![0] as AdminAction;
    expect(last.action?.case).toBe("auditList");
    if (last.action?.case === "auditList") {
      expect(last.action.value.actionPrefix).toBe("");
      expect(last.action.value.actorId).toBe(0n);
    }
  });

  it("keeps the local filter and deduplicates rows when loading another page", async () => {
    const olderKick: AdminAuditEntry = {
      id: 3,
      actorId: 1,
      actorName: "Alex",
      action: "member.kick",
      targetUserId: 2,
      targetChannelId: 0,
      targetRoleId: 0,
      details: "AFK",
      createdAtUnixMs: 1_699_985_600_000,
    };
    vi.mocked(sendAdmin).mockImplementation(async (action: AdminAction) => {
      if (action.action?.case !== "auditList") {
        return create(AdminResultSchema, {
          result: { case: "ok", value: true } as never,
        });
      }
      if (action.action.value.beforeId === 6n) {
        return auditResult([olderKick, entries[1]!]);
      }
      return auditResult([entries[0]!, entries[1]!], {
        hasMore: true,
        nextBeforeId: 6,
      });
    });

    renderPanel();
    await screen.findByTestId("audit-row-7");
    fireEvent.change(screen.getByTestId("audit-search"), {
      target: { value: "member" },
    });
    expect(screen.getByTestId("audit-count")).toHaveTextContent("Показано: 1 из 2");
    const row = screen.getByTestId("audit-row-7");
    expect(within(row).getByText("Блокировка")).toBeInTheDocument();

    fireEvent.click(screen.getByTestId("audit-load-more"));

    await screen.findByTestId("audit-row-3");
    expect(screen.getByTestId("audit-count")).toHaveTextContent("Показано: 2 из 3");
    expect(screen.queryByTestId("audit-row-6")).not.toBeInTheDocument();
    expect(screen.getByTestId("audit-row-3")).toHaveTextContent("Anya · #2");
    expect(screen.getByTestId("audit-row-3")).toHaveTextContent("Отключение");
    expect(vi.mocked(sendAdmin)).toHaveBeenCalledTimes(2);
  });

  it("shows the English count and clear labels in the English locale", async () => {
    await i18n.changeLanguage("en");
    renderPanel();
    await screen.findByTestId("audit-row-7");
    fireEvent.change(screen.getByTestId("audit-search"), {
      target: { value: "Olya" },
    });
    expect(screen.getByTestId("audit-count")).toHaveTextContent("Showing 1 of 4");
    expect(screen.getByTestId("audit-clear-filters")).toHaveTextContent("Clear filters");
    expect(screen.getByTestId("audit-row-7")).toHaveTextContent("Block");
  });
});
