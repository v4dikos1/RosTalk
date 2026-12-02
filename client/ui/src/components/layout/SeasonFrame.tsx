import { useEffect, useState } from "react";

import { useSettingsStore } from "@/store/settingsStore";

function hidden(): boolean {
  return typeof document !== "undefined" && document.hidden;
}

/**
 * Decoration for the New Year preset: a garland over the frame and sparse snow
 * in the gaps between the panels. The layer sits behind every opaque panel and
 * in front of the frame's background, so no flake can land on text, and it
 * never takes a click.
 *
 * Hidden windows pause the animation; the system motion setting is handled in
 * `season.css` because a media query applies to the open window by itself.
 */
export function SeasonFrame() {
  const preset = useSettingsStore((state) => state.settings?.appearance.preset);
  const [paused, setPaused] = useState(hidden);

  useEffect(() => {
    if (preset !== "newyear") {
      return;
    }
    const sync = () => setPaused(hidden());
    document.addEventListener("visibilitychange", sync);
    sync();
    return () => {
      document.removeEventListener("visibilitychange", sync);
    };
  }, [preset]);

  if (preset !== "newyear") {
    return null;
  }

  return (
    <div
      className="season-frame pointer-events-none"
      data-testid="season-frame"
      data-paused={paused ? "true" : "false"}
      aria-hidden="true"
    >
      <svg
        className="season-garland"
        data-testid="season-garland"
        width="100%"
        height="100%"
        aria-hidden="true"
        focusable="false"
      >
        <defs>
          <pattern
            id="season-wire"
            width="48"
            height="12"
            patternUnits="userSpaceOnUse"
          >
            <path className="season-wire" d="M0 1 C15 8 33 8 48 1" fill="none" />
          </pattern>
          <pattern
            id="season-bulbs"
            width="192"
            height="12"
            patternUnits="userSpaceOnUse"
          >
            <circle className="season-bulb-a" cx="24" cy="7.9" r="1.6" />
            <circle className="season-bulb-b" cx="72" cy="7.6" r="1.5" />
            <circle className="season-bulb-a" cx="120" cy="8" r="1.6" />
            <circle className="season-bulb-c" cx="168" cy="7.7" r="1.5" />
          </pattern>
          <pattern
            id="season-bulbs-bright"
            width="192"
            height="12"
            patternUnits="userSpaceOnUse"
          >
            <circle
              className="season-bulb-bright-a"
              cx="24"
              cy="7.9"
              r="1.9"
            />
            <circle
              className="season-bulb-bright-a"
              cx="120"
              cy="8"
              r="1.9"
            />
          </pattern>
        </defs>
        <rect width="100%" height="100%" fill="url(#season-wire)" />
        <rect width="100%" height="100%" fill="url(#season-bulbs)" />
        <rect
          className="season-lights"
          data-testid="season-lights"
          width="100%"
          height="100%"
          fill="url(#season-bulbs-bright)"
        />
      </svg>
      <div
        className="season-snow season-snow-far"
        data-testid="season-snow-far"
      />
      <div
        className="season-snow season-snow-near"
        data-testid="season-snow-near"
      />
    </div>
  );
}
