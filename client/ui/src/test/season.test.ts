import { readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

/**
 * `src/season.css` is the only place that moves in this stage. These checks
 * hold its budget: three animated layers, `transform` and `opacity` only, no
 * image or filter, a bounded snow density, a static variant under
 * `prefers-reduced-motion` and a pause while the window is hidden.
 */
const source = readFileSync(
  path.resolve(process.cwd(), "src/season.css"),
  "utf8",
);
const css = source.replace(/\/\*[\s\S]*?\*\//g, "");

/** Body of the block whose opening brace follows `index`. */
function blockAt(text: string, index: number): string {
  const open = text.indexOf("{", index);
  let depth = 0;
  for (let cursor = open; cursor < text.length; cursor += 1) {
    if (text[cursor] === "{") {
      depth += 1;
    } else if (text[cursor] === "}") {
      depth -= 1;
      if (depth === 0) {
        return text.slice(open + 1, cursor);
      }
    }
  }
  throw new Error("unbalanced block");
}

function ruleBody(selector: string): string {
  const index = css.indexOf(`${selector} {`);
  if (index < 0) {
    throw new Error(`missing rule: ${selector}`);
  }
  return blockAt(css, index);
}

function matchingBlocks(pattern: RegExp): Array<{ name: string; body: string }> {
  const found: Array<{ name: string; body: string }> = [];
  for (const match of css.matchAll(pattern)) {
    const index = (match.index ?? 0) + match[0].length;
    found.push({ name: match[1] ?? "", body: blockAt(css, index - 1) });
  }
  return found;
}

const keyframes = matchingBlocks(/@keyframes\s+([a-z-]+)\s*/g);

describe("season.css", () => {
  it("animates exactly three layers", () => {
    const declarations = [...css.matchAll(/\banimation\s*:/g)];
    expect(declarations).toHaveLength(3);
    expect(keyframes.map((item) => item.name).sort()).toEqual([
      "season-lights",
      "season-snow-far",
      "season-snow-near",
    ]);
  });

  it("moves transform and opacity only", () => {
    expect(keyframes).toHaveLength(3);
    for (const frame of keyframes) {
      const properties = [...frame.body.matchAll(/([a-z-]+)\s*:/g)].map(
        (match) => match[1],
      );
      for (const property of properties) {
        expect(
          ["transform", "opacity"],
          `${frame.name} animates ${property}`,
        ).toContain(property);
      }
    }
  });

  it("keeps expensive paint work out of the layer", () => {
    for (const forbidden of [
      "filter",
      "box-shadow",
      "blur(",
      "canvas",
      "requestAnimationFrame",
      "url(",
      "@import",
      "setInterval",
      "setTimeout",
    ]) {
      expect(css, forbidden).not.toContain(forbidden);
    }
    // Only flat radial flakes; no coloured washes or gradients between hues.
    expect(css).not.toMatch(/linear-gradient\(|conic-gradient\(/);
    // Promotion is limited to the two translating layers, declared once on
    // their shared rule.
    const promoted = [...css.matchAll(/([^{}]+)\{[^}]*will-change\s*:/g)].map(
      (match) => match[1]?.trim(),
    );
    expect(promoted).toEqual([".season-snow"]);
  });

  it("uses preset tokens instead of its own colours", () => {
    expect(css).not.toMatch(/#[0-9a-f]{3,8}\b/i);
    expect(css).not.toMatch(/\brgb\(|\brgba\(|\bhsl\(|oklch\(\s*[\d.]/i);
    for (const token of ["--accent", "--danger", "--success", "--foreground"]) {
      expect(css, token).toContain(`var(${token})`);
    }
  });

  it("keeps the snow sparse and seamless", () => {
    for (const layer of ["season-snow-far", "season-snow-near"]) {
      const body = ruleBody(`.${layer}`);
      const tile = Number(
        /--season-tile:\s*(\d+)px/.exec(body)?.[1] ?? Number.NaN,
      );
      expect(tile, `${layer} tile`).toBeGreaterThan(0);
      const flakes = body.match(/radial-gradient\(/g)?.length ?? 0;
      expect(flakes, `${layer} flakes`).toBeGreaterThan(0);
      // At most one flake per 49 x 49 px of the tile: an 8 px gap column sees
      // far fewer than one flake per 60 px of its height.
      expect(flakes, `${layer} density`).toBeLessThanOrEqual(
        Math.floor((tile * tile) / 2400),
      );
      // A whole tile per cycle keeps the loop seamless.
      const shift = Number(
        new RegExp(
          `@keyframes ${layer}\\s*\\{[\\s\\S]*?translate3d\\(0,\\s*(\\d+)px`,
        ).exec(css)?.[1] ?? Number.NaN,
      );
      expect(shift, `${layer} shift`).toBe(tile);
    }
  });

  it("stays behind the panels and takes no clicks", () => {
    const frame = ruleBody(".season-frame");
    expect(frame).toMatch(/position:\s*absolute/);
    expect(frame).toMatch(/inset:\s*0/);
    expect(frame).toMatch(/z-index:\s*-1/);
    expect(frame).toMatch(/overflow:\s*hidden/);
    expect(frame).toMatch(/pointer-events:\s*none/);
    // Only the row may form the stacking context; the panels keep their layout.
    expect(css).not.toMatch(/\.sheet\s*\{/);
  });

  it("gives the garland a 12 px strip above the frame in the New Year preset", () => {
    const row = ruleBody('[data-preset="newyear"] .sheet-row');
    expect(row).toMatch(/--season-strip:\s*12px/);
    expect(row).toMatch(/padding-top:\s*var\(--season-strip\)/);
    expect(row).toMatch(/isolation:\s*isolate/);
  });

  it("stands still and dims the lights under prefers-reduced-motion", () => {
    const media = matchingBlocks(/@media\s*\(prefers-reduced-motion:\s*reduce\)\s*/g);
    expect(media).toHaveLength(1);
    expect(media[0]?.body).toMatch(/animation-name:\s*none/);
    expect(media[0]?.body).toMatch(/\.season-lights\s*\{[^}]*opacity:\s*0?\.6/);
    for (const layer of ["season-lights", "season-snow-far", "season-snow-near"]) {
      expect(media[0]?.body, layer).toContain(`.${layer}`);
    }
  });

  it("pauses every layer in a hidden window", () => {
    const paused = matchingBlocks(/(\[data-paused="true"\][^{]*)\{/g);
    expect(paused).toHaveLength(1);
    expect(paused[0]?.name).toContain(".season-lights");
    expect(paused[0]?.name).toContain(".season-snow-far");
    expect(paused[0]?.name).toContain(".season-snow-near");
    expect(paused[0]?.body).toMatch(/animation-play-state:\s*paused/);
  });
});
