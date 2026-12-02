import { createHash } from "node:crypto";
import { mkdirSync } from "node:fs";
import path from "node:path";

import { expect, test, type Locator, type Page } from "@playwright/test";

/**
 * Stage P38: the New Year preset hangs a garland over the frame and lets sparse
 * snow fall through the gaps between the panels. The layer sits behind every
 * opaque panel, so the panels must render byte-identically with the layer on
 * and off; only the frame's own gaps and the 12 px garland strip may differ.
 *
 * Motion is proven through computed styles, not through screenshot phases:
 * stills always cancel animations. The screen must also stay interactive and
 * keep its layout while the three layers run.
 */

const outDir = path.resolve(process.cwd(), "../../docs/assets/p38/theme");
mkdirSync(outDir, { recursive: true });

const LOCALES = ["ru", "en"] as const;
const SCALES = [100, 112, 125] as const;

interface OpenOptions {
  preset?: string;
  locale?: string;
  scale?: number;
  query?: string;
}

async function openTheme(
  page: Page,
  {
    preset = "newyear",
    locale = "ru",
    scale = 100,
    query = "channel=3",
  }: OpenOptions = {},
) {
  await page.goto(
    `/?fixtures=1&theme=dark&lang=${locale}&preset=${preset}&${query}&scale=${scale}`,
  );
  await expect(page.getByTestId("main-screen")).toBeVisible();
  await applyScale(page, scale);
  await page.evaluate(() => document.fonts.ready);
  await page.waitForTimeout(250);
}

/** The browser preview has no native WebView zoom; the same explicit override
 * the other P38 specs use drives the stylesheet scale and body zoom. */
async function applyScale(page: Page, scale: number) {
  await page.evaluate((value) => {
    document.documentElement.style.setProperty("--fixed-scale", value);
  }, String(scale / 100));
  await expect
    .poll(() =>
      page.evaluate(() =>
        getComputedStyle(document.documentElement)
          .getPropertyValue("--fixed-scale")
          .trim(),
      ),
    )
    .toBe(String(scale / 100));
}

async function shot(page: Page, name: string) {
  await page.screenshot({
    path: path.join(outDir, `${name}.png`),
    animations: "disabled",
    caret: "hide",
  });
}

function digest(buffer: Buffer): string {
  return createHash("sha1").update(buffer).digest("hex");
}

/** Pixels of one rectangle with the decoration visible and hidden. */
async function compareWithLayer(
  page: Page,
  clip: { x: number; y: number; width: number; height: number },
): Promise<{ same: boolean; visible: string; hidden: string }> {
  const visible = await page.screenshot({ clip, animations: "disabled" });
  // `opacity: 0` keeps the compositor tree identical. Hiding the element with
  // `visibility` or `display` would change subpixel antialiasing of the panel
  // text by itself and drown the actual pixels we compare.
  const style = await page.addStyleTag({
    content: ".season-frame { opacity: 0 !important }",
  });
  const hidden = await page.screenshot({ clip, animations: "disabled" });
  await style.evaluate((node) => (node as Element).remove());
  expect(
    await page.getByTestId("season-frame").isVisible(),
    "the layer comes back",
  ).toBe(true);
  return {
    same: digest(visible) === digest(hidden),
    visible: digest(visible),
    hidden: digest(hidden),
  };
}

async function panelClip(target: Locator) {
  const box = await target.boundingBox();
  expect(box).not.toBeNull();
  if (!box) {
    throw new Error("panel has no box");
  }
  // 12 px inside: the rounded corners are the only panel pixels that could
  // legitimately differ, because the layer shows through the corner gap.
  return {
    x: Math.round(box.x) + 12,
    y: Math.round(box.y) + 12,
    width: Math.round(box.width) - 24,
    height: Math.round(box.height) - 24,
  };
}

test.describe("P38 New Year theme", () => {
  test.use({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1 });

  test("paints the layer only in the New Year preset", async ({ page }) => {
    await openTheme(page);
    const frame = page.getByTestId("season-frame");
    await expect(frame).toHaveCount(1);
    const style = await frame.evaluate((node) => {
      const computed = getComputedStyle(node);
      return {
        zIndex: computed.zIndex,
        position: computed.position,
        pointerEvents: computed.pointerEvents,
        overflow: computed.overflow,
      };
    });
    // Behind the panels: a negative layer inside the row's stacking context.
    expect(Number(style.zIndex)).toBeLessThan(0);
    expect(style.position).toBe("absolute");
    expect(style.pointerEvents).toBe("none");
    expect(style.overflow).toBe("hidden");
    await expect(frame).toHaveAttribute("aria-hidden", "true");

    const rows = await page.evaluate(() => {
      const row = document.querySelector<HTMLElement>(".sheet-row");
      return row
        ? {
            paddingTop: getComputedStyle(row).paddingTop,
            isolation: getComputedStyle(row).isolation,
          }
        : null;
    });
    expect(rows).toEqual({ paddingTop: "12px", isolation: "isolate" });

    // The regression case: every other preset keeps a bare frame.
    for (const preset of ["rostalk", "midnight", "paper"]) {
      await openTheme(page, { preset });
      await expect(page.getByTestId("season-frame"), preset).toHaveCount(0);
      expect(
        await page.evaluate(() => {
          const row = document.querySelector<HTMLElement>(".sheet-row");
          return row ? getComputedStyle(row).paddingTop : null;
        }),
        `${preset} strip`,
      ).toBe("0px");
    }
  });

  test("runs three layers on their own schedules", async ({ page }) => {
    await openTheme(page);
    const timings = await page.evaluate(() => {
      const read = (testId: string) => {
        const node = document.querySelector<HTMLElement>(
          `[data-testid="${testId}"]`,
        );
        if (!node) {
          throw new Error(`${testId} is missing`);
        }
        const computed = getComputedStyle(node);
        return {
          name: computed.animationName,
          duration: computed.animationDuration,
          iteration: computed.animationIterationCount,
          timing: computed.animationTimingFunction,
        };
      };
      return {
        far: read("season-snow-far"),
        near: read("season-snow-near"),
        lights: read("season-lights"),
        paused: document.querySelector<HTMLElement>(
          '[data-testid="season-frame"]',
        )?.dataset.paused,
      };
    });

    expect(timings.far).toEqual({
      name: "season-snow-far",
      duration: "18s",
      iteration: "infinite",
      timing: "linear",
    });
    expect(timings.near).toEqual({
      name: "season-snow-near",
      duration: "12s",
      iteration: "infinite",
      timing: "linear",
    });
    expect(timings.lights).toEqual({
      name: "season-lights",
      duration: "6s",
      iteration: "infinite",
      timing: "ease-in-out",
    });
    expect(timings.paused).toBe("false");
  });

  test("stops and resumes with the system motion setting, no reload", async ({
    page,
  }) => {
    await openTheme(page);
    const names = () =>
      page.evaluate(() =>
        ["season-snow-far", "season-snow-near", "season-lights"].map(
          (id) =>
            getComputedStyle(
              document.querySelector<HTMLElement>(`[data-testid="${id}"]`)!,
            ).animationName,
        ),
      );

    await page.emulateMedia({ reducedMotion: "reduce" });
    await expect.poll(names).toEqual(["none", "none", "none"]);
    // The bulbs keep a steady middle brightness instead of breathing.
    expect(
      await page.evaluate(
        () =>
          getComputedStyle(
            document.querySelector<HTMLElement>(
              '[data-testid="season-lights"]',
            )!,
          ).opacity,
      ),
    ).toBe("0.6");
    await shot(page, "theme-newyear-reduced-motion-ru-100");

    await page.emulateMedia({ reducedMotion: "no-preference" });
    await expect
      .poll(names)
      .toEqual(["season-snow-far", "season-snow-near", "season-lights"]);
  });

  test("never covers the panels, only the frame's gaps and the strip", async ({
    page,
  }) => {
    await openTheme(page);
    if ((await page.getByTestId("members-pane").count()) === 0) {
      await page.getByTestId("toggle-members").click();
    }
    await expect(page.getByTestId("members-pane")).toBeVisible();
    await page.waitForTimeout(150);

    for (const [name, panel] of [
      ["sidebar", page.getByTestId("sidebar")],
      ["main", page.locator("main.sheet-main")],
      ["members", page.getByTestId("members-pane")],
    ] as const) {
      const clip = await panelClip(panel as Locator);
      const result = await compareWithLayer(page, clip);
      expect(result.same, `${name} panel changes under the layer`).toBe(true);
    }

    // Positive control: the garland strip itself must react to the layer.
    const strip = await page.getByTestId("season-frame").boundingBox();
    const row = await page.evaluate(() => {
      const node = document.querySelector<HTMLElement>(".sheet-row");
      const box = node?.getBoundingClientRect();
      return box ? { x: box.x, y: box.y, width: box.width } : null;
    });
    expect(row).not.toBeNull();
    expect(strip).not.toBeNull();
    // The strip and the row start on the same line.
    expect(Math.round(strip!.y)).toBe(Math.round(row!.y));
    const garland = await page.getByTestId("season-garland").boundingBox();
    expect(Math.round(garland!.height)).toBe(12);
    const control = await compareWithLayer(page, {
      x: Math.round(row!.x) + 16,
      y: Math.round(row!.y),
      width: Math.round(row!.width) - 32,
      height: 12,
    });
    expect(control.same, "the garland strip is invisible").toBe(false);
  });

  test("settings keep the dialog clear of the decoration", async ({ page }) => {
    for (const locale of LOCALES) {
      for (const scale of SCALES) {
        await openTheme(page, {
          locale,
          scale,
          query: "settings=appearance",
        });
        await expect(page.getByTestId("settings-dialog")).toBeVisible();
        await page.waitForTimeout(200);
        await shot(page, `theme-settings-newyear-${locale}-${scale}`);
        const clip = await panelClip(page.getByTestId("settings-dialog"));
        const result = await compareWithLayer(page, clip);
        expect(result.same, `${locale} ${scale}% dialog`).toBe(true);
      }
    }
  });

  test("fits the garland strip and the panels in a 960x600 window", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 960, height: 600 });
    await openTheme(page);
    const layout = await page.evaluate(() => {
      const row = document.querySelector<HTMLElement>(".sheet-row")!;
      const rowBox = row.getBoundingClientRect();
      const main = document.querySelector<HTMLElement>("main.sheet-main")!;
      const mainBox = main.getBoundingClientRect();
      return {
        strip: Math.round(mainBox.top - rowBox.top),
        rowHeight: Math.round(rowBox.height),
        panelBottom: Math.round(Math.max(mainBox.bottom, rowBox.bottom)),
        viewport: window.innerHeight,
        scrollHeight: document.documentElement.scrollHeight,
        clientHeight: document.documentElement.clientHeight,
        scrollWidth: document.documentElement.scrollWidth,
        clientWidth: document.documentElement.clientWidth,
      };
    });
    expect(layout.strip).toBe(12);
    expect(layout.rowHeight).toBeGreaterThan(0);
    expect(layout.scrollHeight).toBeLessThanOrEqual(layout.clientHeight + 1);
    expect(layout.scrollWidth).toBeLessThanOrEqual(layout.clientWidth + 1);
    await shot(page, "theme-newyear-960x600-ru");
  });

  test("keeps the member overlay above the layer in a narrow window", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 800, height: 600 });
    await openTheme(page, { query: "channel=3" });
    await page.getByTestId("toggle-members").click();
    await expect(page.getByTestId("members-pane")).toHaveAttribute(
      "data-layout",
      "overlay",
    );

    const hit = await page.evaluate(() => {
      const pane = document.querySelector<HTMLElement>(
        '[data-testid="members-pane"]',
      )!;
      const box = pane.getBoundingClientRect();
      const node = document.elementFromPoint(
        box.x + box.width / 2,
        box.y + 24,
      );
      return {
        inside: node ? pane.contains(node) : false,
        testId: node?.closest("[data-testid]")?.getAttribute("data-testid") ?? "",
      };
    });
    expect(hit.inside, `hit ${hit.testId}`).toBe(true);
    await shot(page, "theme-newyear-800x600-overlay-ru");
  });

  test("stays interactive with the layers running", async ({ page }) => {
    await openTheme(page);
    const before = await page.evaluate(() => {
      const row = document.querySelector<HTMLElement>(".sheet-row")!;
      const box = row.getBoundingClientRect();
      return { top: box.top, height: box.height };
    });

    // Frame pacing over half a second: the layers must not stall the main
    // thread. A 250 ms gap is far above any healthy frame for this screen.
    const pacing = await page.evaluate(
      () =>
        new Promise<{ frames: number; worst: number; average: number }>(
          (resolve) => {
            const gaps: number[] = [];
            let last = performance.now();
            const tick = (now: number) => {
              gaps.push(now - last);
              last = now;
              if (gaps.length < 30) {
                requestAnimationFrame(tick);
                return;
              }
              resolve({
                frames: gaps.length,
                worst: Math.round(Math.max(...gaps)),
                average: Math.round(
                  gaps.reduce((sum, gap) => sum + gap, 0) / gaps.length,
                ),
              });
            };
            requestAnimationFrame(tick);
          },
        ),
    );
    expect(pacing.frames).toBe(30);
    // The numbers go to the run log as the performance evidence for the stage.
    console.log(
      `frame pacing: ${pacing.frames} frames, worst ${pacing.worst} ms, average ${pacing.average} ms`,
    );
    expect(pacing.worst).toBeLessThan(250);
    expect(pacing.average).toBeLessThan(60);

    // The layout does not shift while the decoration animates.
    await page.waitForTimeout(400);
    const after = await page.evaluate(() => {
      const row = document.querySelector<HTMLElement>(".sheet-row")!;
      const box = row.getBoundingClientRect();
      return { top: box.top, height: box.height };
    });
    expect(after).toEqual(before);

    // A click still lands and opens the channel.
    await page.getByTestId("channel-1").click();
    await expect(page.getByTestId("chat-panel")).toBeVisible();
  });

  test("captures the frame at three scales in both languages", async ({
    page,
  }) => {
    for (const locale of LOCALES) {
      for (const scale of SCALES) {
        await openTheme(page, { locale, scale });
        // The frame itself is the subject: the row carries the strip and the
        // gaps, and the browser preview paints a zoomed layout without
        // stretching it, so an element shot stays honest at every scale.
        const row = page.locator(".sheet-row");
        await row.screenshot({
          path: path.join(outDir, `theme-newyear-${locale}-${scale}.png`),
          animations: "disabled",
          caret: "hide",
        });
        if (scale === 100) {
          await shot(page, `theme-window-newyear-${locale}-100`);
        }
        const box = await row.boundingBox();
        expect(box).not.toBeNull();
        if (!box) {
          return;
        }
        // The garland close up, with the top of the panels for context.
        await page.screenshot({
          path: path.join(outDir, `theme-garland-${locale}-${scale}.png`),
          animations: "disabled",
          caret: "hide",
          clip: {
            x: Math.round(box.x),
            y: Math.round(box.y),
            width: Math.round(box.width),
            height: 120,
          },
        });
      }
    }
  });

  test("keeps the plain frame free of the strip for the regression shot", async ({
    page,
  }) => {
    await openTheme(page, { preset: "rostalk" });
    await expect(page.getByTestId("season-frame")).toHaveCount(0);
    await shot(page, "theme-rostalk-ru-100");
  });
});
