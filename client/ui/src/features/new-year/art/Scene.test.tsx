import { readdirSync } from "node:fs";
import { resolve } from "node:path";
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { Ornament, ornamentUrls } from "./Ornament";
import { growthImage, isWithinCrown, Scene } from "./Scene";

describe("New Year art", () => {
  it("maps every sprite locally and falls back for unknown and inherited ids", () => {
    expect(Object.keys(ornamentUrls).sort()).toEqual(readdirSync(resolve("src/assets/newyear/ornaments")).map((name) => name.replace(/\.webp$/, "")).sort());
    expect(Object.keys(ornamentUrls)).toHaveLength(16);
    for (const id of Object.keys(ornamentUrls)) {
      const { unmount } = render(<Ornament itemId={id} locale="en" />);
      expect(screen.getByRole("img")).toHaveAttribute("src", expect.stringContaining(`${id}.webp`));
      unmount();
    }
    render(<Ornament itemId="toString" locale="ru" />);
    const fallback = screen.getByRole("img", { name: "Неизвестная игрушка" });
    expect(fallback).not.toHaveTextContent("?");
    expect(fallback.querySelector("svg")).not.toBeNull();
  });
  it("uses six growth stages and the exact crown boundary", () => {
    expect([0, 1, 7, 8, 15, 16, 23, 24, 30, 31].map(growthImage).map((src) => src.split("/").pop())).toEqual(["stage-0.webp", "stage-1.webp", "stage-1.webp", "stage-2.webp", "stage-2.webp", "stage-3.webp", "stage-3.webp", "stage-4.webp", "stage-4.webp", "tree-base.webp"]);
    expect(isWithinCrown(523, 140)).toBe(true);
    expect(isWithinCrown(524, 140)).toBe(false);
    expect(isWithinCrown(500, 139)).toBe(false);
    expect(isWithinCrown(500, 931)).toBe(false);
    expect(isWithinCrown(145, 930)).toBe(true);
    expect(isWithinCrown(144, 930)).toBe(false);
    expect(isWithinCrown(855, 930)).toBe(true);
    expect(isWithinCrown(856, 930)).toBe(false);
  });
  it("keeps the whole tree in frame at every growth day", () => {
    const { container, rerender } = render(<Scene growthDays={0} background="dusk" placements={[]} locale="en" />);
    const tree = container.querySelector<HTMLElement>(".ny-tree")!;
    expect(tree.style.height).toBe("");
    const stage = container.querySelector<HTMLImageElement>(".ny-tree-image")!;
    expect(stage.getAttribute("src")).toContain("stage-0.webp");
    rerender(<Scene growthDays={31} background="dusk" placements={[]} locale="en" />);
    expect(container.querySelector<HTMLImageElement>(".ny-tree-image")!.getAttribute("src")).toContain("tree-base.webp");
  });
  it("zooms, pans with the buttons and offers the whole tree only when zoomed", () => {
    const { container } = render(<Scene growthDays={31} background="dusk" placements={[]} locale="en" />);
    const camera = () => container.querySelector<HTMLElement>(".ny-camera")!;
    expect(camera().style.transform).toBe("translate(0px) scale(1)");
    expect(screen.queryByRole("button", { name: "Whole tree" })).toBeNull();
    expect(screen.getByRole("button", { name: "Zoom out" })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "Zoom in" }));
    expect(camera().style.transform).toBe("translate(0px) scale(1.5)");
    expect(screen.getByRole("button", { name: "Whole tree" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Whole tree" }));
    expect(camera().style.transform).toBe("translate(0px) scale(1)");
    expect(screen.queryByRole("button", { name: "Whole tree" })).toBeNull();
  });
  it("zooms with the plus, minus and zero keys and keeps the range", () => {
    const { container } = render(<Scene growthDays={31} background="dusk" placements={[]} locale="en" />);
    const scene = screen.getByRole("group", { name: "New Year tree" });
    const camera = () => container.querySelector<HTMLElement>(".ny-camera")!;
    for (let step = 0; step < 4; step += 1) fireEvent.keyDown(scene, { key: "+" });
    expect(camera().style.transform).toContain("scale(2.5)");
    expect(screen.getByRole("button", { name: "Zoom in" })).toBeDisabled();
    fireEvent.keyDown(scene, { key: "-" });
    expect(camera().style.transform).toContain("scale(2)");
    fireEvent.keyDown(scene, { key: "0" });
    expect(camera().style.transform).toBe("translate(0px) scale(1)");
  });
  it("leaves the camera alone when the key comes from a focused ornament", () => {
    const placements = [{ itemId: "ball-red", x: 500, y: 600, scale: 100, rotation: 0 }];
    const { container } = render(<Scene growthDays={31} background="dusk" placements={placements} locale="en" onSelect={vi.fn()} />);
    const scene = screen.getByRole("group", { name: "New Year tree" });
    scene.getBoundingClientRect = () => ({ x: 0, y: 0, left: 0, top: 0, width: 400, height: 300, right: 400, bottom: 300, toJSON: () => ({}) }) as DOMRect;
    const camera = () => container.querySelector<HTMLElement>(".ny-camera")!;
    fireEvent.keyDown(scene, { key: "+" });
    fireEvent.keyDown(scene, { key: "+" });
    const zoomed = camera().style.transform;
    expect(zoomed).toContain("scale(2)");
    // The ornament keeps its arrow keys; the camera must not move with them.
    fireEvent.keyDown(screen.getByRole("button", { name: "Red bauble" }), { key: "ArrowRight" });
    fireEvent.keyDown(screen.getByRole("button", { name: "Zoom in" }), { key: "ArrowDown" });
    expect(camera().style.transform).toBe(zoomed);
    // The scene itself still pans the view.
    fireEvent.keyDown(scene, { key: "ArrowRight" });
    expect(camera().style.transform).not.toBe(zoomed);
  });
  it("preserves overlap order, read-only mode and optional selection", () => {
    const placements = ["ball-red", "ball-blue"].map((itemId) => ({ itemId, x: 500, y: 600, scale: 100, rotation: 0 }));
    const select = vi.fn();
    const { container, rerender } = render(<Scene growthDays={8} background="aurora" placements={placements} locale="en" />);
    expect(screen.queryByRole("button", { name: "Red bauble" })).toBeNull();
    expect([...container.querySelectorAll(".ny-placement img")].map((img) => img.getAttribute("alt"))).toEqual(["Red bauble", "Blue bauble"]);
    rerender(<Scene growthDays={8} background="aurora" placements={placements} locale="en" onSelect={select} />);
    fireEvent.click(screen.getByRole("button", { name: "Blue bauble" }));
    expect(select).toHaveBeenCalledWith(1);
  });
});
