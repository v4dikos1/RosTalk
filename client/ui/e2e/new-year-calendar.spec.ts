import { expect, test, type Browser, type Page } from "@playwright/test";
import { createServer, type ViteDevServer } from "vite";

let server: ViteDevServer;
test.beforeAll(async () => { server = await createServer({ configFile: "vite.config.ts", server: { host: "127.0.0.1", port: 1436, strictPort: true } }); await server.listen(); });
test.afterAll(async () => { await server.close(); });

const URL = "http://127.0.0.1:1436/";
type FixtureWindow = Window & { nyFixture: { mount: (options?: object) => Promise<void> } };

const claimable = {};
const claimed = { claims: [{ day: "2026-12-03", itemId: "bell-gold" }], water: 1 };
const watered = { claims: [{ day: "2026-12-03", itemId: "bell-gold" }], water: 0, wateredDays: ["2026-12-03"] };
const gallery = { phase: "gallery", day: "2027-01-02", claims: [{ day: "2026-12-01", itemId: "ball-red" }] };

async function prepare(page: Page) {
  await page.goto(URL);
  await page.evaluate(() => { document.body.innerHTML = ""; });
  await page.addScriptTag({ type: "module", url: "/src/features/new-year/GameRoot.fixture.tsx" });
  await page.waitForFunction(() => "nyFixture" in window);
}

async function mount(page: Page, locale: "ru" | "en", state: object) {
  await page.evaluate((options) => (window as unknown as FixtureWindow).nyFixture.mount(options), { locale, theme: "dark", state });
  await expect(page.getByTestId("new-year-game")).toBeVisible();
  await expect(page.getByTestId("ny-today")).toBeVisible();
}

/** Window size, native UI scale and the CSS viewport the window gives a webview. */
const matrix = [
  { window: [1920, 1080], scale: 1 },
  { window: [1280, 800], scale: 1 },
  { window: [1280, 800], scale: 1.12 },
  { window: [1280, 800], scale: 1.25 },
  { window: [960, 600], scale: 1.25 },
  { window: [640, 700], scale: 1 },
] as const;

async function newPage(browser: Browser, width: number, height: number, scale: number, locale: "ru" | "en") {
  const context = await browser.newContext({
    viewport: { width: Math.round(width / scale), height: Math.round(height / scale) },
    deviceScaleFactor: scale,
    colorScheme: "dark",
    locale: locale === "ru" ? "ru-RU" : "en-US",
    reducedMotion: "reduce",
  });
  const page = await context.newPage();
  await prepare(page);
  return { context, page };
}

for (const { window: [width, height], scale } of matrix) {
  const label = `${width}x${height}@${Math.round(scale * 100)}`;
  test(`the calendar fits the panel at ${label}`, async ({ browser }, info) => {
    const { context, page } = await newPage(browser, width, height, scale, "en");
    try {
      await mount(page, "en", claimable);
      const dialog = (await page.getByTestId("new-year-game").boundingBox())!;
      const panel = (await page.locator(".ny-card").boundingBox())!;
      const grid = (await page.locator(".ny-grid").boundingBox())!;
      const slot = (await page.locator(".ny-today").boundingBox())!;
      const claim = (await page.getByRole("button", { name: "Claim ornament" }).boundingBox())!;

      expect(grid.x).toBeGreaterThanOrEqual(panel.x - 0.5);
      expect(grid.x + grid.width).toBeLessThanOrEqual(panel.x + panel.width + 0.5);
      expect(slot.x).toBeGreaterThanOrEqual(panel.x - 0.5);
      expect(slot.x + slot.width).toBeLessThanOrEqual(panel.x + panel.width + 0.5);
      expect(claim.x).toBeGreaterThanOrEqual(panel.x - 0.5);
      expect(claim.x + claim.width).toBeLessThanOrEqual(panel.x + panel.width + 0.5);
      expect(claim.y + claim.height).toBeLessThanOrEqual(panel.y + panel.height + 0.5);
      expect(Math.abs(slot.height - 48)).toBeLessThanOrEqual(1);
      if (dialog.width - 2 < 700) {
        // Stacked: the whole shell scrolls and the slot sticks to the bottom.
        expect(slot.y).toBeGreaterThanOrEqual(panel.y - 0.5);
        expect(slot.y + slot.height).toBeLessThanOrEqual(dialog.y + dialog.height + 0.5);
      } else {
        expect(slot.y).toBeGreaterThanOrEqual(grid.y + grid.height - 0.5);
      }
      expect(dialog.width).toBeLessThanOrEqual(1040.5);

      for (const box of await page.locator(".ny-day").evaluateAll((cells) => cells.map((cell) => cell.getBoundingClientRect().toJSON()))) {
        expect(box.width).toBeGreaterThan(0);
        expect(Math.abs(box.width - box.height)).toBeLessThanOrEqual(1);
        expect(box.x).toBeGreaterThanOrEqual(grid.x - 0.5);
        expect(box.x + box.width).toBeLessThanOrEqual(grid.x + grid.width + 0.5);
      }

      const overflow = await page.locator(".ny-card").evaluate((card) => {
        const bad: string[] = [];
        for (const node of [card, ...card.querySelectorAll<HTMLElement>("*")]) {
          if (!node.checkVisibility() || node.clientWidth === 0 || node.classList.contains("sr-only")) continue;
          if (node.scrollWidth > node.clientWidth + 1) bad.push(`${node.tagName.toLowerCase()}.${node.className} c=${node.clientWidth} s=${node.scrollWidth}`);
        }
        return bad;
      });
      expect(overflow, overflow.join(" | ")).toEqual([]);

      await page.getByTestId("new-year-game").screenshot({ path: info.outputPath(`calendar-layout-${label}.png`), animations: "disabled" });
    } finally {
      await context.close();
    }
  });
}

const sizes = [
  { width: 1280, height: 800, scale: 1 },
  { width: 1920, height: 1080, scale: 1 },
  { width: 1024, height: 640, scale: 1.25 },
] as const;

for (const { width, height, scale } of sizes) {
  for (const locale of ["en", "ru"] as const) {
    const label = `${width}x${height}@${Math.round(scale * 100)}`;
    test(`the four calendar states at ${label} in ${locale}`, async ({ browser }, info) => {
      const { context, page } = await newPage(browser, width, height, scale, locale);
      const text = locale === "ru"
        ? { claim: "Забрать игрушку", water: "Полить ёлку", item: "Золотой колокольчик", missed: "2 декабря, пропущен" }
        : { claim: "Claim ornament", water: "Water the tree", item: "Golden bell", missed: "December 2, missed" };
      try {
        await mount(page, locale, claimable);
        await expect(page.getByRole("button", { name: text.claim })).toBeVisible();
        await expect(page.locator("button.ny-day")).toHaveCount(1);
        await expect(page.locator("button.ny-day[data-status='future']")).toHaveCount(0);
        await expect(page.locator("button.ny-day[data-status='missed']")).toHaveCount(0);
        await expect(page.getByTestId("new-year-game")).toBeVisible();
        await page.getByTestId("new-year-game").screenshot({ path: info.outputPath(`calendar-claim-${label}-${locale}.png`), animations: "disabled" });

        await mount(page, locale, claimed);
        await expect(page.getByTestId("ny-today")).toContainText(text.item);
        await expect(page.getByRole("button", { name: text.claim })).toHaveCount(0);
        await expect(page.getByRole("button", { name: text.water })).toBeVisible();
        await page.getByTestId("new-year-game").screenshot({ path: info.outputPath(`calendar-claimed-${label}-${locale}.png`), animations: "disabled" });

        await mount(page, locale, watered);
        await expect(page.getByTestId("ny-today")).toContainText(text.item);
        await expect(page.getByRole("button", { name: text.water })).toHaveCount(0);
        await page.getByTestId("new-year-game").screenshot({ path: info.outputPath(`calendar-watered-${label}-${locale}.png`), animations: "disabled" });

        await mount(page, locale, gallery);
        await expect(page.getByRole("button", { name: text.claim })).toHaveCount(0);
        await expect(page.getByRole("button", { name: text.water })).toHaveCount(0);
        await expect(page.getByTestId("ny-today")).toBeEmpty();
        await expect(page.getByText(text.missed, { exact: true })).toBeAttached();
        await page.getByTestId("new-year-game").screenshot({ path: info.outputPath(`calendar-gallery-${label}-${locale}.png`), animations: "disabled" });
      } finally {
        await context.close();
      }
    });
  }
}

test("a claimed day shows the item in the slot and a missed day is not a button", async ({ page }, info) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.emulateMedia({ reducedMotion: "reduce" });
  await prepare(page);
  await mount(page, "en", { claims: [{ day: "2026-12-01", itemId: "ball-red" }], water: 1 });
  await page.getByRole("button", { name: "December 1, Red bauble" }).click();
  await expect(page.getByTestId("ny-today")).toContainText("December 1 · Red bauble · Common");
  await expect(page.getByRole("button", { name: "December 1, Red bauble" })).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByRole("button", { name: /^December 2,/ })).toHaveCount(0);
  await expect(page.getByText("December 2, missed")).toBeAttached();
  await page.getByTestId("new-year-game").screenshot({ path: info.outputPath("calendar-dated-1280x800@100-en.png"), animations: "disabled" });
});
