import { expect, test, type Page } from "@playwright/test";

/**
 * Stage P39 chat UI. The fixture adapter supplies a typing demo with
 * `?typing=<n>`; the components and the delta pipeline are the ones the
 * desktop client runs.
 */

async function openChat(page: Page, query: string) {
  await page.goto(`/?fixtures=1&theme=dark&lang=ru&${query}`);
  await expect(page.getByTestId("main-screen")).toBeVisible();
  await expect(page.getByTestId("chat-panel")).toBeVisible();
  await page.evaluate(() => document.fonts.ready);
}

test.describe("P39 typing indicator", () => {
  test("shows who is typing and announces it politely", async ({ page }) => {
    await openChat(page, "typing=2&channel=3&view=chat");
    const indicator = page.getByTestId("typing-indicator");
    await expect(indicator).toBeVisible();
    await expect(indicator).toHaveAttribute("role", "status");
    await expect(indicator).toHaveAttribute("aria-live", "polite");
    await expect(indicator).toHaveAttribute("aria-atomic", "true");
    await expect(indicator).toContainText("Anya");
    await expect(indicator).toContainText("Maxim");
    await expect(indicator).toContainText("печатают…");
    // The line is static: no animation competes with the messages.
    await expect(indicator).toHaveCSS("animation-name", "none");
  });
});

test.describe("P39 message reactions", () => {
  test("adds and removes a reaction with the keyboard", async ({ page }) => {
    await openChat(page, "channel=1&view=chat");
    // The fixture moderator can delete Anya's message and reply to it.
    const row = page.locator('[data-message-id="1"]');
    await expect(row).toBeVisible();

    await row.focus();
    await page.keyboard.press("Shift+F10");
    await expect(row.getByTestId("message-delete")).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(row.getByTestId("message-reply")).toBeFocused();
    await page.keyboard.press("Tab");
    const add = row.getByTestId("message-add-reaction");
    await expect(add).toBeFocused();
    await page.keyboard.press("Enter");

    const search = page.getByTestId("emoji-search");
    await expect(search).toBeFocused();
    await page.keyboard.type("кот");
    await expect(page.getByTestId("emoji-grid")).toBeVisible();
    await page.keyboard.press("ArrowDown");
    const first = page.locator('[data-emoji-button][data-emoji-index="0"]');
    await expect(first).toBeFocused();
    const chosen = (await first.getAttribute("aria-label")) ?? "";
    expect(chosen.length).toBeGreaterThan(0);
    await page.keyboard.press("Enter");

    const chip = row.getByTestId(`reaction-chip-${chosen}`);
    await expect(chip).toBeVisible();
    await expect(chip).toHaveAttribute("aria-pressed", "true");
    await expect(row.getByTestId("reaction-count")).toHaveText("1");

    // The same chip removes the reaction; the list becomes empty and the chip
    // disappears without an optimistic update.
    await chip.focus();
    await page.keyboard.press("Enter");
    await expect(chip).toHaveCount(0);
  });
});
