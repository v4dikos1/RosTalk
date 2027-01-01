import { vi } from "vitest";

import { fixtureState } from "@/mock/fixtures";

import { ChatHttpError, mentionCandidates, uploadAttachment } from "./chat";

const self = fixtureState.selfUserId;

describe("mentionCandidates", () => {
  it("offers every other online user in a channel", () => {
    const ids = mentionCandidates(
      fixtureState.users,
      { kind: "channel", channelId: 2 },
      self,
    ).map((user) => user.id);
    expect(ids).not.toContain(self);
    expect(ids).toEqual(
      fixtureState.users.filter((user) => user.id !== self).map((user) => user.id),
    );
  });

  it("offers only the peer in a direct message", () => {
    const peerId = fixtureState.users.find((user) => user.id !== self)!.id;
    const ids = mentionCandidates(
      fixtureState.users,
      { kind: "dm", peerId },
      self,
    ).map((user) => user.id);
    expect(ids).toEqual([peerId]);
  });
});

describe("uploadAttachment fixture abort", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("rejects with aborted and clears the fixture interval when signal aborts", async () => {
    vi.useFakeTimers();
    const controller = new AbortController();
    const onProgress = vi.fn();
    const upload = uploadAttachment(
      { baseUrl: "fixture://chat", token: "fixture" },
      { kind: "channel", channelId: 1 },
      new File(["x"], "sample.png", { type: "image/png" }),
      { signal: controller.signal, onProgress },
    );

    controller.abort();
    await expect(upload).rejects.toMatchObject({
      name: "ChatHttpError",
      code: "aborted",
    } satisfies Partial<ChatHttpError>);

    vi.advanceTimersByTime(500);
    expect(onProgress).not.toHaveBeenCalled();
  });
});
