import { mkdirSync } from "node:fs";
import path from "node:path";

import { expect, test, type Page } from "@playwright/test";
import { createServer, type ViteDevServer } from "vite";

// Stage UI polish: every preset renders with its real tokens, plus the
// appearance section itself. Kept apart from the stage 2.4 set.
const outDir = path.resolve(process.cwd(), "../../docs/assets/stage-ui");
mkdirSync(outDir, { recursive: true });

// Stage P36: the three added presets, evidence for the palette gate.
const p36Dir = path.resolve(process.cwd(), "../../docs/assets/p36/themes");
mkdirSync(p36Dir, { recursive: true });

async function openMock(page: Page, query: string) {
  await page.goto(`/?fixtures=1&${query}`);
  await expect(page.getByTestId("main-screen")).toBeVisible();
  await page.evaluate(() => document.fonts.ready);
  await page.waitForTimeout(250);
}

async function shot(page: Page, name: string) {
  await page.screenshot({
    path: path.join(outDir, `${name}.png`),
    animations: "disabled",
    caret: "hide",
  });
}

const presets = ["rostalk", "paper", "amoled", "contrast"] as const;

test.describe("stage ui presets", () => {
  for (const preset of presets) {
    test(`main screen, ${preset}`, async ({ page }) => {
      await openMock(page, `preset=${preset}&lang=ru&channel=3`);
      await shot(page, `main-${preset}-ru`);
    });
  }

  test("ember accent on rostalk", async ({ page }) => {
    await openMock(page, "preset=rostalk&accent=ember&lang=ru&channel=3");
    await shot(page, "main-rostalk-ember-ru");
  });

  test("ice accent on rostalk", async ({ page }) => {
    await openMock(page, "preset=rostalk&accent=ice&lang=ru&channel=3");
    await shot(page, "main-rostalk-ice-ru");
  });

  test("violet accent on paper", async ({ page }) => {
    await openMock(page, "preset=paper&accent=violet&lang=en&channel=3");
    await shot(page, "main-paper-violet-en");
  });

  test("appearance settings, rostalk", async ({ page }) => {
    await openMock(page, "preset=rostalk&accent=auto&lang=ru&settings=appearance");
    await expect(page.getByTestId("settings-dialog")).toBeVisible();
    await page.waitForTimeout(200);
    await shot(page, "settings-appearance-rostalk-ru");
  });

  test("appearance settings, paper, compact, 125%", async ({ page }) => {
    await openMock(
      page,
      "preset=paper&accent=moss&compact=1&scale=125&radius=round&lang=en&settings=appearance",
    );
    await expect(page.getByTestId("settings-dialog")).toBeVisible();
    await page.waitForTimeout(250);
    await shot(page, "settings-appearance-paper-125-en");
  });

  test("chat with a date separator", async ({ page }) => {
    await openMock(
      page,
      "preset=rostalk&accent=auto&lang=ru&channel=1&view=chat",
    );
    await shot(page, "chat-date-separator-ru");
  });
});

// ---------------------------------------------------------------- stage P36 ---

const newPresets = [
  ["midnight", "dark"],
  ["frost", "light"],
  ["newyear", "dark"],
] as const;

async function shotInto(page: Page, name: string) {
  await page.screenshot({
    path: path.join(p36Dir, `${name}.png`),
    animations: "disabled",
    caret: "hide",
  });
}

test.describe("stage P36 presets", () => {
  for (const [preset, theme] of newPresets) {
    for (const lang of ["ru", "en"] as const) {
      test(`${preset}, ${lang}`, async ({ page }) => {
        await openMock(page, `preset=${preset}&accent=auto&lang=${lang}&channel=3`);
        // The root attributes are the contract for the stylesheet, the tray and
        // the title bar; `theme` is always derived from the preset.
        await expect(page.locator("html")).toHaveAttribute(
          "data-preset",
          preset,
        );
        await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
        await shotInto(page, `main-${preset}-${lang}`);

        await openMock(
          page,
          `preset=${preset}&accent=auto&lang=${lang}&settings=appearance`,
        );
        await expect(page.getByTestId("settings-dialog")).toBeVisible();
        await expect(
          page.getByTestId(`appearance-preset-${preset}`),
        ).toHaveAttribute("aria-pressed", "true");
        await page.waitForTimeout(200);
        await shotInto(page, `settings-${preset}-${lang}`);
      });
    }
  }
});

// The New Year plugin keeps its own colours; the preset only paints the frame
// behind it. The game fixture is the same one the game e2e uses.
test.describe("stage P36 presets with the new-year plugin", () => {
  let gameServer: ViteDevServer;

  test.beforeAll(async () => {
    gameServer = await createServer({
      configFile: "vite.config.ts",
      server: { host: "127.0.0.1", port: 1433, strictPort: true },
    });
    await gameServer.listen();
  });

  test.afterAll(async () => {
    await gameServer.close();
  });

  test("newyear with the plugin open", async ({ page }) => {
    await page.goto("http://127.0.0.1:1433/");
    await page.evaluate(() => {
      document.body.innerHTML = "";
    });
    await page.addScriptTag({
      type: "module",
      url: "/src/features/new-year/GameRoot.fixture.tsx",
    });
    await page.waitForFunction(() => "nyFixture" in window);
    await page.evaluate(async () => {
      const fixture = (
        window as unknown as {
          nyFixture: { mount: (options: object) => Promise<void> };
        }
      ).nyFixture;
      await fixture.mount({ locale: "ru", theme: "dark" });
      // mount() selects the preset from the theme; the frame is our subject.
      document.documentElement.dataset.preset = "newyear";
      document.documentElement.dataset.theme = "dark";
      document.documentElement.dataset.accent = "auto";
    });

    const game = page.getByTestId("new-year-game");
    await expect(game).toBeVisible();
    await page.waitForTimeout(250);
    await game.screenshot({
      path: path.join(p36Dir, "newyear-plugin-ru.png"),
      animations: "disabled",
      caret: "hide",
    });
  });
});
