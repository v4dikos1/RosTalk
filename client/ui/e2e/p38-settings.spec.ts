import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";

import { expect, test, type Page } from "@playwright/test";

/**
 * Stage P38: every settings group has one rhythm — 16 px above the group, a
 * hairline, 20 px below it — the form sections share a 620 px column, and a
 * label sits within 220 px of its control. The browser preview has no native
 * WebView2 zoom, so the three interface scales drive `--fixed-scale` the same
 * way `p36-profile.spec.ts` does. Geometry is measured after the scale is
 * applied and divided by it, so the thresholds stay design pixels at 112/125 %
 * instead of growing with the zoom.
 */

const outDir = path.resolve(process.cwd(), "../../docs/assets/p38/settings");
mkdirSync(outDir, { recursive: true });

/** Sections with a screenshot and rhythm checks. */
const SECTIONS = [
  "profile",
  "general",
  "appearance",
  "voice",
  "identity",
  "updates",
  "about",
] as const;

type Section = (typeof SECTIONS)[number];

/** Baseline "before" numbers from `docs/assets/p38/audit/measurements.json`. */
const AUDIT_DEAD_HEIGHT: Partial<Record<Section, number>> = {
  profile: 450,
  general: 308,
  appearance: 111.7,
  identity: 321,
  updates: 350,
  about: 489,
};

const LOCALES = ["ru", "en"] as const;
const SCALES = [100, 112, 125] as const;

interface GroupRhythm {
  above: number;
  below: number;
}

interface SectionMetrics {
  width: number;
  overflow: number;
  dialogHeight: number;
  deadHeight: number;
  rhythms: GroupRhythm[];
  labelGaps: number[];
}

async function openSettings(
  page: Page,
  locale: string,
  section: Section,
  scale: number,
) {
  // `settings=` only whitelists the original tabs, so every section is
  // reached through the tab column after the dialog is open.
  await page.goto(`/?fixtures=1&theme=dark&lang=${locale}&settings=profile`);
  await expect(page.getByTestId("main-screen")).toBeVisible();
  await expect(page.getByTestId("settings-dialog")).toBeVisible();
  if (section !== "profile") {
    await page.getByTestId(`settings-tab-${section}`).click();
    await expect(page.getByTestId(`settings-tab-${section}`)).toHaveAttribute(
      "aria-current",
      "page",
    );
  }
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
  await page.evaluate(() => document.fonts.ready);
  // The open animation scales the frame; measure only after it settles.
  await page.waitForTimeout(250);
}

/** Normalized geometry of one rendered section, in design pixels. */
async function measure(page: Page): Promise<SectionMetrics> {
  return page.evaluate(() => {
    const text = (value: string) => Number.parseFloat(value) || 0;
    const zoom = text(getComputedStyle(document.body).zoom) || 1;
    const content = document.querySelector<HTMLElement>(
      '[data-testid="settings-content"]',
    );
    const dialog = document.querySelector<HTMLElement>(
      '[data-testid="settings-dialog"]',
    );
    if (!content || !dialog) {
      throw new Error("settings dialog is not open");
    }
    const root = content.firstElementChild as HTMLElement;
    const rootRect = root.getBoundingClientRect();
    const contentRect = content.getBoundingClientRect();

    // The first painted bottom of every rendered descendant. Group padding is
    // not part of a descendant, so the distance from it to the next group's
    // border is exactly the padding above the hairline.
    const lastContentBottom = (element: HTMLElement) => {
      let bottom = element.getBoundingClientRect().top;
      for (const node of element.querySelectorAll<HTMLElement>("*")) {
        const rect = node.getBoundingClientRect();
        if (rect.width === 0 && rect.height === 0) {
          continue;
        }
        bottom = Math.max(bottom, rect.bottom);
      }
      return bottom;
    };

    const grouped = root.querySelector<HTMLElement>(".divide-y");
    const host = root.classList.contains("divide-y") ? root : grouped;
    const rhythms: GroupRhythm[] = [];
    if (host) {
      const groups = Array.from(host.children) as HTMLElement[];
      for (let index = 1; index < groups.length; index += 1) {
        const group = groups[index];
        const previous = groups[index - 1];
        if (!group || !previous) {
          continue;
        }
        const title = group.querySelector<HTMLElement>("h3");
        if (!title) {
          continue;
        }
        rhythms.push({
          above: (group.getBoundingClientRect().top - lastContentBottom(previous)) / zoom,
          below: (title.getBoundingClientRect().top - group.getBoundingClientRect().top) / zoom,
        });
      }
    }

    const labelGaps: number[] = [];
    for (const row of root.querySelectorAll<HTMLElement>("[data-setting-row]")) {
      const line = row.firstElementChild;
      const label = line?.children[0] as HTMLElement | undefined;
      const control = line?.children[1] as HTMLElement | undefined;
      if (!label || !control) {
        continue;
      }
      labelGaps.push(
        (control.getBoundingClientRect().left - label.getBoundingClientRect().right) / zoom,
      );
    }

    return {
      width: rootRect.width / zoom,
      overflow: Math.max(
        content.scrollWidth - content.clientWidth,
        root.scrollWidth - root.clientWidth,
      ),
      dialogHeight: dialog.getBoundingClientRect().height,
      deadHeight: (contentRect.bottom - rootRect.bottom) / zoom,
      rhythms,
      labelGaps,
    };
  });
}

function expectRhythm(metrics: SectionMetrics, section: Section) {
  const grouped =
    section === "profile" ||
    section === "general" ||
    section === "appearance" ||
    section === "voice" ||
    section === "updates";
  if (grouped) {
    expect(metrics.rhythms.length, `${section}: dividers`).toBeGreaterThan(0);
  }
  if (section === "general" || section === "appearance" || section === "voice" || section === "updates") {
    expect(metrics.labelGaps.length, `${section}: rows`).toBeGreaterThan(0);
  }
  for (const rhythm of metrics.rhythms) {
    expect(
      rhythm.above,
      `${section}: gap above the divider`,
    ).toBeGreaterThanOrEqual(18);
    expect(
      rhythm.below,
      `${section}: gap below the divider to its title`,
    ).toBeGreaterThanOrEqual(14);
  }
  for (const gap of metrics.labelGaps) {
    expect(gap, `${section}: label to its control`).toBeGreaterThanOrEqual(0);
    expect(gap, `${section}: label to its control`).toBeLessThanOrEqual(220);
  }
  expect(metrics.overflow, `${section}: horizontal scroll`).toBeLessThanOrEqual(
    1,
  );
}

test.describe("stage P38 settings rhythm", () => {
  for (const scale of SCALES) {
    for (const locale of LOCALES) {
      test(`keeps the rhythm at ${scale} % in ${locale}`, async ({ page }) => {
        test.setTimeout(180_000);
        const dead: Partial<Record<Section, number>> = {};
        const evidence: Record<string, unknown> = {};

        for (const section of SECTIONS) {
          await openSettings(page, locale, section, scale);
          const metrics = await measure(page);

          // One outer height for every section regardless of the body content.
          expect(
            Math.abs(metrics.dialogHeight - Math.min(720, 800 - 96)),
            `${section}: dialog height`,
          ).toBeLessThanOrEqual(1);

          const narrow = section !== "appearance";
          if (narrow) {
            expect(metrics.width, `${section}: form column`).toBeCloseTo(620, 0);
          } else {
            expect(
              metrics.width,
              `${section}: full width`,
            ).toBeGreaterThan(620);
          }

          expectRhythm(metrics, section);

          if (section === "profile") {
            // The rebuilt profile is two blocks inside a 480 px card.
            const card = await page.evaluate(() => {
              const zoom =
                Number.parseFloat(getComputedStyle(document.body).zoom) || 1;
              const root = document.querySelector<HTMLElement>(
                '[data-testid="settings-content"]',
              )?.firstElementChild;
              const box = root?.firstElementChild?.getBoundingClientRect();
              return box ? box.width / zoom : 0;
            });
            expect(card, "profile card width").toBeCloseTo(480, 0);
          }

          await page.screenshot({
            path: path.join(outDir, `settings-${section}-${locale}-${scale}.png`),
            animations: "disabled",
            caret: "hide",
          });

          if (locale === "ru" && scale === 100) {
            dead[section] = Math.round(metrics.deadHeight * 10) / 10;
            evidence[section] = {
              width: Math.round(metrics.width),
              dialogHeight: Math.round(metrics.dialogHeight),
              deadHeight: dead[section],
              dividers: metrics.rhythms.length,
              minAbove: metrics.rhythms.length
                ? Math.round(
                    Math.min(...metrics.rhythms.map((item) => item.above)) * 10,
                  ) / 10
                : null,
              minBelow: metrics.rhythms.length
                ? Math.round(
                    Math.min(...metrics.rhythms.map((item) => item.below)) * 10,
                  ) / 10
                : null,
              maxLabelGap: metrics.labelGaps.length
                ? Math.round(Math.max(...metrics.labelGaps) * 10) / 10
                : null,
              overflow: metrics.overflow,
            };
          }
        }

        if (locale === "ru" && scale === 100) {
          const rows = SECTIONS.map((section) => ({
            section,
            before: AUDIT_DEAD_HEIGHT[section] ?? null,
            after: dead[section] ?? null,
          }));
          writeFileSync(
            path.join(outDir, "dead-height.json"),
            `${JSON.stringify({ rows, evidence }, null, 2)}\n`,
          );
        }
      });
    }
  }
});

/**
 * P39 notification settings: the new section keeps the same form rhythm at
 * 100 % and 125 %, saves the three controls through the core mirror and shows
 * the platform DND hint in both locales.
 */
test.describe("stage P39 notification settings", () => {
  const copy = {
    ru: {
      all: "Все сообщения",
      dnd: "Не беспокоить",
      offNote: "По умолчанию выключено",
    },
    en: {
      all: "All messages",
      dnd: "Do Not Disturb",
      offNote: "Off by default",
    },
  } as const;

  for (const locale of ["ru", "en"] as const) {
    for (const scale of [100, 125] as const) {
      test(`saves the notification section at ${scale} % in ${locale}`, async ({
        page,
      }) => {
        await page.goto(
          `/?fixtures=1&theme=dark&lang=${locale}&settings=notifications`,
        );
        await expect(page.getByTestId("main-screen")).toBeVisible();
        await expect(page.getByTestId("settings-dialog")).toBeVisible();
        await expect(
          page.getByTestId("settings-tab-notifications"),
        ).toHaveAttribute("aria-current", "page");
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
        await page.evaluate(() => document.fonts.ready);
        await page.waitForTimeout(250);

        // The product ships with Windows toasts off; the user turns them on.
        const enabled = page.getByTestId("settings-notifications-enabled");
        await expect(enabled).toHaveAttribute("data-state", "unchecked");
        await expect(
          page.getByTestId("settings-notifications-off-note"),
        ).toContainText(copy[locale].offNote);
        await enabled.click();
        await expect(enabled).toHaveAttribute("data-state", "checked");
        await expect(
          page.getByTestId("settings-notifications-off-note"),
        ).toHaveCount(0);

        const all = page.getByRole("button", { name: copy[locale].all });
        await all.click();
        await expect(all).toHaveAttribute("aria-pressed", "true");

        const showText = page.getByTestId("settings-notifications-show-text");
        await expect(showText).toHaveAttribute("data-state", "checked");
        await showText.click();
        await expect(showText).toHaveAttribute("data-state", "unchecked");

        await expect(
          page.getByTestId("settings-notifications-dnd"),
        ).toContainText(copy[locale].dnd);

        const overflow = await page.evaluate(() => {
          const content = document.querySelector<HTMLElement>(
            '[data-testid="settings-content"]',
          );
          const root = content?.firstElementChild as HTMLElement | null;
          if (!content || !root) {
            throw new Error("settings content is not open");
          }
          return Math.max(
            content.scrollWidth - content.clientWidth,
            root.scrollWidth - root.clientWidth,
          );
        });
        expect(
          overflow,
          "notification section horizontal scroll",
        ).toBeLessThanOrEqual(1);

        await page.screenshot({
          path: path.join(outDir, `notifications-${locale}-${scale}.png`),
          animations: "disabled",
          caret: "hide",
        });
      });
    }
  }
});

/**
 * The five audio processing rows carry a "?" button. Keyboard focus must reach
 * it and open the hint, and the hint stays inside the smallest supported
 * window in both locales.
 */
const helpOutDir = path.resolve(
  process.cwd(),
  "../../docs/assets/p38/voice-help",
);
mkdirSync(helpOutDir, { recursive: true });

test.describe("stage P38 audio help", () => {
  test.use({ viewport: { width: 960, height: 600 } });

  for (const locale of LOCALES) {
    test(`reaches the help button and keeps the hint in the window in ${locale}`, async ({
      page,
    }) => {
      const label =
        locale === "ru"
          ? "Пояснение: Модель шумоподавления"
          : "About: Noise suppression model";
      const hint =
        locale === "ru" ? "RNNoise убирает фоновый шум" : "RNNoise removes background noise";

      await page.goto(
        `/?fixtures=1&theme=dark&lang=${locale}&settings=voice`,
      );
      await expect(page.getByTestId("main-screen")).toBeVisible();
      await expect(page.getByTestId("settings-dialog")).toBeVisible();
      await expect(page.getByTestId("setting-help")).toHaveCount(5);

      let reached = false;
      for (let step = 0; step < 40 && !reached; step += 1) {
        await page.keyboard.press("Tab");
        reached = await page.evaluate(
          (name) => document.activeElement?.getAttribute("aria-label") === name,
          label,
        );
      }
      expect(reached, `Tab reaches "${label}"`).toBe(true);

      const tooltip = page.getByRole("tooltip");
      await expect(tooltip).toBeVisible();
      await expect(tooltip).toContainText(hint);

      const viewport = page.viewportSize();
      const box = await tooltip.boundingBox();
      expect(viewport).not.toBeNull();
      expect(box).not.toBeNull();
      if (viewport && box) {
        expect(box.x, "tooltip left edge").toBeGreaterThanOrEqual(0);
        expect(box.y, "tooltip top edge").toBeGreaterThanOrEqual(0);
        expect(box.x + box.width, "tooltip right edge").toBeLessThanOrEqual(
          viewport.width + 1,
        );
        expect(box.y + box.height, "tooltip bottom edge").toBeLessThanOrEqual(
          viewport.height + 1,
        );
      }

      await page.screenshot({
        path: path.join(helpOutDir, `voice-help-${locale}.png`),
        animations: "disabled",
        caret: "hide",
      });
    });
  }
});

/**
 * The role editor keeps its two columns. The left card must end after
 * "Создать роль" instead of stretching to the height of the right column, the
 * permission matrix must not truncate a single label at the column count it
 * renders, and the member list below it must stay reachable by scrolling.
 */
const adminOutDir = path.resolve(process.cwd(), "../../docs/assets/p38/admin");
mkdirSync(adminOutDir, { recursive: true });

interface RoleEditorMetrics {
  zoom: number;
  cardHeight: number;
  contentHeight: number;
  columns: number;
  truncated: { name: string; scrollWidth: number; clientWidth: number }[];
  scrollFound: boolean;
  membersFound: boolean;
  membersInsidePane: boolean;
}

async function openRoleEditor(page: Page, locale: string, scale: number) {
  await page.goto(
    `/?fixtures=1&theme=dark&lang=${locale}&settings=server&adminTab=roles`,
  );
  await expect(page.getByTestId("main-screen")).toBeVisible();
  await expect(page.getByTestId("server-settings-dialog")).toBeVisible();
  // The matrix only renders once a role is selected; Moderator has the longest
  // permission list in the fixture and is editable by the fixture admin.
  await page.getByTestId("role-select-2").click();
  await expect(page.getByTestId("permission-manageServer")).toBeVisible();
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
  await page.evaluate(() => document.fonts.ready);
  await page.waitForTimeout(250);
}

async function measureRoleEditor(page: Page): Promise<RoleEditorMetrics> {
  return page.evaluate(() => {
    const zoom = Number.parseFloat(getComputedStyle(document.body).zoom) || 1;
    const editor = document.querySelector<HTMLElement>(
      '[data-testid="role-editor"]',
    );
    if (!editor) {
      throw new Error("role editor is not open");
    }
    const card = editor.firstElementChild as HTMLElement;
    const cardRect = card.getBoundingClientRect();
    let contentBottom = cardRect.top;
    for (const node of card.querySelectorAll<HTMLElement>("*")) {
      const rect = node.getBoundingClientRect();
      if (rect.width === 0 && rect.height === 0) {
        continue;
      }
      contentBottom = Math.max(contentBottom, rect.bottom);
    }
    const paddingBottom =
      Number.parseFloat(getComputedStyle(card).paddingBottom) || 0;

    const matrix = editor.querySelector<HTMLElement>(".grid");
    const columns = matrix
      ? getComputedStyle(matrix)
          .gridTemplateColumns.split(" ")
          .filter(Boolean).length
      : 0;

    const truncated: {
      name: string;
      scrollWidth: number;
      clientWidth: number;
    }[] = [];
    for (const toggle of editor.querySelectorAll<HTMLElement>(
      '[data-testid^="permission-"]',
    )) {
      const label = toggle.parentElement?.querySelector<HTMLElement>("span");
      if (!label) {
        continue;
      }
      if (label.scrollWidth > label.clientWidth + 1) {
        truncated.push({
          name: toggle.dataset.testid ?? "",
          scrollWidth: label.scrollWidth,
          clientWidth: label.clientWidth,
        });
      }
    }

    // The member card is the last block of the scrollable right column.
    const pane = editor.children[1] as HTMLElement | undefined;
    const members = pane?.lastElementChild as HTMLElement | undefined;
    let scroller: HTMLElement | undefined = members;
    while (scroller && scroller !== document.body) {
      const style = getComputedStyle(scroller);
      if (
        (style.overflowY === "auto" || style.overflowY === "scroll") &&
        scroller.scrollHeight > scroller.clientHeight + 1
      ) {
        break;
      }
      scroller = scroller.parentElement ?? undefined;
    }
    const scrollFound = Boolean(scroller && scroller !== document.body);
    if (scrollFound) {
      scroller!.scrollTop = scroller!.scrollHeight;
    }
    let membersInsidePane = false;
    if (members && scrollFound) {
      const pane = scroller!.getBoundingClientRect();
      const box = members.getBoundingClientRect();
      membersInsidePane =
        box.top >= pane.top - 1 && box.bottom <= pane.bottom + 1;
    }

    return {
      zoom,
      cardHeight: cardRect.height / zoom,
      contentHeight: (contentBottom - cardRect.top + paddingBottom) / zoom,
      columns,
      truncated,
      scrollFound,
      membersFound: Boolean(members),
      membersInsidePane,
    };
  });
}

test.describe("stage P38 role editor", () => {
  for (const scale of SCALES) {
    for (const locale of LOCALES) {
      test(`fits the card and the matrix at ${scale} % in ${locale}`, async ({
        page,
      }) => {
        test.setTimeout(180_000);
        await openRoleEditor(page, locale, scale);

        await page.screenshot({
          path: path.join(
            adminOutDir,
            `admin-roles-${locale}-${scale}.png`,
          ),
          animations: "disabled",
          caret: "hide",
        });

        const metrics = await measureRoleEditor(page);

        // The card ends after its own content, not at the bottom of the grid.
        expect(
          metrics.cardHeight - metrics.contentHeight,
          "left card: empty tail",
        ).toBeLessThanOrEqual(8);
        expect(
          metrics.contentHeight - metrics.cardHeight,
          "left card: content overflow",
        ).toBeLessThanOrEqual(8);

        expect([2, 3], "permission columns").toContain(metrics.columns);
        expect(
          metrics.truncated,
          "permission labels without truncation",
        ).toEqual([]);

        expect(metrics.scrollFound, "role editor scrolls").toBe(true);
        expect(metrics.membersFound, "member card rendered").toBe(true);
        expect(
          metrics.membersInsidePane,
          "member list reachable by scroll",
        ).toBe(true);

        if (locale === "ru" && scale === 100) {
          writeFileSync(
            path.join(adminOutDir, "admin-roles.json"),
            `${JSON.stringify(metrics, null, 2)}\n`,
          );
        }
      });
    }
  }
});
