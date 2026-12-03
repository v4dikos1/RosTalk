import { expect, test, type Browser, type Page } from "@playwright/test";
import { createServer, type ViteDevServer } from "vite";

let server: ViteDevServer;
test.beforeAll(async () => { server = await createServer({ configFile: "vite.config.ts", server: { host: "127.0.0.1", port: 1433, strictPort: true } }); await server.listen(); });
test.afterAll(async () => { await server.close(); });

const URL = "http://127.0.0.1:1433/";
type FixtureWindow = Window & { nyFixture: { mount: (options?: object) => Promise<void>; server: { rolls: string[] } } };

/** Recent accruals: chat, voice, an open and the return of a duplicate. */
const history = [
  { kind: "voice", delta: 2, at: "2026-12-03T09:20:00Z" },
  { kind: "chat", delta: 1, at: "2026-12-03T09:05:00Z" },
  { kind: "spin", delta: -6, at: "2026-12-03T08:40:00Z" },
  { kind: "duplicate", delta: 2, at: "2026-12-03T08:40:00Z" },
];

async function open(page: Page, options: object) {
  await page.goto(URL);
  await page.evaluate(() => { document.body.innerHTML = ""; });
  await page.addScriptTag({ type: "module", url: "/src/features/new-year/GameRoot.fixture.tsx" });
  await page.waitForFunction(() => "nyFixture" in window);
  await page.evaluate((o) => (window as unknown as FixtureWindow).nyFixture.mount(o), options);
  await expect(page.getByTestId("new-year-game")).toBeVisible();
}

const counterOf = (page: Page, locale: "ru" | "en", count: number) =>
  page.getByRole("button", { name: locale === "ru" ? `Снежинки: ${count}` : `Snowflakes: ${count}` });

async function fitInsidePanel(page: Page) {
  const dialog = (await page.getByTestId("new-year-game").boundingBox())!;
  const panel = (await page.locator(".ny-card").boundingBox())!;
  expect(panel.x).toBeGreaterThanOrEqual(dialog.x - 0.5);
  expect(panel.x + panel.width).toBeLessThanOrEqual(dialog.x + dialog.width + 0.5);
  const overflow = await page.locator(".ny-card").evaluate((card) => {
    const bad: string[] = [];
    for (const node of [card, ...card.querySelectorAll<HTMLElement>("*")]) {
      if (!node.checkVisibility() || node.clientWidth === 0) continue;
      // The reel strip is clipped on purpose; everything else must fit.
      if (getComputedStyle(node).overflowX === "hidden") continue;
      if (node.scrollWidth > node.clientWidth + 1) bad.push(`${node.tagName.toLowerCase()}.${node.className}`);
    }
    return bad;
  });
  expect(overflow, overflow.join(" | ")).toEqual([]);
}

/** Window size, native UI scale and the CSS viewport the window gives a webview. */
const sizes = [
  { label: "1280x800@100", window: [1280, 800], scale: 1 },
  { label: "1024x640@125", window: [1024, 640], scale: 1.25 },
  // The smallest wide layout: the source sentence must still fit the panel.
  { label: "960x600@125", window: [960, 600], scale: 1.25 },
] as const;

async function pageAt(browser: Browser, width: number, height: number, scale: number, locale: "ru" | "en") {
  const context = await browser.newContext({
    viewport: { width: Math.round(width / scale), height: Math.round(height / scale) },
    deviceScaleFactor: scale,
    colorScheme: "dark",
    locale: locale === "ru" ? "ru-RU" : "en-US",
    reducedMotion: "reduce",
  });
  return { context, page: await context.newPage() };
}

for (const { label, window: [width, height], scale } of sizes) {
  for (const locale of ["ru", "en"] as const) {
    test(`snowflake panel ${locale} at ${label}`, async ({ browser }, info) => {
      const { context, page } = await pageAt(browser, width, height, scale, locale);
      try {
        const dialog = page.getByTestId("new-year-game");

        // Nothing credited yet: the source fact stays, the open is off, no journal.
        await open(page, { locale, state: { flakes: 0, history: [] } });
        await counterOf(page, locale, 0).click();
        await expect(page.locator(".ny-reel-source")).not.toBeEmpty();
        await expect(page.locator(".ny-reel-actions button").first()).toBeDisabled();
        await expect(page.locator(".ny-ledger")).toHaveCount(0);
        await expect(page.locator(".ny-history li")).toHaveCount(0);
        await fitInsidePanel(page);
        await dialog.screenshot({ path: info.outputPath(`flakes-empty-${label}-${locale}.png`), animations: "disabled" });

        // Accruals: signed amounts and times, the duplicate return among them.
        await open(page, { locale, state: { flakes: 12, zone: "Europe/Moscow", history } });
        await counterOf(page, locale, 12).click();
        await expect(counterOf(page, locale, 12)).toHaveAttribute("aria-pressed", "true");
        await expect(page.locator(".ny-reel-actions button").first()).toBeEnabled();
        await expect(page.locator(".ny-history li")).toHaveCount(4);
        await expect(page.locator(".ny-history li").last()).toContainText("+2");
        await expect(page.locator(".ny-history li").nth(2)).toContainText("-6");
        await expect(page.locator(".ny-history li").first()).toContainText("12:20");
        await fitInsidePanel(page);
        await dialog.screenshot({ path: info.outputPath(`flakes-history-${label}-${locale}.png`), animations: "disabled" });

        // A repeated ornament adds a copy; only the cost is added to the journal.
        await open(page, { locale, state: { flakes: 12, history, inventory: [{ itemId: "star-topper", qty: 1 }] } });
        await counterOf(page, locale, 12).click();
        await page.evaluate(() => { (window as unknown as FixtureWindow).nyFixture.server.rolls = ["star-topper"]; });
        await page.locator(".ny-reel-actions button").first().click();
        await expect(page.locator(".ny-reel-result")).toBeVisible();
        await expect(page.locator(".ny-history li")).toHaveCount(5);
        await expect(page.locator(".ny-history li").first()).toContainText("-6");
        await fitInsidePanel(page);
        await dialog.screenshot({ path: info.outputPath(`flakes-result-${label}-${locale}.png`), animations: "disabled" });
      } finally {
        await context.close();
      }
    });
  }
}

test("the reel centers the server prize and gives each rarity its own reveal", async ({ page }, info) => {
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await open(page, { state: { flakes: 18 } });
  await counterOf(page, "en", 18).click();
  await page.evaluate(() => {
    (window as unknown as FixtureWindow).nyFixture.server.rolls = ["bell-gold", "star-topper", "ball-aurora"];
  });
  const spin = page.locator(".ny-reel-actions button").first();
  const track = page.locator(".ny-reel-track");
  const result = page.locator(".ny-reel-result");
  const art = result.locator(".ny-result-art");
  const skip = page.locator(".ny-reel-actions button").last();

  await spin.click();
  await expect(result).toHaveAttribute("data-rarity", "rare");
  await expect(track).toHaveCSS("animation-duration", "2.8s");
  await expect(art).toHaveCSS("animation-name", "ny-rare-lift");
  await expect(art).toHaveCSS("animation-delay", "2.8s");
  await skip.click();
  await expect(track).toHaveCSS("transform", "none");
  await expect(art).toHaveCSS("animation-name", "none");

  await spin.click();
  await expect(result).toHaveAttribute("data-rarity", "legendary");
  await expect(art).toHaveCSS("animation-name", "ny-legendary-reveal");
  await expect(track).toHaveCSS("transform", "none");
  const prize = await track.evaluate((element) => {
    const slot = Number(element.style.getPropertyValue("--ny-prize-slot"));
    const card = element.children[slot]!;
    const center = (node: Element) => {
      const { x, width } = node.getBoundingClientRect();
      return x + width / 2;
    };
    return {
      offset: Math.abs(center(card) - center(element.parentElement!)),
      rarity: card.getAttribute("data-rarity"),
      label: card.querySelector("img")?.alt,
    };
  });
  expect(prize.offset).toBeLessThan(1);
  expect(prize.rarity).toBe("legendary");
  await expect(result).toContainText(prize.label!);
  await page.locator(".ny-reel-panel").screenshot({ path: info.outputPath("legendary-reel.png"), animations: "disabled" });

  await page.emulateMedia({ reducedMotion: "reduce" });
  await spin.click();
  await expect(result).toHaveAttribute("data-rarity", "epic");
  await expect(track).toHaveCSS("transform", "none");
  await expect(art).toHaveCSS("animation-name", "none");
});

test("the counter switches the panel and carries its number", async ({ page }, info) => {
  await open(page, { state: { flakes: 12, history } });
  await expect(page.getByTestId("ny-today")).toBeVisible();
  const counter = page.getByRole("button", { name: "Snowflakes: 12" });
  await expect(counter).toHaveAttribute("aria-pressed", "false");
  await counter.click();
  await expect(counter).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByTestId("ny-history")).toHaveCount(1);
  await expect(page.getByTestId("ny-today")).toHaveCount(0);
  await counter.click();
  await expect(page.getByTestId("ny-today")).toBeVisible();
  await expect(page.getByTestId("ny-history")).toHaveCount(0);
  await page.getByTestId("new-year-game").screenshot({ path: info.outputPath("flakes-counter.png"), animations: "disabled" });
});
