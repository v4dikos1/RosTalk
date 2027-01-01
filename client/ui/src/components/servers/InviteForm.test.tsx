import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Profiler } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { i18n } from "@/i18n";
import { fixtureState } from "@/mock/fixtures";
import { useAppStore } from "@/store/appStore";
import { useCoreStore } from "@/store/coreStore";

import { InviteDialog } from "./InviteDialog";
import { InviteForm } from "./InviteForm";

const { sendAdminMock, createMock, resultInviteMock, copyTextMock } =
  vi.hoisted(() => ({
    sendAdminMock: vi.fn(),
    createMock: vi.fn(() => ({ kind: "inviteCreate" })),
    resultInviteMock: vi.fn(),
    copyTextMock: vi.fn(),
  }));

vi.mock("@/lib/admin", () => ({
  sendAdmin: sendAdminMock,
  inviteCreate: createMock,
  resultInvite: resultInviteMock,
}));

vi.mock("@/components/admin/AdminCommon", () => ({
  copyText: copyTextMock,
}));

const inviteUrlA = "rostalk://join?host=alpha.example:7443&fp=aa&invite=token-a";

function prepare(options: {
  permissions?: string[];
  serverId?: string;
  activeServerId?: string;
  connection?: "connected" | "disconnected";
} = {}) {
  const state = structuredClone(fixtureState);
  state.connection = options.connection ?? "connected";
  state.permissions = {
    server: options.permissions ?? ["manageInvites"],
    channels: [],
  };
  if (state.server) {
    state.server.id = options.serverId ?? "server-a";
  }
  state.activeServerId = options.activeServerId ?? "alpha.example:7443";
  useCoreStore.setState({
    state,
    hydrated: true,
    pending: [],
    actionError: null,
  });
}

function switchServer(serverId = "server-b", activeServerId = "beta.example:7443") {
  const state = structuredClone(useCoreStore.getState().state!);
  if (state.server) {
    state.server.id = serverId;
  }
  state.activeServerId = activeServerId;
  useCoreStore.setState({ state });
}

describe("InviteForm", () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    vi.useRealTimers();
    await i18n.changeLanguage("en");
    sendAdminMock.mockResolvedValue({});
    resultInviteMock.mockReturnValue({ url: inviteUrlA });
    copyTextMock.mockResolvedValue(true);
  });

  afterEach(() => {
    vi.useRealTimers();
    useAppStore.setState({ inviteOpen: false });
  });

  it("drops the invite on a core reset with the dialog open", async () => {
    prepare();
    const original = useCoreStore.getState().state!;
    useAppStore.getState().openInvite();
    render(<InviteDialog />);
    await userEvent.click(screen.getByTestId("invite-create"));
    expect(await screen.findByTestId("invite-link")).toHaveValue(inviteUrlA);

    act(() => useCoreStore.getState().delta({
      type: "reset",
      payload: {
        servers: [],
        activeServerId: null,
        profile: original.profile,
        error: null,
        protocolVersion: original.protocolVersion,
        clientVersion: original.clientVersion,
      },
    }));
    expect(screen.getByTestId("invite-dialog")).toBeInTheDocument();
    expect(screen.getByTestId("invite-no-right")).toBeInTheDocument();
    expect(screen.queryByTestId("invite-create")).not.toBeInTheDocument();
    expect(screen.queryByTestId("invite-link")).not.toBeInTheDocument();

    act(() => useCoreStore.getState().snapshot(original));
    expect(screen.getByTestId("invite-create")).toBeEnabled();
    expect(screen.queryByTestId("invite-link")).not.toBeInTheDocument();
  });

  it.each([
    { connection: "disconnected" as const },
    { permissions: null },
    { permissions: { server: ["speak"], channels: [] } },
    { selfUserId: 42 },
  ])("invalidates the invite across batched session changes (%o)", async (patch) => {
    prepare();
    const original = useCoreStore.getState().state!;
    render(<InviteForm />);
    await userEvent.click(screen.getByTestId("invite-create"));
    expect(await screen.findByTestId("invite-link")).toHaveValue(inviteUrlA);

    act(() => {
      useCoreStore.getState().snapshot({ ...original, ...patch });
      useCoreStore.getState().snapshot(original);
    });
    expect(screen.queryByTestId("invite-link")).not.toBeInTheDocument();
    expect(screen.getByTestId("invite-create")).toBeEnabled();
  });

  it.each([
    { server: null },
    { selfUserId: 0 },
    { connection: "disconnected" as const },
  ])("prevents creation without a live session (%o)", async (patch) => {
    prepare();
    const original = useCoreStore.getState().state!;
    useCoreStore.getState().snapshot({ ...original, ...patch });
    render(<InviteForm />);
    const create = screen.getByTestId("invite-create");
    expect(create).toBeDisabled();
    await userEvent.click(create);
    expect(sendAdminMock).not.toHaveBeenCalled();
  });

  it("never renders the previous invite under another user on the same server", async () => {
    prepare();
    const original = useCoreStore.getState().state!;
    const visibleOnCommit: boolean[] = [];
    render(
      <Profiler id="invite" onRender={() => {
        visibleOnCommit.push(screen.queryByTestId("invite-link") !== null);
      }}>
        <InviteForm />
      </Profiler>,
    );
    await userEvent.click(screen.getByTestId("invite-create"));
    expect(await screen.findByTestId("invite-link")).toHaveValue(inviteUrlA);
    visibleOnCommit.length = 0;
    act(() => useCoreStore.getState().snapshot({
      ...original,
      selfUserId: original.selfUserId + 1,
    }));
    expect(visibleOnCommit.length).toBeGreaterThan(0);
    expect(visibleOnCommit).not.toContain(true);
    expect(screen.getByTestId("invite-create")).toBeEnabled();
  });

  it("drops a generated invite link when the active server changes", async () => {
    const user = userEvent.setup();
    prepare();
    render(<InviteForm />);

    await user.click(screen.getByTestId("invite-create"));
    await waitFor(() =>
      expect(screen.getByTestId("invite-link")).toHaveValue(inviteUrlA),
    );

    act(() => switchServer());
    await waitFor(() =>
      expect(screen.queryByTestId("invite-link")).not.toBeInTheDocument(),
    );
  });

  it("drops a generated invite link when permission is lost and restored", async () => {
    const user = userEvent.setup();
    prepare();
    render(<InviteForm />);
    await user.click(screen.getByTestId("invite-create"));
    await waitFor(() =>
      expect(screen.getByTestId("invite-link")).toHaveValue(inviteUrlA),
    );

    act(() => {
      const state = structuredClone(useCoreStore.getState().state!);
      state.permissions = { server: ["speak"], channels: [] };
      useCoreStore.setState({ state });
    });
    expect(screen.getByTestId("invite-no-right")).toBeInTheDocument();

    act(() => {
      const state = structuredClone(useCoreStore.getState().state!);
      state.permissions = { server: ["manageInvites"], channels: [] };
      useCoreStore.setState({ state });
    });
    await waitFor(() =>
      expect(screen.queryByTestId("invite-link")).not.toBeInTheDocument(),
    );
  });

  it("ignores an invite response that arrives after the server changed", async () => {
    const user = userEvent.setup();
    let resolveAdmin!: (value: unknown) => void;
    sendAdminMock.mockReturnValueOnce(
      new Promise((resolve) => {
        resolveAdmin = resolve;
      }),
    );
    prepare();
    render(<InviteForm />);

    await user.click(screen.getByTestId("invite-create"));
    act(() => switchServer());
    await act(async () => {
      resolveAdmin({});
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(screen.queryByTestId("invite-link")).not.toBeInTheDocument();
    expect(screen.getByTestId("invite-create")).toBeEnabled();
  });

  it("keeps the copied status until the latest copy timer fires", async () => {
    const user = userEvent.setup();
    prepare();
    render(<InviteForm />);
    await user.click(screen.getByTestId("invite-create"));
    await waitFor(() =>
      expect(screen.getByTestId("invite-link")).toHaveValue(inviteUrlA),
    );

    vi.useFakeTimers();
    await act(async () => {
      fireEvent.click(screen.getByTestId("invite-copy"));
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(screen.getByRole("status")).toHaveTextContent("Link copied");

    act(() => {
      vi.advanceTimersByTime(1000);
    });
    await act(async () => {
      fireEvent.click(screen.getByTestId("invite-copy"));
      await Promise.resolve();
      await Promise.resolve();
    });
    act(() => {
      vi.advanceTimersByTime(600);
    });
    expect(screen.getByRole("status")).toHaveTextContent("Link copied");

    act(() => {
      vi.advanceTimersByTime(900);
    });
    expect(screen.getByRole("status")).not.toHaveTextContent("Link copied");
  });

  it("cancels the copy timer when the form unmounts", async () => {
    const user = userEvent.setup();
    prepare();
    const { unmount } = render(<InviteForm />);
    await user.click(screen.getByTestId("invite-create"));
    await waitFor(() =>
      expect(screen.getByTestId("invite-link")).toHaveValue(inviteUrlA),
    );

    vi.useFakeTimers();
    await act(async () => {
      fireEvent.click(screen.getByTestId("invite-copy"));
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(vi.getTimerCount()).toBe(1);
    unmount();
    expect(vi.getTimerCount()).toBe(0);
  });
});
