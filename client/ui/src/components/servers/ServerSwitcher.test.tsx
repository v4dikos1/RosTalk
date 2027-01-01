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

import { ServerSwitcher } from "./ServerSwitcher";

function bookmark(
  name: string,
  host: string,
  nickname = "Alex",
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

const fireside = bookmark("Очаг друзей", "192.168.0.13:7443");
const hedgehog = bookmark("Ёжик", "10.0.0.7:7443", "Марина");
const office = bookmark("Office", "office.example:7443");

function prepare(servers: ServerBookmark[], nickname = "Alex") {
  const state = structuredClone(fixtureState);
  state.servers = servers;
  state.activeServerId = servers[0]?.id ?? null;
  state.connection = servers.length === 0 ? "disconnected" : "connected";
  if (servers.length === 0) {
    state.server = null;
    state.permissions = null;
  }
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
    connectOpen: false,
    connectLink: null,
  });
}

async function openSwitcher() {
  const user = userEvent.setup();
  render(<ServerSwitcher />);
  await user.click(screen.getByTestId("server-switcher"));
  await screen.findByTestId("server-menu");
  const input = screen.getByTestId("server-search");
  expect(input).toHaveFocus();
  return user;
}

describe("ServerSwitcher", () => {
  beforeEach(async () => {
    await i18n.changeLanguage("ru");
  });

  it("searches saved servers by name and host without auto-connecting", async () => {
    prepare([fireside, hedgehog, office]);
    const connect = vi.spyOn(coreApi, "connect");
    const user = await openSwitcher();

    expect(screen.getAllByRole("option")).toHaveLength(3);
    expect(screen.getByTestId("server-list")).not.toHaveTextContent(
      "непрочитан",
    );

    const input = screen.getByTestId("server-search");
    await user.type(input, "ежик");
    expect(screen.getAllByRole("option")).toHaveLength(1);
    expect(screen.getByRole("option", { name: /Ёжик/ })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    expect(screen.queryByRole("option", { name: /Очаг друзей/ })).toBeNull();

    await user.clear(input);
    await user.type(input, "OFFICE.EXAMPLE");
    expect(screen.getAllByRole("option")).toHaveLength(1);
    expect(screen.getByRole("option", { name: /Office/ })).toBeInTheDocument();

    await user.clear(input);
    await user.type(input, "нет такого адреса");
    expect(screen.queryAllByRole("option")).toHaveLength(0);
    expect(screen.getByTestId("servers-no-match")).toHaveTextContent(
      "Серверы не найдены",
    );
    expect(connect).not.toHaveBeenCalled();

    await user.click(
      within(screen.getByTestId("servers-no-match")).getByRole("button", {
        name: "Очистить поиск",
      }),
    );
    expect(screen.getAllByRole("option")).toHaveLength(3);
    expect(input).toHaveValue("");
    expect(input).toHaveFocus();
    expect(connect).not.toHaveBeenCalled();
  });

  it("moves with the arrow keys and connects the highlighted server on Enter", async () => {
    prepare([fireside, hedgehog, office]);
    const connect = vi
      .spyOn(coreApi, "connect")
      .mockResolvedValue(structuredClone(fixtureState));
    const user = await openSwitcher();
    const input = screen.getByTestId("server-search");

    expect(screen.getByRole("option", { name: /Очаг друзей/ })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    await user.keyboard("{ArrowDown}");
    expect(screen.getByRole("option", { name: /Ёжик/ })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    expect(input).toHaveAttribute(
      "aria-activedescendant",
      `server-option-${hedgehog.id}`,
    );
    await user.keyboard("{End}");
    expect(screen.getByRole("option", { name: /Office/ })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    await user.keyboard("{ArrowDown}");
    expect(screen.getByRole("option", { name: /Очаг друзей/ })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    await user.keyboard("{ArrowUp}");
    expect(screen.getByRole("option", { name: /Office/ })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    await user.keyboard("{Home}");
    expect(connect).not.toHaveBeenCalled();

    await user.type(input, "office");
    expect(screen.getAllByRole("option")).toHaveLength(1);
    expect(connect).not.toHaveBeenCalled();
    await user.keyboard("{Enter}");

    await waitFor(() => expect(connect).toHaveBeenCalledTimes(1));
    expect(connect.mock.calls[0]?.[0]).toEqual({
      target: { mode: "link", link: office.link },
      nickname: "Alex",
    });
    await waitFor(() => expect(screen.queryByTestId("server-menu")).toBeNull());
  });

  it("uses the profile nickname when a saved server has none", async () => {
    prepare([bookmark("Без ника", "10.0.0.9:7443", "")], "Alex");
    const connect = vi
      .spyOn(coreApi, "connect")
      .mockResolvedValue(structuredClone(fixtureState));
    const user = await openSwitcher();
    await user.click(screen.getByRole("option", { name: /Без ника/ }));
    await waitFor(() => expect(connect).toHaveBeenCalledTimes(1));
    expect(connect.mock.calls[0]?.[0]).toMatchObject({ nickname: "Alex" });
  });

  it("clears a query with Escape before closing and returns focus to the trigger", async () => {
    prepare([fireside, hedgehog]);
    const user = await openSwitcher();
    const input = screen.getByTestId("server-search");
    await user.type(input, "друзей");
    expect(screen.getAllByRole("option")).toHaveLength(1);

    await user.keyboard("{Escape}");
    expect(screen.getByTestId("server-menu")).toBeInTheDocument();
    expect(input).toHaveValue("");
    expect(screen.getAllByRole("option")).toHaveLength(2);

    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByTestId("server-menu")).toBeNull());
    expect(screen.getByTestId("server-switcher")).toHaveFocus();
  });

  it("shows an empty state without saved servers and opens the connect dialog", async () => {
    prepare([]);
    const user = userEvent.setup();
    render(<ServerSwitcher />);
    await user.click(screen.getByTestId("server-switcher"));
    await screen.findByTestId("server-menu");
    expect(screen.getByTestId("servers-empty")).toHaveTextContent(
      "Сохранённых серверов нет",
    );
    expect(screen.queryByTestId("server-search")).toBeNull();
    expect(screen.getByTestId("server-add")).toHaveFocus();

    await user.click(screen.getByTestId("server-add"));
    expect(useAppStore.getState().connectOpen).toBe(true);
    expect(useAppStore.getState().connectLink).toBeNull();
    expect(screen.queryByTestId("server-menu")).toBeNull();
  });

  it("sends one connect request when a server is activated twice before it opens", async () => {
    prepare([fireside, hedgehog]);
    const connect = vi.spyOn(coreApi, "connect").mockReturnValue(
      new Promise(() => {
        // Keep the first activation pending so a second click can race it.
      }),
    );
    await openSwitcher();
    const option = screen.getByTestId(`server-option-${hedgehog.id}`);

    act(() => {
      option.click();
      option.click();
    });
    await waitFor(() => expect(connect).toHaveBeenCalledTimes(1));
    expect(connect).toHaveBeenCalledTimes(1);
  });

  it("sends one removeServer request when forget is confirmed twice while pending", async () => {
    prepare([fireside, hedgehog]);
    let resolveRemove: (servers: ServerBookmark[]) => void = () => {};
    const remove = vi.spyOn(coreApi, "removeServer").mockReturnValue(
      new Promise((resolve) => {
        resolveRemove = resolve;
      }),
    );
    const user = await openSwitcher();
    await user.click(
      screen.getByRole("button", { name: `Забыть ${fireside.name}` }),
    );
    const confirm = screen.getByTestId(`server-forget-confirm-${fireside.id}`);
    const button = within(confirm).getByRole("button", { name: "Забыть" });
    act(() => {
      button.click();
      button.click();
    });
    expect(remove).toHaveBeenCalledTimes(1);
    expect(remove).toHaveBeenCalledWith(fireside.id);

    await act(async () => {
      resolveRemove([hedgehog]);
    });
    await waitFor(() =>
      expect(screen.queryByTestId(`server-forget-confirm-${fireside.id}`)).toBeNull(),
    );
    expect(screen.getByTestId(`server-option-${hedgehog.id}`)).toHaveFocus();
  });

  it("allows retrying a forget after removeServer rejects", async () => {
    prepare([fireside, hedgehog]);
    const remove = vi
      .spyOn(coreApi, "removeServer")
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValueOnce([hedgehog]);
    const user = await openSwitcher();
    await user.click(
      screen.getByRole("button", { name: `Забыть ${fireside.name}` }),
    );
    await user.click(
      within(screen.getByTestId(`server-forget-confirm-${fireside.id}`)).getByRole(
        "button",
        { name: "Забыть" },
      ),
    );
    await waitFor(() => expect(remove).toHaveBeenCalledTimes(1));
    await waitFor(() =>
      expect(screen.queryByTestId(`server-forget-confirm-${fireside.id}`)).toBeNull(),
    );
    expect(screen.getByTestId(`server-option-${fireside.id}`)).toHaveFocus();

    await user.click(
      screen.getByRole("button", { name: `Забыть ${fireside.name}` }),
    );
    await user.click(
      within(screen.getByTestId(`server-forget-confirm-${fireside.id}`)).getByRole(
        "button",
        { name: "Забыть" },
      ),
    );
    await waitFor(() => expect(remove).toHaveBeenCalledTimes(2));
    await waitFor(() =>
      expect(screen.queryByTestId(`server-option-${fireside.id}`)).toBeNull(),
    );
  });

  it("does not duplicate a pending forget canceled and reopened before it resolves", async () => {
    prepare([fireside, hedgehog]);
    let resolveRemove: (servers: ServerBookmark[]) => void = () => {};
    const remove = vi.spyOn(coreApi, "removeServer").mockReturnValue(
      new Promise((resolve) => {
        resolveRemove = resolve;
      }),
    );
    const user = await openSwitcher();
    await user.click(
      screen.getByRole("button", { name: `Забыть ${fireside.name}` }),
    );
    await user.click(
      within(screen.getByTestId(`server-forget-confirm-${fireside.id}`)).getByRole(
        "button",
        { name: "Забыть" },
      ),
    );
    expect(remove).toHaveBeenCalledTimes(1);

    await user.keyboard("{Escape}");
    await waitFor(() =>
      expect(screen.queryByTestId(`server-forget-confirm-${fireside.id}`)).toBeNull(),
    );
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByTestId("server-menu")).toBeNull());
    await user.click(screen.getByTestId("server-switcher"));
    await screen.findByTestId("server-menu");
    await user.click(
      screen.getByRole("button", { name: `Забыть ${fireside.name}` }),
    );
    await user.click(
      within(screen.getByTestId(`server-forget-confirm-${fireside.id}`)).getByRole(
        "button",
        { name: "Забыть" },
      ),
    );
    expect(remove).toHaveBeenCalledTimes(1);

    await act(async () => {
      resolveRemove([hedgehog]);
    });
    await waitFor(() =>
      expect(screen.queryByTestId(`server-option-${fireside.id}`)).toBeNull(),
    );
    expect(screen.getByTestId(`server-option-${hedgehog.id}`)).toHaveFocus();
  });
});
