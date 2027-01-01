import { describe, expect, it } from "vitest";

import type { QueuedMusicTrack } from "@/core/api";

import {
  filterQueuedTracks,
  moveQueueSelection,
  queueTrackLabel,
} from "./musicQueue";

const queue: QueuedMusicTrack[] = [
  {
    id: 1,
    url: "https://soundcloud.com/artist/aurora",
    addedBy: 1,
  },
  {
    id: 2,
    url: "https://soundcloud.com/other/Deep_Bass?si=token#t=30",
    addedBy: 2,
  },
  {
    id: 3,
    url: "https://soundcloud.com/artist/zephyr",
    addedBy: 1,
  },
];

describe("queueTrackLabel", () => {
  it("shows the canonical path without host, query or fragment", () => {
    expect(queueTrackLabel("https://soundcloud.com/artist/aurora")).toBe(
      "artist/aurora",
    );
    expect(
      queueTrackLabel("https://soundcloud.com/other/Deep_Bass?si=token#t=30"),
    ).toBe("other/Deep_Bass");
    expect(queueTrackLabel("HTTPS://SOUNDCLOUD.COM/Artist/Track/")).toBe(
      "Artist/Track",
    );
  });

  it("keeps a malformed value readable instead of guessing", () => {
    expect(queueTrackLabel("  not-a-link  ")).toBe("not-a-link");
    expect(queueTrackLabel("https://soundcloud.com/?x=1")).toBe(
      "https://soundcloud.com/?x=1",
    );
  });
});

describe("filterQueuedTracks", () => {
  it("keeps the server order for an empty query", () => {
    const result = filterQueuedTracks(queue, "   ");
    expect(result).toEqual(queue);
    expect(result).not.toBe(queue);
  });

  it("matches the canonical path case-insensitively and requires every token", () => {
    expect(filterQueuedTracks(queue, "ZEPH").map((entry) => entry.id)).toEqual([
      3,
    ]);
    expect(
      filterQueuedTracks(queue, "artist zephyr").map((entry) => entry.id),
    ).toEqual([3]);
    expect(filterQueuedTracks(queue, "deep bass").map((entry) => entry.id)).toEqual([
      2,
    ]);
    expect(filterQueuedTracks(queue, "other deep")).toEqual([queue[1]]);
  });

  it("returns no entries when nothing matches", () => {
    expect(filterQueuedTracks(queue, "missing")).toEqual([]);
  });
});

describe("moveQueueSelection", () => {
  it("moves and clamps within the filtered list", () => {
    expect(moveQueueSelection(0, 3, "ArrowDown")).toBe(1);
    expect(moveQueueSelection(2, 3, "ArrowDown")).toBe(2);
    expect(moveQueueSelection(0, 3, "ArrowUp")).toBe(0);
    expect(moveQueueSelection(1, 3, "Home")).toBe(0);
    expect(moveQueueSelection(1, 3, "End")).toBe(2);
    expect(moveQueueSelection(1, 3, "Tab")).toBeNull();
    expect(moveQueueSelection(0, 0, "ArrowDown")).toBeNull();
    expect(moveQueueSelection(5, 3, "ArrowUp")).toBe(1);
  });
});
