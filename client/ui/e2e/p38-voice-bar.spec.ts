import { mkdirSync } from "node:fs";
import path from "node:path";

import { expect, test, type Page } from "@playwright/test";

/**
 * Stage P38: the sidebar voice bar is five 32 px controls, a hairline divider
 * and a destructive leave button pinned to the row's right edge. The share
 * button opens the same dialog as the channel header even while the centre
 * pane shows a text channel, because the dialog belongs to the channel the
 * user is actually in.
 *
 * The browser preview has no native WebView2 zoom, so interface scales drive
 * the CSS `zoom` and measurements are divided by it to stay in design pixels.
 */

const outDir = path.resolve(process.cwd(), "../../docs/assets/p38/voice-bar");
mkdirSync(outDir, { recursive: true });

const LOCALES = ["ru", "en"] as const;
const SCALES = [100, 112, 125] as const;

const TARGET_IDS = [
  "control-mic",
  "control-gate",
  "control-sound",
  "control-share",
  "control-sound-settings",
  "control-leave",
] as const;

interface BarMetrics {
  zoom: number;
  targets: Array<{ id: string; width: number; height: number }>;
  leaveRight: number;
  rowRight: number;
  scrollWidth: number;
  clientWidth: number;
}

async function openBar(page: Page, locale: string, scale: number, channel = 3) {
  await page.goto(
    `/?fixtures=1&theme=dark&lang=${locale}&channel=${channel}&view=chat&scale=${scale}`,
  );
  await expect(page.getByTestId("main-screen")).toBeVisible();
  await expect(page.getByTestId("voice-controls")).toBeVisible();
  // The browser preview has no native WebView zoom; the explicit override used
  // by the other P38 specs drives the stylesheet scale and body zoom.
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
  await page.evaluate(() => document.fonts.ready);
  await page.waitForTimeout(250);
}

async function measure(page: Page): Promise<BarMetrics> {
  return page.evaluate((ids) => {
    const zoom =
      Number.parseFloat(getComputedStyle(document.body).zoom) || 1;
    const row = document.querySelector<HTMLElement>(
      '[data-testid="voice-control-row"]',
    );
    const leave = document.querySelector<HTMLElement>(
      '[data-testid="control-leave"]',
    );
    if (!row || !leave) {
      throw new Error("voice bar is not rendered");
    }
    const targets = ids.map((id) => {
      const node = document.querySelector<HTMLElement>(
        `[data-testid="${id}"]`,
      );
      if (!node) {
        throw new Error(`${id} is missing`);
      }
      const rect = node.getBoundingClientRect();
      return {
        id,
        width: rect.width / zoom,
        height: rect.height / zoom,
      };
    });
    return {
      zoom,
      targets,
      leaveRight: leave.getBoundingClientRect().right / zoom,
      rowRight: row.getBoundingClientRect().right / zoom,
      scrollWidth: row.scrollWidth,
      clientWidth: row.clientWidth,
    };
  }, TARGET_IDS);
}

async function shot(page: Page, name: string) {
  await page.getByTestId("voice-controls").screenshot({
    path: path.join(outDir, `${name}.png`),
    animations: "disabled",
    caret: "hide",
  });
}

test.describe("P38 voice bar", () => {
  test.use({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1 });

  test("keeps five 32 px targets and leave at the right edge in both languages and three scales", async ({
    page,
  }) => {
    for (const locale of LOCALES) {
      for (const scale of SCALES) {
        await openBar(page, locale, scale);
        const metrics = await measure(page);

        expect(metrics.zoom, `${locale} ${scale}% zoom`).toBeCloseTo(
          scale / 100,
          2,
        );
        for (const target of metrics.targets) {
          expect(
            Math.abs(target.width - 32),
            `${locale} ${scale}% ${target.id} width`,
          ).toBeLessThanOrEqual(0.5);
          expect(
            Math.abs(target.height - 32),
            `${locale} ${scale}% ${target.id} height`,
          ).toBeLessThanOrEqual(0.5);
        }
        expect(
          Math.abs(metrics.leaveRight - metrics.rowRight),
          `${locale} ${scale}% leave alignment`,
        ).toBeLessThanOrEqual(1);
        expect(
          metrics.scrollWidth,
          `${locale} ${scale}% horizontal overflow`,
        ).toBeLessThanOrEqual(metrics.clientWidth + 1);

        await shot(page, `voice-bar-${locale}-${scale}`);
        await page.getByTestId("sidebar").screenshot({
          path: path.join(outDir, `voice-bar-${locale}-${scale}-sidebar.png`),
          animations: "disabled",
          caret: "hide",
        });
      }
    }
  });

  test("fits the row in 960x600 and 800x600 windows", async ({ page }) => {
    for (const viewport of [
      { width: 960, height: 600 },
      { width: 800, height: 600 },
    ]) {
      await page.setViewportSize(viewport);
      await openBar(page, "ru", 100);
      const metrics = await measure(page);
      expect(
        metrics.scrollWidth,
        `${viewport.width}x${viewport.height} horizontal overflow`,
      ).toBeLessThanOrEqual(metrics.clientWidth + 1);
      expect(
        Math.abs(metrics.leaveRight - metrics.rowRight),
        `${viewport.width}x${viewport.height} leave alignment`,
      ).toBeLessThanOrEqual(1);

      for (const scale of SCALES) {
        await openBar(page, "ru", scale);
        const scaled = await measure(page);
        expect(
          scaled.scrollWidth,
          `${viewport.width}x${viewport.height} ${scale}% overflow`,
        ).toBeLessThanOrEqual(scaled.clientWidth + 1);
      }
    }
  });

  test("Tab visits every control and each has a name", async ({ page }) => {
    await openBar(page, "ru", 100);
    await page.getByTestId("control-mic").focus();

    const seen: Array<{ id: string; name: string }> = [];
    for (let index = 0; index < TARGET_IDS.length; index += 1) {
      const current = await page.evaluate(() => {
        const node = document.activeElement as HTMLElement | null;
        return {
          id: node?.getAttribute("data-testid") ?? "",
          name: node?.getAttribute("aria-label") ?? "",
        };
      });
      seen.push(current);
      await page.keyboard.press("Tab");
    }

    expect(seen.map((item) => item.id)).toEqual([...TARGET_IDS]);
    for (const item of seen) {
      expect(item.name.trim(), `${item.id} accessible name`).not.toBe("");
    }
  });

  test("opens the screen dialog from the panel while a text channel is selected", async ({
    page,
  }) => {
    // The user is connected to voice channel 3 but reads text channel 1.
    await openBar(page, "ru", 100, 1);
    await page.getByTestId("control-share").click();
    await expect(page.getByTestId("stream-start")).toBeVisible();
    await expect(page.getByTestId("stream-preset")).toBeVisible();
  });

  test("the header button still opens the same dialog", async ({ page }) => {
    await openBar(page, "ru", 100, 3);
    await page.getByTestId("toggle-stream").click();
    await expect(page.getByTestId("stream-start")).toBeVisible();
  });
});
