import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { MusicCookiesView } from "@/lib/musicCookiesAdmin";
import { i18n } from "@/i18n";
import { useChatStore } from "@/store/chatStore";

import { MusicCookiesPanel } from "./MusicCookiesPanel";

function stubAdmin(initial: MusicCookiesView) {
  let current = { ...initial };
  const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
    switch (init?.method) {
      case "PUT":
        current = { configured: true, source: "file" };
        break;
      case "DELETE":
        current = { configured: false, source: "none" };
        return { ok: true, status: 204, json: async () => ({}) } as Response;
      default:
        break;
    }
    return {
      ok: true,
      status: 200,
      json: async () => ({ ...current }),
    } as Response;
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

function installProxy() {
  useChatStore.setState({
    proxy: { baseUrl: "http://127.0.0.1:9", token: "proxy-token" },
  });
}

describe("MusicCookiesPanel", () => {
  beforeEach(async () => {
    window.localStorage.clear();
    await i18n.changeLanguage("ru");
    useChatStore.setState({ proxy: null });
    installProxy();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("reports an unconfigured server", async () => {
    stubAdmin({ configured: false, source: "none" });
    render(<MusicCookiesPanel />);
    await waitFor(() =>
      expect(screen.getByTestId("music-cookies-status")).toHaveTextContent(
        "Куки не загружены",
      ),
    );
  });

  it("uploads a chosen cookies.txt and only reports its presence", async () => {
    const fetchMock = stubAdmin({ configured: false, source: "none" });
    render(<MusicCookiesPanel />);
    await waitFor(() =>
      expect(screen.getByTestId("music-cookies-status")).toHaveTextContent(
        "Куки не загружены",
      ),
    );

    const file = new File(
      ["# Netscape HTTP Cookie File\n.example.test\tTRUE\t/\tTRUE\t1\tSID\tsecret\n"],
      "cookies.txt",
      { type: "text/plain" },
    );
    await userEvent.upload(screen.getByTestId("music-cookies-file"), file);
    await userEvent.click(screen.getByTestId("music-cookies-save"));

    await waitFor(() =>
      expect(screen.getByTestId("music-cookies-status")).toHaveTextContent(
        "Куки загружены",
      ),
    );
    const put = fetchMock.mock.calls.find(([, init]) => init?.method === "PUT");
    expect(put).toBeDefined();
    expect(String(put?.[1]?.body)).toContain("Netscape");
    // The stored file is never read back into the form.
    expect(screen.queryByTestId("music-cookies-chosen")).toBeNull();
  });

  it("removes the stored cookies after a confirmation", async () => {
    const fetchMock = stubAdmin({ configured: true, source: "file" });
    render(<MusicCookiesPanel />);
    await waitFor(() =>
      expect(screen.getByTestId("music-cookies-status")).toHaveTextContent(
        "Куки загружены",
      ),
    );

    await userEvent.click(screen.getByTestId("music-cookies-delete"));
    await userEvent.click(screen.getByTestId("music-cookies-delete-confirm"));

    await waitFor(() =>
      expect(screen.getByTestId("music-cookies-status")).toHaveTextContent(
        "Куки не загружены",
      ),
    );
    expect(
      fetchMock.mock.calls.some(([, init]) => init?.method === "DELETE"),
    ).toBe(true);
  });
});
