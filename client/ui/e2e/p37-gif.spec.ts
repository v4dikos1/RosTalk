import { mkdirSync } from "node:fs";
import path from "node:path";

import { expect, test, type Page } from "@playwright/test";

// Stage P37: the GIF catalogue belongs to the server. The fixture adapter
// answers `?gif=1` with `ServerInfo.gif_enabled = true` and a stored key,
// `?gif=env` with the environment source, and serves a 30-item catalogue plus
// three states (grid, empty, error) through the search field.
const outDir = path.resolve(process.cwd(), "../../docs/assets/p37");
mkdirSync(outDir, { recursive: true });

async function openClient(page: Page, query: string) {
  await page.goto(`/?fixtures=1&theme=dark&lang=ru&${query}`);
  await expect(page.getByTestId("main-screen")).toBeVisible();
  await page.evaluate(() => document.fonts.ready);
  await page.waitForTimeout(200);
}

async function shot(page: Page, name: string) {
  await page.screenshot({
    path: path.join(outDir, `${name}.png`),
    animations: "disabled",
    caret: "hide",
  });
}

test.describe("stage P37 server GIF catalogue", () => {
  test("shows the administrator tab with a stored key", async ({ page }) => {
    await openClient(page, "gif=1&settings=server&adminTab=gif");

    await expect(page.getByTestId("server-settings-dialog")).toBeVisible();
    await expect(page.getByTestId("admin-tab-gif")).toHaveAttribute(
      "aria-current",
      "page",
    );
    await expect(page.getByTestId("gif-settings-status")).toHaveText(
      "Ключ сохранён",
    );
    await expect(page.getByTestId("gif-settings-source")).toHaveText(
      "Файл на сервере",
    );
    const key = page.getByTestId("gif-settings-key");
    await expect(key).toHaveValue("");
    await expect(key).toHaveAttribute("type", "password");
    await expect(key).toHaveAttribute("autocomplete", "off");
    await expect(page.getByTestId("gif-settings-remove")).toBeVisible();
    await expect(page.getByTestId("gif-settings-attribution")).toHaveText(
      "Powered by KLIPY",
    );
    await expect(page.getByTestId("server-settings-dialog")).toContainText(
      "Поиск и GIF-файлы идут через сервер в KLIPY.",
    );
    await shot(page, "gif-admin-key");
  });

  test("shows the administrator tab without a key", async ({ page }) => {
    await openClient(page, "settings=server&adminTab=gif");

    await expect(page.getByTestId("gif-settings-status")).toHaveText(
      "Ключ не задан",
    );
    await expect(page.getByTestId("gif-settings-save")).toBeDisabled();
    await expect(page.getByTestId("gif-settings-remove")).toHaveCount(0);
    await shot(page, "gif-admin-no-key");
  });

  test("locks the key controls when the environment manages the key", async ({
    page,
  }) => {
    await openClient(page, "gif=env&settings=server&adminTab=gif");

    await expect(page.getByTestId("gif-settings-key")).toBeDisabled();
    await expect(page.getByTestId("gif-settings-save")).toBeDisabled();
    await expect(page.getByTestId("gif-settings-remove")).toHaveCount(0);
    await expect(page.getByTestId("gif-settings-source")).toContainText(
      "ROSTALK_GIF_API_KEY",
    );
    await shot(page, "gif-admin-env");
  });

  test("an administrator turns the catalogue on and saves a key", async ({
    page,
  }) => {
    await openClient(page, "settings=server&adminTab=gif");

    await page.getByTestId("gif-settings-enable").click();
    await expect(page.getByTestId("gif-settings-enable")).toHaveAttribute(
      "data-state",
      "checked",
    );

    await page.getByTestId("gif-settings-key").fill("fixture-klipy-key");
    await page.getByTestId("gif-settings-save").click();
    await expect(page.getByTestId("gif-settings-status")).toHaveText(
      "Ключ сохранён",
    );
    await expect(page.getByTestId("gif-settings-key")).toHaveValue("");
    await expect(page.getByTestId("gif-settings-remove")).toBeVisible();
    await shot(page, "gif-admin-saved");
  });

  test("a member without the server right does not see the tab", async ({
    page,
  }) => {
    await openClient(page, "admin=0&settings=server&adminTab=gif");

    await expect(page.getByTestId("server-settings-dialog")).toBeVisible();
    await expect(page.getByTestId("admin-tab-gif")).toHaveCount(0);
    await expect(page.getByTestId("server-settings-dialog")).toContainText(
      "Нет прав",
    );
    await shot(page, "gif-member-no-permission");
  });

  test("puts a chosen GIF into the composer instead of sending it", async ({
    page,
  }) => {
    await openClient(page, "admin=0&gif=1&channel=1&view=chat");

    const trigger = page.getByTestId("chat-gif");
    await expect(trigger).toBeVisible();
    await trigger.click();

    const picker = page.getByTestId("gif-picker");
    await expect(picker).toBeVisible();
    await expect(page.getByTestId("gif-grid")).toBeVisible();
    await expect(page.getByTestId("gif-attribution")).toHaveText("Powered by KLIPY");
    // Trending fills the first page of the three-column grid.
    await expect(page.getByTestId("gif-item-0")).toBeVisible();
    await expect(page.getByTestId("gif-item-8")).toBeVisible();
    await page.waitForTimeout(150);
    await shot(page, "gif-picker-grid");

    // Three fast keystrokes become one debounced request.
    const search = page.getByTestId("gif-search");
    await search.pressSequentially("кот", { delay: 30 });
    await expect(page.getByTestId("gif-item-0")).toBeVisible();
    await page.waitForTimeout(500);
    await expect(page.getByTestId("gif-grid").getByRole("button")).toHaveCount(1);
    await shot(page, "gif-picker-search");

    await page.getByTestId("gif-item-0").click();
    await expect(picker).toBeHidden();
    const queue = page.getByTestId("upload-queue");
    await expect(queue).toBeVisible();
    await expect(queue.locator("img").first()).toHaveAttribute("src", /^blob:/);
    // The draft stays empty: the user sends the message.
    await expect(page.getByTestId("chat-input")).toHaveValue("");
    await page.waitForTimeout(150);
    await shot(page, "gif-composer");
  });

  test("shows the empty state", async ({ page }) => {
    await openClient(page, "gif=1&channel=1&view=chat");
    await page.getByTestId("chat-gif").click();
    await expect(page.getByTestId("gif-grid")).toBeVisible();

    await page.getByTestId("gif-search").fill("пусто");
    await expect(page.getByTestId("gif-empty")).toHaveText("Ничего не найдено");
    await page.waitForTimeout(150);
    await shot(page, "gif-picker-empty");
  });

  test("shows a network error with a retry", async ({ page }) => {
    await openClient(page, "gif=1&channel=1&view=chat");
    await page.getByTestId("chat-gif").click();
    await expect(page.getByTestId("gif-grid")).toBeVisible();

    await page.getByTestId("gif-search").fill("ошибка");
    await expect(page.getByTestId("gif-error")).toContainText("Каталог недоступен");
    await expect(page.getByTestId("gif-retry")).toBeVisible();
    await page.waitForTimeout(150);
    await shot(page, "gif-picker-error");

    await page.getByTestId("gif-retry").click();
    await expect(page.getByTestId("gif-error")).toBeVisible();
  });

  test("hides the button while the server catalogue is off", async ({ page }) => {
    await openClient(page, "channel=1&view=chat");
    await expect(page.getByTestId("message-composer")).toBeVisible();
    await expect(page.getByTestId("chat-gif")).toHaveCount(0);
  });
});
