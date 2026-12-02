import { mkdirSync } from "node:fs";
import path from "node:path";

import { expect, test, type Page } from "@playwright/test";

/**
 * Stage P38: the member profile is a compact card — an 88 px avatar, one
 * presence line, role chips and at most two service rows, so it stays under
 * 340 px at 100 %. A direct message is offered to an offline member too, while
 * the move and the tree keep their conditions. The matrix covers the four
 * reachable states, both locales and the three interface scales.
 */

const outDir = path.resolve(process.cwd(), "../../docs/assets/p38/profile");
mkdirSync(outDir, { recursive: true });

const LOCALES = ["ru", "en"] as const;
const SCALES = [100, 112, 125] as const;

/** Rows of the fixture member pane, one per reachable profile state. */
const STATES = [
  { name: "online", row: "member-pane-2" },
  { name: "offline", row: "member-pane-offline-11" },
  { name: "away", row: "member-pane-5" },
  { name: "no-roles", row: "member-pane-offline-12" },
  { name: "two-roles", row: "member-pane-2", query: "profileRoles=two" },
] as const;

async function openClient(page: Page, locale: string, query = "") {
  await page.goto(
    `/?fixtures=1&theme=dark&lang=${locale}&channel=3${query ? `&${query}` : ""}`,
  );
  await expect(page.getByTestId("main-screen")).toBeVisible();
  await page.evaluate(() => document.fonts.ready);
  await page.waitForTimeout(200);
}

/** The browser preview has no native WebView2 zoom; this drives the same
 * stylesheet scale and body zoom that `p36-profile.spec.ts` uses. */
async function applyScale(page: Page, scale: number) {
  await page.evaluate((value) => {
    document.documentElement.style.setProperty("--fixed-scale", value);
  }, String(scale / 100));
  await expect
    .poll(() =>
      page.evaluate(() =>
        getComputedStyle(document.documentElement)
          .getPropertyValue("--fixed-scale")
          .trim(),
      ),
    )
    .toBe(String(scale / 100));
}

async function openProfile(
  page: Page,
  locale: string,
  scale: number,
  row: string,
  query?: string,
) {
  await openClient(page, locale, query);
  // A narrow window keeps the member pane behind the header toggle.
  const toggle = page.getByTestId("toggle-members");
  if (await toggle.isVisible()) {
    const pressed = await toggle.getAttribute("aria-pressed");
    if (pressed !== "true") {
      await toggle.click();
      await expect(page.getByTestId(row)).toBeVisible();
    }
  }
  await applyScale(page, scale);
  await page.getByTestId(row).click();
  const profile = page.getByTestId("member-profile");
  await expect(profile).toBeVisible();
  await page.waitForTimeout(100);
  return profile;
}

async function shot(page: Page, name: string) {
  await page.screenshot({
    path: path.join(outDir, `${name}.png`),
    animations: "disabled",
    caret: "hide",
  });
}

test.describe("stage P38 member profile", () => {
  test("fits in 340 px and focuses the message action", async ({ page }) => {
    const profile = await openProfile(page, "ru", 100, "member-pane-2");

    const box = await profile.boundingBox();
    expect(box).not.toBeNull();
    if (!box) {
      return;
    }
    expect(box.height).toBeLessThanOrEqual(340);
    expect(box.width).toBeLessThanOrEqual(420);
    await expect(page.getByTestId("member-profile-dm")).toBeFocused();
    await expect(page.getByTestId("member-profile-dm")).toHaveText("Написать");
    await expect(page.getByTestId("member-profile-avatar")).toHaveCount(0);
  });

  test("keeps the member row on Escape", async ({ page }) => {
    await openProfile(page, "ru", 100, "member-pane-2");
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("member-profile")).toBeHidden();
    await expect(page.getByTestId("member-pane-2")).toBeFocused();
  });

  test("shows both roles of a member", async ({ page }) => {
    const profile = await openProfile(
      page,
      "ru",
      100,
      "member-pane-2",
      "profileRoles=two",
    );
    await expect(profile.getByTestId(/member-profile-role-/)).toHaveCount(2);
    await expect(page.getByTestId("member-profile-roles-more")).toHaveCount(0);
  });

  test("needs no vertical scroll in a 960x600 window", async ({ page }) => {
    await page.setViewportSize({ width: 960, height: 600 });

    for (const scale of [100, 125] as const) {
      const profile = await openProfile(page, "ru", scale, "member-pane-2");
      const overflow = await profile.evaluate((element) => {
        const scroller = element.querySelector<HTMLElement>(".overflow-y-auto");
        if (!scroller) {
          return null;
        }
        return scroller.scrollHeight - scroller.clientHeight;
      });
      expect(overflow).not.toBeNull();
      expect(overflow ?? 1).toBeLessThanOrEqual(0);

      const box = await profile.boundingBox();
      expect(box).not.toBeNull();
      if (box) {
        // Design pixels stay the same at every scale.
        expect(box.height / (scale / 100)).toBeLessThanOrEqual(340);
      }
      await page.keyboard.press("Escape");
      await expect(profile).toBeHidden();
    }
  });

  for (const locale of LOCALES) {
    for (const scale of SCALES) {
      test(`screenshots at ${scale} % in ${locale}`, async ({ page }) => {
        for (const state of STATES) {
          const profile = await openProfile(
            page,
            locale,
            scale,
            state.row,
            "query" in state ? state.query : undefined,
          );
          // One screenshot per state, locale and scale: the whole matrix.
          await shot(page, `${state.name}-${scale}-${locale}`);
          await page.keyboard.press("Escape");
          await expect(profile).toBeHidden();
        }
      });
    }
  }
});
