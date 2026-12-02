import { describe, expect, it } from "vitest";
import { clampPan, clampZoom, fit, isPanKey, keyPan, KEY_PAN_SHIFT_STEP, KEY_PAN_STEP, MAX_ZOOM, MIN_ZOOM, nextLevel, transformOf, WHEEL_BURST_MS, wheelStep, zoomAt } from "./camera";

const viewport = { width: 736, height: 600 };

describe("camera", () => {
  it("fits the whole tree at rest", () => {
    expect(fit()).toEqual({ z: 1, x: 0, y: 0 });
  });

  it("keeps the point under the cursor while zooming", () => {
    const point = { x: 400, y: 300 };
    const before = fit();
    const content = { x: (point.x - before.x) / before.z, y: (point.y - before.y) / before.z };
    let camera = zoomAt(before, point, 2, viewport);
    expect(camera).toEqual({ z: 2, x: -400, y: -300 });
    expect((point.x - camera.x) / camera.z).toBeCloseTo(content.x);
    expect((point.y - camera.y) / camera.z).toBeCloseTo(content.y);

    camera = zoomAt(camera, point, 2.5, viewport);
    expect(camera.z).toBe(2.5);
    expect((point.x - camera.x) / camera.z).toBeCloseTo(content.x);
    expect((point.y - camera.y) / camera.z).toBeCloseTo(content.y);

    camera = zoomAt(camera, point, 1.5, viewport);
    expect(camera.z).toBe(1.5);
    expect((point.x - camera.x) / camera.z).toBeCloseTo(content.x);
  });

  it("stops the pan at every edge", () => {
    expect(clampPan({ z: 2, x: 50, y: 0 }, viewport)).toEqual({ z: 2, x: 0, y: 0 });
    expect(clampPan({ z: 2, x: -5000, y: 0 }, viewport)).toEqual({ z: 2, x: -736, y: 0 });
    expect(clampPan({ z: 2, x: 0, y: 40 }, viewport)).toEqual({ z: 2, x: 0, y: 0 });
    expect(clampPan({ z: 2, x: 0, y: -5000 }, viewport)).toEqual({ z: 2, x: 0, y: -600 });
    expect(clampPan({ z: 2, x: -300, y: -280 }, viewport)).toEqual({ z: 2, x: -300, y: -280 });
    expect(clampPan({ z: 2.5, x: -5000, y: -5000 }, viewport)).toEqual({ z: 2.5, x: -1104, y: -900 });
    expect(clampPan({ z: 1, x: -200, y: -200 }, viewport)).toEqual({ z: 1, x: 0, y: 0 });
  });

  it("never leaves the 1 to 2.5 range", () => {
    expect(zoomAt(fit(), { x: 0, y: 0 }, 9, viewport).z).toBe(MAX_ZOOM);
    expect(zoomAt(fit(), { x: 0, y: 0 }, 0.2, viewport).z).toBe(MIN_ZOOM);
    expect(clampZoom(Number.NaN)).toBe(MIN_ZOOM);
    expect(clampZoom(-4)).toBe(MIN_ZOOM);
    expect([1, 1.5, 2, 2.5].map((level) => nextLevel(level, 1))).toEqual([1.5, 2, 2.5, 2.5]);
    expect([1, 1.5, 2, 2.5].map((level) => nextLevel(level, -1))).toEqual([1, 1, 1.5, 2]);
    expect(zoomAt(fit(), { x: 0, y: 0 }, 1, viewport)).toEqual({ z: 1, x: 0, y: 0 });
  });

  it("renders the transform and treats a wheel burst as one step", () => {
    expect(transformOf({ z: 2, x: -340, y: -260 })).toBe("translate(-340px, -260px) scale(2)");
    // A trackpad burst arrives within a few milliseconds: only the first event
    // steps. A deliberate notch or a held key is far apart and steps each time.
    expect(wheelStep(-1e9, 1000)).toBe(true);
    expect(wheelStep(1000, 1000 + WHEEL_BURST_MS - 1)).toBe(false);
    expect(wheelStep(1000, 1000 + WHEEL_BURST_MS)).toBe(true);
    expect(wheelStep(1000, 1400)).toBe(true);
  });

  it("pans with the arrow keys and stops at the scene edges", () => {
    for (const key of ["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"]) {
      expect(isPanKey(key)).toBe(true);
    }
    expect(isPanKey("PageDown")).toBe(false);

    const zoomed = { z: 2, x: -300, y: -200 };
    // Arrows move the view: right and down reveal that side of the scene.
    expect(keyPan(zoomed, "ArrowRight", false, viewport)).toEqual({ z: 2, x: -300 - KEY_PAN_STEP, y: -200 });
    expect(keyPan(zoomed, "ArrowDown", false, viewport)).toEqual({ z: 2, x: -300, y: -200 - KEY_PAN_STEP });
    expect(keyPan(zoomed, "ArrowLeft", false, viewport)).toEqual({ z: 2, x: -300 + KEY_PAN_STEP, y: -200 });
    expect(keyPan(zoomed, "ArrowUp", false, viewport)).toEqual({ z: 2, x: -300, y: -200 + KEY_PAN_STEP });
    expect(keyPan(zoomed, "ArrowRight", true, viewport)).toEqual({ z: 2, x: -300 - KEY_PAN_SHIFT_STEP, y: -200 });

    // Clamped at every edge, including the top-left corner of the content.
    expect(keyPan({ z: 2, x: 0, y: 0 }, "ArrowLeft", false, viewport)).toEqual({ z: 2, x: 0, y: 0 });
    expect(keyPan({ z: 2, x: 0, y: 0 }, "ArrowUp", false, viewport)).toEqual({ z: 2, x: 0, y: 0 });
    expect(keyPan({ z: 2, x: -700, y: -550 }, "ArrowRight", true, viewport)).toEqual({ z: 2, x: -736, y: -550 });
    expect(keyPan({ z: 2, x: -700, y: -550 }, "ArrowDown", true, viewport)).toEqual({ z: 2, x: -700, y: -600 });

    // At 1x the camera is already at rest and the keys keep it there.
    expect(keyPan(fit(), "ArrowRight", false, viewport)).toEqual(fit());
    expect(keyPan(fit(), "ArrowDown", true, viewport)).toEqual(fit());
  });
});
