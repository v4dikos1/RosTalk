import { expect, test, type Page } from "@playwright/test";
import { createServer, type ViteDevServer } from "vite";

let server: ViteDevServer;
test.beforeAll(async () => { server = await createServer({ configFile: "vite.config.ts", server: { host: "127.0.0.1", port: 1432, strictPort: true } }); await server.listen(); });
test.afterAll(async () => { await server.close(); });
test("closing a peer tree restores the member row focus", async ({ page }) => {
  await page.route("**/shell-fixture", (route) => route.fulfill({ contentType: "text/html", body: `<!doctype html><html><head><script type="module">import RefreshRuntime from "/@react-refresh"; RefreshRuntime.injectIntoGlobalHook(window); window.$RefreshReg$ = () => {}; window.$RefreshSig$ = () => type => type; window.__vite_plugin_react_preamble_installed__ = true;</script></head><body></body></html>` }));
  await page.goto("http://127.0.0.1:1432/shell-fixture");
  await page.waitForFunction(() => "__vite_plugin_react_preamble_installed__" in window);
  await page.addScriptTag({ type: "module", url: "/e2e/new-year-shell.fixture.tsx" });
  const row = page.getByTestId("member-pane-2");
  await row.click();
  await page.getByRole("button", { name: "Open tree" }).click();
  await expect(page.getByTestId("new-year-game")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("new-year-game")).toHaveCount(0);
  await expect(row).toBeFocused();
});

test("an avatar opened during the lazy import keeps focus until it closes", async ({ page }) => {
  let release!: () => void;
  let started!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const requested = new Promise<void>((resolve) => { started = resolve; });
  await page.route("**/src/features/new-year/GameRoot.tsx*", async (route) => { started(); await gate; await route.continue(); });
  await page.route("**/shell-fixture?auto=1", (route) => route.fulfill({ contentType: "text/html", body: `<!doctype html><html><head><script type="module">import RefreshRuntime from "/@react-refresh"; RefreshRuntime.injectIntoGlobalHook(window); window.$RefreshReg$ = () => {}; window.$RefreshSig$ = () => type => type; window.__vite_plugin_react_preamble_installed__ = true;</script></head><body></body></html>` }));
  await page.goto("http://127.0.0.1:1432/shell-fixture?auto=1");
  await page.waitForFunction(() => "__vite_plugin_react_preamble_installed__" in window);
  await page.addScriptTag({ type: "module", url: "/e2e/new-year-shell.fixture.tsx" });
  await requested;
  await page.getByTestId("member-pane-2").click();
  const avatar = page.getByTestId("member-profile");
  await expect(avatar).toBeVisible();
  await expect(avatar.locator(":focus")).toHaveCount(1);
  release();
  await page.evaluate(async (url) => { await import(/* @vite-ignore */ url); }, "/src/features/new-year/GameRoot.tsx");
  // Wait for the lazy module's React commit, not just the network import. On a
  // cold Vite cache the commit can land a frame or two after the import; the
  // unfixed host mounts the calendar here and must fail the following checks.
  await page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
  await page.waitForTimeout(400);
  await expect(avatar).toBeVisible();
  await expect(avatar.locator(":focus")).toHaveCount(1);
  await expect(page.getByTestId("new-year-game")).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("new-year-game")).toBeVisible();
});

async function openBoundarySession(page: Page) {
  await page.route("**/shell-fixture?auto=1&boundary=1", (route) => route.fulfill({ contentType: "text/html", body: `<!doctype html><html><head><script type="module">import RefreshRuntime from "/@react-refresh"; RefreshRuntime.injectIntoGlobalHook(window); window.$RefreshReg$ = () => {}; window.$RefreshSig$ = () => type => type; window.__vite_plugin_react_preamble_installed__ = true;</script></head><body></body></html>` }));
  await page.clock.install({ time: new Date("2026-11-30T23:59:00Z") });
  await page.goto("http://127.0.0.1:1432/shell-fixture?auto=1&boundary=1");
  await page.waitForFunction(() => "__vite_plugin_react_preamble_installed__" in window);
  await page.addScriptTag({ type: "module", url: "/e2e/new-year-shell.fixture.tsx" });
  const body = page.locator("body");
  await expect(body).toHaveAttribute("data-support-reads", "1");
  return body;
}

test("one connected session advances through the season on server boundaries", async ({ page }, testInfo) => {
  const body = await openBoundarySession(page);
  const game = page.getByTestId("new-year-game");
  await expect(game).toHaveCount(0);
  await page.clock.fastForward(30_000);
  await expect(body).toHaveAttribute("data-support-reads", "1");
  await page.clock.fastForward(30_100);
  await expect(body).toHaveAttribute("data-support-reads", "2");
  // A real change (a nudge of the saved ornament) opens the layout dock.
  await game.locator("button.ny-placement").click();
  await page.keyboard.press("ArrowRight");
  await expect(game.getByRole("button", { name: "Cancel" })).toBeVisible();
  await expect(game.getByRole("button", { name: "Save" })).toBeEnabled();
  await expect(game.locator(".ny-placement")).toHaveCount(1);

  await page.clock.fastForward(60_000);
  await expect(body).toHaveAttribute("data-support-reads", "3");
  await expect(game.locator(".ny-placement")).toHaveCount(1);
  await expect(game.locator("button.ny-placement")).toHaveCount(0);
  await expect(game.getByRole("button", { name: "Cancel" })).toHaveCount(0);
  await expect(game.getByRole("button", { name: "Save" })).toHaveCount(0);
  await game.screenshot({ path: testInfo.outputPath("season-gallery.png"), animations: "disabled" });

  await page.clock.fastForward(60_000);
  await expect(body).toHaveAttribute("data-support-reads", "4");
  await expect(game).toHaveCount(0);
  const ended = page.getByRole("dialog");
  await expect(ended).toContainText("The event is over.");
  await ended.screenshot({ path: testInfo.outputPath("season-ended.png"), animations: "disabled" });
  await page.clock.fastForward(10 * 60_000);
  await expect(body).toHaveAttribute("data-support-reads", "4");
});

test("a revised deadline in the same phase still opens the game on time", async ({ page }) => {
  const body = await openBoundarySession(page);
  await page.clock.fastForward(30_000);
  await expect(body).toHaveAttribute("data-support-reads", "1");
  await body.evaluate((element) => { element.dataset.serverClockOffsetMs = "-10000"; });

  await page.clock.fastForward(30_100);
  await expect(body).toHaveAttribute("data-support-reads", "2");
  const game = page.getByTestId("new-year-game");
  await expect(game).toHaveCount(0);
  await page.clock.fastForward(5_000);
  await expect(body).toHaveAttribute("data-support-reads", "2");

  await page.clock.fastForward(5_000);
  await expect(body).toHaveAttribute("data-support-reads", "3");
  await expect(game.getByRole("button", { name: "Claim ornament" })).toBeEnabled();
});
