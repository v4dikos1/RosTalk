import { afterEach, describe, expect, it, vi } from "vitest";

type IconMessage = MessageEvent<{ hash: string }>;
type IconListener = (event: IconMessage) => void;

// FakeBroadcastChannel records the messages one fixture module posts and lets a
// test deliver a message the way another tab would.
class FakeBroadcastChannel {
  static instances: FakeBroadcastChannel[] = [];

  readonly posted: unknown[] = [];
  private readonly listeners: IconListener[] = [];

  constructor(readonly name: string) {
    FakeBroadcastChannel.instances.push(this);
  }

  addEventListener(_type: string, listener: IconListener): void {
    this.listeners.push(listener);
  }

  removeEventListener(): void {}

  postMessage(message: unknown): void {
    this.posted.push(message);
  }

  close(): void {}

  receive(hash: string): void {
    for (const listener of this.listeners) {
      listener({ data: { hash } } as IconMessage);
    }
  }
}

describe("fixture server icon channel", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.resetModules();
    FakeBroadcastChannel.instances = [];
  });

  it("applies a change from another tab without echoing it back", async () => {
    vi.stubGlobal("BroadcastChannel", FakeBroadcastChannel);
    vi.resetModules();
    const fixtures = await import("./avatarFixtures");

    const seen: string[] = [];
    fixtures.subscribeFixtureServerIcon((hash) => seen.push(hash));

    const channel = FakeBroadcastChannel.instances.find(
      (instance) => instance.name === "rostalk.fixture.serverIcon",
    );
    expect(channel).toBeDefined();

    // Another tab changed the icon: the local state follows, nothing is posted.
    channel?.receive("aa");
    expect(seen).toEqual(["aa"]);
    expect(channel?.posted).toEqual([]);

    // A local change is applied and announced exactly once.
    fixtures.fixtureClearServerIcon();
    expect(seen).toEqual(["aa", ""]);
    expect(channel?.posted).toEqual([{ hash: "" }]);
  });
});
