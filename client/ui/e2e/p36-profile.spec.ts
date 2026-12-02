import { mkdirSync } from "node:fs";
import path from "node:path";

import { expect, test, type Page } from "@playwright/test";

// Stage P36: the chat image lightbox keeps the file name and both actions in
// one normal-flow row, so the copy button and the close cross cannot overlap at
// any interface scale. The member pane opens the read-only profile for online
// and offline directory rows. Fixture mode supplies both.
const outDir = path.resolve(process.cwd(), "../../docs/assets/p36");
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

test.describe("stage P36 image lightbox", () => {
  for (const scale of [100, 112, 125]) {
    test(`copy and close never overlap at ${scale} %`, async ({ page }) => {
      await openClient(page, `channel=1&view=chat&scale=${scale}`);
      // The browser preview has no native WebView zoom; the same explicit
      // override the new-year e2e uses drives the stylesheet scale and body
      // zoom, so the layout is measured at the real 1.12/1.25 factors.
      await page.evaluate((value) => {
        document.documentElement.style.setProperty("--fixed-scale", value);
      }, String(scale / 100));
      await page.getByTestId("attachment-image").first().click();

      const copy = page.getByTestId("attachment-image-copy-full");
      const close = page.getByTestId("attachment-image-close-full");
      await expect(copy).toBeVisible();
      await expect(close).toBeVisible();
      await page.waitForTimeout(150);
      await expect
        .poll(() => page.evaluate(() => document.documentElement.dataset.fontScale))
        .toBe(String(scale));
      // The scale really is applied; fixed overlays divide their layout box by
      // it, so their painted geometry stays identical across the three steps.
      await expect
        .poll(() =>
          page.evaluate(() =>
            getComputedStyle(document.documentElement)
              .getPropertyValue("--fixed-scale")
              .trim(),
          ),
        )
        .toBe(String(scale / 100));

      const copyBox = await copy.boundingBox();
      const closeBox = await close.boundingBox();
      expect(copyBox).not.toBeNull();
      expect(closeBox).not.toBeNull();
      if (!copyBox || !closeBox) {
        return;
      }
      // Both buttons share one flex row with a 4 px gap.
      const copyRight = copyBox.x + copyBox.width;
      const closeLeft = closeBox.x;
      expect(copyRight).toBeLessThanOrEqual(closeLeft - 4);
      expect(copyBox.y).toBeCloseTo(closeBox.y, 0);
      expect(Math.round(copyBox.width)).toBe(Math.round(closeBox.width));
      expect(Math.round(copyBox.height)).toBe(Math.round(closeBox.height));

      await shot(page, `lightbox-${scale}`);
      await page.keyboard.press("Escape");
    });
  }
});

test.describe("stage P36 member profile", () => {
  test("shows an online member with roles, channel and existing actions", async ({
    page,
  }) => {
    await openClient(page, "channel=3&view=members");
    await page.getByTestId("member-pane-2").click();

    const profile = page.getByTestId("member-profile");
    await expect(profile).toBeVisible();
    await expect(profile).toContainText("Anya");
    await expect(page.getByTestId("member-profile-status")).toContainText("В сети");
    await expect(page.getByTestId("member-profile-channel")).toContainText("Общий");
    await expect(page.getByTestId("member-profile-dm")).toHaveText("Написать");
    await page.waitForTimeout(100);
    await shot(page, "profile-online");

    await page.keyboard.press("Escape");
    await expect(profile).toBeHidden();
  });

  test("shows an offline directory member and no unavailable actions", async ({
    page,
  }) => {
    await openClient(page, "channel=3&view=members");
    await page.getByTestId("member-pane-offline-11").click();

    const profile = page.getByTestId("member-profile");
    await expect(profile).toBeVisible();
    await expect(profile).toContainText("Марина");
    const status = page.getByTestId("member-profile-status");
    await expect(status).toContainText(/Не в сети/);
    // The detail is a bare relative time, so any unit the fixture lands in.
    await expect(status).toContainText(
      /(назад|вчера|позавчера|на прошлой неделе|в прошлом (месяце|году))/,
    );
    // A direct message reaches an offline member; moving and the tree do not.
    await expect(page.getByTestId("member-profile-dm")).toHaveText("Написать");
    await expect(page.getByTestId("member-profile-join")).toHaveCount(0);
    await page.waitForTimeout(100);
    await shot(page, "profile-offline");
  });
});
