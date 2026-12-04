import { render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { coreApi } from "@/core";
import { i18n } from "@/i18n";
import { useChatStore } from "@/store/chatStore";

import { SoundCloudPanel } from "./SoundCloudPanel";

function stubSource(source: string) {
  const fetchMock = vi.fn(async () => Response.json({ source }));
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

function installProxy() {
  const proxy = { baseUrl: "http://127.0.0.1:9", token: "proxy-token" };
  useChatStore.setState({ proxy });
  vi.spyOn(coreApi, "chatProxy").mockResolvedValue(proxy);
}

describe("SoundCloudPanel", () => {
  beforeEach(async () => {
    window.localStorage.clear();
    await i18n.changeLanguage("ru");
    useChatStore.setState({ proxy: null });
    installProxy();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("shows the public web catalogue status without key fields", async () => {
    stubSource("web");
    render(<SoundCloudPanel />);
    await waitFor(() =>
      expect(screen.getByRole("status")).toHaveTextContent(
        "Поиск работает · ключи не нужны",
      ),
    );
    expect(screen.queryByLabelText("Client ID")).toBeNull();
    expect(screen.queryByLabelText("Client Secret")).toBeNull();
    expect(screen.queryByRole("link")).toBeNull();
  });

  it("renders an unknown source from a newer server", async () => {
    stubSource("future");
    render(<SoundCloudPanel />);
    await waitFor(() =>
      expect(screen.getByRole("status")).toHaveTextContent(
        "Состояние поиска неизвестно",
      ),
    );
  });

  it("reports an older server without the settings endpoint", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(null, { status: 501 })));
    render(<SoundCloudPanel />);
    await waitFor(() =>
      expect(screen.getByRole("alert")).toHaveTextContent(
        "Обновите сервер RosTalk, чтобы включить поиск.",
      ),
    );
  });
});
