import { expect, test, type Page } from "@playwright/test";
import { createServer, type ViteDevServer } from "vite";

let server: ViteDevServer;
test.beforeAll(async () => { server = await createServer({ configFile: "vite.config.ts", server: { host: "127.0.0.1", port: 1435, strictPort: true } }); await server.listen(); });
test.afterAll(async () => { await server.close(); });

const URL = "http://127.0.0.1:1435/";
type FixtureWindow = Window & { nyFixture: { mount: (options?: object) => Promise<void> } };

const state = {
  growthDays: 31,
  flakes: 12,
  inventory: [{ itemId: "ball-red", qty: 3 }],
  unlockedBackgrounds: ["dusk", "aurora"],
  layout: {
    version: 1,
    background: "dusk",
    placements: [
      { itemId: "ball-red", x: 460, y: 620, scale: 100, rotation: 0 },
      { itemId: "ball-red", x: 540, y: 520, scale: 100, rotation: 0 },
      { itemId: "ball-red", x: 500, y: 760, scale: 100, rotation: 0 },
    ],
  },
};

async function open(page: Page, options: object = {}, motion: "reduce" | "no-preference" = "reduce") {
  await page.emulateMedia({ reducedMotion: motion });
  await page.goto(URL);
  await page.evaluate(() => { document.body.innerHTML = ""; });
  await page.addScriptTag({ type: "module", url: "/src/features/new-year/GameRoot.fixture.tsx" });
  await page.waitForFunction(() => "nyFixture" in window);
  await page.evaluate((o) => (window as unknown as FixtureWindow).nyFixture.mount(o), options);
  await expect(page.getByTestId("new-year-game")).toBeVisible();
}

const readCamera = (page: Page) => page.locator(".ny-camera").evaluate((element) => {
  const matrix = new DOMMatrixReadOnly(getComputedStyle(element).transform);
  return { z: matrix.a, x: matrix.e, y: matrix.f };
});

/** Window size, native UI scale and the CSS viewport the window gives a webview. */
const matrix = [
  { window: [1920, 1080], scale: 1 },
  { window: [1280, 800], scale: 1 },
  { window: [1280, 800], scale: 1.12 },
  { window: [1280, 800], scale: 1.25 },
  { window: [960, 600], scale: 1.25 },
  { window: [640, 700], scale: 1 },
] as const;

for (const { window: [width, height], scale } of matrix) {
  const label = `${width}x${height}@${Math.round(scale * 100)}`;
  test(`the window frame at ${label}`, async ({ browser }, info) => {
    const context = await browser.newContext({
      viewport: { width: Math.round(width / scale), height: Math.round(height / scale) },
      deviceScaleFactor: scale,
      colorScheme: "dark",
      locale: "en-US",
      reducedMotion: "reduce",
    });
    const page = await context.newPage();
    try {
      await open(page, { state });
      const dialog = (await page.getByTestId("new-year-game").boundingBox())!;
      // The CSS viewport divided by the native scale is what the webview sees.
      expect(dialog.x).toBeGreaterThanOrEqual(-0.5);
      expect(dialog.y).toBeGreaterThanOrEqual(-0.5);
      expect(dialog.x + dialog.width).toBeLessThanOrEqual(Math.round(width / scale) + 0.5);
      expect(dialog.y + dialog.height).toBeLessThanOrEqual(Math.round(height / scale) + 0.5);
      expect(dialog.width).toBeLessThanOrEqual(1040.5);
      expect(dialog.height).toBeLessThanOrEqual(720.5);

      const stacked = dialog.width - 2 < 700;
      const header = (await page.locator(".ny-top").boundingBox())!;
      const scene = (await page.locator(".ny-scene").boundingBox())!;
      const panel = (await page.locator(".ny-card").boundingBox())!;
      const shelf = (await page.locator(".ny-shelf").boundingBox())!;
      for (const box of [header, scene, panel, shelf]) {
        expect(box.x).toBeGreaterThanOrEqual(dialog.x - 0.5);
        expect(box.x + box.width).toBeLessThanOrEqual(dialog.x + dialog.width + 0.5);
      }
      if (!stacked) {
        expect(scene.x + scene.width).toBeLessThanOrEqual(panel.x + 0.5);
        for (const box of [header, scene, panel, shelf]) {
          expect(box.y).toBeGreaterThanOrEqual(dialog.y - 0.5);
          expect(box.y + box.height).toBeLessThanOrEqual(dialog.y + dialog.height + 0.5);
        }
        const tree = (await page.locator(".ny-tree-box").boundingBox())!;
        expect(tree.height / scene.height).toBeGreaterThanOrEqual(0.88);
      } else {
        expect(shelf.y).toBeGreaterThanOrEqual(scene.y + scene.height - 0.5);
        expect(panel.y).toBeGreaterThanOrEqual(shelf.y + shelf.height - 0.5);
        expect(await page.locator(".ny-shell").evaluate((element) => element.scrollWidth <= element.clientWidth + 1)).toBe(true);
      }

      const overflow = await page.locator(".ny-card").evaluate((card) => {
        const bad: string[] = [];
        for (const node of [card, ...card.querySelectorAll<HTMLElement>("*")]) {
          // Screen-reader labels are one-pixel boxes by design; the reel strip clips on purpose.
          if (node.classList.contains("sr-only") || getComputedStyle(node).overflowX === "hidden") continue;
          if (!node.checkVisibility() || node.clientWidth === 0) continue;
          if (node.scrollWidth > node.clientWidth + 1) bad.push(`${node.tagName.toLowerCase()}.${node.className}`);
        }
        return bad;
      });
      expect(overflow, overflow.join(" | ")).toEqual([]);

      const game = page.getByTestId("new-year-game");
      await game.screenshot({ path: info.outputPath(`camera-${label}-fit.png`), animations: "disabled" });
      await page.getByRole("button", { name: "Zoom in" }).click();
      await page.getByRole("button", { name: "Zoom in" }).click();
      expect((await readCamera(page)).z).toBe(2);
      await expect(page.getByRole("button", { name: "Whole tree" })).toBeVisible();
      await game.screenshot({ path: info.outputPath(`camera-${label}-zoom2.png`), animations: "disabled" });

      if (stacked) {
        // The narrow layout keeps the wheel for scrolling instead of zooming.
        await page.getByRole("button", { name: "Whole tree" }).click();
        await page.mouse.move(scene.x + scene.width / 2, scene.y + scene.height / 2);
        await page.mouse.wheel(0, -240);
        await page.waitForTimeout(100);
        expect((await readCamera(page)).z).toBe(1);
      }
    } finally {
      await context.close();
    }
  });
}

test("zoom, pan, placement and hit testing at 1280x800", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await open(page, { state: { growthDays: 31, inventory: [{ itemId: "ball-red", qty: 4 }], layout: { version: 1, background: "dusk", placements: [] } } });
  const scene = page.locator(".ny-scene");
  const crown = page.locator(".ny-crown");
  const box = (await scene.boundingBox())!;
  const ornament = () => page.locator("button.ny-placement");

  await page.getByRole("button", { name: /Red bauble/ }).click();
  // Sky above the tree and the floor below it are not placement targets.
  await page.mouse.click(box.x + box.width * 0.5, box.y + box.height * 0.04);
  await page.mouse.click(box.x + box.width * 0.5, box.y + box.height * 0.98);
  await expect(ornament()).toHaveCount(0);
  // The crown itself places exactly one ornament.
  const crownBox = (await crown.boundingBox())!;
  await page.mouse.click(crownBox.x + crownBox.width * 0.5, crownBox.y + crownBox.height * 0.55);
  await expect(ornament()).toHaveCount(1);

  // Two button steps reach 2x around the selected ornament.
  await page.getByRole("button", { name: "Zoom in" }).click();
  await page.getByRole("button", { name: "Zoom in" }).click();
  const zoomed = await readCamera(page);
  expect(zoomed.z).toBe(2);
  const hit = await ornament().first().evaluate((element) => {
    const rect = element.getBoundingClientRect();
    const target = document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2);
    return target === element || element.contains(target);
  });
  expect(hit).toBe(true);

  // A drag on the sky pans and places nothing.
  const before = await readCamera(page);
  const start = { x: box.x + box.width * 0.35, y: box.y + box.height * 0.12 };
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  await page.mouse.move(start.x + 60, start.y + 40, { steps: 5 });
  await page.mouse.up();
  const panned = await readCamera(page);
  expect(panned.x - before.x).toBeCloseTo(60, 0);
  expect(panned.y - before.y).toBeCloseTo(40, 0);
  await expect(ornament()).toHaveCount(1);

  // A click after the pan still places exactly one ornament, on the crown.
  const movedCrown = (await crown.boundingBox())!;
  await page.mouse.click(movedCrown.x + movedCrown.width * 0.6, movedCrown.y + movedCrown.height * 0.45);
  await expect(ornament()).toHaveCount(2);

  // A drag longer than the threshold never places, even when it starts on the crown.
  const dragCrown = (await crown.boundingBox())!;
  await page.mouse.move(dragCrown.x + dragCrown.width * 0.5, dragCrown.y + dragCrown.height * 0.3);
  await page.mouse.down();
  await page.mouse.move(dragCrown.x + dragCrown.width * 0.5 + 90, dragCrown.y + dragCrown.height * 0.3 + 60, { steps: 6 });
  await page.mouse.up();
  await expect(ornament()).toHaveCount(2);

  // The tree never leaves the frame: a drag past the edge stops at the edge.
  await page.mouse.move(box.x + box.width * 0.5, box.y + box.height * 0.5);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * 0.5 + 3000, box.y + box.height * 0.5 + 3000, { steps: 4 });
  await page.mouse.up();
  const edge = await readCamera(page);
  expect(edge.x).toBeCloseTo(0, 0);
  expect(edge.y).toBeCloseTo(0, 0);
  await expect(ornament()).toHaveCount(2);

  // The whole tree button returns the fit frame and hides itself.
  await page.getByRole("button", { name: "Whole tree" }).click();
  const fitted = await readCamera(page);
  expect([fitted.z, fitted.x, fitted.y]).toEqual([1, 0, 0]);
  await expect(page.getByRole("button", { name: "Whole tree" })).toHaveCount(0);
});

test("keys and the wheel zoom around the cursor", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await open(page, { state: { growthDays: 31 } });
  const scene = page.locator(".ny-scene");
  const box = (await scene.boundingBox())!;
  await page.mouse.click(box.x + box.width * 0.5, box.y + box.height * 0.5);
  await expect(scene).toBeFocused();

  await page.keyboard.press("Shift+Equal");
  expect((await readCamera(page)).z).toBe(1.5);
  await page.keyboard.press("Minus");
  expect((await readCamera(page)).z).toBe(1);
  await page.keyboard.press("Shift+Equal");
  await page.keyboard.press("Shift+Equal");
  await page.keyboard.press("Shift+Equal");
  expect((await readCamera(page)).z).toBe(2.5);
  await page.keyboard.press("Digit0");
  const fitted = await readCamera(page);
  expect([fitted.z, fitted.x, fitted.y]).toEqual([1, 0, 0]);

  // The wheel keeps the scene point under the cursor.
  const cursor = { x: box.x + box.width * 0.45, y: box.y + box.height * 0.4 };
  await page.mouse.move(cursor.x, cursor.y);
  await page.mouse.wheel(0, -120);
  await expect.poll(async () => (await readCamera(page)).z).toBe(1.5);
  const wheeled = await readCamera(page);
  const local = { x: cursor.x - box.x, y: cursor.y - box.y };
  expect((local.x - wheeled.x) / wheeled.z).toBeCloseTo(local.x, 0);
  expect((local.y - wheeled.y) / wheeled.z).toBeCloseTo(local.y, 0);
});

test("a wheel burst steps one level while deliberate notches step each time", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await open(page, { state: { growthDays: 31 } });
  const scene = page.locator(".ny-scene");
  const box = (await scene.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  // A trackpad gesture: many events constructed within the same few milliseconds.
  await page.evaluate(() => {
    const node = document.querySelector<HTMLElement>(".ny-scene")!;
    const rect = node.getBoundingClientRect();
    for (let index = 0; index < 8; index += 1) {
      node.dispatchEvent(new WheelEvent("wheel", {
        deltaY: -120,
        clientX: rect.left + rect.width / 2,
        clientY: rect.top + rect.height / 2,
        bubbles: true,
        cancelable: true,
      }));
    }
  });
  await expect.poll(async () => (await readCamera(page)).z).toBe(1.5);
  // Mouse notches arrive far apart: each one steps 1.5 → 2 → 2.5.
  for (const level of [2, 2.5]) {
    await page.waitForTimeout(150);
    await page.mouse.wheel(0, -120);
    await expect.poll(async () => (await readCamera(page)).z).toBe(level);
  }
});

test("arrow keys pan the focused scene and stop at the edges", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await open(page, { state: { growthDays: 31 } });
  const scene = page.locator(".ny-scene");
  const box = (await scene.boundingBox())!;
  await page.mouse.click(box.x + box.width * 0.5, box.y + box.height * 0.06);
  await expect(scene).toBeFocused();

  // At 1x the camera is at rest: the arrows keep the whole tree frame.
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("ArrowDown");
  expect(await readCamera(page)).toEqual({ z: 1, x: 0, y: 0 });

  // Zoom with the key, then pan a step at a time. The view moves, the picture
  // moves the other way: ArrowRight reveals the right side of the crown.
  await page.keyboard.press("Equal");
  const start = await readCamera(page);
  expect(start.z).toBe(1.5);
  await page.keyboard.press("ArrowRight");
  const right = await readCamera(page);
  expect(right.x).toBeCloseTo(start.x - 40, 0);
  expect(right.y).toBeCloseTo(start.y, 0);
  await page.keyboard.press("ArrowDown");
  const down = await readCamera(page);
  expect(down.x).toBeCloseTo(right.x, 0);
  expect(down.y).toBeCloseTo(right.y - 40, 0);
  await page.keyboard.press("Shift+ArrowRight");
  const shifted = await readCamera(page);
  expect(shifted.x).toBeCloseTo(down.x - 120, 0);

  // Holding the arrow stops at the content edge instead of drifting.
  for (let index = 0; index < 12; index += 1) {
    await page.keyboard.press("ArrowRight");
    await page.keyboard.press("ArrowDown");
  }
  const edge = await readCamera(page);
  expect(edge.x).toBeCloseTo(-(1.5 - 1) * box.width, 0);
  expect(edge.y).toBeCloseTo(-(1.5 - 1) * box.height, 0);
  expect(await page.evaluate(() => document.querySelector<HTMLElement>(".ny-shell")!.scrollTop)).toBe(0);

  // "0" returns to the whole tree and the arrows keep it there.
  await page.keyboard.press("Digit0");
  await page.keyboard.press("ArrowLeft");
  expect(await readCamera(page)).toEqual({ z: 1, x: 0, y: 0 });
});

test("an arrow key moves the focused ornament and leaves the camera alone", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await open(page, { state: { growthDays: 31, inventory: [{ itemId: "ball-red", qty: 1 }], layout: { version: 1, background: "dusk", placements: [{ itemId: "ball-red", x: 500, y: 600, scale: 100, rotation: 0 }] } } });
  const scene = page.locator(".ny-scene");
  const ornament = page.locator("button.ny-placement").first();
  // Two zoom steps keep the camera away from its edges, where a pan would show.
  await page.getByRole("button", { name: "Zoom in" }).click();
  await page.getByRole("button", { name: "Zoom in" }).click();
  const camera = await readCamera(page);
  expect(camera.z).toBe(2);

  await ornament.focus();
  await expect(ornament).toBeFocused();
  const left = await ornament.evaluate((element) => element.style.left);
  await page.keyboard.press("ArrowRight");
  await expect.poll(() => ornament.evaluate((element) => element.style.left)).not.toBe(left);
  expect(await readCamera(page)).toEqual(camera);

  // The scene itself still pans with the arrows.
  await scene.focus();
  await expect(scene).toBeFocused();
  await page.keyboard.press("ArrowRight");
  expect((await readCamera(page)).x).toBeCloseTo(camera.x - 40, 0);
  expect(await readCamera(page)).toMatchObject({ z: 2 });
});

test("reduced motion removes the camera transition", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await open(page, { state }, "no-preference");
  await expect(page.locator(".ny-camera")).toHaveCSS("transition-duration", "0.15s");
  await page.emulateMedia({ reducedMotion: "reduce" });
  await expect(page.locator(".ny-camera")).toHaveCSS("transition-duration", "0s");
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await expect(page.locator(".ny-camera")).toHaveCSS("transition-duration", "0.15s");
});

test("a public tree fills the window and keeps the camera", async ({ page }, info) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await open(page, { target: { kind: "peer", userId: 11, nickname: "Anya" } });
  const dialog = (await page.getByTestId("new-year-game").boundingBox())!;
  const scene = (await page.locator(".ny-scene").boundingBox())!;
  expect(scene.width).toBeCloseTo(dialog.width - 2, 0);
  await expect(page.locator(".ny-card")).toHaveCount(0);
  await page.getByRole("button", { name: "Zoom in" }).click();
  expect((await readCamera(page)).z).toBe(1.5);
  await expect(page.getByRole("button", { name: "Whole tree" })).toBeVisible();
  await page.getByTestId("new-year-game").screenshot({ path: info.outputPath("camera-peer-zoom.png"), animations: "disabled" });
});

test("the Russian window at 1280x800@100", async ({ page }, info) => {
  await page.setViewportSize({ width: Math.round(1280 / 1), height: 800 });
  await open(page, { locale: "ru", state });
  await page.getByTestId("new-year-game").screenshot({ path: info.outputPath("camera-1280x800@100-fit-ru.png"), animations: "disabled" });
});
