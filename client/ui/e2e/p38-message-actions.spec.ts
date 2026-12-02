import { mkdirSync } from "node:fs";
import path from "node:path";

import { expect, test, type Page } from "@playwright/test";

// Stage P38: the message action panel is flat and appears on hover or for
// keyboard focus only. Before the change, clicking the message text focused
// the article and `group-focus-within` kept the panel visible after the
// pointer left; `shadow-panel` added a 32 px halo around a 30 px chip.
const outDir = path.resolve(
  process.cwd(),
  "../../docs/assets/p38/message-actions",
);
mkdirSync(outDir, { recursive: true });

// The plan asks for the hover state and the former sticky case at 2x.
test.use({ deviceScaleFactor: 2 });

async function openChat(page: Page) {
  await page.goto("/?fixtures=1&theme=dark&lang=ru&channel=1&view=chat");
  await expect(page.getByTestId("main-screen")).toBeVisible();
  await expect(page.getByTestId("chat-panel")).toBeVisible();
  await expect(page.getByTestId("message").first()).toBeVisible();
  await page.evaluate(() => document.fonts.ready);
  await page.waitForTimeout(250);
}

/** Message 2 belongs to the signed-in user, so it has edit and delete. */
function ownRow(page: Page) {
  return page.locator('[data-message-id="2"]');
}

function panelOf(page: Page) {
  return ownRow(page).getByRole("toolbar");
}

async function panelStyle(page: Page) {
  return panelOf(page).evaluate((node) => {
    const style = getComputedStyle(node);
    return {
      opacity: Number(style.opacity),
      pointerEvents: style.pointerEvents,
      boxShadow: style.boxShadow,
    };
  });
}

async function expectPanelVisible(page: Page) {
  await expect.poll(async () => (await panelStyle(page)).opacity).toBe(1);
  expect((await panelStyle(page)).pointerEvents).toBe("auto");
}

async function expectPanelHidden(page: Page) {
  await expect.poll(async () => (await panelStyle(page)).opacity).toBe(0);
  expect((await panelStyle(page)).pointerEvents).toBe("none");
}

/** Move the pointer out of the chat and let the 150 ms fade finish. */
async function moveAway(page: Page) {
  await page.mouse.move(4, 4);
  await page.waitForTimeout(250);
}

async function shot(page: Page, name: string) {
  await page.screenshot({
    path: path.join(outDir, `${name}.png`),
    animations: "disabled",
    caret: "hide",
  });
}

test.describe("stage P38 message action panel", () => {
  test("a click on the text does not keep the panel after the pointer leaves", async ({
    page,
  }) => {
    await openChat(page);
    await ownRow(page).getByTestId("message-body").click();
    await moveAway(page);

    await expectPanelHidden(page);
    await shot(page, "after-text-click-2x");
  });

  test("Tab reaches the actions and shows the panel", async ({ page }) => {
    await openChat(page);
    await ownRow(page).getByTestId("message-body").click();
    await moveAway(page);
    await expectPanelHidden(page);

    let inPanel = false;
    for (let step = 0; step < 8 && !inPanel; step += 1) {
      await page.keyboard.press("Tab");
      inPanel = await page.evaluate(() =>
        Boolean(document.activeElement?.closest('[role="toolbar"]')),
      );
    }
    expect(inPanel).toBe(true);
    await expectPanelVisible(page);
  });

  test("Shift+F10 on the focused row shows the panel", async ({ page }) => {
    await openChat(page);
    await ownRow(page).getByTestId("message-body").click();
    await moveAway(page);
    await expectPanelHidden(page);

    await page.keyboard.press("Shift+F10");

    await expectPanelVisible(page);
    await expect(ownRow(page).getByTestId("message-edit")).toBeFocused();
  });

  test("hover shows the panel", async ({ page }) => {
    await openChat(page);
    await ownRow(page).hover();

    await expectPanelVisible(page);
    await shot(page, "hover-2x");
  });

  test("the panel has no shadow", async ({ page }) => {
    await openChat(page);
    await ownRow(page).hover();
    await expectPanelVisible(page);

    expect((await panelStyle(page)).boxShadow).toBe("none");
  });

  test("the confirmation stays pinned, then cancel returns to rest", async ({
    page,
  }) => {
    await openChat(page);
    const row = ownRow(page);
    await row.hover();
    await expectPanelVisible(page);

    await row.getByTestId("message-delete").click();
    await expect(row.getByTestId("message-delete-confirm")).toBeVisible();

    // Leaving the row must not hide "Удалить" in the middle of the confirm.
    await moveAway(page);
    await expectPanelVisible(page);

    await row.getByRole("button", { name: "Отмена" }).click();
    await expect(row.getByTestId("message-delete-confirm")).toHaveCount(0);
    await moveAway(page);
    await expectPanelHidden(page);
  });

  test("avatar and author clicks leave no sticky panel", async ({ page }) => {
    await openChat(page);
    const row = ownRow(page);

    await row.locator(":scope > div").first().click();
    await moveAway(page);
    await expectPanelHidden(page);

    await row.getByTestId("message-author").click();
    await page.keyboard.press("Escape");
    await moveAway(page);
    await expectPanelHidden(page);
  });
});
