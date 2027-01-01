import { create } from "@bufbuild/protobuf";
import { act, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { TooltipProvider } from "@/components/ui/tooltip";
import { i18n } from "@/i18n";
import { sendAdmin, type AdminInvite } from "@/lib/admin";
import {
  AdminResultSchema,
  InviteListSchema,
  InviteSchema,
  type AdminAction,
  type AdminResult,
} from "@/proto/rostalk/v1/admin_pb";

import { InvitesPanel } from "./InvitesPanel";

vi.mock("@/lib/admin", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/admin")>();
  return { ...actual, sendAdmin: vi.fn() };
});

const MAX_TIMEOUT_MS = 2_147_483_647;
const THIRTY_DAYS_MS = 2_592_000_000;

function okResult(): AdminResult {
  return create(AdminResultSchema, {
    result: { case: "ok", value: true } as never,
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

function invite(expiresAtUnixMs: number, createdAtUnixMs = expiresAtUnixMs - THIRTY_DAYS_MS): AdminInvite {
  return {
    id: 1,
    roleId: 0,
    createdBy: 1,
    createdAtUnixMs,
    expiresAtUnixMs,
    maxUses: 5,
    usedCount: 0,
    revokedAtUnixMs: 0,
    url: "",
  };
}

function renderInvites() {
  return render(
    <TooltipProvider>
      <InvitesPanel
        roles={[]}
        actor={{ highest: 100, permissions: ["manageInvites"], manageServer: true }}
      />
    </TooltipProvider>,
  );
}

async function flushPromises() {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
  });
}

describe("InvitesPanel expiry timer", () => {
  beforeEach(async () => {
    await i18n.changeLanguage("ru");
    vi.useRealTimers();
    vi.mocked(sendAdmin).mockReset();
    vi.mocked(sendAdmin).mockResolvedValue(okResult());
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("keeps a 30-day invite active and revocable after the overflowing delay would have fired", async () => {
    const start = Date.now();
    vi.mocked(sendAdmin).mockImplementation(async (action: AdminAction) => {
      if (action.action?.case === "inviteList") {
        return invitesResult([invite(start + THIRTY_DAYS_MS, start)]);
      }
      return okResult();
    });

    const view = renderInvites();
    const row = await screen.findByTestId("invite-row-1");
    expect(within(row).queryByText("активно")).not.toBeNull();
    expect(screen.getByTestId("invite-revoke-1")).not.toBeDisabled();

    await new Promise((resolve) => setTimeout(resolve, 60));

    expect(within(row).queryByText("активно")).not.toBeNull();
    expect(screen.getByTestId("invite-revoke-1")).not.toBeDisabled();
    view.unmount();
  });

  it("caps the 30-day timeout, wakes early with the real time and expires at the deadline", async () => {
    vi.useFakeTimers();
    const start = Date.UTC(2026, 11, 31, 12, 0, 0);
    vi.setSystemTime(start);
    vi.mocked(sendAdmin).mockImplementation(async (action: AdminAction) => {
      if (action.action?.case === "inviteList") {
        return invitesResult([invite(start + THIRTY_DAYS_MS, start)]);
      }
      return okResult();
    });
    const timeoutSpy = vi.spyOn(window, "setTimeout");

    renderInvites();
    await flushPromises();
    const row = () => screen.getByTestId("invite-row-1");
    expect(within(row()).queryByText("активно")).not.toBeNull();
    expect(screen.getByTestId("invite-revoke-1")).not.toBeDisabled();

    const delays = timeoutSpy.mock.calls
      .map((call) => call[1])
      .filter((delay): delay is number => typeof delay === "number");
    expect(delays.length).toBeGreaterThan(0);
    expect(Math.max(...delays)).toBeLessThanOrEqual(MAX_TIMEOUT_MS);
    expect(delays).toContain(MAX_TIMEOUT_MS);

    await act(async () => {
      vi.advanceTimersByTime(MAX_TIMEOUT_MS);
      await Promise.resolve();
    });
    expect(within(row()).queryByText("активно")).not.toBeNull();
    expect(screen.getByTestId("invite-revoke-1")).not.toBeDisabled();

    const remaining = THIRTY_DAYS_MS - MAX_TIMEOUT_MS;
    await act(async () => {
      vi.advanceTimersByTime(remaining - 1);
      await Promise.resolve();
    });
    expect(within(row()).queryByText("активно")).not.toBeNull();
    expect(screen.getByTestId("invite-revoke-1")).not.toBeDisabled();

    await act(async () => {
      vi.advanceTimersByTime(1);
      await Promise.resolve();
    });
    expect(within(row()).queryByText("истекло")).not.toBeNull();
    expect(screen.getByTestId("invite-revoke-1")).toBeDisabled();
  });

  it("evaluates later invite data against the actual clock instead of stale mount time", async () => {
    vi.useFakeTimers();
    const start = Date.UTC(2026, 11, 31, 12, 0, 0);
    vi.setSystemTime(start);
    let resolveList!: (result: AdminResult) => void;
    vi.mocked(sendAdmin).mockImplementation((action: AdminAction) => {
      if (action.action?.case === "inviteList") {
        return new Promise<AdminResult>((resolve) => {
          resolveList = resolve;
        });
      }
      return Promise.resolve(okResult());
    });

    renderInvites();
    await flushPromises();
    await act(async () => {
      vi.advanceTimersByTime(2 * 86_400_000);
    });
    await act(async () => {
      resolveList(
        invitesResult([invite(start + 86_400_000, start)]),
      );
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });

    const row = screen.getByTestId("invite-row-1");
    expect(within(row).queryByText("истекло")).not.toBeNull();
    expect(screen.getByTestId("invite-revoke-1")).toBeDisabled();
  });

  it("clears its expiry timer on unmount", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(Date.UTC(2026, 11, 31, 12, 0, 0));
    const start = Date.now();
    vi.mocked(sendAdmin).mockImplementation(async (action: AdminAction) => {
      if (action.action?.case === "inviteList") {
        return invitesResult([invite(start + THIRTY_DAYS_MS, start)]);
      }
      return okResult();
    });

    const view = renderInvites();
    await flushPromises();
    expect(vi.getTimerCount()).toBeGreaterThan(0);

    view.unmount();
    expect(vi.getTimerCount()).toBe(0);
    await act(async () => {
      vi.advanceTimersByTime(THIRTY_DAYS_MS + 1);
    });
    expect(vi.getTimerCount()).toBe(0);
  });
});
