import { act, render, renderHook, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { TooltipProvider } from "@/components/ui/tooltip";
import type { ChatProxyView } from "@/core/api";
import { ChatHttpError, uploadAttachment } from "@/lib/chat";

import { fixtureState } from "@/mock/fixtures";
import { useCoreStore } from "@/store/coreStore";

import { MessageComposer } from "./MessageComposer";
import { useChatUploads } from "./useChatUploads";

vi.mock("@/lib/chat", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/chat")>();
  return {
    ...actual,
    // The upload itself is not what these tests exercise; a pending promise
    // keeps the queue entry (and its preview) in place.
    uploadAttachment: vi.fn(() => new Promise<number>(() => {})),
  };
});

const uploadMock = vi.mocked(uploadAttachment);

const proxy: ChatProxyView = { baseUrl: "http://127.0.0.1:1", token: "proxy" };

function imageFile(name = "shot.png"): File {
  return new File(["png"], name, { type: "image/png" });
}

describe("useChatUploads object URLs", () => {
  let nextId: number;
  let createObjectURL: ReturnType<typeof vi.fn>;
  let revokeObjectURL: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    useCoreStore.setState({ state: fixtureState });
    nextId = 1;
    uploadMock.mockClear();
    createObjectURL = vi.fn(() => `blob:preview-${nextId++}`);
    revokeObjectURL = vi.fn();
    vi.stubGlobal("URL", {
      createObjectURL,
      revokeObjectURL,
    } as unknown as typeof URL);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("ignores a late GIF selection after leaving the conversation", () => {
    const { result, unmount } = renderHook(() =>
      useChatUploads({ kind: "dm", peerId: 5 }, true, proxy),
    );
    // The GIF picker awaits the file before invoking the original callback.
    const onSelect = result.current.addFiles;
    unmount();
    act(() => onSelect([new File(["gif"], "pick.gif", { type: "image/gif" })]));
    expect(uploadMock.mock.calls.length).toBe(0);
    expect(createObjectURL).not.toHaveBeenCalled();
  });

  it("drops ready IDs and aborts pending transfers when attach permission is revoked", async () => {
    uploadMock.mockResolvedValueOnce(42);
    const { result, rerender } = renderHook(
      (allowed) => useChatUploads({ kind: "channel", channelId: 1 }, allowed, proxy),
      { initialProps: true },
    );
    await act(async () => result.current.addFiles([imageFile(), imageFile()]));
    expect(result.current.readyIds).toEqual([42]);
    const signal = uploadMock.mock.calls[1]?.[3]?.signal;
    expect(signal?.aborted).toBe(false);
    rerender(false);
    expect(signal?.aborted).toBe(true);
    expect(result.current.readyIds).toEqual([]);
    expect(revokeObjectURL).toHaveBeenCalledTimes(2);
    rerender(true);
    expect(result.current.pending).toHaveLength(0);
  });

  it("keeps a new attachment when the preceding send completes", async () => {
    uploadMock.mockResolvedValueOnce(11).mockResolvedValueOnce(12);
    const { result } = renderHook(() =>
      useChatUploads({ kind: "channel", channelId: 1 }, true, proxy),
    );
    await act(async () => result.current.addFiles([imageFile()]));
    const finishSend = result.current.clear;
    await act(async () => result.current.addFiles([imageFile()]));
    act(finishSend);
    expect(result.current.readyIds).toEqual([12]);
    expect(revokeObjectURL).toHaveBeenCalledExactlyOnceWith("blob:preview-1");
  });

  it("rejects a previous session's picker callback even with identical targets", () => {
    const { result } = renderHook(() =>
      useChatUploads({ kind: "dm", peerId: 2 }, true, proxy),
    );
    const oldPicker = result.current.addFiles;
    act(() => oldPicker([imageFile()]));
    act(() => useCoreStore.setState({ state: { ...fixtureState, selfUserId: 3 } }));
    act(() => oldPicker([imageFile()]));
    expect(result.current.pending).toHaveLength(0);
    expect(uploadMock).toHaveBeenCalledTimes(1);
    expect(revokeObjectURL).toHaveBeenCalledExactlyOnceWith("blob:preview-1");
  });

  it("frees the preview when the conversation changes", () => {
    const { result, rerender } = renderHook(
      ({ channelId }: { channelId: number }) =>
        useChatUploads({ kind: "channel", channelId }, true, proxy),
      { initialProps: { channelId: 1 } },
    );

    act(() => {
      result.current.addFiles([imageFile()]);
    });
    expect(createObjectURL).toHaveBeenCalledTimes(1);
    expect(result.current.pending[0]?.previewUrl).toBe("blob:preview-1");
    expect(revokeObjectURL).not.toHaveBeenCalled();

    rerender({ channelId: 2 });

    expect(revokeObjectURL).toHaveBeenCalledWith("blob:preview-1");
    expect(result.current.pending).toHaveLength(0);
  });

  it("frees the preview on unmount", () => {
    const { result, unmount } = renderHook(() =>
      useChatUploads({ kind: "dm", peerId: 5 }, true, proxy),
    );

    act(() => {
      result.current.addFiles([imageFile("first.png"), imageFile("second.png")]);
    });
    expect(createObjectURL).toHaveBeenCalledTimes(2);
    expect(revokeObjectURL).not.toHaveBeenCalled();

    unmount();

    expect(revokeObjectURL).toHaveBeenCalledWith("blob:preview-1");
    expect(revokeObjectURL).toHaveBeenCalledWith("blob:preview-2");
    expect(revokeObjectURL).toHaveBeenCalledTimes(2);
  });

  it("checks the server limit instead of a hard-coded 8 MiB", () => {
    // A 10 MiB video used to be rejected by the UI's own constant even though
    // the server is now configured for more (stage P3).
    const { result } = renderHook(() =>
      useChatUploads({ kind: "channel", channelId: 1 }, true, proxy, 25 << 20),
    );
    const file = new File([new Uint8Array(10 << 20)], "clip.mp4", {
      type: "video/mp4",
    });
    act(() => {
      result.current.addFiles([file]);
    });
    expect(result.current.pending[0]?.error).toBeNull();
    expect(uploadMock).toHaveBeenCalledTimes(1);

    const small = renderHook(() =>
      useChatUploads({ kind: "channel", channelId: 2 }, true, proxy, 1024),
    );
    act(() => {
      small.result.current.addFiles([
        new File([new Uint8Array(2048)], "big.png", { type: "image/png" }),
      ]);
    });
    expect(small.result.current.pending[0]?.error).toBe("tooLarge");
    expect(uploadMock).toHaveBeenCalledTimes(1);
  });

  it("does not create a preview for an image over the limit", () => {
    const { result } = renderHook(() =>
      useChatUploads({ kind: "channel", channelId: 3 }, true, proxy, 1024),
    );

    act(() => {
      result.current.addFiles([
        new File([new Uint8Array(2048)], "big.png", { type: "image/png" }),
      ]);
    });

    expect(result.current.pending[0]?.error).toBe("tooLarge");
    expect(result.current.pending[0]?.previewUrl).toBeNull();
    expect(createObjectURL).not.toHaveBeenCalled();
  });

  it("cancelling an upload aborts the request", () => {
    let signal: AbortSignal | undefined;
    uploadMock.mockImplementationOnce((_proxy, _target, _file, options) => {
      signal = options?.signal;
      return new Promise<number>(() => {});
    });
    const { result } = renderHook(() =>
      useChatUploads({ kind: "channel", channelId: 1 }, true, proxy),
    );
    act(() => {
      result.current.addFiles([imageFile()]);
    });
    const localId = result.current.pending[0]?.localId;
    expect(localId).toBeDefined();
    expect(signal?.aborted).toBe(false);

    act(() => {
      result.current.remove(localId as number);
    });
    expect(signal?.aborted).toBe(true);
    expect(result.current.pending).toHaveLength(0);
  });

  it("maps upload error codes to readable messages", async () => {
    const cases: Array<[string, string]> = [
      ["file_too_large", "tooLarge"],
      ["unsupported_type", "unsupported"],
      ["quota_exceeded", "quota"],
      ["timeout", "timeout"],
      ["network", "network"],
    ];
    uploadMock.mockImplementation((_proxy, _target, file) => {
      const code =
        cases.find(([errorCode]) => file.name.includes(errorCode))?.[0] ??
        "failed";
      return Promise.reject(new ChatHttpError(0, code, code));
    });
    const { result } = renderHook(() =>
      useChatUploads({ kind: "channel", channelId: 1 }, true, proxy),
    );
    act(() => {
      result.current.addFiles(
        cases.map(
          ([code]) =>
            new File(["x"], `${code}.bin`, {
              type: "application/octet-stream",
            }),
        ),
      );
    });
    await waitFor(() => {
      expect(result.current.pending.every((item) => item.error !== null)).toBe(
        true,
      );
    });
    for (const [code, expected] of cases) {
      const item = result.current.pending.find((entry) =>
        entry.name.includes(code),
      );
      expect(item?.error).toBe(expected);
    }
  });

  it("does not create a preview for a non-image file", () => {
    const { result, unmount } = renderHook(() =>
      useChatUploads({ kind: "channel", channelId: 6 }, true, proxy),
    );

    act(() => {
      result.current.addFiles([
        new File(["txt"], "notes.txt", { type: "text/plain" }),
      ]);
    });

    expect(createObjectURL).not.toHaveBeenCalled();
    unmount();
    expect(revokeObjectURL).not.toHaveBeenCalled();
  });

  it("enforces the 10-attachment server cap across multiple addFiles batches", async () => {
    let nextServerId = 100;
    uploadMock.mockImplementation(() => Promise.resolve(nextServerId++));
    try {
      const { result } = renderHook(() =>
        useChatUploads({ kind: "channel", channelId: 1 }, true, proxy),
      );

      const batch = (prefix: string) =>
        Array.from({ length: 6 }, (_, index) => imageFile(`${prefix}-${index}.png`));

      await act(async () => {
        result.current.addFiles(batch("first"));
      });
      await act(async () => {
        result.current.addFiles(batch("second"));
      });

      expect(uploadMock).toHaveBeenCalledTimes(10);
      expect(result.current.readyIds).toHaveLength(10);
      expect(createObjectURL).toHaveBeenCalledTimes(10);
    } finally {
      uploadMock.mockImplementation(() => new Promise<number>(() => {}));
    }
  });

  it("aborts pending uploads and drops ready IDs when proxy token rotates on the same URL", async () => {
    uploadMock.mockResolvedValueOnce(42);
    const { result, rerender } = renderHook(
      (currentProxy: ChatProxyView) =>
        useChatUploads({ kind: "channel", channelId: 1 }, true, currentProxy),
      { initialProps: { baseUrl: "http://127.0.0.1:1", token: "token-a" } },
    );

    await act(async () => {
      result.current.addFiles([imageFile("ready.png"), imageFile("inflight.png")]);
    });
    expect(result.current.readyIds).toEqual([42]);
    const inFlightSignal = uploadMock.mock.calls[1]?.[3]?.signal;
    expect(inFlightSignal?.aborted).toBe(false);

    rerender({ baseUrl: "http://127.0.0.1:1", token: "token-b" });

    expect(inFlightSignal?.aborted).toBe(true);
    expect(result.current.readyIds).toEqual([]);
    expect(result.current.pending).toHaveLength(0);
    expect(revokeObjectURL).toHaveBeenCalledTimes(2);
  });

  it("retries a transiently failed upload only manually and drops the retained file once ready", async () => {
    uploadMock
      .mockRejectedValueOnce(new ChatHttpError(0, "network", "offline"))
      .mockResolvedValueOnce(77);

    const { result } = renderHook(() =>
      useChatUploads({ kind: "channel", channelId: 1 }, true, proxy),
    );

    await act(async () => {
      result.current.addFiles([imageFile("flaky.png")]);
    });

    await waitFor(() => {
      expect(result.current.pending[0]?.error).toBe("network");
    });
    expect(result.current.pending[0]?.retryable).toBe(true);
    expect(result.current.readyIds).toEqual([]);
    expect(uploadMock).toHaveBeenCalledTimes(1);

    const localId = result.current.pending[0]!.localId;
    await act(async () => {
      result.current.retry?.(localId);
    });

    await waitFor(() => {
      expect(result.current.readyIds).toEqual([77]);
    });
    expect(result.current.pending[0]?.error).toBeNull();
    expect(result.current.pending[0]?.retryable).toBe(false);
    expect(uploadMock).toHaveBeenCalledTimes(2);

    // Calling retry again on an already-ready item must not re-upload.
    act(() => {
      result.current.retry?.(localId);
    });
    expect(uploadMock).toHaveBeenCalledTimes(2);
  });

  it("marks permanent upload errors non-retryable and refuses manual retry", async () => {
    uploadMock
      .mockRejectedValueOnce(new ChatHttpError(415, "unsupported_type", "bad"))
      .mockRejectedValueOnce(new ChatHttpError(403, "permission_denied", "no"));

    const { result } = renderHook(() =>
      useChatUploads({ kind: "channel", channelId: 1 }, true, proxy, 1024),
    );

    await act(async () => {
      result.current.addFiles([
        new File(["<svg/>"], "bad.svg", { type: "image/svg+xml" }),
        new File(["x"], "denied.txt", { type: "text/plain" }),
        new File([new Uint8Array(2048)], "huge.bin", { type: "application/octet-stream" }),
      ]);
    });

    await waitFor(() => {
      expect(result.current.pending.every((item) => item.error !== null)).toBe(true);
    });
    expect(result.current.pending.every((item) => item.retryable === false)).toBe(true);
    expect(uploadMock).toHaveBeenCalledTimes(2);

    act(() => {
      for (const item of result.current.pending) {
        result.current.retry?.(item.localId);
      }
      result.current.retryAllFailed?.();
    });
    expect(uploadMock).toHaveBeenCalledTimes(2);
  });

  it("drops retained failed files after navigation so stale retry callbacks cannot upload", async () => {
    uploadMock.mockRejectedValueOnce(new ChatHttpError(0, "timeout", "slow"));

    const { result, rerender } = renderHook(
      ({ channelId }: { channelId: number }) =>
        useChatUploads({ kind: "channel", channelId }, true, proxy),
      { initialProps: { channelId: 1 } },
    );

    await act(async () => {
      result.current.addFiles([imageFile("lost.png")]);
    });
    await waitFor(() => {
      expect(result.current.pending[0]?.retryable).toBe(true);
    });

    const localId = result.current.pending[0]!.localId;
    const staleRetry = result.current.retry;

    rerender({ channelId: 2 });
    expect(result.current.pending).toHaveLength(0);
    expect(revokeObjectURL).toHaveBeenCalledWith("blob:preview-1");

    // Returning to the original channel starts a fresh queue with no retained files.
    rerender({ channelId: 1 });
    act(() => {
      staleRetry?.(localId);
      result.current.retry?.(localId);
    });
    expect(uploadMock).toHaveBeenCalledTimes(1);
    expect(result.current.pending).toHaveLength(0);
  });

  it("re-checks maxBytes and the 10-attachment cap before retrying a failed file", async () => {
    uploadMock.mockRejectedValueOnce(new ChatHttpError(0, "network", "offline"));
    const { result, rerender } = renderHook(
      ({ maxBytes }: { maxBytes: number }) =>
        useChatUploads({ kind: "channel", channelId: 1 }, true, proxy, maxBytes),
      { initialProps: { maxBytes: 4096 } },
    );

    await act(async () => {
      result.current.addFiles([
        new File([new Uint8Array(2048)], "pic.png", { type: "image/png" }),
      ]);
    });
    await waitFor(() => {
      expect(result.current.pending[0]?.retryable).toBe(true);
    });
    const localId = result.current.pending[0]!.localId;

    // Server lowers max attachment size while the failed file is still queued.
    rerender({ maxBytes: 1024 });
    act(() => {
      result.current.retry?.(localId);
    });

    expect(uploadMock).toHaveBeenCalledTimes(1);
    expect(result.current.pending[0]?.error).toBe("tooLarge");
    expect(result.current.pending[0]?.retryable).toBe(false);
    expect(result.current.pending[0]?.previewUrl).toBeNull();
    expect(revokeObjectURL).toHaveBeenCalledWith("blob:preview-1");
  });

  it("supports bulk retryAllFailed and removeAllFailed without disturbing ready uploads", async () => {
    uploadMock
      .mockResolvedValueOnce(10)
      .mockRejectedValueOnce(new ChatHttpError(0, "network", "offline"))
      .mockRejectedValueOnce(new ChatHttpError(0, "timeout", "slow"))
      .mockResolvedValueOnce(20)
      .mockRejectedValueOnce(new ChatHttpError(0, "network", "still offline"));

    const { result } = renderHook(() =>
      useChatUploads({ kind: "channel", channelId: 1 }, true, proxy),
    );

    await act(async () => {
      result.current.addFiles([
        imageFile("ok.png"),
        imageFile("retry-ok.png"),
        imageFile("retry-fail.png"),
      ]);
    });
    await waitFor(() => {
      expect(result.current.pending.filter((item) => item.error !== null)).toHaveLength(2);
    });
    expect(result.current.readyIds).toEqual([10]);

    await act(async () => {
      result.current.retryAllFailed?.();
    });
    await waitFor(() => {
      expect(result.current.readyIds).toEqual([10, 20]);
    });
    expect(result.current.pending.filter((item) => item.error !== null)).toHaveLength(1);

    act(() => {
      result.current.removeAllFailed?.();
    });
    expect(result.current.pending).toHaveLength(2);
    expect(result.current.readyIds).toEqual([10, 20]);
    expect(revokeObjectURL).toHaveBeenCalledWith("blob:preview-3");
  });

  it("tracks remainingSlots across mixed uploads and restores retry capacity when ready items clear", async () => {
    uploadMock.mockReset();
    uploadMock.mockImplementation(() => new Promise<number>(() => {}));
    uploadMock.mockRejectedValueOnce(new ChatHttpError(0, "network", "offline"));
    for (let id = 1; id <= 10; id += 1) {
      uploadMock.mockResolvedValueOnce(id);
    }
    uploadMock.mockResolvedValueOnce(99);

    try {
      const { result } = renderHook(() =>
        useChatUploads({ kind: "channel", channelId: 1 }, true, proxy),
      );

      await act(async () => {
        result.current.addFiles([imageFile("failed.png")]);
      });
      await waitFor(() => {
        expect(result.current.pending[0]?.retryable).toBe(true);
      });
      expect(result.current.remainingSlots).toBe(10);
      const failedId = result.current.pending[0]!.localId;

      await act(async () => {
        result.current.addFiles(
          Array.from({ length: 10 }, (_, index) => imageFile(`ready-${index}.png`)),
        );
      });
      await waitFor(() => {
        expect(result.current.readyIds).toHaveLength(10);
      });
      expect(result.current.remainingSlots).toBe(0);

      act(() => {
        result.current.retry?.(failedId);
        result.current.retryAllFailed?.();
      });
      expect(uploadMock).toHaveBeenCalledTimes(11);
      expect(result.current.pending.find((item) => item.localId === failedId)?.error).toBe(
        "network",
      );

      // Clearing sent attachments frees all 10 slots while preserving the failed file.
      act(() => {
        result.current.clear();
      });
      expect(result.current.readyIds).toEqual([]);
      expect(result.current.remainingSlots).toBe(10);
      expect(result.current.pending).toHaveLength(1);

      await act(async () => {
        result.current.retry?.(failedId);
      });
      await waitFor(() => {
        expect(result.current.readyIds).toEqual([99]);
      });
      expect(result.current.remainingSlots).toBe(9);
    } finally {
      uploadMock.mockReset();
      uploadMock.mockImplementation(() => new Promise<number>(() => {}));
    }
  });

  it("disables retry controls in a live composer when 10 mixed slots are full and re-enables after freeing space", async () => {
    const user = userEvent.setup();
    const pendingResolvers: Array<(id: number) => void> = [];
    uploadMock.mockReset();
    uploadMock.mockImplementation(() => new Promise<number>(() => {}));
    uploadMock
      .mockRejectedValueOnce(new ChatHttpError(0, "network", "offline"))
      .mockRejectedValueOnce(new ChatHttpError(0, "timeout", "slow"));
    for (let id = 1; id <= 6; id += 1) {
      uploadMock.mockResolvedValueOnce(id);
    }
    for (let i = 0; i < 3; i += 1) {
      uploadMock.mockImplementationOnce(
        () =>
          new Promise<number>((resolve) => {
            pendingResolvers.push(resolve);
          }),
      );
    }
    uploadMock.mockResolvedValueOnce(51).mockResolvedValueOnce(52);

    try {
      let addFiles!: (files: File[]) => void;
      const target = { kind: "channel" as const, channelId: 1 };
      function LiveComposer() {
        const uploads = useChatUploads(target, true, proxy);
        addFiles = uploads.addFiles;
        return (
          <TooltipProvider>
            <MessageComposer
              target={target}
              placeholder="Message"
              canSend
              canAttach
              uploads={uploads}
            />
          </TooltipProvider>
        );
      }

      render(<LiveComposer />);

      await act(async () => {
        addFiles([imageFile("fail-1.png"), imageFile("fail-2.png")]);
      });
      await waitFor(() => {
        expect(screen.getAllByTestId("upload-retry")).toHaveLength(2);
      });

      // Add 9 mixed uploads (6 ready + 3 still uploading): 1 slot remains free.
      await act(async () => {
        addFiles(
          Array.from({ length: 9 }, (_, index) => imageFile(`mix-${index}.png`)),
        );
      });
      await waitFor(() => {
        expect(screen.getAllByTestId("upload-item")).toHaveLength(11);
      });
      expect(screen.getByTestId("upload-retry-all")).toBeEnabled();
      for (const button of screen.getAllByTestId("upload-retry")) {
        expect(button).toBeEnabled();
      }

      // Retry all fills the single remaining slot with fail-1 and disables retry for fail-2.
      await user.click(screen.getByTestId("upload-retry-all"));
      await waitFor(() => {
        expect(uploadMock).toHaveBeenCalledTimes(12);
      });
      const remainingRetry = screen.getByTestId("upload-retry");
      expect(remainingRetry).toBeDisabled();
      expect(screen.getByTestId("upload-retry-all")).toBeDisabled();

      // Clicking disabled controls produces no silent no-op request.
      await user.click(remainingRetry);
      await user.click(screen.getByTestId("upload-retry-all"));
      expect(uploadMock).toHaveBeenCalledTimes(12);

      // Removing one occupied upload frees a slot and re-enables retry for fail-2.
      const removeButtons = screen.getAllByTestId("upload-remove");
      await user.click(removeButtons[2]!);
      expect(screen.getByTestId("upload-retry")).toBeEnabled();
      expect(screen.getByTestId("upload-retry-all")).toBeEnabled();

      await user.click(screen.getByTestId("upload-retry"));
      await waitFor(() => {
        expect(uploadMock).toHaveBeenCalledTimes(13);
      });
      await waitFor(() => {
        expect(screen.queryByTestId("upload-queue-summary")).toBeNull();
      });
      expect(pendingResolvers).toHaveLength(3);
    } finally {
      uploadMock.mockReset();
      uploadMock.mockImplementation(() => new Promise<number>(() => {}));
    }
  });
});
