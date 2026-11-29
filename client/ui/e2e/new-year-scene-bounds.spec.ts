import { expect, test } from "@playwright/test";
import { createServer, type ViteDevServer } from "vite";

let server: ViteDevServer;
type FixtureWindow = Window & { nyFixture: { mount: (options: object) => Promise<void> } };
test.beforeAll(async () => { server = await createServer({ configFile: "vite.config.ts", server: { host: "127.0.0.1", port: 1434, strictPort: true } }); await server.listen(); });
test.afterAll(async () => { await server.close(); });
test("ornaments remain bounded and individually selectable as the tree grows", async ({ page }, info) => {
  await page.goto("http://127.0.0.1:1434/");
  await page.evaluate(() => { document.body.innerHTML = ""; });
  await page.addScriptTag({ type: "module", url: "/src/features/new-year/GameRoot.fixture.tsx" });
  await page.waitForFunction(() => "nyFixture" in window);
  for (const growthDays of [0, 1, 8, 16, 24, 31]) {
    await page.evaluate((days) => (window as unknown as FixtureWindow).nyFixture.mount({ state: { growthDays: days, inventory: [{ itemId: "ball-red", qty: 1 }, { itemId: "ball-blue", qty: 1 }], layout: { version: 0, background: "dusk", placements: [{ itemId: "ball-red", x: 460, y: 600, scale: 100, rotation: 45 }, { itemId: "ball-blue", x: 540, y: 600, scale: 140, rotation: -45 }] } } }), growthDays);
    await page.getByRole("tab", { name: "Tree" }).click();
    const stage = growthDays === 31 ? "tree-base" : `stage-${growthDays === 0 ? 0 : growthDays === 1 ? 1 : growthDays === 8 ? 2 : growthDays === 16 ? 3 : 4}`;
    await expect(page.locator(".ny-tree-image")).toHaveAttribute("src", new RegExp(`${stage}.*\\.webp`));
    const crown = page.locator(".ny-crown");
    const ornaments = page.locator("button.ny-placement");
    await expect(ornaments).toHaveCount(2);
    const crownBox = await crown.boundingBox();
    for (const [index, box] of (await ornaments.evaluateAll((nodes) => nodes.map((node) => { const r = node.getBoundingClientRect(); return { width: r.width, height: r.height }; }))).entries()) {
      const max = index === 0 ? 0.0461 : 0.0461 * 1.4;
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
