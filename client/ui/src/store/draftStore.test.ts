import type { CoreState } from "@/core/api";
import { fixtureState } from "@/mock/fixtures";

import { useCoreStore } from "./coreStore";
import { openDraft } from "./draftStore";

const channel = { kind: "channel", channelId: 2 } as const;
const dm = { kind: "dm", peerId: 2 } as const;

describe("session drafts", () => {
  beforeEach(() => {
    useCoreStore.setState({ state: null });
    useCoreStore.setState({ state: fixtureState });
  });

  it.each([
    ["disconnect", { connection: "disconnected" }],
    ["reconnect", { connection: "reconnecting" }],
    ["identity", { selfUserId: 3 }],
    ["server", { server: { ...fixtureState.server!, id: "another" } }],
    ["permission loss", { permissions: null }],
  ] satisfies [string, Partial<CoreState>][])("forgets drafts on %s, even after returning", (_, patch) => {
    const old = openDraft(channel);
    old.setState({ text: "first", sending: true });
    openDraft(dm).setState({ replyId: 7 });
    useCoreStore.setState({ state: { ...fixtureState, ...patch } });
    useCoreStore.setState({ state: fixtureState });
    expect(openDraft(channel).getState().text).toBe("");
    expect(openDraft(dm).getState().replyId).toBeUndefined();
    openDraft(channel).setState({ text: "new" });
    old.setState({ sending: false });
    expect(openDraft(channel).getState().text).toBe("new");
  });

  it("does not carry a legacy DM draft across permission or server changes", () => {
    const legacy = { ...fixtureState, members: [] };
    useCoreStore.getState().snapshot(legacy);
    openDraft(dm).setState({ text: "allowed" });
    expect(openDraft(dm).getState().text).toBe("allowed");
    useCoreStore.getState().snapshot({ ...legacy, permissions: null });
    openDraft(dm).setState({ text: "denied" });
    useCoreStore.getState().snapshot(legacy);
    expect(openDraft(dm).getState().text).toBe("");
    openDraft(dm).setState({ text: "first server" });
    useCoreStore.getState().snapshot({ ...legacy, server: { ...legacy.server!, id: "second" } });
    expect(openDraft(dm).getState().text).toBe("");
  });

  it("does not treat removal of the last directory row as a legacy snapshot", () => {
    const members = fixtureState.members.filter((member) => member.id === dm.peerId);
    useCoreStore.getState().snapshot({ ...fixtureState, members });
    openDraft(dm).setState({ text: "removed" });
    useCoreStore.getState().delta({ type: "memberRemoved", payload: { userId: dm.peerId } });
    openDraft(dm).setState({ text: "stale" });
    useCoreStore.getState().snapshot(fixtureState);
    expect(openDraft(dm).getState().text).toBe("");
  });

  it("removes only the missing conversation, including an offline member", () => {
    openDraft(channel).setState({ text: "channel" });
    openDraft(dm).setState({ text: "direct" });
    const offline = { ...fixtureState, users: [] };
    useCoreStore.setState({ state: offline });
    expect(openDraft(dm).getState().text).toBe("direct");
    useCoreStore.setState({ state: { ...offline, members: [] } });
    expect(openDraft(dm).getState().text).toBe("");
    expect(openDraft(channel).getState().text).toBe("channel");
    useCoreStore.setState({ state: { ...offline, channels: [] } });
    expect(openDraft(channel).getState().text).toBe("");
  });

  it("bounds the count and text size by evicting the least recently edited drafts", () => {
    const members = Array.from({ length: 51 }, (_, i) => ({ ...fixtureState.members[0]!, id: i + 2 }));
    useCoreStore.setState({ state: { ...fixtureState, members } });
    const peer = (peerId: number) => openDraft({ kind: "dm", peerId });
    for (const { id } of members) peer(id).setState({ text: "a" });
    expect(peer(2).getState().text).toBe("");
    expect(peer(3).getState().text).toBe("a");
    for (let id = 3; id < 12; id++) peer(id).setState({ text: "x".repeat(4000) });
    expect(peer(3).getState().text).toBe("");
    expect(peer(4).getState().text).toHaveLength(4000);
  });
});
