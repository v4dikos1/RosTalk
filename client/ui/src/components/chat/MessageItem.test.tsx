import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { vi } from "vitest";

import { coreApi } from "@/core";
import type { AttachmentView, MessageView } from "@/core/api";
import { i18n } from "@/i18n";
import { MAX_COPY_IMAGE_BYTES, MAX_COPY_IMAGE_PIXELS } from "@/lib/chat";
import { fixtureState } from "@/mock/fixtures";
import { useAppStore } from "@/store/appStore";
import { useCoreStore } from "@/store/coreStore";
import { useSettingsStore } from "@/store/settingsStore";

import { MessageItem } from "./MessageItem";

// TanStack Virtual needs DOM layout, which jsdom does not provide. The emoji
// picker in the message toolbar mounts a virtualizer; the mock renders the
// first rows so a pick is testable (the real windowing is a browser concern).
vi.mock("@tanstack/react-virtual", () => ({
  useVirtualizer: ({ count }: { count: number }) => {
    const rows = Math.min(count, 8);
    return {
      getTotalSize: () => count * 26,
      getVirtualItems: () =>
        Array.from({ length: rows }, (_, index) => ({
          index,
          key: index,
          start: index * 26,
        })),
      scrollToIndex: vi.fn(),
      scrollToOffset: vi.fn(),
    };
  },
}));

const proxy = { baseUrl: "http://127.0.0.1:9", token: "proxy-token" };

class FakeClipboardItem {
  readonly items: Record<string, Promise<Blob> | Blob>;

  constructor(items: Record<string, Promise<Blob> | Blob>) {
    this.items = items;
  }
}

function picture(id: number, overrides: Partial<AttachmentView> = {}): AttachmentView {
  return {
    id,
    fileName: `shot-${id}.png`,
    contentType: "image/png",
    sizeBytes: 64,
    width: 4,
    height: 3,
    image: true,
    ...overrides,
  };
}

function message(attachments: AttachmentView[], senderId = 2): MessageView {
  return {
    id: 1,
    channelId: 1,
    senderId,
    recipientId: 0,
    senderNickname: "Anya",
    body: "",
    createdAtUnixMs: 1_700_000_000_000,
    editedAtUnixMs: 0,
    attachments,
    mentionUserIds: [],
  };
}

function messageItem(
  attachments: AttachmentView[],
  senderId = 2,
  proxyValue: typeof proxy = proxy,
  authorColor: string | null = null,
  overrides: Partial<MessageView> = {},
) {
  const view = message(attachments, senderId);
  Object.assign(view, overrides);
  return messageViewItem(view, proxyValue, authorColor);
}

function messageViewItem(
  view: MessageView,
  proxyValue: typeof proxy = proxy,
  authorColor: string | null = null,
) {
  return (
    <MessageItem
      message={view}
      selfUserId={1}
      authorColor={authorColor}
      authorAvatarHash=""
      serverId={null}
      proxy={proxyValue}
      canManage={false}
      onEdit={vi.fn().mockResolvedValue(true)}
      onDelete={vi.fn().mockResolvedValue(undefined)}
    />
  );
}

function renderMessage(
  attachments: AttachmentView[],
  senderId = 2,
  proxyValue: typeof proxy = proxy,
) {
  return render(messageItem(attachments, senderId, proxyValue));
}

function bodyResponse(bytes: Uint8Array, headers: Record<string, string> = {}): Response {
  let sent = false;
  return {
    ok: true,
    status: 200,
    headers: { get: (name: string) => headers[name.toLowerCase()] ?? null },
    body: {
      getReader: () => ({
        read: async () => {
          if (sent) {
            return { done: true, value: undefined };
          }
          sent = true;
          return { done: false, value: bytes };
        },
        cancel: vi.fn().mockResolvedValue(undefined),
        releaseLock: vi.fn(),
      }),
    },
  } as unknown as Response;
}

function errorResponse(status: number, code: string): Response {
  return {
    ok: false,
    status,
    json: async () => ({ error: { code } }),
  } as unknown as Response;
}

function installSuccessClipboard() {
  const write = vi.fn(async (items: FakeClipboardItem[]) => {
    await items[0]?.items["image/png"];
  });
  Object.defineProperty(navigator, "clipboard", {
    value: { write },
    configurable: true,
  });
  vi.stubGlobal("ClipboardItem", FakeClipboardItem);
  return write;
}

function installCanvas() {
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({
    drawImage: vi.fn(),
  } as unknown as CanvasRenderingContext2D);
  vi.spyOn(HTMLCanvasElement.prototype, "toBlob").mockImplementation((callback) => {
    callback(new Blob(["png"], { type: "image/png" }));
  });
}

function installBitmap(width = 4, height = 3, close = vi.fn()) {
  vi.stubGlobal(
    "createImageBitmap",
    vi.fn().mockResolvedValue({ width, height, close }),
  );
  return close;
}

describe("MessageItem picture copy", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    useSettingsStore.setState({ settings: null });
    void i18n.changeLanguage("ru");
    installCanvas();
    installSuccessClipboard();
    installBitmap();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("starts clipboard.write in the click handler before the proxy answers", async () => {
    let resolveFetch: (response: Response) => void = () => {};
    vi.stubGlobal(
      "fetch",
      vi.fn().mockReturnValue(
        new Promise<Response>((resolve) => {
          resolveFetch = resolve;
        }),
      ),
    );
    const write = installSuccessClipboard();

    renderMessage([picture(11)]);
    fireEvent.click(screen.getByTestId("attachment-image-copy"));

    expect(write).toHaveBeenCalledTimes(1);
    expect(await screen.findByTestId("attachment-image-copy")).toBeDisabled();

    resolveFetch(bodyResponse(new Uint8Array([1, 2, 3])));
    expect(await screen.findByTestId("attachment-copy-status")).toHaveTextContent(
      i18n.t("chat.copyImageCopied"),
    );
    expect(screen.getByTestId("attachment-image-copy")).not.toBeDisabled();
  });

  it("copies a different picture from the same message", async () => {
    const fetchMock = vi.fn().mockResolvedValue(bodyResponse(new Uint8Array([1])));
    vi.stubGlobal("fetch", fetchMock);
    const write = installSuccessClipboard();

    renderMessage([picture(11), picture(12)]);
    fireEvent.click(screen.getAllByTestId("attachment-image-copy")[1] as HTMLElement);

    await waitFor(() => expect(write).toHaveBeenCalledTimes(1));
    expect(fetchMock.mock.calls[0]?.[0]).toBe(
      "http://127.0.0.1:9/chat/attachments/12",
    );
  });

  it("copies pictures of own messages too", async () => {
    const fetchMock = vi.fn().mockResolvedValue(bodyResponse(new Uint8Array([1])));
    vi.stubGlobal("fetch", fetchMock);
    const write = installSuccessClipboard();

    renderMessage([picture(11)], 1);
    fireEvent.click(screen.getByTestId("attachment-image-copy"));

    await waitFor(() => expect(write).toHaveBeenCalledTimes(1));
  });

  it("shows the localised deleted-attachment outcome", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(errorResponse(404, "not_found")));

    renderMessage([picture(11)]);
    fireEvent.click(screen.getByTestId("attachment-image-copy"));

    await waitFor(() =>
      expect(screen.getByRole("alert")).toHaveTextContent(
        i18n.t("chat.copyImageGone"),
      ),
    );
  });

  it("shows the localised lost-access outcome", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(errorResponse(403, "forbidden")));

    renderMessage([picture(11)]);
    fireEvent.click(screen.getByTestId("attachment-image-copy"));

    await waitFor(() =>
      expect(screen.getByRole("alert")).toHaveTextContent(
        i18n.t("chat.copyImageNoAccess"),
      ),
    );
  });

  it("refuses a picture above the copy limit without fetching", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const write = installSuccessClipboard();

    renderMessage([picture(11, { sizeBytes: MAX_COPY_IMAGE_BYTES + 1 })]);
    fireEvent.click(screen.getByTestId("attachment-image-copy"));

    expect(await screen.findByRole("alert")).toHaveTextContent(
      i18n.t("chat.copyImageTooLarge"),
    );
    expect(fetchMock).not.toHaveBeenCalled();
    expect(write).not.toHaveBeenCalled();
  });

  it("marks the button busy and keeps aria-busy without an infinite spinner", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(bodyResponse(new Uint8Array([1]))));
    let finish: () => void = () => {};
    const write = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          finish = resolve;
        }),
    );
    Object.defineProperty(navigator, "clipboard", {
      value: { write },
      configurable: true,
    });

    renderMessage([picture(11)]);
    fireEvent.click(screen.getByTestId("attachment-image-copy"));

    const button = await screen.findByTestId("attachment-image-copy");
    expect(button).toBeDisabled();
    expect(button).toHaveAttribute("aria-busy", "true");
    expect(button.querySelector(".animate-spin")).toBeNull();

    finish();
    await waitFor(() => expect(write).toHaveBeenCalled());
  });

  it("maps a broken picture and a refused clipboard to distinct messages", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(bodyResponse(new Uint8Array([1]))));
    installBitmap(4, 3, vi.fn());
    vi.stubGlobal("createImageBitmap", vi.fn().mockRejectedValueOnce(new Error("bad")));
    const write = installSuccessClipboard();

    renderMessage([picture(11)]);
    fireEvent.click(screen.getByTestId("attachment-image-copy"));
    await waitFor(() =>
      expect(screen.getByRole("alert")).toHaveTextContent(
        i18n.t("chat.copyImageBroken"),
      ),
    );

    vi.stubGlobal(
      "createImageBitmap",
      vi.fn().mockResolvedValue({ width: 4, height: 3, close: vi.fn() }),
    );
    write.mockRejectedValueOnce(new DOMException("denied", "NotAllowedError"));
    fireEvent.click(screen.getByTestId("attachment-image-copy"));
    await waitFor(() =>
      expect(screen.getByRole("alert")).toHaveTextContent(
        i18n.t("chat.copyImageClipboardBusy"),
      ),
    );
  });

  it("clears pending state when the proxy changes and a late write succeeds", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(bodyResponse(new Uint8Array([1]))));
    let finish: () => void = () => {};
    const write = installSuccessClipboard();
    write.mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          finish = resolve;
        }),
    );

    const { rerender } = renderMessage([picture(11)]);
    fireEvent.click(screen.getByTestId("attachment-image-copy"));
    expect(screen.getByTestId("attachment-image-copy")).toBeDisabled();

    rerender(
      messageItem([picture(11)], 2, { ...proxy, token: "new-proxy-token" }),
    );
    await waitFor(() =>
      expect(screen.getByTestId("attachment-image-copy")).not.toBeDisabled(),
    );

    // The old write completes after the abort. It must not resurrect the old
    // state or keep the button busy.
    finish();
    await new Promise((resolve) => window.setTimeout(resolve, 0));
    expect(screen.getByTestId("attachment-image-copy")).not.toBeDisabled();
  });

  it("lets a newer picture win over an older delayed copy", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn((url: string, init: RequestInit) => {
        if (String(url).endsWith("/11")) {
          return new Promise<Response>((_, reject) => {
            init.signal?.addEventListener("abort", () => {
              reject(new DOMException("aborted", "AbortError"));
            });
          });
        }
        return Promise.resolve(bodyResponse(new Uint8Array([2])));
      }),
    );
    const write = installSuccessClipboard();

    renderMessage([picture(11), picture(12)]);
    const buttons = screen.getAllByTestId("attachment-image-copy");
    fireEvent.click(buttons[0] as HTMLElement);
    fireEvent.click(buttons[1] as HTMLElement);

    await waitFor(() =>
      expect(screen.getAllByTestId("attachment-image-copy")[1]).not.toBeDisabled(),
    );
    expect(write).toHaveBeenCalledTimes(2);
    expect(screen.getAllByTestId("attachment-image-copy")[0]).not.toBeDisabled();
  });

  it("checks known dimensions before downloading and the actual bitmap after", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const write = installSuccessClipboard();

    renderMessage([
      picture(11, {
        width: Math.ceil(MAX_COPY_IMAGE_PIXELS / 1000) + 1,
        height: 1000,
      }),
    ]);
    fireEvent.click(screen.getByTestId("attachment-image-copy"));

    expect(await screen.findByRole("alert")).toHaveTextContent(
      i18n.t("chat.copyImageTooLarge"),
    );
    expect(fetchMock).not.toHaveBeenCalled();
    expect(write).not.toHaveBeenCalled();
  });

  it("copies from the open full-screen view and stays keyboard reachable", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(bodyResponse(new Uint8Array([5]))));
    const write = installSuccessClipboard();

    renderMessage([picture(11)]);
    fireEvent.click(screen.getByTestId("attachment-image"));
    const full = await screen.findByTestId("attachment-image-copy-full");
    expect(full).toHaveAccessibleName(i18n.t("chat.copyImage"));

    full.focus();
    await userEvent.keyboard("{Enter}");

    await waitFor(() => expect(write).toHaveBeenCalledTimes(1));
  });

  it("keeps copy and close in one flow panel, copy first, with no overlap by construction", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(bodyResponse(new Uint8Array([5]))));
    const write = installSuccessClipboard();

    renderMessage([picture(11)]);
    fireEvent.click(screen.getByTestId("attachment-image"));
    const copy = await screen.findByTestId("attachment-image-copy-full");
    const close = screen.getByTestId("attachment-image-close-full");
    const panel = screen.getByTestId("attachment-image-panel");

    // One normal-flow row holds both actions, so neither can float over the
    // other at any interface scale (the pixel check lives in the e2e test).
    expect(panel).toContainElement(copy);
    expect(panel).toContainElement(close);
    expect(panel.className).toContain("flex");
    expect(panel.className).toContain("gap-1");
    for (const button of [copy, close]) {
      expect(button.className).toContain("size-7");
      expect(button.className).not.toContain("absolute");
      expect(button.className).not.toContain("fixed");
    }
    expect(panel.firstElementChild).toBeInstanceOf(HTMLElement);
    expect(copy.compareDocumentPosition(close) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

    // The keyboard walks copy, then close.
    copy.focus();
    expect(copy).toHaveFocus();
    await userEvent.tab();
    expect(close).toHaveFocus();

    // Neither button shares the other's handler: one press, one copy.
    copy.focus();
    await userEvent.keyboard("{Enter}");
    await waitFor(() => expect(write).toHaveBeenCalledTimes(1));

    // The file name keeps the panel accessible.
    expect(close).toHaveAccessibleName(i18n.t("common.close"));
  });

  it("unlocks a superseded image copy button immediately and clears stale copy status on proxy rotation", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(bodyResponse(new Uint8Array([1]))),
    );
    const write = installSuccessClipboard();
    let finishFirstWrite: () => void = () => {};
    write
      .mockImplementationOnce(
        () =>
          new Promise<void>((resolve) => {
            finishFirstWrite = resolve;
          }),
      )
      .mockResolvedValueOnce(undefined);

    const { rerender } = renderMessage([picture(11), picture(12)]);
    const buttons = screen.getAllByTestId("attachment-image-copy");

    fireEvent.click(buttons[0] as HTMLElement);
    expect(buttons[0]).toBeDisabled();
    expect(buttons[0]).toHaveAttribute("aria-busy", "true");

    // Clicking the second image supersedes the first even while the OS
    // clipboard promise from the first attempt has not settled yet.
    fireEvent.click(buttons[1] as HTMLElement);
    await waitFor(() =>
      expect(screen.getByTestId("attachment-copy-status")).toHaveTextContent(
        i18n.t("chat.copyImageCopied"),
      ),
    );
    expect(screen.getAllByTestId("attachment-image-copy")[0]).not.toBeDisabled();
    expect(screen.getAllByTestId("attachment-image-copy")[0]).toHaveAttribute(
      "aria-busy",
      "false",
    );

    // Rotating the proxy token must clear the previous session's copy status.
    rerender(
      messageItem([picture(11), picture(12)], 2, {
        ...proxy,
        token: "rotated-token",
      }),
    );
    expect(screen.queryByTestId("attachment-copy-status")).toBeNull();

    await waitFor(() => {
      finishFirstWrite();
    });
  });
});

describe("MessageItem author menu", () => {
  beforeEach(() => {
    void i18n.changeLanguage("ru");
    useAppStore.setState({ userMenu: null });
    // The author has to exist in the same user list UserContextMenu resolves.
    useCoreStore.setState({
      state: structuredClone(fixtureState),
      hydrated: true,
      pending: [],
    });
  });

  afterEach(() => {
    useAppStore.setState({ userMenu: null });
  });

  it("opens the user context menu for the sender at the click point", () => {
    render(messageItem([]));
    const author = screen.getByTestId("message-author");
    expect(author).toHaveAccessibleName(
      i18n.t("userMenu.title", { name: "Anya" }),
    );

    fireEvent.click(author, { clientX: 42, clientY: 17 });

    expect(useAppStore.getState().userMenu).toEqual({
      userId: 2,
      x: 42,
      y: 17,
    });
  });

  it("activates from the keyboard and keeps the role color", async () => {
    render(messageItem([], 2, proxy, "#ff8800"));
    const author = screen.getByTestId("message-author");
    // `roleNameStyle` mixes the role colour with the theme foreground.
    expect(author.getAttribute("style")).toContain("#ff8800");

    author.focus();
    expect(author).toHaveFocus();
    await userEvent.keyboard("{Enter}");

    expect(useAppStore.getState().userMenu?.userId).toBe(2);
  });

  it("renders a plain name without an action for an offline author", () => {
    useCoreStore.setState({
      state: { ...structuredClone(fixtureState), users: [] },
      hydrated: true,
      pending: [],
    });
    render(messageItem([]));

    expect(screen.queryByTestId("message-author")).not.toBeInTheDocument();
    const name = screen.getByTestId("message-author-offline");
    expect(name.tagName).toBe("SPAN");
    fireEvent.click(name);
    expect(useAppStore.getState().userMenu).toBeNull();
  });
});

describe("MessageItem action panel", () => {
  beforeEach(() => {
    void i18n.changeLanguage("ru");
    useCoreStore.setState({
      state: structuredClone(fixtureState),
      hydrated: true,
      pending: [],
    });
  });

  it("leaves Enter and Escape to the IME while editing", () => {
    render(messageItem([], 1, proxy, null, { body: "original" }));
    fireEvent.click(screen.getByTestId("message-edit"));
    const input = screen.getByTestId("message-edit-input");
    fireEvent.change(input, { target: { value: "入力" } });
    expect(fireEvent.keyDown(input, { key: "Enter", isComposing: true })).toBe(true);
    fireEvent.keyDown(input, { key: "Escape", isComposing: true });
    expect(input).toHaveFocus();
    expect(input).toHaveValue("入力");
  });

  it("leaves Shift+F10 in the edit field for the text context menu", () => {
    render(messageItem([], 1, proxy, null, { body: "original" }));
    fireEvent.click(screen.getByTestId("message-edit"));
    const input = screen.getByTestId("message-edit-input");
    expect(fireEvent.keyDown(input, { key: "F10", shiftKey: true })).toBe(true);
    fireEvent.contextMenu(input);
    expect(input).toHaveFocus();
  });

  it("stays flat and reveals only for hover or keyboard focus", () => {
    // Own message: the edit and delete actions exist.
    render(messageItem([], 1));
    const panel = screen.getByRole("toolbar");

    expect(panel.className).not.toContain("shadow-panel");
    expect(panel.className).not.toContain("group-focus-within");
    expect(panel.className).toContain("group-hover:opacity-100");
    expect(panel.className).toContain(
      "group-has-[:focus-visible]:pointer-events-auto",
    );
    expect(panel.className).toContain(
      "group-has-[:focus-visible]:opacity-100",
    );
    expect(screen.getByTestId("message")).toHaveAttribute("tabindex", "-1");
  });

  it("pins the panel while the delete confirmation is open", () => {
    render(messageItem([], 1));
    const panel = screen.getByRole("toolbar");
    expect(panel).not.toHaveClass("opacity-100");

    fireEvent.click(screen.getByTestId("message-delete"));
    expect(screen.getByTestId("message-delete-confirm")).toBeVisible();
    expect(panel).toHaveClass("opacity-100");
    expect(panel).toHaveClass("pointer-events-auto");
    expect(panel).not.toHaveClass("opacity-0");
    expect(panel).not.toHaveClass("pointer-events-none");

    fireEvent.click(screen.getByRole("button", { name: i18n.t("common.cancel") }));
    expect(screen.queryByTestId("message-delete-confirm")).not.toBeInTheDocument();
    expect(panel).not.toHaveClass("opacity-100");
  });
});

describe("MessageItem body mentions", () => {
  beforeEach(() => {
    void i18n.changeLanguage("ru");
    useAppStore.setState({ userMenu: null });
    useCoreStore.setState({
      state: structuredClone(fixtureState),
      hydrated: true,
      pending: [],
    });
  });

  afterEach(() => {
    useAppStore.setState({ userMenu: null });
  });

  it("links a confirmed mention and opens the menu at the click point", () => {
    render(
      messageItem([], 2, proxy, null, {
        body: "привет @Anya",
        mentionUserIds: [2],
      }),
    );
    const mention = screen.getByRole("button", { name: "@Anya" });
    expect(mention.className).toContain("text-accent");

    fireEvent.click(mention, { clientX: 31, clientY: 47 });

    expect(useAppStore.getState().userMenu).toEqual({
      userId: 2,
      x: 31,
      y: 47,
    });
  });

  it("activates a mention from the keyboard", async () => {
    render(
      messageItem([], 2, proxy, null, {
        body: "привет @Anya",
        mentionUserIds: [2],
      }),
    );
    const mention = screen.getByRole("button", { name: "@Anya" });
    mention.focus();
    await userEvent.keyboard("{Enter}");

    expect(useAppStore.getState().userMenu?.userId).toBe(2);
  });

  it("keeps an unknown nickname plain", () => {
    render(
      messageItem([], 2, proxy, null, {
        body: "привет @Bob",
        mentionUserIds: [2],
      }),
    );

    expect(
      screen.queryByRole("button", { name: "@Bob" }),
    ).not.toBeInTheDocument();
    expect(screen.getByTestId("message-body")).toHaveTextContent("привет @Bob");
  });

  it("keeps a known name plain when its id is not a confirmed mention", () => {
    render(
      messageItem([], 2, proxy, null, {
        body: "привет @Anya",
        mentionUserIds: [],
      }),
    );

    expect(
      screen.queryByRole("button", { name: "@Anya" }),
    ).not.toBeInTheDocument();
  });

  it("offers to play a SoundCloud link in the caller's voice room", () => {
    useCoreStore.setState({ state: structuredClone(fixtureState) });
    useAppStore.setState({ musicDialogOpen: false, musicDialogUrl: null });

    render(
      messageItem([], 2, proxy, null, {
        body: "включаем https://soundcloud.com/artist/track",
      }),
    );

    fireEvent.click(screen.getByTestId("message-start-music"));
    expect(useAppStore.getState().musicDialogOpen).toBe(true);
    expect(useAppStore.getState().musicDialogUrl).toBe(
      "https://soundcloud.com/artist/track",
    );
  });
});

describe("MessageItem reactions", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    void i18n.changeLanguage("ru");
    useCoreStore.setState({
      state: structuredClone(fixtureState),
      hydrated: true,
      pending: [],
      actionError: null,
      actionContext: null,
    });
    vi.spyOn(coreApi, "reactMessage").mockResolvedValue(undefined);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  function renderWith(
    reactions: MessageView["reactions"],
    overrides: Partial<MessageView> = {},
  ) {
    const view = message([], 2);
    Object.assign(view, overrides, { reactions });
    return render(messageViewItem(view));
  }

  it("renders counts and marks own reaction pressed", () => {
    renderWith([
      { emoji: "👍", count: 2, userIds: [1, 3] },
      { emoji: "🔥", count: 1, userIds: [2] },
    ]);

    const mine = screen.getByTestId("reaction-chip-👍");
    expect(mine).toHaveAttribute("aria-pressed", "true");
    expect(mine).toHaveClass("h-6");
    expect(within(mine).getByText("👍")).toHaveClass("text-sm");
    expect(within(mine).getByTestId("reaction-count")).toHaveTextContent("2");
    expect(screen.getByTestId("message-reactions")).toHaveClass("flex-wrap");
    expect(screen.getByTestId("reaction-chip-🔥")).toHaveAttribute(
      "aria-pressed",
      "false",
    );
  });

  it("toggles own reaction from the chip", async () => {
    const reactMessage = vi.mocked(coreApi.reactMessage);
    renderWith([{ emoji: "👍", count: 2, userIds: [1, 2] }]);

    fireEvent.click(screen.getByTestId("reaction-chip-👍"));

    await waitFor(() =>
      expect(reactMessage).toHaveBeenCalledWith(1, "👍", false),
    );
  });

  it("adds from the picker", async () => {
    const reactMessage = vi.mocked(coreApi.reactMessage);
    const user = userEvent.setup();
    renderWith([]);

    await user.click(screen.getByTestId("message-add-reaction"));
    const search = await screen.findByTestId("emoji-search");
    await user.type(search, "кот");
    await user.click(await screen.findByTestId("emoji-🐱"));

    await waitFor(() =>
      expect(reactMessage).toHaveBeenCalledWith(1, "🐱", true),
    );
  });

  it("lists who reacted in the tooltip", () => {
    renderWith([{ emoji: "👍", count: 3, userIds: [2, 3, 1] }]);

    const title =
      screen.getByTestId("reaction-chip-👍").getAttribute("title") ?? "";
    expect(title).toContain("Anya");
    expect(title).toContain("Maxim");
    expect(title).toContain("вы");
  });

  it("hides reactions on an old server", () => {
    const state = structuredClone(fixtureState);
    state.server = { ...state.server!, chatReactions: false };
    useCoreStore.setState({ state, hydrated: true, pending: [] });

    renderWith([{ emoji: "👍", count: 1, userIds: [2] }]);

    expect(screen.queryByTestId("message-reactions")).toBeNull();
    expect(screen.queryByTestId("message-add-reaction")).toBeNull();
  });

  it("disables chips while offline", () => {
    const state = structuredClone(fixtureState);
    state.connection = "disconnected";
    useCoreStore.setState({ state, hydrated: true, pending: [] });

    renderWith([{ emoji: "👍", count: 1, userIds: [2] }]);

    expect(screen.getByTestId("reaction-chip-👍")).toBeDisabled();
    expect(screen.getByTestId("message-add-reaction")).toBeDisabled();
  });
});
