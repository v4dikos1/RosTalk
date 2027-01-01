import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState, type ReactElement } from "react";

import { TooltipProvider } from "@/components/ui/tooltip";
import { coreApi } from "@/core";
import type { ChatTarget, MessageView, UserView } from "@/core/api";
import { fixtureMessages } from "@/mock/chatFixtures";
import { fixtureState } from "@/mock/fixtures";
import { useChatStore } from "@/store/chatStore";
import { useCoreStore } from "@/store/coreStore";

import { MessageComposer } from "./MessageComposer";
import type { ChatUploads } from "./useChatUploads";

// TanStack Virtual needs DOM layout, which jsdom does not provide. The mock
// renders the first rows so the grid is testable; the real windowing is
// asserted by the Playwright spec against a browser.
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

function renderComposer(ui: ReactElement) {
  return render(<TooltipProvider>{ui}</TooltipProvider>);
}

function uploads(overrides: Partial<ChatUploads> = {}): ChatUploads {
  return {
    pending: [],
    uploading: false,
    readyIds: [],
    addFiles: vi.fn(),
    remove: vi.fn(),
    clear: vi.fn(),
    ...overrides,
  };
}

const target = { kind: "channel" as const, channelId: 10 };

/** The server flag decides whether the composer even draws the picker. */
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

/** Anya, a nickname with a space, and a Cyrillic one, all online fixtures. */
const people: UserView[] = [
  { ...fixtureState.users[1]!, id: 2, nickname: "Anya" },
  { ...fixtureState.users[2]!, id: 3, nickname: "Anna Maria" },
  { ...fixtureState.users[3]!, id: 4, nickname: "Анна Мария" },
];

describe("MessageComposer", () => {
  beforeEach(() => setGifEnabled(false));

  it("leaves Enter to the IME while the user confirms a candidate", () => {
    const send = vi.spyOn(coreApi, "sendMessage").mockResolvedValue(undefined);
    renderComposer(
      <MessageComposer target={target} placeholder="Message" canSend canAttach uploads={uploads()} />,
    );
    const input = screen.getByTestId("chat-input");
    fireEvent.change(input, { target: { value: "東京" } });
    fireEvent.keyDown(input, { key: "Enter", isComposing: true });
    fireEvent.keyDown(input, { key: "Enter", keyCode: 229 });
    expect(send.mock.calls.length).toBe(0);
    expect(input).toHaveValue("東京");
  });

  it("keeps edits made while waiting for send confirmation", async () => {
    let resolve!: () => void;
    const request = new Promise<void>((done) => { resolve = done; });
    const send = vi.spyOn(coreApi, "sendMessage").mockReturnValue(request);
    renderComposer(
      <MessageComposer target={target} placeholder="Message" canSend canAttach uploads={uploads()} />,
    );
    const input = screen.getByTestId("chat-input");
    fireEvent.change(input, { target: { value: "first" } });
    fireEvent.keyDown(input, { key: "Enter" });
    fireEvent.keyDown(input, { key: "Enter" });
    fireEvent.change(input, { target: { value: "second" } });
    await act(async () => resolve());
    expect(send).toHaveBeenCalledTimes(1);
    expect(input).toHaveValue("second");
    expect(screen.getByTestId("chat-send")).toBeEnabled();
  });

  it("respects the field limit when inserting an emoji from the picker", async () => {
    const user = userEvent.setup();
    renderComposer(
      <MessageComposer target={target} placeholder="Message" canSend canAttach uploads={uploads()} />,
    );
    const input = screen.getByTestId("chat-input") as HTMLTextAreaElement;
    fireEvent.change(input, { target: { value: "a".repeat(4000) } });
    await user.click(screen.getByTestId("chat-emoji"));
    await user.click(await screen.findByTestId("emoji-😀"));
    expect(input.value.length).toBe(4000);
    input.setSelectionRange(3998, 4000);
    await user.click(screen.getByTestId("chat-emoji"));
    await user.click(await screen.findByTestId("emoji-😀"));
    expect(input.value.endsWith("😀")).toBe(true);
    expect(input.value.length).toBe(4000);
  });

  it("sends on Enter and keeps Shift+Enter as a line break", async () => {
    const user = userEvent.setup();
    const state = uploads();
    renderComposer(
      <MessageComposer
        target={target}
        placeholder="Message"
        canSend
        canAttach
        uploads={state}
      />,
    );

    const input = screen.getByTestId("chat-input");
    await user.click(input);
    await user.keyboard("hello");
    await user.keyboard("{Shift>}{Enter}{/Shift}");
    expect((input as HTMLTextAreaElement).value).toBe("hello\n");

    await user.keyboard("world{Enter}");
    // The fixture adapter accepts the send; the draft and attachments clear.
    expect((input as HTMLTextAreaElement).value).toBe("");
    expect(state.clear).toHaveBeenCalled();
  });

  it("does not submit an empty draft", async () => {
    const user = userEvent.setup();
    const state = uploads();
    renderComposer(
      <MessageComposer
        target={target}
        placeholder="Message"
        canSend
        canAttach
        uploads={state}
      />,
    );
    await user.click(screen.getByTestId("chat-input"));
    await user.keyboard("{Enter}");
    expect(state.clear).not.toHaveBeenCalled();
  });

  it("sends the original message id and clears the reply after sending", async () => {
    const user = userEvent.setup();
    const original = fixtureMessages[2]!;
    const clearReply = vi.fn();
    const send = vi.spyOn(coreApi, "sendMessage").mockResolvedValue(undefined);
    try {
      renderComposer(
        <MessageComposer
          target={target}
          placeholder="Message"
          canSend
          canAttach
          uploads={uploads()}
          replyTo={original}
          onClearReply={clearReply}
        />,
      );

      expect(screen.getByTestId("reply-draft")).toHaveTextContent(original.senderNickname);
      expect(screen.getByTestId("chat-input")).toHaveFocus();
      await user.keyboard("Thanks{Enter}");

      expect(send).toHaveBeenCalledWith(target, "Thanks", [], original.id);
      expect(clearReply).toHaveBeenCalledWith(original.id);
    } finally {
      send.mockRestore();
    }
  });

  it("disables writing when the channel does not allow it", () => {
    renderComposer(
      <MessageComposer
        target={target}
        placeholder="Message"
        canSend={false}
        canAttach={false}
        uploads={uploads()}
      />,
    );
    expect(screen.getByTestId("chat-input")).toBeDisabled();
    expect(screen.getByTestId("chat-send")).toBeDisabled();
    expect(screen.getByTestId("chat-attach")).toBeDisabled();
  });

  it("shows upload progress and a readable size error", () => {
    const state = uploads({
      pending: [
        {
          localId: 1,
          id: null,
          name: "photo.png",
          size: 1200,
          image: true,
          progress: 0.5,
          previewUrl: null,
          error: null,
        },
        {
          localId: 2,
          id: null,
          name: "huge.bin",
          size: 20_000_000,
          image: false,
          progress: 0,
          previewUrl: null,
          error: "tooLarge",
        },
      ],
    });
    renderComposer(
      <MessageComposer
        target={target}
        placeholder="Message"
        canSend
        canAttach
        uploads={state}
      />,
    );
    expect(screen.getByTestId("upload-queue")).toBeInTheDocument();
    expect(screen.getByText("50%")).toBeInTheDocument();
    expect(
      screen.getByText("Файл больше разрешённого размера"),
    ).toBeInTheDocument();
  });

  it("swaps a broken preview for the fallback tile", () => {
    const state = uploads({
      pending: [
        {
          localId: 1,
          id: null,
          name: "photo.png",
          size: 1200,
          image: true,
          progress: 1,
          previewUrl: "blob:photo",
          error: null,
        },
      ],
    });
    renderComposer(
      <MessageComposer
        target={target}
        placeholder="Message"
        canSend
        canAttach
        uploads={state}
      />,
    );

    fireEvent.error(screen.getByAltText("photo.png"));

    expect(screen.queryByAltText("photo.png")).not.toBeInTheDocument();
    expect(screen.getByTestId("upload-thumb-fallback")).toBeInTheDocument();
  });

  it("removes an attachment from its close button", async () => {
    const user = userEvent.setup();
    const state = uploads({
      pending: [
        {
          localId: 7,
          id: 42,
          name: "photo.png",
          size: 712,
          image: true,
          progress: 1,
          previewUrl: null,
          error: null,
        },
      ],
    });
    renderComposer(
      <MessageComposer
        target={target}
        placeholder="Message"
        canSend
        canAttach
        uploads={state}
      />,
    );

    await user.click(screen.getByRole("button", { name: "Отмена" }));

    expect(state.remove).toHaveBeenCalledWith(7);
  });

  it("does not intercept pasted images or call addFiles when attaching is disallowed", () => {
    const state = uploads();
    renderComposer(
      <MessageComposer
        target={target}
        placeholder="Message"
        canSend
        canAttach={false}
        uploads={state}
      />,
    );

    const input = screen.getByTestId("chat-input");
    const image = new File(["png"], "clip.png", { type: "image/png" });
    const event = new Event("paste", { bubbles: true, cancelable: true });
    Object.defineProperty(event, "clipboardData", {
      value: { files: [image] },
    });

    const notCancelled = input.dispatchEvent(event);
    expect(notCancelled).toBe(true);
    expect(event.defaultPrevented).toBe(false);
    expect(state.addFiles).not.toHaveBeenCalled();
  });

  it("renders manual retry and bulk recovery controls for failed uploads without auto-sending", async () => {
    const user = userEvent.setup();
    const send = vi.spyOn(coreApi, "sendMessage").mockResolvedValue(undefined);
    const retry = vi.fn();
    const retryAllFailed = vi.fn();
    const removeAllFailed = vi.fn();
    const state = uploads({
      pending: [
        {
          localId: 10,
          id: null,
          name: "shot.png",
          size: 4096,
          image: true,
          progress: 0,
          previewUrl: null,
          error: "network",
          retryable: true,
        },
        {
          localId: 11,
          id: null,
          name: "huge.zip",
          size: 30_000_000,
          image: false,
          progress: 0,
          previewUrl: null,
          error: "tooLarge",
          retryable: false,
        },
      ],
      retry,
      retryAllFailed,
      removeAllFailed,
    });
    try {
      renderComposer(
        <MessageComposer
          target={target}
          placeholder="Message"
          canSend
          canAttach
          uploads={state}
        />,
      );

      expect(screen.getByTestId("upload-queue-summary")).toHaveTextContent(
        "Не загружено: 2",
      );
      // Only the retryable network error gets an inline retry button; oversize does not.
      const retryButtons = screen.getAllByTestId("upload-retry");
      expect(retryButtons).toHaveLength(1);
      retryButtons[0]!.focus();
      await user.keyboard("{Enter}");
      expect(retry).toHaveBeenCalledWith(10);

      await user.click(screen.getByTestId("upload-retry-all"));
      expect(retryAllFailed).toHaveBeenCalledTimes(1);

      await user.click(screen.getByTestId("upload-clear-failed"));
      expect(removeAllFailed).toHaveBeenCalledTimes(1);
      expect(screen.getByTestId("chat-input")).toHaveFocus();
      expect(send).not.toHaveBeenCalled();
    } finally {
      send.mockRestore();
    }
  });

  it("disables per-chip and bulk retry controls when all 10 attachment slots are occupied until space is freed", async () => {
    const user = userEvent.setup();
    const retry = vi.fn();
    const retryAllFailed = vi.fn();
    const remove = vi.fn();
    const removeAllFailed = vi.fn();
    const activeItems = Array.from({ length: 10 }, (_, index) => ({
      localId: index + 1,
      id: index < 6 ? 100 + index : null,
      name: index < 6 ? `ready-${index}.png` : `uploading-${index}.png`,
      size: 1024,
      image: true,
      progress: index < 6 ? 1 : 0.4,
      previewUrl: null,
      error: null,
    }));
    const failedItems = [
      {
        localId: 11,
        id: null,
        name: "retry-1.png",
        size: 2048,
        image: true,
        progress: 0,
        previewUrl: null,
        error: "network",
        retryable: true,
      },
      {
        localId: 12,
        id: null,
        name: "retry-2.png",
        size: 2048,
        image: true,
        progress: 0,
        previewUrl: null,
        error: "timeout",
        retryable: true,
      },
      {
        localId: 13,
        id: null,
        name: "huge.zip",
        size: 30_000_000,
        image: false,
        progress: 0,
        previewUrl: null,
        error: "tooLarge",
        retryable: false,
      },
    ];

    const fullQueue = uploads({
      pending: [...activeItems, ...failedItems],
      uploading: true,
      readyIds: activeItems.slice(0, 6).map((item) => item.id as number),
      remove,
      retry,
      retryAllFailed,
      removeAllFailed,
    });

    const { rerender } = renderComposer(
      <MessageComposer
        target={target}
        placeholder="Message"
        canSend
        canAttach
        uploads={fullQueue}
      />,
    );

    expect(screen.getByTestId("upload-queue-summary")).toHaveTextContent(
      "Не загружено: 3",
    );
    const fullRetryButtons = screen.getAllByTestId("upload-retry");
    expect(fullRetryButtons).toHaveLength(2);
    for (const button of fullRetryButtons) {
      expect(button).toBeDisabled();
    }
    const retryAllButton = screen.getByTestId("upload-retry-all");
    expect(retryAllButton).toBeDisabled();
    expect(screen.getByTestId("upload-clear-failed")).toBeEnabled();

    await user.click(fullRetryButtons[0]!);
    await user.click(retryAllButton);
    expect(retry).not.toHaveBeenCalled();
    expect(retryAllFailed).not.toHaveBeenCalled();

    // Freeing one occupied slot re-enables both per-chip and bulk retry controls.
    const freedQueue = uploads({
      pending: [...activeItems.slice(0, 9), ...failedItems],
      uploading: true,
      readyIds: activeItems.slice(0, 6).map((item) => item.id as number),
      remove,
      retry,
      retryAllFailed,
      removeAllFailed,
    });
    rerender(
      <TooltipProvider>
        <MessageComposer
          target={target}
          placeholder="Message"
          canSend
          canAttach
          uploads={freedQueue}
        />
      </TooltipProvider>,
    );

    const enabledRetryButtons = screen.getAllByTestId("upload-retry");
    expect(enabledRetryButtons).toHaveLength(2);
    for (const button of enabledRetryButtons) {
      expect(button).toBeEnabled();
    }
    expect(screen.getByTestId("upload-retry-all")).toBeEnabled();

    await user.click(enabledRetryButtons[0]!);
    expect(retry).toHaveBeenCalledWith(11);
    await user.click(screen.getByTestId("upload-retry-all"));
    expect(retryAllFailed).toHaveBeenCalledTimes(1);
  });

  it("offers people after @ and picks one with the keyboard without sending", async () => {
    const user = userEvent.setup();
    const state = uploads();
    renderComposer(
      <MessageComposer
        target={target}
        placeholder="Message"
        canSend
        canAttach
        mentionCandidates={people}
        uploads={state}
      />,
    );

    const input = screen.getByTestId("chat-input") as HTMLTextAreaElement;
    await user.click(input);
    await user.keyboard("@an");

    expect(screen.getByRole("listbox")).toBeInTheDocument();
    await user.keyboard("{ArrowDown}");
    expect(screen.getByTestId("mention-option-3")).toHaveAttribute(
      "aria-selected",
      "true",
    );

    // Enter chooses a person; the draft is not sent and the mention is
    // inserted with a space after it.
    await user.keyboard("{Enter}");
    expect(input.value).toBe("@Anna Maria ");
    // The caret stays after the inserted tag so typing continues there.
    await waitFor(() =>
      expect(input.selectionStart).toBe(input.value.length),
    );
    expect(screen.queryByRole("listbox")).not.toBeInTheDocument();
    expect(state.clear).not.toHaveBeenCalled();

    await user.keyboard("{Enter}");
    expect(input.value).toBe("");
    expect(state.clear).toHaveBeenCalled();
  });

  it("inserts a mention at the caret in the middle of the draft", async () => {
    const user = userEvent.setup();
    const state = uploads();
    renderComposer(
      <MessageComposer
        target={target}
        placeholder="Message"
        canSend
        canAttach
        mentionCandidates={people}
        uploads={state}
      />,
    );

    const input = screen.getByTestId("chat-input") as HTMLTextAreaElement;
    await user.click(input);
    await user.keyboard("hi  there");
    input.setSelectionRange(3, 3);
    await user.keyboard("@any");
    await user.click(screen.getByTestId("mention-option-2"));

    expect(input.value).toBe("hi @Anya  there");
    await waitFor(() => expect(input.selectionStart).toBe(9));
  });

  it("keeps Shift+Enter as a line break while the list is open", async () => {
    const user = userEvent.setup();
    const state = uploads();
    renderComposer(
      <MessageComposer
        target={target}
        placeholder="Message"
        canSend
        canAttach
        mentionCandidates={people}
        uploads={state}
      />,
    );

    const input = screen.getByTestId("chat-input") as HTMLTextAreaElement;
    await user.click(input);
    await user.keyboard("@an");
    expect(screen.getByRole("listbox")).toBeInTheDocument();

    await user.keyboard("{Shift>}{Enter}{/Shift}");
    expect(input.value).toBe("@an\n");
    expect(screen.queryByRole("listbox")).not.toBeInTheDocument();
  });

  it("closes the list on Escape and sends the text as usual", async () => {
    const user = userEvent.setup();
    const state = uploads();
    renderComposer(
      <MessageComposer
        target={target}
        placeholder="Message"
        canSend
        canAttach
        mentionCandidates={people}
        uploads={state}
      />,
    );

    const input = screen.getByTestId("chat-input") as HTMLTextAreaElement;
    await user.click(input);
    await user.keyboard("@an");
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("listbox")).not.toBeInTheDocument();

    await user.keyboard("{Enter}");
    expect(state.clear).toHaveBeenCalled();
  });

  it("closes the list when the caret leaves the fragment and sends the draft", async () => {
    const user = userEvent.setup();
    const state = uploads();
    renderComposer(
      <MessageComposer
        target={target}
        placeholder="Message"
        canSend
        canAttach
        mentionCandidates={people}
        uploads={state}
      />,
    );

    const input = screen.getByTestId("chat-input") as HTMLTextAreaElement;
    await user.click(input);
    await user.keyboard("test @Ан");
    expect(screen.getByRole("listbox")).toBeInTheDocument();

    // Home moves the caret to 0. The desktop WebView fires a selection change
    // for that; jsdom does not, so the test dispatches the same event.
    input.setSelectionRange(0, 0);
    fireEvent.select(input);
    expect(screen.queryByRole("listbox")).not.toBeInTheDocument();

    await user.keyboard("{Enter}");
    expect(state.clear).toHaveBeenCalled();
    expect(input.value).toBe("");
  });

  it("sends the plain draft on Enter after the caret moves without a select event", async () => {
    const user = userEvent.setup();
    const state = uploads();
    renderComposer(
      <MessageComposer
        target={target}
        placeholder="Message"
        canSend
        canAttach
        mentionCandidates={people}
        uploads={state}
      />,
    );

    const input = screen.getByTestId("chat-input") as HTMLTextAreaElement;
    await user.click(input);
    await user.keyboard("test @Ан");
    await user.keyboard("{Home}");

    // Even if no selection event arrived, Enter must not replace the old
    // fragment: the caret is outside it, so the draft is sent as typed.
    await user.keyboard("{Enter}");
    expect(state.clear).toHaveBeenCalled();
    expect(input.value).toBe("");
  });

  it("closes a list at the first character when Home moves before the @", async () => {
    const user = userEvent.setup();
    const state = uploads();
    renderComposer(
      <MessageComposer
        target={target}
        placeholder="Message"
        canSend
        canAttach
        mentionCandidates={people}
        uploads={state}
      />,
    );

    const input = screen.getByTestId("chat-input") as HTMLTextAreaElement;
    await user.click(input);
    await user.keyboard("@Ан");
    expect(screen.getByRole("listbox")).toBeInTheDocument();

    // The draft starts with "@", so position 0 is before the tag.
    input.setSelectionRange(0, 0);
    fireEvent.select(input);
    expect(screen.queryByRole("listbox")).not.toBeInTheDocument();

    await user.keyboard("{Enter}");
    expect(state.clear).toHaveBeenCalled();
    expect(input.value).toBe("");
  });

  it("sends a draft that starts with @ after Home without a select event", async () => {
    const user = userEvent.setup();
    const state = uploads();
    renderComposer(
      <MessageComposer
        target={target}
        placeholder="Message"
        canSend
        canAttach
        mentionCandidates={people}
        uploads={state}
      />,
    );

    const input = screen.getByTestId("chat-input") as HTMLTextAreaElement;
    await user.click(input);
    await user.keyboard("@Ан");
    await user.keyboard("{Home}");
    expect(screen.queryByRole("listbox")).not.toBeInTheDocument();

    await user.keyboard("{Enter}");
    expect(state.clear).toHaveBeenCalled();
    expect(input.value).toBe("");
  });

  it("Enter with the caret inside the fragment replaces the whole fragment", async () => {
    const user = userEvent.setup();
    const state = uploads();
    renderComposer(
      <MessageComposer
        target={target}
        placeholder="Message"
        canSend
        canAttach
        mentionCandidates={people}
        uploads={state}
      />,
    );

    const input = screen.getByTestId("chat-input") as HTMLTextAreaElement;
    await user.click(input);
    await user.keyboard("test @Ан");
    // The caret sits between "А" and "н"; the tail of the typed fragment must
    // not survive the insert.
    await user.keyboard("{ArrowLeft}{Enter}");

    expect(input.value).toBe("test @Анна Мария ");
    expect(screen.queryByRole("listbox")).not.toBeInTheDocument();
    expect(state.clear).not.toHaveBeenCalled();
    await waitFor(() =>
      expect(input.selectionStart).toBe(input.value.length),
    );

    await user.keyboard("{Enter}");
    expect(input.value).toBe("");
    expect(state.clear).toHaveBeenCalled();
  });

  it("closes the list when a click moves the caret out of the fragment", async () => {
    const user = userEvent.setup();
    const state = uploads();
    renderComposer(
      <MessageComposer
        target={target}
        placeholder="Message"
        canSend
        canAttach
        mentionCandidates={people}
        uploads={state}
      />,
    );

    const input = screen.getByTestId("chat-input") as HTMLTextAreaElement;
    await user.click(input);
    await user.keyboard("test @Ан");
    expect(screen.getByRole("listbox")).toBeInTheDocument();

    // A mouse click before the "@" moves the caret there; the click handler
    // re-reads the caret even when no selection event arrives.
    input.setSelectionRange(0, 0);
    fireEvent.click(input);
    expect(screen.queryByRole("listbox")).not.toBeInTheDocument();

    await user.keyboard("{Enter}");
    expect(state.clear).toHaveBeenCalled();
    expect(input.value).toBe("");
  });

  it("a mouse pick with the caret inside the fragment replaces the whole fragment", async () => {
    const user = userEvent.setup();
    const state = uploads();
    renderComposer(
      <MessageComposer
        target={target}
        placeholder="Message"
        canSend
        canAttach
        mentionCandidates={people}
        uploads={state}
      />,
    );

    const input = screen.getByTestId("chat-input") as HTMLTextAreaElement;
    await user.click(input);
    await user.keyboard("test @Ан");
    await user.keyboard("{ArrowLeft}");
    await user.click(screen.getByTestId("mention-option-4"));

    expect(input.value).toBe("test @Анна Мария ");
    expect(screen.queryByRole("listbox")).not.toBeInTheDocument();
    expect(state.clear).not.toHaveBeenCalled();
    await waitFor(() =>
      expect(input.selectionStart).toBe(input.value.length),
    );
  });

  it("inserts a two-word nickname from Enter without keeping the typed tail", async () => {
    const user = userEvent.setup();
    const state = uploads();
    renderComposer(
      <MessageComposer
        target={target}
        placeholder="Message"
        canSend
        canAttach
        mentionCandidates={people}
        uploads={state}
      />,
    );

    const input = screen.getByTestId("chat-input") as HTMLTextAreaElement;
    await user.click(input);
    await user.keyboard("test @Анна М");
    expect(screen.getByRole("listbox")).toBeInTheDocument();

    // The nickname contains a space: Enter replaces the whole fragment with
    // one tag and one trailing space instead of sending the draft.
    await user.keyboard("{Enter}");
    expect(input.value).toBe("test @Анна Мария ");
    expect(screen.queryByRole("listbox")).not.toBeInTheDocument();
    expect(state.clear).not.toHaveBeenCalled();
    await waitFor(() =>
      expect(input.selectionStart).toBe(input.value.length),
    );

    await user.keyboard("{Enter}");
    expect(input.value).toBe("");
    expect(state.clear).toHaveBeenCalled();
  });

  it("inserts a two-word nickname from a mouse pick without keeping the typed tail", async () => {
    const user = userEvent.setup();
    const state = uploads();
    renderComposer(
      <MessageComposer
        target={target}
        placeholder="Message"
        canSend
        canAttach
        mentionCandidates={people}
        uploads={state}
      />,
    );

    const input = screen.getByTestId("chat-input") as HTMLTextAreaElement;
    await user.click(input);
    await user.keyboard("test @Анна М");
    await user.click(screen.getByTestId("mention-option-4"));

    expect(input.value).toBe("test @Анна Мария ");
    expect(screen.queryByRole("listbox")).not.toBeInTheDocument();
    expect(state.clear).not.toHaveBeenCalled();
    await waitFor(() =>
      expect(input.selectionStart).toBe(input.value.length),
    );
  });

  it("replaces the whole two-word nickname when the caret sits after the first word", async () => {
    const user = userEvent.setup();
    const state = uploads();
    renderComposer(
      <MessageComposer
        target={target}
        placeholder="Message"
        canSend
        canAttach
        mentionCandidates={people}
        uploads={state}
      />,
    );

    const input = screen.getByTestId("chat-input") as HTMLTextAreaElement;
    await user.click(input);
    await user.keyboard("test @Анна Мария");
    // The caret moves between the two words; the tail of the nickname must
    // not survive the insert as a duplicate.
    await user.keyboard(
      "{ArrowLeft}{ArrowLeft}{ArrowLeft}{ArrowLeft}{ArrowLeft}{ArrowLeft}",
    );
    expect(screen.getByRole("listbox")).toBeInTheDocument();

    await user.keyboard("{Enter}");
    expect(input.value).toBe("test @Анна Мария ");
    expect(screen.queryByRole("listbox")).not.toBeInTheDocument();
    expect(state.clear).not.toHaveBeenCalled();
    await waitFor(() =>
      expect(input.selectionStart).toBe(input.value.length),
    );
  });

  it("keeps the text after the fragment when Enter picks a mention", async () => {
    const user = userEvent.setup();
    const state = uploads();
    renderComposer(
      <MessageComposer
        target={target}
        placeholder="Message"
        canSend
        canAttach
        mentionCandidates={people}
        uploads={state}
      />,
    );

    const input = screen.getByTestId("chat-input") as HTMLTextAreaElement;
    await user.click(input);
    await user.keyboard("test @Ан tail");
    // Put the caret inside "@Ан"; only the fragment is replaced.
    input.setSelectionRange(7, 7);
    fireEvent.select(input);
    expect(screen.getByRole("listbox")).toBeInTheDocument();

    await user.keyboard("{Enter}");
    expect(input.value).toBe("test @Анна Мария  tail");
    expect(state.clear).not.toHaveBeenCalled();
    await waitFor(() => expect(input.selectionStart).toBe(17));
  });

  it("keeps the text after a half-typed second word when Enter picks a mention", async () => {
    const user = userEvent.setup();
    const state = uploads();
    renderComposer(
      <MessageComposer
        target={target}
        placeholder="Message"
        canSend
        canAttach
        mentionCandidates={people}
        uploads={state}
      />,
    );

    const input = screen.getByTestId("chat-input") as HTMLTextAreaElement;
    await user.click(input);
    await user.keyboard("test @Анна М tail");
    input.setSelectionRange(12, 12);
    fireEvent.select(input);
    expect(screen.getByRole("listbox")).toBeInTheDocument();

    await user.keyboard("{Enter}");
    expect(input.value).toBe("test @Анна Мария  tail");
    expect(state.clear).not.toHaveBeenCalled();
    await waitFor(() => expect(input.selectionStart).toBe(17));
  });

  it("inserts a mention that reaches exactly the draft limit", async () => {
    const user = userEvent.setup();
    const state = uploads();
    const anya = [{ ...fixtureState.users[1]!, id: 9, nickname: "Anya" }];
    renderComposer(
      <MessageComposer
        target={target}
        placeholder="Message"
        canSend
        canAttach
        mentionCandidates={anya}
        uploads={state}
      />,
    );

    const input = screen.getByTestId("chat-input") as HTMLTextAreaElement;
    await user.click(input);
    await user.paste("a".repeat(3993));
    await user.keyboard(" @");
    expect(input.value).toHaveLength(3995);
    expect(screen.getByRole("listbox")).toBeInTheDocument();

    await user.keyboard("{Enter}");
    expect(input.value).toHaveLength(4000);
    expect(input.value.endsWith("@Anya ")).toBe(true);
  });

  it("keeps the draft and the limit when the mention would not fit", async () => {
    const user = userEvent.setup();
    const state = uploads();
    const anya = [{ ...fixtureState.users[1]!, id: 9, nickname: "Anya" }];
    renderComposer(
      <MessageComposer
        target={target}
        placeholder="Message"
        canSend
        canAttach
        mentionCandidates={anya}
        uploads={state}
      />,
    );

    const input = screen.getByTestId("chat-input") as HTMLTextAreaElement;
    await user.click(input);
    await user.paste("a".repeat(3994));
    await user.keyboard(" @");
    const original = input.value;
    expect(original).toHaveLength(3996);

    // The insert would need 4001 characters: nothing changes, no tag is made.
    await user.keyboard("{Enter}");
    expect(input.value).toBe(original);
    expect(screen.queryByRole("listbox")).not.toBeInTheDocument();
    expect(state.clear).not.toHaveBeenCalled();

    // The intact draft still sends as ordinary text afterwards.
    await user.keyboard("{Enter}");
    expect(state.clear).toHaveBeenCalled();
  });
  it("inserts an emoji at the caret, keeps the draft and closes", async () => {
    const user = userEvent.setup();
    renderComposer(
      <MessageComposer
        target={target}
        placeholder="Message"
        canSend
        canAttach
        uploads={uploads()}
      />,
    );

    const input = screen.getByTestId("chat-input") as HTMLTextAreaElement;
    await user.click(input);
    await user.keyboard("hello");
    input.setSelectionRange(2, 2);

    await user.click(screen.getByTestId("chat-emoji"));
    expect(await screen.findByTestId("emoji-picker")).toBeInTheDocument();
    await user.click(await screen.findByRole("button", { name: "😀" }));

    await waitFor(() =>
      expect(screen.queryByTestId("emoji-picker")).not.toBeInTheDocument(),
    );
    expect(input).toHaveValue("he😀llo");
    await waitFor(() => expect(input).toHaveFocus());
    expect(input.selectionStart).toBe(4);
  });

  it("searches emoji by Russian and English keywords", async () => {
    const user = userEvent.setup();
    renderComposer(
      <MessageComposer
        target={target}
        placeholder="Message"
        canSend
        canAttach
        uploads={uploads()}
      />,
    );

    await user.click(screen.getByTestId("chat-emoji"));
    const search = await screen.findByTestId("emoji-search");
    await user.type(search, "кот");
    expect(await screen.findByTestId("emoji-🐱")).toBeInTheDocument();
    expect(screen.queryByTestId("emoji-🔥")).not.toBeInTheDocument();

    await user.clear(search);
    await user.type(search, "fire");
    expect(await screen.findByTestId("emoji-🔥")).toBeInTheDocument();
  });

  it("shows localized category tabs and virtualizes the full set", async () => {
    const user = userEvent.setup();
    renderComposer(
      <MessageComposer
        target={target}
        placeholder="Message"
        canSend
        canAttach
        uploads={uploads()}
      />,
    );

    await user.click(screen.getByTestId("chat-emoji"));
    const tabs = await screen.findByTestId("emoji-tabs");
    expect(tabs.querySelectorAll('[role="tab"]')).toHaveLength(9);
    expect(screen.getByTestId("emoji-tab-smileys")).toHaveTextContent("Смайлы");
    expect(screen.getByTestId("emoji-tab-smileys")).toHaveAttribute(
      "aria-selected",
      "true",
    );

    const grid = await screen.findByTestId("emoji-grid");
    const mounted = grid.querySelectorAll("[data-emoji-button]").length;
    expect(mounted).toBeGreaterThan(0);
    expect(mounted).toBeLessThan(200);

    await user.click(screen.getByTestId("emoji-tab-nature"));
    expect(screen.getByTestId("emoji-tab-nature")).toHaveAttribute(
      "aria-selected",
      "true",
    );
    expect(screen.getByTestId("emoji-tab-smileys")).toHaveAttribute(
      "aria-selected",
      "false",
    );
  });

  it("reaches the grid with the keyboard and inserts from it", async () => {
    const user = userEvent.setup();
    renderComposer(
      <MessageComposer
        target={target}
        placeholder="Message"
        canSend
        canAttach
        uploads={uploads()}
      />,
    );

    await user.click(screen.getByTestId("chat-emoji"));
    await screen.findByTestId("emoji-grid");
    await user.keyboard("{ArrowDown}");
    const first = screen.getByTestId("emoji-😀");
    await waitFor(() => expect(first).toHaveFocus());
    await user.keyboard("{Enter}");

    await waitFor(() =>
      expect(screen.queryByTestId("emoji-picker")).not.toBeInTheDocument(),
    );
    expect(screen.getByTestId("chat-input")).toHaveValue("😀");
  });

  it("closes the emoji picker on Escape and on an outside click", async () => {
    const user = userEvent.setup();
    renderComposer(
      <MessageComposer
        target={target}
        placeholder="Message"
        canSend
        canAttach
        uploads={uploads()}
      />,
    );

    await user.click(screen.getByTestId("chat-emoji"));
    expect(await screen.findByTestId("emoji-picker")).toBeInTheDocument();
    await user.keyboard("{Escape}");
    await waitFor(() =>
      expect(screen.queryByTestId("emoji-picker")).not.toBeInTheDocument(),
    );
    expect(screen.getByTestId("chat-input")).toHaveValue("");

    await user.click(screen.getByTestId("chat-emoji"));
    expect(await screen.findByTestId("emoji-picker")).toBeInTheDocument();
    await user.click(document.body);
    await waitFor(() =>
      expect(screen.queryByTestId("emoji-picker")).not.toBeInTheDocument(),
    );
  });

  it("keeps the composer scrollbar off until the text overflows", async () => {
    renderComposer(
      <MessageComposer
        target={target}
        placeholder="Message"
        canSend
        canAttach
        uploads={uploads()}
      />,
    );

    const input = screen.getByTestId("chat-input") as HTMLTextAreaElement;
    expect(input).toHaveClass("overflow-y-hidden");
    expect(input).not.toHaveClass("overflow-y-auto");

    // jsdom has no layout, so the field reports no scrollHeight by itself.
    Object.defineProperty(input, "scrollHeight", {
      configurable: true,
      get: () => 400,
    });
    fireEvent.change(input, {
      target: { value: Array.from({ length: 12 }, () => "line").join("\n") },
    });

    await waitFor(() => expect(input).toHaveClass("overflow-y-auto"));
    expect(input).not.toHaveClass("overflow-y-hidden");
  });

  it("hides the GIF button while the server catalogue is off", () => {
    setGifEnabled(false);
    renderComposer(
      <MessageComposer
        target={target}
        placeholder="Message"
        canSend
        canAttach
        uploads={uploads()}
      />,
    );

    expect(screen.queryByTestId("chat-gif")).toBeNull();
  });

  it("hides the GIF button without the attachment permission", () => {
    setGifEnabled(true);
    renderComposer(
      <MessageComposer
        target={target}
        placeholder="Message"
        canSend
        canAttach={false}
        uploads={uploads()}
      />,
    );

    expect(screen.queryByTestId("chat-gif")).toBeNull();
    act(() => setGifEnabled(false));
  });

  it("shows the GIF button when the catalogue is on and files may be attached", () => {
    setGifEnabled(true);
    renderComposer(
      <MessageComposer
        target={target}
        placeholder="Message"
        canSend
        canAttach
        uploads={uploads()}
      />,
    );

    expect(screen.getByTestId("chat-gif")).toBeInTheDocument();
    act(() => setGifEnabled(false));
  });
});

describe("conversation drafts", () => {
  const channel = { kind: "channel", channelId: 1 } as const;
  const dm = { kind: "dm", peerId: 2 } as const;
  const original = fixtureMessages[0]!;
  const input = () => screen.getByTestId("chat-input") as HTMLTextAreaElement;
  const type = (value: string) => fireEvent.change(input(), { target: { value } });

  function open(chat: ChatTarget, replyTo?: MessageView) {
    return renderComposer(
      <MessageComposer
        target={chat}
        placeholder="Message"
        canSend
        canAttach
        uploads={uploads()}
        replyTo={replyTo}
      />,
    );
  }

  beforeEach(() => {
    useCoreStore.setState({ state: null });
    setGifEnabled(false);
    useChatStore.getState().clear();
    useChatStore.getState().applyMessage(original, fixtureState.selfUserId);
  });

  it("allows a legacy online DM and drops its draft when the peer leaves", () => {
    const legacy = { ...fixtureState, members: [] };
    useCoreStore.getState().snapshot(legacy);
    const first = open(dm);
    expect(input()).toBeEnabled();
    type("hello");
    first.unmount();
    // The mirror fills individual directory rows on presence updates.
    useCoreStore.getState().delta({ type: "userUpdated", payload: fixtureState.users[0]! });
    useCoreStore.getState().delta({ type: "userUpdated", payload: fixtureState.users[1]! });
    const restored = open(dm);
    expect(input()).toHaveValue("hello");
    restored.unmount();
    useCoreStore.getState().delta({ type: "userLeft", payload: { userId: dm.peerId } });
    const missing = open(dm);
    expect(input()).toBeDisabled();
    missing.unmount();
    useCoreStore.getState().snapshot(legacy);
    open(dm);
    expect(input()).toHaveValue("");
  });

  it("keeps legacy DMs read-only without write permission", () => {
    useCoreStore.getState().snapshot({ ...fixtureState, members: [], permissions: null });
    open(dm);
    expect(input()).toBeDisabled();
  });

  it("honors a directory removal even with a lingering online row", () => {
    open(dm);
    type("private");
    act(() => useCoreStore.getState().delta({
      type: "memberRemoved", payload: { userId: dm.peerId },
    }));
    expect(input()).toBeDisabled();
    expect(input()).toHaveValue("");
    act(() => useCoreStore.getState().snapshot(fixtureState));
    expect(input()).toHaveValue("");
  });

  it("restores selection and reply without typing signals, then discards only that draft", async () => {
    const typing = vi.spyOn(coreApi, "setTyping").mockResolvedValue(undefined);
    const storage = vi.spyOn(Storage.prototype, "setItem");
    const first = open(channel, original);
    type("one\ntwo");
    input().setSelectionRange(1, 5, "backward");
    fireEvent.select(input());
    first.unmount();
    const second = open(dm);
    expect(input()).toHaveValue("");
    expect(screen.queryByTestId("reply-draft")).toBeNull();
    type("other");
    second.unmount();
    typing.mockClear();

    const restored = open(channel);
    expect(input()).toHaveValue("one\ntwo");
    expect([input().selectionStart, input().selectionEnd, input().selectionDirection])
      .toEqual([1, 5, "backward"]);
    expect(screen.getByTestId("reply-draft")).toHaveTextContent(original.senderNickname);
    expect(screen.getByRole("status")).toHaveTextContent("Черновик восстановлен");
    expect(input()).toHaveAccessibleDescription("Черновик восстановлен");
    expect(typing).not.toHaveBeenCalled();
    const user = userEvent.setup();
    screen.getByTestId("discard-draft").focus();
    await user.keyboard("{Enter}");
    expect(input()).toHaveFocus();
    expect(input()).toHaveValue("");
    expect(screen.queryByTestId("reply-draft")).toBeNull();
    restored.unmount();
    const discarded = open(channel);
    expect(input()).toHaveValue("");
    discarded.unmount();
    open(dm);
    expect(input()).toHaveValue("other");
    expect(storage).not.toHaveBeenCalled();
  });

  it("resets a mounted composer on a batched reconnect with the same IDs", () => {
    function Panel() {
      const [selection, setSelection] = useState<MessageView | undefined>(original);
      return (
        <MessageComposer
          target={channel}
          placeholder="Message"
          canSend
          canAttach
          uploads={uploads()}
          replyTo={selection}
          onClearReply={() => setSelection(undefined)}
        />
      );
    }
    renderComposer(<Panel />);
    type("before");
    act(() => {
      useCoreStore.setState({ state: null });
      useCoreStore.setState({ state: fixtureState });
    });
    expect(input()).toHaveValue("");
    expect(screen.queryByTestId("reply-draft")).toBeNull();
  });

  it("drops a deleted reply but keeps the text and retries a failed send", async () => {
    const send = vi.spyOn(coreApi, "sendMessage")
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValue(undefined);
    const first = open(channel, original);
    type("answer");
    first.unmount();
    useChatStore.getState().removeMessage({
      channelId: 1, senderId: original.senderId, recipientId: 0, messageId: original.id,
    }, fixtureState.selfUserId);
    const next = open(channel);
    expect(screen.queryByTestId("reply-draft")).toBeNull();
    await act(async () => { fireEvent.keyDown(input(), { key: "Enter" }); });
    expect(send).toHaveBeenCalledWith(channel, "answer", []);
    expect(input()).toHaveValue("answer");
    expect(screen.getByTestId("chat-send")).toBeEnabled();
    await act(async () => { fireEvent.keyDown(input(), { key: "Enter" }); });
    next.unmount();
    open(channel);
    expect(input()).toHaveValue("");
  });

  it("locks a pending send across remounts and only clears its own conversation", async () => {
    let resolve!: () => void;
    const request = new Promise<void>((done) => { resolve = done; });
    const send = vi.spyOn(coreApi, "sendMessage").mockReturnValue(request);
    const first = open(channel, original);
    type("answer");
    first.unmount();
    const restored = open(channel);
    fireEvent.keyDown(input(), { key: "Enter" });
    expect(send).toHaveBeenCalledWith(channel, "answer", [], original.id);
    restored.unmount();
    const other = open(dm);
    type("other");
    other.unmount();
    const pending = open(channel);
    fireEvent.keyDown(input(), { key: "Enter" });
    expect(send).toHaveBeenCalledTimes(1);
    await act(async () => resolve());
    expect(input()).toHaveValue("");
    expect(screen.queryByTestId("reply-draft")).toBeNull();
    pending.unmount();
    open(dm);
    expect(input()).toHaveValue("other");
  });
});
