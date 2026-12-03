/*
 * Fake SoundCloud widget API for the P41 Playwright run (A6).
 *
 * This file is served only through a `page.route` in the spec. It replaces
 * `https://w.soundcloud.com/player/api.js` and the A4 host bridge with an
 * in-memory widget: no SoundCloud network, no nested remote frame.
 *
 * The bridge protocol is the one A4 defines:
 *   in:  load/play/pause/seek/volume/query
 *   out: ready/loaded/play/pause/finish/seek/error/sound/position
 *
 * `window.__fakeWidget` is the Playwright control surface. It is not part of
 * any production bundle.
 */
(function () {
  "use strict";

  var parentOrigin = window.location.origin;
  var state = {
    url: null,
    paused: true,
    position: 0,
    volume: 100,
    blocked: false,
    commands: [],
    events: [],
  };

  try {
    state.blocked =
      window.localStorage.getItem("rostalk.fixture.music.blocked") === "1";
  } catch {
    state.blocked = false;
  }

  function post(message) {
    window.parent.postMessage(message, parentOrigin);
  }

  function emit(type, extra) {
    var message = Object.assign({ type: type }, extra || {});
    state.events.push(message);
    post(message);
  }

  function publishSound() {
    if (!state.url) {
      return;
    }
    emit("sound", {
      title: "Fake track",
      author: "Fixture",
      permalink: state.url,
    });
  }

  function publishPosition() {
    emit("position", { ms: Math.round(state.position) });
  }

  function unavailable() {
    return state.url.indexOf("unavailable") !== -1;
  }

  function handle(message) {
    if (!message || typeof message.type !== "string") {
      return;
    }
    state.commands.push(Object.assign({}, message));
    switch (message.type) {
      case "load":
        state.url = String(message.url || "");
        state.position = 0;
        state.paused = true;
        if (unavailable()) {
          emit("error", { kind: "invalid_url" });
          return;
        }
        emit("loaded");
        publishSound();
        publishPosition();
        return;
      case "play":
        // A browser-blocked autoplay never reaches PLAY; the listener then
        // gets the explicit "Слушать" button from the card.
        if (state.blocked) {
          return;
        }
        state.paused = false;
        emit("play");
        publishPosition();
        return;
      case "pause":
        state.paused = true;
        emit("pause");
        publishPosition();
        return;
      case "seek":
        state.position = Number(message.ms) || 0;
        emit("seek");
        publishPosition();
        return;
      case "volume":
        state.volume = Math.max(
          0,
          Math.min(100, Math.round(Number(message.value) || 0)),
        );
        return;
      case "query":
        publishSound();
        publishPosition();
        return;
      default:
        return;
    }
  }

  window.addEventListener("message", function (event) {
    if (event.source !== window.parent || event.origin !== parentOrigin) {
      return;
    }
    handle(event.data);
  });

  window.__fakeWidget = {
    get url() {
      return state.url;
    },
    get paused() {
      return state.paused;
    },
    get position() {
      return state.position;
    },
    get volume() {
      return state.volume;
    },
    get commands() {
      return state.commands.slice();
    },
    get events() {
      return state.events.slice();
    },
    setBlocked: function (blocked) {
      state.blocked = !!blocked;
    },
    play: function () {
      if (state.blocked) {
        return;
      }
      state.paused = false;
      emit("play");
      publishPosition();
    },
    pause: function () {
      state.paused = true;
      emit("pause");
      publishPosition();
    },
    seek: function (ms) {
      state.position = Number(ms) || 0;
      emit("seek");
      publishPosition();
    },
    finish: function () {
      state.paused = true;
      emit("finish");
    },
    fail: function (kind) {
      emit("error", { kind: kind || "widget" });
    },
  };

  // The host page only needs this name to exist; it never creates a nested
  // SoundCloud iframe in the fixture run.
  window.SC = {
    Widget: function () {
      return {};
    },
  };

  emit("ready");
})();
