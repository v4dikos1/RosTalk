import { expect, test } from "@playwright/test";
import { createServer, type ViteDevServer } from "vite";

let server: ViteDevServer;
type FixtureWindow = Window & { nyFixture: { mount: (options: object) => Promise<void>; server: { rolls: string[] } } };
test.beforeAll(async () => { server = await createServer({ configFile: "vite.config.ts", server: { host: "127.0.0.1", port: 1431, strictPort: true } }); await server.listen(); });
test.afterAll(async () => { await server.close(); });
test("keyboard placement and public tree", async ({ page }, testInfo) => {
  await page.goto("http://127.0.0.1:1431/");
  await page.evaluate(() => { document.body.innerHTML = ""; });
  await page.addScriptTag({ type: "module", url: "/src/features/new-year/GameRoot.fixture.tsx" });
  await page.waitForFunction(() => "nyFixture" in window);
  await page.evaluate(() => (window as unknown as FixtureWindow).nyFixture.mount({ state: { inventory: [{ itemId: "ball-red", qty: 1 }] } }));
  await page.getByTestId("new-year-game").screenshot({ path: testInfo.outputPath("before.png"), animations: "disabled" });
  const item = page.getByRole("button", { name: /Red bauble/ });
  await item.click(); await item.focus(); await page.keyboard.press("Enter");
  await expect(page.locator(".ny-placement")).toHaveCount(1);
  await page.getByTestId("new-year-game").screenshot({ path: testInfo.outputPath("editor.png"), animations: "disabled" });
  await page.getByRole("button", { name: "Snowflakes: 0" }).click();
  await expect(page.getByRole("heading", { name: "Snowflakes" })).toBeVisible();
  await expect(page.getByTestId("ny-history")).toHaveCount(0);
  await page.getByRole("button", { name: "Snowflakes: 0" }).click();
  await expect(page.getByTestId("ny-today")).toBeVisible();
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByRole("button", { name: "Save", exact: true })).toHaveCount(0);
  await expect(page.locator(".ny-shelf")).toBeFocused();
  await page.getByTestId("new-year-game").screenshot({ path: testInfo.outputPath("saved.png"), animations: "disabled" });
  await page.getByRole("button", { name: "Refresh" }).click();
  await expect(page.locator(".ny-placement")).toHaveCount(1);
  await page.getByTestId("new-year-game").screenshot({ path: testInfo.outputPath("reopened.png"), animations: "disabled" });
  await page.evaluate(() => (window as unknown as FixtureWindow).nyFixture.mount({ target: { kind: "peer", userId: 11, nickname: "Test" } }));
  await expect(page.locator(".ny-placement")).toHaveCount(1);
  await expect(page.getByRole("button", { name: "Save", exact: true })).toHaveCount(0);
  await page.getByTestId("new-year-game").screenshot({ path: testInfo.outputPath("peer.png"), animations: "disabled" });
});

test("the first earned star can top the tree and Escape closes the ornament editor", async ({ page }, info) => {
  await page.goto("http://127.0.0.1:1431/");
  await page.evaluate(() => { document.body.innerHTML = ""; });
  await page.addScriptTag({ type: "module", url: "/src/features/new-year/GameRoot.fixture.tsx" });
  await page.waitForFunction(() => "nyFixture" in window);
  await page.evaluate(() => (window as unknown as FixtureWindow).nyFixture.mount({
    state: { inventory: [{ itemId: "star-topper", qty: 2 }, { itemId: "deer-gold", qty: 1 }] },
  }));
  const tree = page.getByTestId("new-year-game");
  await expect(tree.locator("[data-topper]")).toHaveCount(0);
  const star = tree.getByRole("button", { name: /Star topper/i }).last();
  await star.click();
  await star.focus();
  await page.keyboard.press("Enter");
  const topper = tree.locator("[data-topper]");
  await expect(topper).toHaveCount(1);
  await expect(topper.getByRole("img")).toHaveAttribute("src", /\/decor\/star\.webp(?:\?|$)/);
  await tree.getByRole("spinbutton", { name: "Scale" }).focus();
  await page.keyboard.press("Escape");
  await expect(tree).toBeVisible();
  await expect(tree.getByRole("spinbutton", { name: "Scale" })).toHaveCount(0);
  await expect(topper).toBeFocused();
  await expect(topper).toHaveCSS("outline-style", "none");
  await tree.screenshot({ path: info.outputPath("earned-star.png"), animations: "disabled" });
});

test("arrow and Delete target the ornament reached by Tab", async ({ page }, testInfo) => {
  await page.goto("http://127.0.0.1:1431/");
  await page.evaluate(() => { document.body.innerHTML = ""; });
  await page.addScriptTag({ type: "module", url: "/src/features/new-year/GameRoot.fixture.tsx" });
  await page.waitForFunction(() => "nyFixture" in window);
  await page.evaluate(() => (window as unknown as FixtureWindow).nyFixture.mount({ state: {
    inventory: [{ itemId: "ball-red", qty: 1 }, { itemId: "ball-blue", qty: 1 }],
    layout: { version: 3, background: "dusk", placements: [
      { itemId: "ball-red", x: 440, y: 600, scale: 100, rotation: 0 },
      { itemId: "ball-blue", x: 540, y: 600, scale: 100, rotation: 0 },
    ] },
  } }));
  const red = page.getByRole("button", { name: "Red bauble", exact: true });
  const blue = page.getByRole("button", { name: "Blue bauble", exact: true });
  await red.focus();
  await page.keyboard.press("Enter");
  await page.keyboard.press("Tab");
  await expect(blue).toBeFocused();
  await page.keyboard.press("ArrowRight");
  await expect(blue).toHaveAttribute("style", /left: 55%/);
  await expect(red).toHaveAttribute("style", /left: 44%/);
  await page.getByTestId("new-year-game").screenshot({ path: testInfo.outputPath("keyboard-blue.png"), animations: "disabled" });
  await page.keyboard.press("Delete");
  await expect(blue).toHaveCount(0);
  await expect(red).toHaveAttribute("style", /left: 44%/);
});
test("reel reveals the receipt", async ({ page }, testInfo) => {
  await page.goto("http://127.0.0.1:1431/");
  await page.evaluate(() => { document.body.innerHTML = ""; });
  await page.addScriptTag({ type: "module", url: "/src/features/new-year/GameRoot.fixture.tsx" });
  await page.waitForFunction(() => "nyFixture" in window);
  await page.evaluate(() => (window as unknown as FixtureWindow).nyFixture.mount({ state: { flakes: 6 } }));
  await page.getByRole("button", { name: "Snowflakes: 6" }).click();
  await page.getByRole("button", { name: "Open for 6 snowflakes" }).click();
  await expect(page.locator(".ny-reel-result")).toBeVisible();
  await page.getByTestId("new-year-game").screenshot({ path: testInfo.outputPath("reel.png"), animations: "disabled" });
});

test("the collection hangs owned ornaments and unlocks scene decorations from the reel", async ({ page }, testInfo) => {
  await page.goto("http://127.0.0.1:1431/");
  await page.evaluate(() => { document.body.innerHTML = ""; });
  await page.addScriptTag({ type: "module", url: "/src/features/new-year/GameRoot.fixture.tsx" });
  await page.waitForFunction(() => "nyFixture" in window);
  await page.evaluate(async () => {
    const fixture = (window as unknown as FixtureWindow).nyFixture;
    await fixture.mount({ state: {
      inventory: [{ itemId: "ball-red", qty: 1 }], flakes: 6, unlockedDecor: 1,
      layout: { version: 0, background: "aurora", placements: [], decor: 1 },
    } });
    fixture.server.rolls.push("scene-snowman");
  });
  await page.getByRole("button", { name: "Collection" }).click();
  await expect(page.locator(".ny-collection-tile")).toHaveCount(19);
  await page.getByRole("button", { name: "Legendary", exact: true }).click();
  await expect(page.locator(".ny-collection-tile")).toHaveCount(4);
  await expect(page.getByRole("button", { name: "Hang on tree" })).toHaveCount(0);
  await page.getByRole("button", { name: "All", exact: true }).click();
  await page.locator(".ny-collection-tile").filter({ hasText: "Red bauble" }).click();
  await page.getByRole("button", { name: "Hang on tree" }).click();
  await expect(page.locator(".ny-placement")).toHaveCount(1);
  await expect(page.getByRole("button", { name: "Hang on tree" })).toBeDisabled();
  await page.getByText("Scene decorations", { exact: true }).click();
  await expect(page.getByRole("button", { name: "Snowman", exact: true })).toBeDisabled();
  await expect(page.locator(".ny-snowman")).toHaveCount(0);
  await page.getByRole("button", { name: "Snowflakes: 6" }).click();
  await page.getByRole("button", { name: "Open for 6 snowflakes" }).click();
  await expect(page.locator(".ny-reel-result")).toContainText("Snowman");
  await page.getByRole("button", { name: "Collection" }).click();
  await page.locator(".ny-collection-tile").filter({ hasText: "Snowman" }).click();
  await page.getByRole("button", { name: "Place on scene" }).click();
  await expect(page.locator(".ny-snowman")).toHaveCount(1);
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByRole("button", { name: "Save", exact: true })).toHaveCount(0);
  await page.getByRole("button", { name: "Refresh" }).click();
  await expect(page.locator(".ny-snowman")).toHaveCount(1);
  await expect(page.locator(".ny-placement")).toHaveCount(1);
  await expect(page.getByRole("button", { name: "Scene motion" })).toHaveCount(0);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await expect(page.locator(".ny-snow").first()).toHaveCSS("animation-name", "none");
  await page.getByTestId("new-year-game").screenshot({ path: testInfo.outputPath("aurora-collection.png"), animations: "disabled" });
});
