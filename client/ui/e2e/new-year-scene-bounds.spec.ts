import { expect, test } from "@playwright/test";
import { createServer, type ViteDevServer } from "vite";

let server: ViteDevServer;
type FixtureWindow = Window & { nyFixture: { mount: (options: object) => Promise<void> } };
test.beforeAll(async () => { server = await createServer({ configFile: "vite.config.ts", server: { host: "127.0.0.1", port: 1434, strictPort: true } }); await server.listen(); });
test.afterAll(async () => { await server.close(); });
test("ornaments remain bounded and individually selectable as the tree grows", async ({ page }, info) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto("http://127.0.0.1:1434/");
  await page.evaluate(() => { document.body.innerHTML = ""; });
  await page.addScriptTag({ type: "module", url: "/src/features/new-year/GameRoot.fixture.tsx" });
  await page.waitForFunction(() => "nyFixture" in window);
  for (const growthDays of [0, 1, 8, 16, 24, 31]) {
    await page.evaluate((days) => (window as unknown as FixtureWindow).nyFixture.mount({ state: { growthDays: days, inventory: [{ itemId: "ball-red", qty: 1 }, { itemId: "ball-blue", qty: 1 }], layout: { version: 0, background: "dusk", placements: [{ itemId: "ball-red", x: 460, y: 600, scale: 100, rotation: 45 }, { itemId: "ball-blue", x: 540, y: 600, scale: 140, rotation: -45 }] } } }), growthDays);
    const stage = growthDays === 31 ? "tree-base" : `stage-${growthDays === 0 ? 0 : growthDays === 1 ? 1 : growthDays === 8 ? 2 : growthDays === 16 ? 3 : 4}`;
    await expect(page.locator(".ny-tree-image")).toHaveAttribute("src", new RegExp(`${stage}.*\\.webp`));
    const crown = page.locator(".ny-crown");
    const ornaments = page.locator("button.ny-placement");
    await expect(ornaments).toHaveCount(2);
    const crownBox = await crown.boundingBox();
    for (const [index, box] of (await ornaments.evaluateAll((nodes) => nodes.map((node) => { const r = node.getBoundingClientRect(); return { width: r.width, height: r.height }; }))).entries()) {
      const max = index === 0 ? 0.092 : 0.092 * 1.4;
      expect(box.width / crownBox!.width).toBeLessThanOrEqual(max);
      expect(box.height / crownBox!.height).toBeLessThanOrEqual(max);
    }
    await ornaments.nth(0).click();
    await expect(page.getByRole("spinbutton", { name: "Rotation" })).toHaveValue("45");
    await ornaments.nth(1).click();
    await expect(page.getByRole("spinbutton", { name: "Rotation" })).toHaveValue("-45");
    await page.getByTestId("new-year-game").screenshot({ path: info.outputPath(`scene-${growthDays}.png`), animations: "disabled" });
  }
});

test("the tree fills the scene and an ornament is at least 20 CSS px", async ({ page }, info) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto("http://127.0.0.1:1434/");
  await page.evaluate(() => { document.body.innerHTML = ""; });
  await page.addScriptTag({ type: "module", url: "/src/features/new-year/GameRoot.fixture.tsx" });
  await page.waitForFunction(() => "nyFixture" in window);
  await page.evaluate(() => (window as unknown as FixtureWindow).nyFixture.mount({ state: { growthDays: 31, inventory: [{ itemId: "ball-red", qty: 1 }], layout: { version: 0, background: "dusk", placements: [{ itemId: "ball-red", x: 500, y: 600, scale: 100, rotation: 0 }] } } }));
  const scene = (await page.locator(".ny-scene").boundingBox())!;
  const tree = (await page.locator(".ny-tree-box").boundingBox())!;
  const dialog = (await page.getByTestId("new-year-game").boundingBox())!;
  expect(tree.height / scene.height).toBeGreaterThanOrEqual(0.88);
  expect(tree.width / tree.height).toBeCloseTo(2 / 3, 1);
  expect(scene.width).toBeCloseTo(dialog.width - 2 - 304, 0);
  expect(scene.height).toBeCloseTo(dialog.height - 2 - 56 - 64, 0);
  const ornament = (await page.locator(".ny-crown button.ny-placement").boundingBox())!;
  expect(ornament.width).toBeGreaterThanOrEqual(20);
  await page.getByTestId("new-year-game").screenshot({ path: info.outputPath("scene-fit.png"), animations: "disabled" });
});

/** Window size and native UI scale: the webview sees window / scale CSS px. */
const scaledWindows = [
  { window: [1280, 800], scale: 1.25 },
  { window: [960, 600], scale: 1.25 },
] as const;

for (const { window: [width, height], scale } of scaledWindows) {
  test(`an ornament stays at least 20 CSS px in a ${width}x${height} window at ${Math.round(scale * 100)} %`, async ({ browser }, info) => {
    const context = await browser.newContext({
      viewport: { width: Math.round(width / scale), height: Math.round(height / scale) },
      deviceScaleFactor: scale,
      colorScheme: "dark",
      locale: "en-US",
      reducedMotion: "reduce",
    });
    const page = await context.newPage();
    try {
      await page.goto("http://127.0.0.1:1434/");
      await page.evaluate(() => { document.body.innerHTML = ""; });
      await page.addScriptTag({ type: "module", url: "/src/features/new-year/GameRoot.fixture.tsx" });
      await page.waitForFunction(() => "nyFixture" in window);
      await page.evaluate(() => (window as unknown as FixtureWindow).nyFixture.mount({ state: { growthDays: 31, inventory: [{ itemId: "ball-red", qty: 1 }], layout: { version: 0, background: "dusk", placements: [{ itemId: "ball-red", x: 500, y: 600, scale: 100, rotation: 0 }] } } }));
      const ornament = (await page.locator(".ny-crown button.ny-placement").boundingBox())!;
      expect(ornament.width).toBeGreaterThanOrEqual(20);
      expect(ornament.height).toBeGreaterThanOrEqual(20);
      await page.getByTestId("new-year-game").screenshot({ path: info.outputPath(`scene-${width}x${height}@${Math.round(scale * 100)}.png`), animations: "disabled" });
    } finally {
      await context.close();
    }
  });
}
