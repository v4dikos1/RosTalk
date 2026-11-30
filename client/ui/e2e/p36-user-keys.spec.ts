import { mkdirSync } from "node:fs";
import path from "node:path";

import { expect, test, type Page } from "@playwright/test";

// Stage P36: a key can be assigned to one participant and toggles their manual
// local mute. Background keyboard capture is on by default, so the same key
// works while another window is focused; the master switch sends it back to the
// focused window. The fixture stores one key for an online member and one for
// somebody who is offline, so the settings list shows a saved nickname without
// that person being connected.
const outDir = path.resolve(process.cwd(), "../../docs/assets/p36");
mkdirSync(outDir, { recursive: true });

async function openClient(page: Page, query: string) {
  await page.goto(`/?fixtures=1&theme=dark&lang=ru&${query}`);
  await expect(page.getByTestId("main-screen")).toBeVisible();
  await page.evaluate(() => document.fonts.ready);
  await page.waitForTimeout(200);
}

test.describe("stage P36 participant keys", () => {
  test("lists participant keys with their effective scope", async ({ page }) => {
    await openClient(page, "settings=hotkeys");

    const list = page.getByTestId("user-hotkeys");
    await expect(list).toBeVisible();
    const scope = page.getByTestId("user-hotkeys-scope");
    // Capture is on by default: the keys ride the same Raw Input registration
    // as the fixed actions and work in the background.
    await expect(scope).toHaveAttribute("data-scope", "global");
    await expect(scope).toHaveText("В фоне");
    await expect(
      page.getByTestId("user-hotkey-name-fixture-server:11"),
    ).toHaveText("Марина");
    await list.screenshot({
      path: path.join(outDir, "user-keys-settings.png"),
      animations: "disabled",
      caret: "hide",
    });

    // Turning background keyboard capture off makes them window-only, exactly
    // like the fixed toggles.
    await page.getByTestId("settings-background-keyboard").click();
    await expect(scope).toHaveAttribute("data-scope", "window");
    await expect(scope).toHaveText("Только в окне");
  });

  test("assigns a key from the participant menu", async ({ page }) => {
    await openClient(page, "channel=3&userMenu=3");

    const menu = page.getByTestId("user-menu");
    await expect(menu).toBeVisible();
    await expect(page.getByTestId("user-menu-hotkey")).toHaveText("Ctrl+Shift+3");
    await expect(page.getByText("Клавиша для Maxim")).toBeVisible();
    await menu.screenshot({
      path: path.join(outDir, "user-keys-menu.png"),
      animations: "disabled",
      caret: "hide",
    });

    // The row captures the next combination and shows it without a reload.
    await page.getByTestId("user-menu-hotkey").click();
    await page.keyboard.press("Control+Shift+J");
    await expect(page.getByTestId("user-menu-hotkey")).toHaveText("Ctrl+Shift+J");
  });
});
