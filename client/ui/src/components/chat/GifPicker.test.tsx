import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { TooltipProvider } from "@/components/ui/tooltip";
import type { GifItem, GifPage } from "@/core/api";
import { i18n } from "@/i18n";
import { fixtureState } from "@/mock/fixtures";
import { useChatStore } from "@/store/chatStore";
import { useCoreStore } from "@/store/coreStore";

import { GifPicker } from "./GifPicker";
import { MessageComposer } from "./MessageComposer";
import type { ChatUploads } from "./useChatUploads";

// TanStack Virtual needs DOM layout, which jsdom does not provide; the mock
// keeps the emoji picker importable next to the composer.
vi.mock("@tanstack/react-virtual", () => ({
  useVirtualizer: ({ count }: { count: number }) => ({
    getTotalSize: () => count * 26,
    getVirtualItems: () => [],
    scrollToIndex: vi.fn(),
    scrollToOffset: vi.fn(),
  }),
}));

const items: GifItem[] = [
  { id: "g0", previewId: "p0", width: 96, height: 96, title: "Funny Cat" },
  { id: "g1", previewId: "p1", width: 96, height: 128, title: "Applause" },
  { id: "g2", previewId: "p2", width: 96, height: 96, title: "Slow nod" },
];

const page: GifPage = { items, next: null };

/** jsdom has no ResizeObserver; Radix Popper only needs the callbacks. */
class ResizeObserverStub {
  observe(): void {}
  unobserve(): void {}
  disconnect(): void {}
}

function uploads(addFiles = vi.fn()): ChatUploads {
  return {
    pending: [],
    uploading: false,
    readyIds: [],
    addFiles,
    remove: vi.fn(),
    clear: vi.fn(),
  };
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function gifBlob(): Response {
  return new Response(
    new Blob([new Uint8Array([0x47, 0x49, 0x46, 0x38, 0x39, 0x61])], {
      type: "image/gif",
    }),
    { status: 200 },
  );
}

interface ErrorBody {
  status: number;
  code: string;
  retryAfter?: number;
}

function errorResponse(error: ErrorBody): Response {
  return jsonResponse(
    {
      error: {
        code: error.code,
        ...(error.retryAfter === undefined
          ? {}
          : { retry_after: error.retryAfter }),
      },
    },
    error.status,
  );
}

/** Serves catalogue pages and media by URL, like the loopback proxy would. */
function stubGifFetch(
  answer: GifPage | ((url: string) => GifPage) = page,
  pageError: ErrorBody | null = null,
  mediaError: ErrorBody | null = null,
) {
  const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.includes("/gifs/media/")) {
      return mediaError ? errorResponse(mediaError) : gifBlob();
    }
    if (pageError) {
      return errorResponse(pageError);
    }
    return jsonResponse(typeof answer === "function" ? answer(url) : answer);
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

async function openPicker() {
  const user = userEvent.setup();
  const trigger = await screen.findByTestId("chat-gif");
  await user.click(trigger);
  return user;
}

function setGifEnabled(enabled: boolean) {
  const state = structuredClone(fixtureState);
  state.server = { ...state.server!, gifEnabled: enabled };
  useCoreStore.setState({
    state,
    hydrated: true,
    pending: [],
    actionError: null,
  });
}

beforeEach(async () => {
  await i18n.changeLanguage("ru");
  vi.stubGlobal("ResizeObserver", ResizeObserverStub);
  setGifEnabled(true);
  useChatStore.setState({
    proxy: { baseUrl: "http://127.0.0.1:9", token: "proxy-token" },
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  setGifEnabled(false);
});

describe("GifPicker", () => {
  it("sends one request for three fast keystrokes", async () => {
    const fetchMock = stubGifFetch();
    render(<GifPicker onSelect={vi.fn()} />);

    const user = await openPicker();
    await screen.findByTestId("gif-grid");
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(String(fetchMock.mock.calls[0]![0])).toContain(
      "/gifs/trending?locale=ru",
    );

    await user.type(screen.getByTestId("gif-search"), "кот");
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2), {
      timeout: 3000,
    });
    const searchUrl = String(fetchMock.mock.calls[1]![0]);
    expect(searchUrl).toContain("/gifs/search?");
    expect(searchUrl).toContain("q=%D0%BA%D0%BE%D1%82");
    expect(searchUrl).toContain("locale=ru");
    // The other two keystrokes were folded into the same pause.
    await new Promise((resolve) => setTimeout(resolve, 500));
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("shows trending for an empty query", async () => {
    const fetchMock = stubGifFetch();
    render(<GifPicker onSelect={vi.fn()} />);

    await openPicker();
    await screen.findByTestId("gif-grid");

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(String(fetchMock.mock.calls[0]![0])).toContain("/gifs/trending");
  });

  it("says so when nothing matches", async () => {
    stubGifFetch({ items: [], next: null });
    render(<GifPicker onSelect={vi.fn()} />);

    await openPicker();
    expect(await screen.findByTestId("gif-empty")).toHaveTextContent(
      "Ничего не найдено",
    );
    expect(screen.queryByTestId("gif-grid")).toBeNull();
  });

  it("reports a switched-off catalogue without offering a retry", async () => {
    stubGifFetch(page, { status: 409, code: "gif_not_configured" });
    render(<GifPicker onSelect={vi.fn()} />);

    await openPicker();
    expect(await screen.findByTestId("gif-error")).toHaveTextContent(
      "Каталог выключен",
    );
    expect(screen.queryByTestId("gif-retry")).toBeNull();
  });

  it("names the wait of a spent rate limit without offering a retry", async () => {
    stubGifFetch(page, {
      status: 429,
      code: "rate_limited",
      retryAfter: 9,
    });
    render(<GifPicker onSelect={vi.fn()} />);

    await openPicker();
    expect(await screen.findByTestId("gif-error")).toHaveTextContent(
      "Слишком много запросов. Подождите 9 с",
    );
    expect(screen.queryByTestId("gif-retry")).toBeNull();
  });

  it("keeps a generic line for a rate limit without a hint", async () => {
    stubGifFetch(page, { status: 429, code: "rate_limited" });
    render(<GifPicker onSelect={vi.fn()} />);

    await openPicker();
    expect(await screen.findByTestId("gif-error")).toHaveTextContent(
      "Лимит запросов исчерпан. Попробуйте позже",
    );
  });

  it("reports an unavailable provider without offering a retry", async () => {
    stubGifFetch(page, { status: 502, code: "gif_unavailable" });
    render(<GifPicker onSelect={vi.fn()} />);

    await openPicker();
    expect(await screen.findByTestId("gif-error")).toHaveTextContent(
      "Каталог недоступен",
    );
    expect(screen.queryByTestId("gif-retry")).toBeNull();
  });

  it("offers a retry after a network failure and recovers", async () => {
    const fetchMock = vi
      .fn()
      .mockRejectedValueOnce(new TypeError("fetch failed"))
      .mockImplementation(async (input: RequestInfo | URL) => {
        if (String(input).includes("/gifs/media/")) {
          return gifBlob();
        }
        return jsonResponse(page);
      });
    vi.stubGlobal("fetch", fetchMock);
    render(<GifPicker onSelect={vi.fn()} />);

    const user = await openPicker();
    expect(await screen.findByTestId("gif-error")).toHaveTextContent(
      "Каталог недоступен",
    );
    await user.click(screen.getByTestId("gif-retry"));
    expect(await screen.findByTestId("gif-grid")).toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("moves through the grid with the arrows and picks with Enter", async () => {
    stubGifFetch();
    const onSelect = vi.fn();
    render(<GifPicker onSelect={onSelect} />);

    const user = await openPicker();
    await screen.findByTestId("gif-grid");

    // The search field starts focused; ArrowDown enters the grid.
    await user.keyboard("{ArrowDown}");
    await waitFor(() =>
      expect(screen.getByTestId("gif-item-0")).toHaveFocus(),
    );
    await user.keyboard("{ArrowRight}");
    await waitFor(() =>
      expect(screen.getByTestId("gif-item-1")).toHaveFocus(),
    );
    await user.keyboard("{Enter}");
    await waitFor(() => expect(onSelect).toHaveBeenCalledTimes(1));
    const file = onSelect.mock.calls[0]![0] as File;
    expect(file.type).toBe("image/gif");
    expect(file.name).toBe("applause.gif");
  });

  it("puts a chosen GIF into the composer as an image/gif file", async () => {
    stubGifFetch();
    const addFiles = vi.fn();
    render(
      <TooltipProvider>
        <MessageComposer
          target={{ kind: "channel", channelId: 10 }}
          placeholder="Message"
          canSend
          canAttach
          uploads={uploads(addFiles)}
        />
      </TooltipProvider>,
    );

    const user = await openPicker();
    await screen.findByTestId("gif-grid");
    expect(screen.getByTestId("gif-attribution")).toHaveTextContent(
      "Powered by KLIPY",
    );

    await user.click(screen.getByTestId("gif-item-0"));
    await waitFor(() => expect(addFiles).toHaveBeenCalledTimes(1));
    const files = addFiles.mock.calls[0]![0] as File[];
    expect(files).toHaveLength(1);
    expect(files[0]!.type).toBe("image/gif");
    expect(files[0]!.name).toBe("funny-cat.gif");
    // The picker never sends the message by itself.
    expect(screen.queryByTestId("gif-picker")).toBeNull();
  });

  it("starts a clean trending page after a pick", async () => {
    const fetchMock = stubGifFetch();
    const onSelect = vi.fn();
    render(<GifPicker onSelect={onSelect} />);

    const user = await openPicker();
    await screen.findByTestId("gif-grid");
    const field = screen.getByTestId("gif-search") as HTMLInputElement;
    await user.type(field, "cat");
    await user.click(screen.getByTestId("gif-item-0"));
    await waitFor(() => expect(onSelect).toHaveBeenCalledTimes(1));
    expect(screen.queryByTestId("gif-picker")).toBeNull();

    // Reopening must not restore the old query or grid: `choose` runs the same
    // reset as the close handler.
    await user.click(screen.getByTestId("chat-gif"));
    await screen.findByTestId("gif-grid");
    expect((screen.getByTestId("gif-search") as HTMLInputElement).value).toBe(
      "",
    );
    await waitFor(() =>
      expect(
        fetchMock.mock.calls.filter((call) =>
          String(call[0]).includes("/gifs/trending"),
        ),
      ).toHaveLength(2),
    );
  });

  it("marks the item that is being fetched and reports a failed fetch", async () => {
    let release: (value: Response) => void = () => {};
    const fetchMock = vi.fn(
      (input: RequestInfo | URL) =>
        String(input).includes("/gifs/media/")
          ? new Promise<Response>((resolve) => {
              release = resolve;
            })
          : Promise.resolve(jsonResponse(page)),
    );
    vi.stubGlobal("fetch", fetchMock);
    const onSelect = vi.fn();
    render(<GifPicker onSelect={onSelect} />);

    const user = await openPicker();
    await screen.findByTestId("gif-grid");
    await user.click(screen.getByTestId("gif-item-0"));
    await waitFor(() =>
      expect(screen.getByTestId("gif-item-0")).toHaveAttribute(
        "aria-busy",
        "true",
      ),
    );
    release(
      new Response(new Blob([new Uint8Array([1])], { type: "image/gif" }), {
        status: 404,
      }),
    );
    expect(await screen.findByTestId("gif-select-error")).toHaveTextContent(
      "Список устарел, откройте GIF заново",
    );
    expect(onSelect).not.toHaveBeenCalled();
  });

  it.each<[ErrorBody, string]>([
    [{ status: 502, code: "gif_too_large" }, "GIF слишком тяжёлый для отправки"],
    [{ status: 404, code: "not_found" }, "Список устарел, откройте GIF заново"],
    [
      { status: 429, code: "rate_limited", retryAfter: 7 },
      "Слишком много запросов. Подождите 7 с",
    ],
    [
      { status: 504, code: "gif_timeout" },
      "Каталог не отвечает. Проверьте соединение и повторите",
    ],
  ])("explains a failed pick (%o)", async (mediaError, line) => {
    stubGifFetch(page, null, mediaError);
    const onSelect = vi.fn();
    render(<GifPicker onSelect={onSelect} />);

    const user = await openPicker();
    await screen.findByTestId("gif-grid");
    await user.click(screen.getByTestId("gif-item-0"));
    expect(await screen.findByTestId("gif-select-error")).toHaveTextContent(
      line,
    );
    expect(onSelect).not.toHaveBeenCalled();
  });

  it("turns a failed preview into a labelled tile", async () => {
    const fetchMock = stubGifFetch();
    render(<GifPicker onSelect={vi.fn()} />);

    await openPicker();
    await screen.findByTestId("gif-grid");
    expect(screen.getAllByTestId("gif-preview")).toHaveLength(3);

    fireEvent.error(screen.getAllByTestId("gif-preview")[0]!);

    const callsAfterLoad = fetchMock.mock.calls.length;
    const tile = await screen.findByTestId("gif-preview-failed");
    expect(tile).toHaveTextContent("Превью недоступно");
    // The broken image is replaced, not re-requested: the tile holds no <img>
    // at all, and the failure triggers no network call. (jsdom never loads an
    // <img src>, so asserting on the request alone would prove nothing — P40 L9.)
    expect(tile.querySelector("img")).toBeNull();
    expect(screen.getAllByTestId("gif-preview")).toHaveLength(2);
    expect(fetchMock.mock.calls).toHaveLength(callsAfterLoad);
  });
});
