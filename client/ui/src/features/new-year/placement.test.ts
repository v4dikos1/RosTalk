import { expect, it } from "vitest";
import type { Placement } from "./api";
import { clampCrown, isWithinCrown, openPlacement, validRotation } from "./placement";

it("clamps to the server crown boundary", () => {
  expect(isWithinCrown(902, 650)).toBe(true);
  expect(isWithinCrown(903, 650)).toBe(false);
  expect(isWithinCrown(902, 650, false)).toBe(false);
  expect(isWithinCrown(500, 49)).toBe(false);
  for (const [x, y] of [[0, 0], [1000, 1000], [0, 930], [1000, 140]]) {
    const p = clampCrown(x!, y!);
    expect(isWithinCrown(p.x, p.y)).toBe(true);
  }
});

it("offers the top to only the first star", () => {
  const first = openPlacement([], "star-topper");
  expect(first).toEqual({ x: 500, y: 0 });
  const copy = openPlacement([{ ...first, itemId: "star-topper", scale: 100, rotation: 0 }], "star-topper");
  expect(isWithinCrown(copy.x, copy.y)).toBe(true);
});

it("suggests distinct positions on a crowded tree", () => {
  const placements: Placement[] = [];
  for (let i = 0; i < 125; i++) {
    placements.push({ itemId: "ball-red", ...openPlacement(placements, "ball-red"), scale: 100, rotation: 0 });
  }
  const extra = openPlacement(placements, "ball-red");
  expect(new Set([...placements, extra].map((p) => [p.x, p.y].join(","))).size).toBe(126);
  expect(isWithinCrown(extra.x, extra.y)).toBe(true);
});
it("accepts only integer server rotation bounds", () => {
  expect([-46, 46, 0.5, NaN].map(validRotation)).toEqual([false, false, false, false]);
  expect([-45, 0, 45].map(validRotation)).toEqual([true, true, true]);
});
