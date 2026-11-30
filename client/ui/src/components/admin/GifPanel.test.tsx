import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { i18n } from "@/i18n";
import type { GifSettingsView } from "@/lib/gifs";
import { useChatStore } from "@/store/chatStore";

import { GifPanel } from "./GifPanel";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

interface FakeOptions {
  /** Answer for `PUT /gifs/key`; the default stores the key. */
  onPutKey?: (current: GifSettingsView) => Response;
}

/**
 * Fake server behind the loopback proxy. It keeps the view the real server
 * would return after each write, so the panel always reads a fresh state.
 */
function stubGifAdmin(initial: GifSettingsView, options: FakeOptions = {}) {
  let current = { ...initial };
  const fetchMock = vi.fn(
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? "GET";
      if (url.endsWith("/gifs/settings")) {
        if (method === "PUT") {
          const body = JSON.parse(String(init?.body ?? "{}")) as {
            enabled?: boolean;
          };
          current = { ...current, enabled: body.enabled === true };
        }
        return jsonResponse(current);
      }
      if (url.endsWith("/gifs/key")) {
        if (method === "PUT") {
          if (options.onPutKey) {
            return options.onPutKey(current);
          }
          current = {
            ...current,
            configured: true,
            source: "file",
            health: "ok",
          };
          return jsonResponse(current);
        }
        if (method === "DELETE") {
          current = {
            ...current,
            configured: false,
            source: "none",
            health: "unknown",
          };
          return new Response(null, { status: 204 });
        }
      }
      return jsonResponse({ error: { code: "not_found" } }, 404);
    },
  );
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

beforeEach(async () => {
  await i18n.changeLanguage("ru");
  useChatStore.setState({
    proxy: { baseUrl: "http://127.0.0.1:9", token: "proxy-token" },
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("GifPanel", () => {
  it("sends the key to PUT /gifs/key, clears the field and never keeps it", async () => {
    const fetchMock = stubGifAdmin({
      enabled: true,
      configured: false,
      source: "none",
      health: "unknown",
    });
    render(<GifPanel />);

    expect(await screen.findByTestId("gif-settings-status")).toHaveTextContent(
      "Ключ не задан",
    );
    const field = screen.getByTestId("gif-settings-key") as HTMLInputElement;
    expect(field).toHaveAttribute("type", "password");
    expect(field).toHaveAttribute("autocomplete", "off");

    await userEvent.type(field, "klipy-secret-key");
    await userEvent.click(screen.getByTestId("gif-settings-save"));

    await waitFor(() =>
      expect(screen.getByTestId("gif-settings-status")).toHaveTextContent(
        "Ключ сохранён",
      ),
    );
    const put = fetchMock.mock.calls.find(
      ([input, init]) =>
        String(input).endsWith("/gifs/key") && init?.method === "PUT",
    );
    expect(put).toBeDefined();
    expect(JSON.parse(String(put![1]!.body))).toEqual({
      key: "klipy-secret-key",
    });
    // The field is empty and the key is gone from the DOM.
    expect(field.value).toBe("");
    expect(screen.queryByDisplayValue("klipy-secret-key")).toBeNull();
    expect(document.body.innerHTML).not.toContain("klipy-secret-key");
    expect(screen.getByTestId("gif-settings-remove")).toBeInTheDocument();
  });

  it("shows the switch state and sends it to PUT /gifs/settings", async () => {
    const fetchMock = stubGifAdmin({
      enabled: false,
      configured: true,
      source: "file",
      health: "ok",
    });
    render(<GifPanel />);

    const toggle = await screen.findByTestId("gif-settings-enable");
    expect(toggle).toHaveAttribute("data-state", "unchecked");
    await userEvent.click(toggle);

    await waitFor(() =>
      expect(screen.getByTestId("gif-settings-enable")).toHaveAttribute(
        "data-state",
        "checked",
      ),
    );
    const put = fetchMock.mock.calls.find(
      ([input, init]) =>
        String(input).endsWith("/gifs/settings") && init?.method === "PUT",
    );
    expect(JSON.parse(String(put![1]!.body))).toEqual({ enabled: true });
  });

  it("locks the key controls while the environment manages the key", async () => {
    stubGifAdmin({
      enabled: true,
      configured: true,
      source: "env",
      health: "ok",
    });
    render(<GifPanel />);

    const field = await screen.findByTestId("gif-settings-key");
    expect(field).toBeDisabled();
    expect(screen.getByTestId("gif-settings-save")).toBeDisabled();
    expect(screen.queryByTestId("gif-settings-remove")).toBeNull();
    expect(screen.getByTestId("gif-settings-source")).toHaveTextContent(
      "ROSTALK_GIF_API_KEY",
    );
    expect(
      screen.getByText(/Чтобы сменить или удалить его/),
    ).toBeInTheDocument();
  });

  it("reports an old server that does not know the catalogue", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => jsonResponse({ error: { code: "not_found" } }, 404)),
    );
    render(<GifPanel />);

    expect(await screen.findByTestId("gif-settings-unsupported")).toHaveTextContent(
      "Этот сервер не поддерживает каталог GIF",
    );
    expect(screen.queryByTestId("gif-settings-key")).toBeNull();
  });

  it("shows a rejected key next to the field", async () => {
    stubGifAdmin(
      { enabled: true, configured: false, source: "none", health: "unknown" },
      {
        onPutKey: () =>
          jsonResponse({ error: { code: "key_rejected" } }, 400),
      },
    );
    render(<GifPanel />);

    const field = await screen.findByTestId("gif-settings-key");
    await userEvent.type(field, "wrong-key");
    await userEvent.click(screen.getByTestId("gif-settings-save"));

    expect(await screen.findByTestId("gif-settings-error")).toHaveTextContent(
      "Сервер отклонил ключ",
    );
    // The field keeps the text so it can be corrected.
    expect((field as HTMLInputElement).value).toBe("wrong-key");
  });

  it("shows a spent limit when saving the key", async () => {
    stubGifAdmin(
      { enabled: true, configured: false, source: "none", health: "unknown" },
      {
        onPutKey: () =>
          jsonResponse({ error: { code: "rate_limited" } }, 429),
      },
    );
    render(<GifPanel />);

    const field = await screen.findByTestId("gif-settings-key");
    await userEvent.type(field, "some-key");
    await userEvent.click(screen.getByTestId("gif-settings-save"));

    expect(await screen.findByTestId("gif-settings-error")).toHaveTextContent(
      "Лимит запросов исчерпан. Попробуйте позже",
    );
  });

  it("shows the provider health when the key is rejected", async () => {
    stubGifAdmin({
      enabled: true,
      configured: true,
      source: "file",
      health: "key_rejected",
    });
    render(<GifPanel />);

    expect(await screen.findByTestId("gif-settings-health")).toHaveTextContent(
      "Сервер отклонил ключ",
    );
  });

  it("removes the key only after a confirmation", async () => {
    const fetchMock = stubGifAdmin({
      enabled: true,
      configured: true,
      source: "file",
      health: "ok",
    });
    render(<GifPanel />);

    await userEvent.click(await screen.findByTestId("gif-settings-remove"));
    expect(fetchMock).not.toHaveBeenCalledWith(
      expect.stringContaining("/gifs/key"),
      expect.objectContaining({ method: "DELETE" }),
    );
    expect(screen.getByTestId("gif-settings-remove-confirm")).toBeInTheDocument();

    await userEvent.click(screen.getByTestId("gif-settings-remove-confirm"));
    await waitFor(() =>
      expect(screen.getByTestId("gif-settings-status")).toHaveTextContent(
        "Ключ не задан",
      ),
    );
    expect(fetchMock).toHaveBeenCalledWith(
      expect.stringContaining("/gifs/key"),
      expect.objectContaining({ method: "DELETE" }),
    );
  });
});
