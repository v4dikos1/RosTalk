import type { MessageView } from "@/core/api";
import { buildFeedRows } from "@/lib/chatFeed";

import {
  captureAnchor,
  resolveAnchor,
  type FeedItem,
  type ScrollMemory,
} from "./chatScroll";

function message(id: number): MessageView {
  return {
    id,
    channelId: 1,
    senderId: 2,
    recipientId: 0,
    senderNickname: "Anya",
    body: `message ${id}`,
    // One day, so `buildFeedRows` adds a single date separator at the top.
    createdAtUnixMs: 1_700_000_000_000 + id,
    editedAtUnixMs: 0,
    attachments: [],
    mentionUserIds: [],
  };
}

function rowsOf(...ids: number[]) {
  return buildFeedRows(ids.map(message), 0, "ru");
}

/** A viewport where every row is 80 px tall. */
function itemsOf(count: number): FeedItem[] {
  return Array.from({ length: count }, (_, index) => ({
    index,
    start: index * 80,
  }));
}

describe("captureAnchor", () => {
  it("captures the first visible message, not a separator", () => {
    // Row 0 is the date separator (0..80), row 1 the first message.
    const rows = rowsOf(1, 2, 3);
    const memory = captureAnchor(rows, itemsOf(rows.length), 30, false);

    expect(rows[0]?.kind).toBe("date");
    expect(memory).toEqual({
      anchorId: 1,
      offsetPx: 50,
      atBottom: false,
    });
  });

  it("keeps the message that owns the top edge with a negative offset", () => {
    const rows = rowsOf(1, 2, 3);
    // scrollTop = 200 sits 40 px into the row of message 2 (index 2).
    const memory = captureAnchor(rows, itemsOf(rows.length), 200, false);

    expect(memory).toEqual({
      anchorId: 2,
      offsetPx: -40,
      atBottom: false,
    });
  });

  it("remembers a feed left at the bottom without an anchor", () => {
    const rows = rowsOf(1, 2, 3);
    const memory = captureAnchor(rows, itemsOf(rows.length), 240, true);

    expect(memory).toEqual({ anchorId: 0, offsetPx: 0, atBottom: true });
  });

  it("returns null when nothing is rendered to anchor to", () => {
    expect(captureAnchor([], [], 0, false)).toBeNull();
  });
});

describe("resolveAnchor", () => {
  it("finds the same message at its new index", () => {
    const rows = rowsOf(1, 2, 3);
    const memory: ScrollMemory = {
      anchorId: 3,
      offsetPx: -12,
      atBottom: false,
    };

    // Date separator, then messages 1, 2, 3.
    expect(resolveAnchor(rows, memory)).toEqual({ index: 3, offsetPx: -12 });
  });

  it("resolves a deleted anchor to the nearest older message", () => {
    const rows = rowsOf(1, 2, 4);
    const memory: ScrollMemory = {
      anchorId: 3,
      offsetPx: 24,
      atBottom: false,
    };

    // Message 2 is at index 2 and is the closest cached message below 3.
    expect(resolveAnchor(rows, memory)).toEqual({ index: 2, offsetPx: 24 });
  });

  it("falls back to bottom when nothing older is cached", () => {
    const rows = rowsOf(5, 6);
    const memory: ScrollMemory = {
      anchorId: 3,
      offsetPx: 0,
      atBottom: false,
    };

    expect(resolveAnchor(rows, memory)).toBe("bottom");
  });

  it("atBottom memory always resolves to bottom", () => {
    const rows = rowsOf(1, 2, 3);
    const memory: ScrollMemory = {
      anchorId: 2,
      offsetPx: 10,
      atBottom: true,
    };

    expect(resolveAnchor(rows, memory)).toBe("bottom");
  });
});
