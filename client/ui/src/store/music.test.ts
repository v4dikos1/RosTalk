import { describe, expect, it } from "vitest";

import type { ChannelMusicView } from "@/core/api";

import {
  initialMusicState,
  musicReducer,
  widgetVolume,
  type MusicState,
} from "./music";

const track: ChannelMusicView = {
  url: "https://soundcloud.com/artist/track",
  startedBy: 7,
  paused: false,
  positionMs: 1_000,
  revision: 3,
  provider: "soundcloud",
  title: "",
  author: "",
  durationMs: 0,
};

function withRoom(music: ChannelMusicView | null): MusicState {
  return musicReducer(initialMusicState, { type: "room", music });
}

describe("musicReducer", () => {
  it("moves idle -> loading -> playing on the first track", () => {
    const loading = withRoom(track);
    expect(loading.phase).toBe("loading");
    expect(loading.url).toBe(track.url);

    const playing = musicReducer(loading, { type: "loaded" });
    expect(playing.phase).toBe("playing");
  });

  it("enters paused when the room is paused and returns to playing", () => {
    const pausedRoom = { ...track, paused: true, revision: 4 };
    let state = musicReducer(withRoom(track), { type: "loaded" });
    state = musicReducer(state, { type: "room", music: pausedRoom });
    expect(state.phase).toBe("paused");
    expect(state.paused).toBe(true);

    state = musicReducer(state, {
      type: "room",
      music: { ...track, revision: 5 },
    });
    expect(state.phase).toBe("playing");
    expect(state.paused).toBe(false);
  });

  it("goes back to idle when the server removes the track", () => {
    const playing = musicReducer(withRoom(track), { type: "loaded" });
    const idle = musicReducer(playing, { type: "room", music: null });
    expect(idle).toEqual(initialMusicState);
  });

  it("ignores a stale or duplicate revision of the same track", () => {
    const playing = musicReducer(withRoom(track), { type: "loaded" });
    expect(
      musicReducer(playing, {
        type: "room",
        music: { ...track, revision: 3, paused: true, positionMs: 0 },
      }),
    ).toBe(playing);
    expect(
      musicReducer(playing, {
        type: "room",
        music: { ...track, revision: 2 },
      }),
    ).toBe(playing);
  });

  it("ignores playback events while idle but remembers the bridge", () => {
    expect(musicReducer(initialMusicState, { type: "play" })).toBe(
      initialMusicState,
    );
    expect(musicReducer(initialMusicState, { type: "pause" })).toBe(
      initialMusicState,
    );
    expect(musicReducer(initialMusicState, { type: "loaded" })).toBe(
      initialMusicState,
    );
    expect(
      musicReducer(initialMusicState, { type: "ready" }),
    ).toEqual({ ...initialMusicState, widgetReady: true });
  });

  it("keeps mute until the next track and clears it for a new one", () => {
    let state = musicReducer(withRoom(track), { type: "loaded" });
    state = musicReducer(state, { type: "mute", muted: true });
    expect(state.localMuted).toBe(true);

    state = musicReducer(state, {
      type: "room",
      music: { ...track, revision: 4 },
    });
    expect(state.localMuted).toBe(true);

    state = musicReducer(state, {
      type: "room",
      music: {
        ...track,
        url: "https://soundcloud.com/artist/next",
        revision: 5,
      },
    });
    expect(state.localMuted).toBe(false);
  });

  it("records the error kind and the click requirement", () => {
    let state = musicReducer(withRoom(track), { type: "loaded" });
    state = musicReducer(state, { type: "error", kind: "network" });
    expect(state.error).toBe("network");
    state = musicReducer(state, { type: "needsClick", needed: true });
    expect(state.needsClick).toBe(true);

    // A widget play proves autoplay worked and clears the click prompt.
    state = musicReducer(state, { type: "play" });
    expect(state.needsClick).toBe(false);
  });

  it("keeps the widget permalink for the copy action", () => {
    let state = musicReducer(withRoom(track), { type: "loaded" });
    state = musicReducer(state, {
      type: "sound",
      permalink: "https://soundcloud.com/artist/track?secret=kept",
    });
    expect(state.permalink).toBe(
      "https://soundcloud.com/artist/track?secret=kept",
    );
    expect(state.phase).toBe("playing");
  });
});

describe("widgetVolume", () => {
  it("applies the slider, ducking and deafen rules", () => {
    expect(widgetVolume(70, true, false, false)).toBe(70);
    expect(widgetVolume(70, true, false, true)).toBe(53);
    expect(widgetVolume(70, false, false, true)).toBe(70);
    expect(widgetVolume(70, true, true, false)).toBe(0);
    expect(widgetVolume(70, true, true, true)).toBe(0);
  });

  it("clamps the slider and survives a broken stored value", () => {
    expect(widgetVolume(250, false, false, false)).toBe(100);
    expect(widgetVolume(-10, false, false, false)).toBe(0);
    expect(widgetVolume(Number.NaN, false, false, false)).toBe(70);
  });
});
