/*
 * RosTalk music host bridge (stage P41).
 *
 * This page is served by the loopback proxy on its own origin. It has no
 * WebView IPC and no proxy token: its only job is to frame the SoundCloud
 * widget and relay small commands and events between the RosTalk main frame
 * and `SC.Widget`.
 *
 * Inbound messages from `window.parent`:
 *   { type: "load", url: "https://soundcloud.com/<user>/<track>" }
 *   { type: "play" } { type: "pause" }
 *   { type: "seek", ms: 12345 }
 *   { type: "volume", value: 0..100 }
 *   { type: "query" }
 *
 * Outbound messages:
 *   { type: "ready" }
 *   { type: "play" } { type: "pause" } { type: "finish" }
 *   { type: "seek" } { type: "error", kind: "api" | "widget" | "invalid_url" }
 *   { type: "sound", title, author, permalink }
 *   { type: "position", ms }
 *
 * Every reply names its target origin. Nothing is ever posted with "*".
 */
(function () {
  "use strict";

  var PARENT_ORIGINS = [
    "http://tauri.localhost",
    "tauri://localhost",
    /*
     * The production CSP does not let this origin frame the host page; it is
     * allowed only by the development CSP. Keeping it in the same embedded
     * script avoids serving a second, build-specific JavaScript file.
     */
    "http://localhost:1420",
  ];
  var MAX_TRACK_URL = 512;
  var PLAYER_API = "https://w.soundcloud.com/player/api.js";
  var PROGRESS_INTERVAL_MS = 500;

  var mount = document.getElementById("player");
  var frame = null;
  var widget = null;
  var widgetReady = false;
  var apiLoading = false;
  var parentOrigin = null;
  var queued = [];
  var lastProgressAt = 0;

  function report(message) {
    if (parentOrigin !== null) {
      window.parent.postMessage(message, parentOrigin);
      return;
    }
    /*
     * Until the first accepted command the real parent origin is unknown. A
     * browser drops a message whose targetOrigin does not match, so posting to
     * every allowed origin reaches exactly the frame that loaded this page.
     */
    for (var index = 0; index < PARENT_ORIGINS.length; index += 1) {
      window.parent.postMessage(message, PARENT_ORIGINS[index]);
    }
  }

  /* Mirrors server/internal/music/url.go validSlug: ASCII only. */
  function validSlug(segment) {
    if (segment.length === 0) {
      return false;
    }
    for (var index = 0; index < segment.length; index += 1) {
      var code = segment.charCodeAt(index);
      var letter = (code >= 65 && code <= 90) || (code >= 97 && code <= 122);
      var digit = code >= 48 && code <= 57;
      if (!letter && !digit && code !== 45 && code !== 95) {
        return false;
      }
    }
    return true;
  }

  /*
   * Validates a track link again, after the core and the server already did.
   * The host page is the last place that turns a message into a widget URL, so
   * it never trusts the value it receives. Returns the canonical
   * `https://soundcloud.com/<user>/<track>[/s-<secret>]` form or null.
   */
  function trackUrl(raw) {
    if (typeof raw !== "string") {
      return null;
    }
    var link = raw.trim();
    if (link.length === 0 || link.length > MAX_TRACK_URL) {
      return null;
    }
    if (link.indexOf("\\") !== -1) {
      return null;
    }
    for (var index = 0; index < link.length; index += 1) {
      var code = link.charCodeAt(index);
      if (code < 0x20 || code === 0x7f) {
        return null;
      }
    }

    var parsed;
    try {
      parsed = new URL(link);
    } catch (error) {
      return null;
    }
    if (parsed.protocol !== "https:" || parsed.username || parsed.password) {
      return null;
    }
    if (parsed.port !== "") {
      return null;
    }
    var host = parsed.hostname.toLowerCase();
    if (
      host !== "soundcloud.com" &&
      host !== "www.soundcloud.com" &&
      host !== "m.soundcloud.com"
    ) {
      return null;
    }
    /* Encoded separators would let one segment become two after decoding. */
    if (parsed.pathname.indexOf("%") !== -1) {
      return null;
    }

    var segments = parsed.pathname.replace(/^\//, "").split("/");
    if (segments.length < 2 || segments.length > 3) {
      return null;
    }
    for (var segment = 0; segment < segments.length; segment += 1) {
      if (!validSlug(segments[segment])) {
        return null;
      }
    }
    /* /<user>/sets/<name> is a playlist, never a track. */
    if (segments[1] === "sets") {
      return null;
    }
    if (
      segments.length === 3 &&
      (segments[2].slice(0, 2) !== "s-" || segments[2].length <= 2)
    ) {
      return null;
    }

    var canonical = "https://soundcloud.com/" + segments.join("/");
    return canonical.length > MAX_TRACK_URL ? null : canonical;
  }

  /*
   * The iframe URL is built with URL and searchParams, never by concatenating
   * the track into the query. `visual=false` keeps the classic 166 px player
   * that carries SoundCloud's own attribution.
   */
  function playerUrl(track) {
    var player = new URL("https://w.soundcloud.com/player/");
    player.searchParams.set("url", track);
    player.searchParams.set("visual", "false");
    player.searchParams.set("auto_play", "false");
    player.searchParams.set("hide_related", "true");
    player.searchParams.set("show_comments", "false");
    player.searchParams.set("show_user", "true");
    return player.toString();
  }

  function describeSound(sound) {
    if (!sound) {
      return;
    }
    var user = sound.user || {};
    report({
      type: "sound",
      title: String(sound.title || "").slice(0, 300),
      author: String(user.username || "").slice(0, 100),
      permalink: String(sound.permalink_url || "").slice(0, MAX_TRACK_URL),
    });
  }

  function publishSound() {
    if (widget !== null && widgetReady) {
      widget.getCurrentSound(describeSound);
    }
  }

  function publishPosition() {
    if (widget === null || !widgetReady) {
      return;
    }
    widget.getPosition(function (ms) {
      if (typeof ms === "number" && isFinite(ms)) {
        report({ type: "position", ms: Math.max(0, Math.round(ms)) });
      }
    });
  }

  function whenReady(action) {
    if (widget !== null && widgetReady) {
      action();
      return;
    }
    queued.push(action);
  }

  function flushQueued() {
    var pending = queued;
    queued = [];
    for (var index = 0; index < pending.length; index += 1) {
      pending[index]();
    }
  }

  function bindWidget() {
    var events = window.SC.Widget.Events;

    widget.bind(events.READY, function () {
      widgetReady = true;
      report({ type: "ready" });
      publishSound();
      publishPosition();
      flushQueued();
    });
    widget.bind(events.PLAY, function () {
      report({ type: "play" });
      publishPosition();
    });
    widget.bind(events.PAUSE, function () {
      report({ type: "pause" });
      publishPosition();
    });
    widget.bind(events.FINISH, function () {
      report({ type: "finish" });
      publishPosition();
    });
    widget.bind(events.SEEK, function () {
      report({ type: "seek" });
      publishPosition();
    });
    widget.bind(events.PLAY_PROGRESS, function () {
      var now = Date.now();
      if (now - lastProgressAt < PROGRESS_INTERVAL_MS) {
        return;
      }
      lastProgressAt = now;
      publishPosition();
    });
    widget.bind(events.ERROR, function () {
      report({ type: "error", kind: "widget" });
    });
  }

  function attachWidget() {
    if (frame === null || widget !== null) {
      return;
    }
    if (!window.SC || typeof window.SC.Widget !== "function") {
      return;
    }
    widget = window.SC.Widget(frame);
    bindWidget();
  }

  function ensureApi() {
    if (window.SC && typeof window.SC.Widget === "function") {
      attachWidget();
      return;
    }
    if (apiLoading) {
      return;
    }
    apiLoading = true;
    var script = document.createElement("script");
    script.src = PLAYER_API;
    script.async = true;
    script.onload = function () {
      apiLoading = false;
      attachWidget();
    };
    script.onerror = function () {
      apiLoading = false;
      report({ type: "error", kind: "api" });
    };
    (document.head || document.documentElement).appendChild(script);
  }

  function loadTrack(track) {
    if (frame === null) {
      frame = document.createElement("iframe");
      frame.id = "soundcloud-player";
      frame.title = "SoundCloud player";
      frame.height = "166";
      frame.setAttribute("allow", "autoplay");
      frame.setAttribute("frameborder", "0");
      frame.src = playerUrl(track);
      mount.replaceChildren(frame);
      ensureApi();
      return;
    }
    if (widget !== null && widgetReady) {
      widget.load(track, {
        auto_play: false,
        callback: function () {
          publishSound();
          publishPosition();
        },
      });
      return;
    }
    frame.src = playerUrl(track);
  }

  function onMessage(event) {
    if (event.source !== window.parent) {
      return;
    }
    if (PARENT_ORIGINS.indexOf(event.origin) === -1) {
      return;
    }
    var message = event.data;
    if (
      message === null ||
      typeof message !== "object" ||
      typeof message.type !== "string"
    ) {
      return;
    }
    parentOrigin = event.origin;

    switch (message.type) {
      case "load": {
        var track = trackUrl(message.url);
        if (track === null) {
          report({ type: "error", kind: "invalid_url" });
          return;
        }
        loadTrack(track);
        return;
      }
      case "play":
        whenReady(function () {
          widget.play();
        });
        return;
      case "pause":
        whenReady(function () {
          widget.pause();
        });
        return;
      case "seek": {
        var ms = Number(message.ms);
        if (!isFinite(ms) || ms < 0) {
          return;
        }
        var target = Math.round(ms);
        whenReady(function () {
          widget.seekTo(target);
        });
        return;
      }
      case "volume": {
        var value = Number(message.value);
        if (!isFinite(value)) {
          return;
        }
        var volume = Math.max(0, Math.min(100, Math.round(value)));
        whenReady(function () {
          widget.setVolume(volume);
        });
        return;
      }
      case "query":
        whenReady(function () {
          publishSound();
          publishPosition();
        });
        return;
      default:
        return;
    }
  }

  window.addEventListener("message", onMessage, false);
  report({ type: "ready" });
})();
