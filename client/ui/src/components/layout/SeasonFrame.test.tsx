import { act, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { AppearancePreset } from "@/core/api";
import { fixtureSettings } from "@/mock/fixtures";
import { useSettingsStore } from "@/store/settingsStore";

import { SeasonFrame } from "./SeasonFrame";

function applyPreset(preset: AppearancePreset) {
  useSettingsStore.setState({
    settings: {
      ...structuredClone(fixtureSettings),
      appearance: { ...fixtureSettings.appearance, preset },
    },
    loaded: true,
    error: null,
  });
}

function setHidden(value: boolean) {
  Object.defineProperty(document, "hidden", {
    configurable: true,
    get: () => value,
  });
}

function visibility(value: boolean) {
  setHidden(value);
  act(() => {
    document.dispatchEvent(new Event("visibilitychange"));
  });
}

describe("SeasonFrame", () => {
  beforeEach(() => {
    setHidden(false);
  });

  afterEach(() => {
    setHidden(false);
  });

  it("is absent outside the New Year preset", () => {
    for (const preset of [
      "rostalk",
      "paper",
      "midnight",
      "frost",
      "contrast",
    ] as const) {
      applyPreset(preset);
      const { unmount } = render(<SeasonFrame />);
      expect(screen.queryByTestId("season-frame"), preset).toBeNull();
      unmount();
    }
  });

  it("paints a garland and two snow layers under the panels", () => {
    applyPreset("newyear");
    const { container } = render(<SeasonFrame />);

    const frame = screen.getByTestId("season-frame");
    expect(frame).toHaveAttribute("aria-hidden", "true");
    expect(frame).toHaveClass("pointer-events-none");
    expect(frame).toHaveAttribute("data-paused", "false");

    const garland = screen.getByTestId("season-garland");
    expect(garland).toHaveAttribute("aria-hidden", "true");
    expect(screen.getByTestId("season-lights")).toBeInTheDocument();

    // Sparse, not a blizzard: two snow tiles and one lights overlay, which is
    // also exactly the motion budget.
    expect(container.querySelectorAll(".season-snow")).toHaveLength(2);
    expect(container.querySelectorAll("[class*='season-snow-']")).toHaveLength(2);
  });

  it("pauses while the window is hidden and resumes without a reload", () => {
    applyPreset("newyear");
    render(<SeasonFrame />);
    const frame = screen.getByTestId("season-frame");

    expect(frame).toHaveAttribute("data-paused", "false");
    visibility(true);
    expect(frame).toHaveAttribute("data-paused", "true");
    visibility(false);
    expect(frame).toHaveAttribute("data-paused", "false");
  });

  it("starts paused when the layer mounts into a hidden window", () => {
    applyPreset("newyear");
    setHidden(true);
    render(<SeasonFrame />);
    expect(screen.getByTestId("season-frame")).toHaveAttribute(
      "data-paused",
      "true",
    );
  });

  it("drops the visibility listener on unmount", () => {
    applyPreset("newyear");
    const remove = vi.spyOn(document, "removeEventListener");
    const { unmount } = render(<SeasonFrame />);

    unmount();
    expect(remove).toHaveBeenCalledWith("visibilitychange", expect.any(Function));

    // The negative case: the detached listener must not touch React anymore.
    remove.mockClear();
    expect(() => visibility(true)).not.toThrow();
    expect(remove).not.toHaveBeenCalled();
  });

  it("does not subscribe outside the New Year preset", () => {
    applyPreset("rostalk");
    const add = vi.spyOn(document, "addEventListener");
    render(<SeasonFrame />);
    expect(add).not.toHaveBeenCalled();
  });
});
