import { expect, test, type Page } from "@playwright/test";
import { createServer, type ViteDevServer } from "vite";

type Mount = { locale?: "ru" | "en"; theme?: "dark" | "light"; state?: Record<string, unknown>; target?: unknown };
type Fixture = {
  server: { calls: { method: string; path: string }[]; state: Record<string, unknown>; offline: boolean };
  mount(options?: Mount): Promise<void>;
  closed: number;
};

let server: ViteDevServer;
test.beforeAll(async () => {
  server = await createServer({ configFile: "vite.config.ts", server: { host: "127.0.0.1", port: 1430, strictPort: true } });
  await server.listen();
});
test.afterAll(async () => { await server.close(); });

async function open(page: Page, options: Mount = {}) {
  await page.goto("http://127.0.0.1:1430/");
  await page.evaluate(() => { document.body.innerHTML = ""; });
  await page.addScriptTag({ type: "module", url: "/src/features/new-year/GameRoot.fixture.tsx" });
  await page.waitForFunction(() => "nyFixture" in window);
  await page.evaluate((o) => (window as unknown as { nyFixture: Fixture }).nyFixture.mount(o), options);
  await expect(page.getByTestId("new-year-game")).toBeVisible();
}
const calls = (page: Page, method: string, path: string) =>
  page.evaluate(([m, p]) => (window as unknown as { nyFixture: Fixture }).nyFixture.server.calls.filter((c) => c.method === m && c.path === p).length, [method, path] as const);

test("one-page calendar in both themes and languages, 640px stack", async ({ page }, testInfo) => {
  for (const [locale, theme] of [["en", "dark"], ["ru", "light"]] as const) {
    await open(page, { locale, theme });
    await expect(page.getByTestId("ny-today")).toBeVisible();
    const dialog = await page.getByTestId("new-year-game").boundingBox();
    expect(dialog!.width).toBeLessThanOrEqual(1041);
    expect(dialog!.height).toBeLessThanOrEqual(721);
    const card = await page.locator(".ny-card").boundingBox();
    for (const box of await page.locator(".ny-day").evaluateAll((cells) => cells.map((c) => c.getBoundingClientRect().toJSON()))) {
      expect(Math.abs(box.width - box.height)).toBeLessThanOrEqual(1);
      expect(box.x).toBeGreaterThanOrEqual(card!.x);
      expect(box.x + box.width).toBeLessThanOrEqual(card!.x + card!.width);
      expect(box.bottom).toBeLessThanOrEqual(card!.y + card!.height);
    }
    await expect(page.locator(".ny-day")).toHaveCount(31);
    await expect(page.locator(".ny-day[data-status='future'] img")).toHaveCount(0);
    await page.getByTestId("new-year-game").screenshot({ path: testInfo.outputPath(`calendar-${locale}-${theme}.png`), animations: "disabled" });
  }
  await page.setViewportSize({ width: 640, height: 700 });
  const card = await page.locator(".ny-card").boundingBox();
  expect(card!.width).toBeGreaterThan(500);
  const shelf = await page.locator(".ny-shelf").boundingBox();
  expect(shelf!.y + shelf!.height).toBeLessThanOrEqual(card!.y + 1);
  await expect(page.getByRole("button", { name: /^(Claim ornament|Забрать игрушку)$/ })).toBeVisible();
  await page.getByTestId("new-year-game").screenshot({ path: testInfo.outputPath("calendar-640.png"), animations: "disabled" });
});

const narrowWindows = [
  { width: 640, height: 700, scale: 1 },
  { width: 640, height: 700, scale: 1.25 },
  { width: 512, height: 560, scale: 1 },
];

for (const { width, height, scale } of narrowWindows) {
  test(`initial Claim and crown fit the scrollport at ${width}px and ${scale}x`, async ({ page }, testInfo) => {
    await page.setViewportSize({ width, height });
    await page.emulateMedia({ reducedMotion: "reduce" });
    await open(page, { state: { growthDays: 0 } });
    await page.evaluate((value) => document.documentElement.style.setProperty("--fixed-scale", String(value)), scale);
    await expect.poll(() => page.evaluate(() => Number(getComputedStyle(document.body).zoom))).toBe(scale);
    const shell = page.locator(".ny-shell");
    const port = (await shell.boundingBox())!;
    const header = (await shell.locator(".ny-top").boundingBox())!;
    const claim = page.getByRole("button", { name: "Claim ornament" });
    await expect(claim).toBeVisible();
    expect(await shell.evaluate((element) => element.scrollTop)).toBe(0);
    for (const locator of [claim, shell.locator(".ny-crown")]) {
      const rect = (await locator.boundingBox())!;
      expect(rect.x).toBeGreaterThanOrEqual(Math.max(0, port.x));
      expect(rect.y).toBeGreaterThanOrEqual(Math.max(0, port.y, header.y + header.height));
      expect(rect.x + rect.width).toBeLessThanOrEqual(Math.min(width, port.x + port.width));
      expect(rect.y + rect.height).toBeLessThanOrEqual(Math.min(height, port.y + port.height));
      expect(await locator.evaluate((element) => {
        const r = element.getBoundingClientRect();
        return element.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2));
      })).toBe(true);
    }
    await page.getByTestId("new-year-game").screenshot({ path: testInfo.outputPath(`claim-${width}-scale-${scale}.png`), animations: "disabled" });
  });
}

test("keyboard selects a day, claim posts once and Escape closes", async ({ page }, testInfo) => {
  await open(page);
  await expect(page.getByText("December 7, upcoming")).toBeVisible();
  const day = page.getByRole("button", { name: "December 3, today" });
  await day.focus();
  await page.keyboard.press("Enter");
  await expect(day).toHaveAttribute("aria-pressed", "true");
  const claim = page.getByRole("button", { name: "Claim ornament" });
  await claim.dblclick();
  await expect(page.getByText("You received: Red bauble")).toBeVisible();
  expect(await calls(page, "POST", "/me/claim")).toBe(1);
  expect(await calls(page, "POST", "/me/water")).toBe(0);
  await expect(page.getByTestId("ny-today")).toContainText("Red bauble");
  await expect(page.getByRole("button", { name: "Water the tree" })).toBeVisible();
  await page.getByTestId("new-year-game").screenshot({ path: testInfo.outputPath("claimed.png"), animations: "disabled" });
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("new-year-game")).toHaveCount(0);
  expect(await page.evaluate(() => (window as unknown as { nyFixture: Fixture }).nyFixture.closed)).toBe(1);
});

for (const { width, height, scale } of narrowWindows) {
  test(`tree, claim and editor controls accept pointer input at ${width}px and ${scale}x`, async ({ page }, testInfo) => {
    await page.setViewportSize({ width, height });
    await page.emulateMedia({ reducedMotion: "reduce" });
    await open(page, { state: { growthDays: 0, inventory: [{ itemId: "ball-red", qty: 1 }] } });
    await page.evaluate((value) => document.documentElement.style.setProperty("--fixed-scale", String(value)), scale);
    const dialog = page.getByTestId("new-year-game");
    const bounds = (await dialog.boundingBox())!;
    expect(bounds.x).toBeGreaterThanOrEqual(0);
    expect(bounds.y).toBeGreaterThanOrEqual(0);
    expect(bounds.x + bounds.width).toBeLessThanOrEqual(width);
    expect(bounds.y + bounds.height).toBeLessThanOrEqual(height);
    await page.getByRole("button", { name: "Red bauble: 1 of 1 free" }).click();
    const crown = page.locator(".ny-crown");
    await crown.evaluate((element) => element.scrollIntoView({ block: "center" }));
    const box = (await crown.boundingBox())!;
    await page.mouse.click(box.x + box.width * 0.50, box.y + box.height * 0.52);
    const ornament = page.getByRole("button", { name: "Red bauble", exact: true });
    await expect(ornament).toHaveCount(1);
    const placed = (await ornament.boundingBox())!;
    await page.mouse.move(placed.x + placed.width / 2, placed.y + placed.height / 2);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width * 0.59, box.y + box.height * 0.67);
    await page.mouse.up();
    await expect.poll(() => ornament.evaluate((element) => Math.round(parseFloat(element.style.left)))).toBe(59);
    const moved = (await ornament.boundingBox())!;
    expect(moved.x).toBeGreaterThan(placed.x + 5);
    expect(moved.y).toBeGreaterThan(placed.y + 5);
    await dialog.screenshot({ path: testInfo.outputPath(`stage-zero-${width}-${scale}.png`), animations: "disabled" });

    const remove = page.getByRole("button", { name: "Remove" });
    await expect(remove).toBeVisible();
    await page.getByRole("button", { name: "Claim ornament" }).click();
    expect(await calls(page, "POST", "/me/claim")).toBe(1);
    await expect(page.getByText("You received: Red bauble")).toBeVisible();
    await remove.click();
    await expect(ornament).toHaveCount(0);
  });
}

test("the tree takes the initial focus, not the close button", async ({ page }) => {
  await open(page);
  await expect(page.locator(".ny-scene")).toBeFocused();
  await expect(page.getByRole("button", { name: "Close", exact: true })).not.toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("new-year-game")).toBeVisible();
});

test("a window without a scene keeps the focus inside itself", async ({ page }) => {
  await open(page, { state: { phase: "upcoming", day: "", enrolled: false } });
  await expect(page.getByTestId("ny-before-start")).toBeVisible();
  await expect(page.locator(".ny-shell")).toBeFocused();
  await expect(page.getByRole("button", { name: "Close", exact: true })).not.toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("new-year-game")).toBeVisible();
});

test("the dialog Close button accepts a pointer click above the header", async ({ page }, testInfo) => {
  await open(page);
  await page.getByTestId("new-year-game").screenshot({ path: testInfo.outputPath("close-button.png"), animations: "disabled" });
  await page.getByRole("button", { name: "Close", exact: true }).click();
  await expect(page.getByTestId("new-year-game")).toHaveCount(0);
  expect(await page.evaluate(() => (window as unknown as { nyFixture: Fixture }).nyFixture.closed)).toBe(1);
});

test("a watered day hides the water button and offline shows a retry", async ({ page }) => {
  await open(page, { state: { claims: [{ day: "2026-12-03", itemId: "ball-red" }], water: 1, wateredDays: ["2026-12-03"] } });
  await expect(page.getByRole("button", { name: "Water the tree" })).toHaveCount(0);
  await expect(page.getByTestId("ny-today")).toContainText("Red bauble");
  expect(await calls(page, "POST", "/me/water")).toBe(0);
  await page.evaluate(() => { (window as unknown as { nyFixture: Fixture }).nyFixture.server.offline = true; });
  await page.getByRole("button", { name: "Refresh" }).click();
  await expect(page.getByTestId("ny-error")).toContainText("unreachable");
  await page.evaluate(() => { (window as unknown as { nyFixture: Fixture }).nyFixture.server.offline = false; });
  await page.getByTestId("ny-error").getByRole("button", { name: "Retry" }).click();
  await expect(page.getByTestId("ny-error")).toHaveCount(0);
  await expect(page.getByTestId("ny-today")).toContainText("Red bauble");
});

test("the gallery is read only and an unauthorized session is an error panel", async ({ page }) => {
  await open(page, { state: { phase: "gallery", day: "2027-01-02", claims: [{ day: "2026-12-01", itemId: "ball-red" }] } });
  await expect(page.getByRole("button", { name: "Claim ornament" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Water the tree" })).toHaveCount(0);
  expect(await calls(page, "PUT", "/me/enrollment")).toBe(0);
  await open(page, { state: { phase: "upcoming", day: "", enrolled: false } });
  await expect(page.getByTestId("ny-before-start")).toBeVisible();
  await expect(page.locator(".ny-scene")).toHaveCount(0);
  await open(page, { state: { phase: "closed" } });
  await expect(page.getByTestId("ny-fatal")).toContainText("The event is over.");
});
