import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { coreApi } from "@/core";
import type { ServerBookmark } from "@/core/api";
import { i18n } from "@/i18n";
import { fixtureSettings, fixtureState } from "@/mock/fixtures";
import { useAppStore } from "@/store/appStore";
import { useCoreStore } from "@/store/coreStore";
import { useSettingsStore } from "@/store/settingsStore";

import { ServerSettingsDialog } from "./ServerSettingsDialog";
import { ServerSwitcher } from "./ServerSwitcher";

function bookmark(
  name: string,
  nickname = "Alex",
  host = "10.0.0.2:7443",
): ServerBookmark {
  return {
    id: host,
    name,
    host,
    fingerprint: "fixture-fingerprint",
    mode: "pinned",
    login: "invite",
    nickname,
    serverId: "fixture-server",
    lastConnectedUnixMs: Date.now() - 2 * 60 * 60 * 1000,
    link: `rostalk://join?host=${host}&fp=fixture-fingerprint`,
  };
}

const first = bookmark("Сервер А", "Alex", "10.0.0.1:7443");
const second = bookmark("Сервер Б", "Марина", "10.0.0.2:7443");

function prepare(servers: ServerBookmark[], admin = true, nickname = "Alex") {
  const state = structuredClone(fixtureState);
  state.servers = servers;
  state.activeServerId = servers[0]?.id ?? null;
  state.connection = servers.length === 0 ? "disconnected" : "connected";
  state.server = servers.length === 0 ? null : state.server;
  state.permissions = admin
    ? state.permissions
    : {
        server: [],
        channels: [],
      };
  useCoreStore.setState({
    state,
    hydrated: true,
    pending: [],
    actionError: null,
  });
  useSettingsStore.setState({
    settings: { ...structuredClone(fixtureSettings), nickname },
    loaded: true,
    error: null,
  });
  useAppStore.setState({
    ...useAppStore.getInitialState(),
    serverListOpen: false,
    serverSettingsOpen: false,
    serverMenu: null,
    connectOpen: false,
    connectLink: null,
  });
}

describe("Server chrome regressions", () => {
  beforeEach(async () => {
    await i18n.changeLanguage("ru");
  });

  it("drops an unconfirmed forget when the saved-server list is reopened", async () => {
    const user = userEvent.setup();
    prepare([first, second]);
    render(<ServerSwitcher />);

    await user.click(screen.getByTestId("server-switcher"));
    await screen.findByTestId("server-menu");
    await user.click(
      screen.getByRole("button", { name: `Забыть ${first.name}` }),
    );
    expect(
      screen.getByTestId(`server-forget-confirm-${first.id}`),
    ).toBeInTheDocument();

    // Close and reopen through the switcher trigger, then confirm the old
    // destructive prompt is not still armed.
    await user.click(screen.getByTestId("server-switcher"));
    await waitFor(() => expect(screen.queryByTestId("server-menu")).toBeNull());
    await user.click(screen.getByTestId("server-switcher"));
    await screen.findByTestId("server-menu");
    expect(
      screen.queryByTestId(`server-forget-confirm-${first.id}`),
    ).toBeNull();
  });

  it("switches to a saved server with that server's nickname", async () => {
    const user = userEvent.setup();
    prepare([first, second], true, "Alex");
    const connect = vi
      .spyOn(coreApi, "connect")
      .mockResolvedValue(structuredClone(fixtureState));
    render(<ServerSwitcher />);

    await user.click(screen.getByTestId("server-switcher"));
    await screen.findByTestId("server-menu");
    await user.click(screen.getByText(second.name));

    await waitFor(() => expect(connect).toHaveBeenCalledTimes(1));
    expect(connect.mock.calls[0]?.[0]).toMatchObject({
      target: { mode: "link", link: second.link },
      nickname: second.nickname,
    });
  });

  it("shows the localized forget action instead of a raw placeholder", async () => {
    const user = userEvent.setup();
    prepare([first, second]);
    render(<ServerSwitcher />);

    await user.click(screen.getByTestId("server-switcher"));
    await screen.findByTestId("server-menu");
    await user.click(
      screen.getByRole("button", { name: `Забыть ${first.name}` }),
    );
    const confirm = screen.getByTestId(`server-forget-confirm-${first.id}`);
    expect(confirm).not.toHaveTextContent("{{");
    expect(
      within(confirm).getByRole("button", { name: "Забыть" }),
    ).toBeInTheDocument();
  });

  it("moves focus to a remaining saved server after forgetting one", async () => {
    const user = userEvent.setup();
    prepare([first, second]);
    vi.spyOn(coreApi, "removeServer").mockResolvedValue([second]);
    render(<ServerSwitcher />);

    await user.click(screen.getByTestId("server-switcher"));
    await screen.findByTestId("server-menu");
    await user.click(
      screen.getByRole("button", { name: `Забыть ${first.name}` }),
    );
    const confirm = screen.getByTestId(`server-forget-confirm-${first.id}`);
    await user.click(within(confirm).getAllByRole("button")[0]!);

    await waitFor(() =>
      expect(screen.queryByText(first.name)).not.toBeInTheDocument(),
    );
    expect(screen.getByText(second.name).closest("button")).toHaveFocus();
  });

  it("closes server settings when the server session ends", async () => {
    prepare([first]);
    useAppStore.setState({ serverSettingsOpen: true });
    render(<ServerSettingsDialog />);
    expect(screen.getByTestId("server-settings-dialog")).toBeInTheDocument();

    act(() => {
      useCoreStore.setState({
        state: {
          ...structuredClone(fixtureState),
          connection: "disconnected",
          server: null,
          roles: [],
          channels: [],
          users: [],
          members: [],
          unread: [],
          permissions: null,
          activeServerId: null,
          servers: [first],
        },
      });
    });

    await waitFor(() =>
      expect(screen.queryByTestId("server-settings-dialog")).toBeNull(),
    );
    expect(useAppStore.getState().serverSettingsOpen).toBe(false);
  });
});
