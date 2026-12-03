import { expect, test } from "@playwright/test";
import { createServer, type ViteDevServer } from "vite";

let server: ViteDevServer;
test.beforeAll(async () => {
  server = await createServer({ configFile: "vite.config.ts", server: { host: "127.0.0.1", port: 1429, strictPort: true } });
  await server.listen();
});
test.afterAll(async () => { await server.close(); });

test("scene backgrounds, overlap, narrow layout and unknown item", async ({ page }, testInfo) => {
  await page.goto("http://127.0.0.1:1429/");
  await page.evaluate(() => { document.body.innerHTML = '<div id="art-test"></div>'; });
  await page.addScriptTag({ type: "module", url: "/src/features/new-year/art/Scene.fixture.tsx" });
  await page.waitForFunction(() => "renderArt" in window);
  for (const background of ["dusk", "aurora"] as const) {
    await page.evaluate((value) => (window as unknown as { renderArt: (background: "dusk" | "aurora") => void }).renderArt(value), background);
    await expect(page.locator(".ny-scene")).toHaveAttribute("data-background", background);
    await expect(page.getByRole("img", { name: "Unknown ornament" })).toBeVisible();
    const needles = page.locator(".ny-foreground-needles");
    const masks = await needles.evaluate((element) => getComputedStyle(element).maskImage);
    expect(masks.match(/radial-gradient\(/g)).toHaveLength(7);
    await expect(needles).toHaveCSS("pointer-events", "none");
    await page.locator(".ny-scene img").evaluateAll((imgs) => Promise.all(imgs.map((img) => (img as HTMLImageElement).decode())));
    const glyph = await page.locator(".ny-placement").nth(1).evaluate((el) => ({ box: (el as HTMLElement).offsetWidth / (el.closest(".ny-crown") as HTMLElement).offsetWidth, rotated: el.getBoundingClientRect().width / el.closest(".ny-crown")!.getBoundingClientRect().width }));
    expect(glyph.box).toBeGreaterThan(0.06);
    expect(glyph.box).toBeLessThan(0.068);
    expect(glyph.rotated).toBeLessThanOrEqual(0.092);
    await page.locator(".ny-scene").screenshot({ path: testInfo.outputPath(`${background}.png`), animations: "disabled" });
  }
  await page.setViewportSize({ width: 320, height: 700 });
  await page.locator(".ny-scene").screenshot({ path: testInfo.outputPath("narrow.png"), animations: "disabled" });
  expect(await page.locator(".ny-scene").evaluate((el) => el.getBoundingClientRect().width)).toBeLessThanOrEqual(320);
});
