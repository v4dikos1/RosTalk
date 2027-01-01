import { expect, test, type Page } from "@playwright/test";

/**
 * Stage P39: the chat keeps the reading position per conversation.
 *
 * The fixture adapter is enough: 40 extra messages (`longChat=1`) make the
 * feed longer than the viewport, and the same components the desktop client
 * runs do the scrolling. The scenario mirrors the recorded reproduction:
 * channel 3 scrolled up, a member's profile opens a DM, closing it must show
 * the same message at the same place; the same for a channel round-trip.
 */

const CHANNEL_3 =
  "/?fixtures=1&theme=dark&lang=ru&channel=3&view=chat&longChat=1";

interface Reading {
  scrollTop: number;
  messageId: number | null;
  /** Top of the anchored message relative to the top of the scroller. */
  offset: number;
}

/** One painted frame of a feed that was actually visible to the reader. */
interface VisibleFrame {
  conversation: string;
  scrollTop: number;
  messageId: number;
  offset: number;
}

declare global {
  interface Window {
    __p47Frames?: VisibleFrame[];
  }
}

/** The first visible message and how it sits in the viewport. */
async function readReading(page: Page): Promise<Reading> {
  return page.getByTestId("message-list").evaluate((list) => {
    const { top, bottom } = list.getBoundingClientRect();
    const rows = Array.from(list.querySelectorAll<HTMLElement>("[data-index]"));
    for (const row of rows) {
      const rect = row.getBoundingClientRect();
      if (rect.bottom <= top + 1 || rect.top >= bottom) {
        continue;
      }
      const message = row.querySelector<HTMLElement>("[data-message-id]");
      if (!message) {
        continue;
      }
      return {
        scrollTop: list.scrollTop,
        messageId: Number(message.dataset.messageId),
        offset: Math.round(rect.top - top),
      };
    }
    return { scrollTop: list.scrollTop, messageId: null, offset: 0 };
  });
}

/**
 * Records the first visible message of every painted frame from now on.
 *
 * A frame counts only when the feed is on screen: a hidden skeleton or a feed
 * that is still being placed (P47) is not what the reader saw. The regression
 * test below then asks what the *first* frame of the switched conversation
 * showed, not where it ended up.
 */
async function recordVisibleFrames(page: Page) {
  await page.evaluate(() => {
    window.__p47Frames = [];
    const record = () => {
      const list = document.querySelector<HTMLElement>(
        '[data-testid="message-list"]',
      );
      const column = document.querySelector<HTMLElement>(
        '[data-testid="message-column"]',
      );
      if (
        list &&
        column &&
        getComputedStyle(column).visibility !== "hidden"
      ) {
        const top = list.getBoundingClientRect().top;
        for (const row of Array.from(
          list.querySelectorAll<HTMLElement>("[data-index]"),
        )) {
          const rect = row.getBoundingClientRect();
          if (rect.bottom <= top + 1) {
            continue;
          }
          const message = row.querySelector<HTMLElement>("[data-message-id]");
          if (!message) {
            continue;
          }
          window.__p47Frames?.push({
            conversation: list.dataset.conversation ?? "",
            scrollTop: list.scrollTop,
            messageId: Number(message.dataset.messageId),
            offset: Math.round(rect.top - top),
          });
          break;
        }
      }
      requestAnimationFrame(record);
    };
    requestAnimationFrame(record);
  });
}

async function clearRecordedFrames(page: Page) {
  await page.evaluate(() => {
    window.__p47Frames = [];
  });
}

async function recordedFrames(
  page: Page,
  conversation: string,
): Promise<VisibleFrame[]> {
  return page.evaluate(
    (key) =>
      (window.__p47Frames ?? []).filter(
        (frame) => frame.conversation === key,
      ),
    conversation,
  );
}

async function openChannel3(page: Page) {
  await page.goto(CHANNEL_3);
  await expect(page.getByTestId("main-screen")).toBeVisible();
  await expect(page.getByTestId("chat-panel")).toBeVisible();
  await expect(page.getByTestId("message").first()).toBeVisible();
  await page.evaluate(() => document.fonts.ready);
  await page.waitForTimeout(250);
}

/** Scrolls the feed up to the middle of its history. */
async function scrollUp(page: Page) {
  const list = page.getByTestId("message-list");
  await expect
    .poll(() =>
      list.evaluate((node) => node.scrollHeight - node.clientHeight),
    )
    .toBeGreaterThan(400);
  await list.evaluate((node) => {
    node.scrollTop = Math.floor((node.scrollHeight - node.clientHeight) * 0.5);
  });
  // The virtualizer corrects the estimated midpoint as rows mount. Require
  // a stable visible anchor at least a screen away from either end, and give
  // the frame-throttled scroll handler time to save it.
  await expect(async () => {
    const reading = await readReading(page);
    expect(reading.messageId).not.toBeNull();
    const { height, range } = await list.evaluate(async (node) => {
      await new Promise(requestAnimationFrame);
      await new Promise(requestAnimationFrame);
      return {
        height: node.clientHeight,
        range: node.scrollHeight - node.clientHeight,
      };
    });
    expect(reading.scrollTop).toBeGreaterThan(height);
    expect(range - reading.scrollTop).toBeGreaterThan(height);
    expect(await readReading(page)).toEqual(reading);
  }).toPass({ timeout: 5000 });
}

/**
 * The anchored message must still be the first visible one and sit at the
 * same place in the viewport. The raw `scrollTop` may differ when rows above
 * the anchor changed height; that is exactly what the anchor is for.
 */
async function expectSameReading(page: Page, before: Reading) {
  if (before.messageId === null) {
    throw new Error("no message row was visible before the switch");
  }
  await expect
    .poll(async () => {
      const after = await readReading(page);
      return (
        after.messageId === before.messageId &&
        Math.abs(after.offset - before.offset) <= 4
      );
    })
    .toBe(true);
  // Still scrolled up in history, not thrown to the newest message.
  const after = await readReading(page);
  expect(after.scrollTop).toBeGreaterThan(0);
}

test.describe("P39 chat scroll memory", () => {
  test("keeps the position after opening a DM from a member profile and closing it", async ({
    page,
  }) => {
    await openChannel3(page);
    await scrollUp(page);
    const before = await readReading(page);

    await page.getByTestId("member-pane-2").click();
    await expect(page.getByTestId("member-profile")).toBeVisible();
    await page.getByTestId("member-profile-dm").click();
    await expect(page.getByTestId("close-dm")).toBeVisible();
    await expect(page.getByTestId("message-list")).toHaveAttribute(
      "data-conversation",
      "dm:2",
    );

    await page.getByTestId("close-dm").click();
    await expect(page.getByTestId("message-list")).toHaveAttribute(
      "data-conversation",
      "channel:3",
    );
    await expect(page.getByTestId("message").first()).toBeVisible();
    await expectSameReading(page, before);
  });

  test("keeps the position per channel across channel switches", async ({
    page,
  }) => {
    await openChannel3(page);
    await scrollUp(page);
    const before = await readReading(page);

    await page.getByTestId("channel-1").click();
    await expect(page.getByTestId("message-list")).toHaveAttribute(
      "data-conversation",
      "channel:1",
    );
    await expect(page.getByTestId("message").first()).toBeVisible();

    await page.getByTestId("channel-3").click();
    await expect(page.getByTestId("message-list")).toHaveAttribute(
      "data-conversation",
      "channel:3",
    );
    await expect(page.getByTestId("message").first()).toBeVisible();
    await expectSameReading(page, before);
  });

  test("starts a switched conversation at its real position, without a top flash", async ({
    page,
  }) => {
    await openChannel3(page);
    await scrollUp(page);
    const before = await readReading(page);
    const list = page.getByTestId("message-list");

    await recordVisibleFrames(page);

    // B was never open. A long history must start at its newest message: the
    // first visible frame must not be the top of the loaded page.
    await page.getByTestId("channel-1").click();
    await expect(list).toHaveAttribute("data-conversation", "channel:1");
    await expect(page.getByTestId("message").first()).toBeVisible();
    await expect
      .poll(() =>
        list.evaluate(
          (node) => node.scrollHeight - node.scrollTop - node.clientHeight,
        ),
      )
      .toBeLessThan(4);
    const bottom = await readReading(page);
    expect(bottom.messageId).not.toBeNull();

    const entered = await recordedFrames(page, "channel:1");
    expect(entered.length).toBeGreaterThan(0);
    // The first frame the reader could see was already the newest message.
    expect(entered[0]?.messageId).toBe(bottom.messageId);
    expect(entered[0]?.scrollTop).toBeGreaterThan(0);

    // Return to A: its first visible frame is the message that was left on
    // screen, with the same offset, not the start of the history.
    await clearRecordedFrames(page);
    await page.getByTestId("channel-3").click();
    await expect(list).toHaveAttribute("data-conversation", "channel:3");
    await expectSameReading(page, before);

    const returned = await recordedFrames(page, "channel:3");
    expect(returned.length).toBeGreaterThan(0);
    expect(returned[0]?.messageId).toBe(before.messageId);
    expect(
      Math.abs((returned[0]?.offset ?? 0) - before.offset),
    ).toBeLessThanOrEqual(4);
    expect(returned[0]?.scrollTop).toBeGreaterThan(0);
  });

  test("keeps the position across settings and member profiles", async ({
    page,
  }) => {
    await openChannel3(page);
    await scrollUp(page);
    const before = await readReading(page);

    // Physical key, as WebView2 reports it in the Russian layout (P4).
    await page.evaluate(() => {
      window.dispatchEvent(
        new KeyboardEvent("keydown", {
          code: "Comma",
          key: "б",
          ctrlKey: true,
          bubbles: true,
          cancelable: true,
        }),
      );
    });
    await expect(page.getByTestId("settings-dialog")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("settings-dialog")).toHaveCount(0);

    await page.getByTestId("member-pane-2").click();
    await expect(page.getByTestId("member-profile")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("member-profile")).toBeHidden();

    await expectSameReading(page, before);
  });

  test("keeps the first visible message across a window resize", async ({
    page,
  }) => {
    await openChannel3(page);
    await scrollUp(page);
    const before = await readReading(page);

    // Narrow layout rewraps every message above the viewport: a pixel offset
    // would drift, the anchored message must not.
    await page.setViewportSize({ width: 700, height: 800 });
    await page.waitForTimeout(300);
    await expectSameReading(page, before);

    await page.setViewportSize({ width: 1280, height: 800 });
    await page.waitForTimeout(300);
    await expectSameReading(page, before);
  });

  test("a new message while scrolled up does not move the feed and shows the jump button", async ({
    page,
  }) => {
    await openChannel3(page);
    await scrollUp(page);
    const before = await readReading(page);

    const jump = page.getByTestId("chat-jump-latest");
    await expect(jump).toHaveAttribute("data-visible", "true");
    await expect(page.getByTestId("chat-jump-count")).toHaveCount(0);

    // The server broadcasts a message into the open channel; the fixture
    // adapter delivers the same core delta the desktop core would.
    await page.evaluate(() => {
      window.dispatchEvent(
        new CustomEvent("rostalk:fixture-message", {
          detail: { channelId: 3 },
        }),
      );
    });

    await expect(page.getByTestId("chat-jump-count")).toHaveText("1 новое");
    // The feed keeps the message it was showing: arrivals do not pull it down.
    await expectSameReading(page, before);

    await jump.click();
    await expect(jump).toHaveAttribute("data-visible", "false");
    await expect(page.getByTestId("chat-jump-count")).toHaveCount(0);
    await expect
      .poll(() =>
        page
          .getByTestId("message-list")
          .evaluate(
            (node) => node.scrollHeight - node.scrollTop - node.clientHeight,
          ),
      )
      .toBeLessThan(4);
  });

  test("opens at the newest message when the reader was at the bottom", async ({
    page,
  }) => {
    await openChannel3(page);
    // No scroll: the feed is at its lower edge.
    const list = page.getByTestId("message-list");
    await expect
      .poll(() =>
        list.evaluate(
          (node) => node.scrollHeight - node.scrollTop - node.clientHeight,
        ),
      )
      .toBeLessThan(4);

    await page.getByTestId("member-pane-2").click();
    await page.getByTestId("member-profile-dm").click();
    await expect(page.getByTestId("close-dm")).toBeVisible();
    await page.getByTestId("close-dm").click();
    await expect(page.getByTestId("message-list")).toHaveAttribute(
      "data-conversation",
      "channel:3",
    );

    await expect
      .poll(() =>
        list.evaluate(
          (node) => node.scrollHeight - node.scrollTop - node.clientHeight,
        ),
      )
      .toBeLessThan(4);
  });
});
