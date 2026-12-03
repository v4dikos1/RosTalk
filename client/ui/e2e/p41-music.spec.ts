import { readFileSync } from "node:fs";
import path from "node:path";

import {
  expect,
  test,
  type BrowserContext,
  type Frame,
  type Page,
} from "@playwright/test";

// Stage P41 A6: exercise the shared-music flow against the fixture adapter.
// The SoundCloud widget itself is replaced by a local fake: no request leaves
// for w.soundcloud.com and the bridge protocol is the same one A4 defines.
const TRACK = "https://soundcloud.com/artist/fixture-track";
const SOUNDCLOUD_URL = "https://soundcloud.com/artist/fixture-track";

const hostHtml = readFileSync(
  path.resolve(process.cwd(), "e2e/assets/fake-music-host.html"),
  "utf8",
);
const fakeScApi = readFileSync(
  path.resolve(process.cwd(), "e2e/assets/fake-sc-api.js"),
  "utf8",
);

interface FakeWidgetHandle {
  readonly url: string | null;
  readonly paused: boolean;
  readonly position: number;
  readonly volume: number;
  readonly commands: Array<Record<string, unknown>>;
  readonly events: Array<Record<string, unknown>>;
  setBlocked: (blocked: boolean) => void;
  play: () => void;
  pause: () => void;
  seek: (ms: number) => void;
  finish: () => void;
  fail: (kind?: string) => void;
}

declare global {
  interface Window {
    __fakeWidget?: FakeWidgetHandle;
  }
}

let sessionCounter = 0;

function musicSession(): string {
  sessionCounter += 1;
  return `p41-${Date.now()}-${sessionCounter}`;
}

function appUrl(session: string, viewer?: number): string {
  const query = new URLSearchParams({
    fixtures: "1",
    musicSession: session,
    channel: "3",
    view: "chat",
    theme: "dark",
    lang: "ru",
  });
  if (viewer !== undefined) {
    query.set("viewer", String(viewer));
  }
  return `/?${query.toString()}`;
}

async function installFakeSoundCloud(context: BrowserContext): Promise<void> {
  await context.route("https://w.soundcloud.com/**", async (route) => {
    if (route.request().url().endsWith("/player/api.js")) {
      await route.fulfill({
        status: 200,
        contentType: "text/javascript; charset=utf-8",
        body: fakeScApi,
      });
      return;
    }
    await route.fulfill({
      status: 200,
      contentType: "text/html; charset=utf-8",
      body: "<!doctype html><title>fake player</title>",
    });
  });
  await context.route("**/music/host", async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "text/html; charset=utf-8",
      body: hostHtml,
    });
  });
}

async function openApp(
  page: Page,
  session: string,
  viewer?: number,
): Promise<void> {
  await page.goto(appUrl(session, viewer));
  await expect(page.getByTestId("main-screen")).toBeVisible();
  await expect(page.getByTestId("start-music")).toBeVisible();
}

async function startTrack(page: Page, url = TRACK): Promise<void> {
  await page.getByTestId("start-music").click();
  await expect(page.getByTestId("music-start-dialog")).toBeVisible();
  await page.getByTestId("music-start-input").fill(url);
  await page.getByTestId("music-start-submit").click();
  await expect(page.getByTestId("music-card")).toBeVisible();
}

async function fakeWidgetFrame(page: Page): Promise<Frame> {
  await expect
    .poll(
      () => page.frames().some((frame) => frame.url().includes("/music/host")),
      { timeout: 15_000 },
    )
    .toBe(true);
  const frame = page.frames().find((item) => item.url().includes("/music/host"));
  if (!frame) {
    throw new Error("the fake music host frame did not load");
  }
  await expect.poll(() => frame.evaluate(() => window.__fakeWidget?.url)).toBeTruthy();
  return frame;
}

async function storedMusic(
  page: Page,
  session: string,
): Promise<{ channelId: number; music: { url: string; paused: boolean; positionMs: number } | null } | null> {
  return page.evaluate((key) => {
    const raw = window.localStorage.getItem(key);
    return raw ? JSON.parse(raw) : null;
  }, `rostalk.fixture.music.${session}`);
}

test.describe("P41 shared music", () => {
  test("starting a track shows the card, the starter and a visible widget", async ({
    page,
  }) => {
    const session = musicSession();
    await installFakeSoundCloud(page.context());
    await openApp(page, session);
    const footerHeight = (await page.getByTestId("control-bar").boundingBox())?.height;
    await startTrack(page);

    await expect(page.getByTestId("music-started-by")).toContainText(
      "Включил Alex",
    );
    await expect(page.getByTestId("music-copy")).toBeVisible();
    await expect(page.getByRole("main").getByTestId("music-widget")).toBeVisible();
    await expect(page.getByTestId("control-bar").getByTestId("music-widget")).toHaveCount(0);
    expect((await page.getByTestId("control-bar").boundingBox())?.height).toBe(footerHeight);
    await expect(page.getByTestId("music-widget")).toBeVisible();
    await expect(page.getByTestId("music-widget")).toHaveCSS("opacity", "1");

    const box = await page.getByTestId("music-widget").boundingBox();
    expect(box, "the widget has a layout box").not.toBeNull();
    expect(box?.height ?? 0).toBeGreaterThanOrEqual(166);

    const frame = await fakeWidgetFrame(page);
    await expect
      .poll(() => frame.evaluate(() => window.__fakeWidget?.url))
      .toBe(TRACK);
    await expect
      .poll(async () => (await storedMusic(page, session))?.music?.url)
      .toBe(SOUNDCLOUD_URL);
  });

  test("a late participant sees the paused position and follows play", async ({
    page,
  }) => {
    const session = musicSession();
    await installFakeSoundCloud(page.context());
    await openApp(page, session);
    await startTrack(page);

    const firstFrame = await fakeWidgetFrame(page);
    await firstFrame.evaluate(() => window.__fakeWidget?.pause());
    await expect
      .poll(async () => (await storedMusic(page, session))?.music?.paused)
      .toBe(true);
    await firstFrame.evaluate(() => window.__fakeWidget?.seek(60_000));
    await expect
      .poll(async () => (await storedMusic(page, session))?.music?.positionMs)
      .toBe(60_000);

    // A second page in the same context is another participant and joins with
    // the stored track plus its position.
    const second = await page.context().newPage();
    await openApp(second, session, 2);
    await expect(second.getByTestId("music-card")).toBeVisible();
    await expect(second.getByTestId("music-started-by")).toContainText(
      "Включил Alex",
    );

    const secondFrame = await fakeWidgetFrame(second);
    await expect
      .poll(() => secondFrame.evaluate(() => window.__fakeWidget?.position))
      .toBe(60_000);
    await expect
      .poll(() => secondFrame.evaluate(() => window.__fakeWidget?.paused))
      .toBe(true);

    await firstFrame.evaluate(() => window.__fakeWidget?.play());
    await expect
      .poll(async () => (await storedMusic(page, session))?.music?.paused)
      .toBe(false);
    await expect
      .poll(() => secondFrame.evaluate(() => window.__fakeWidget?.paused))
      .toBe(false);
  });

  test("FINISH advances to the queued track and stop removes the card", async ({ page }) => {
    const session = musicSession();
    await installFakeSoundCloud(page.context());
    await openApp(page, session);
    await startTrack(page);

    const nextTrack = "https://soundcloud.com/artist/next-track";
    await page.getByTestId("start-music").click();
    const dialog = page.getByRole("dialog", { name: "Треки SoundCloud" });
    await expect(dialog).toBeVisible();
    const input = dialog.getByTestId("music-start-input");
    await input.fill(nextTrack);
    await expect(input).toHaveValue(nextTrack);
    await dialog.getByRole("button", { name: "В очередь" }).click();
    await expect(page.getByText("artist/next-track", { exact: true })).toBeVisible();
    await page.keyboard.press("Escape");

    const frame = await fakeWidgetFrame(page);
    await frame.evaluate(() => window.__fakeWidget?.finish());
    await expect
      .poll(async () => (await storedMusic(page, session))?.music?.url)
      .toBe(nextTrack);
    const next = await fakeWidgetFrame(page);
    await expect.poll(() => next.evaluate(() => window.__fakeWidget?.url)).toBe(nextTrack);
    await expect(page.getByTestId("music-widget")).toBeVisible();
    await page.getByTestId("music-stop").click();
    await expect(page.getByTestId("music-card")).toBeHidden();
    await expect
      .poll(async () => (await storedMusic(page, session))?.music)
      .toBeNull();
  });

  test("the starter leaving the voice channel clears the track", async ({
    page,
  }) => {
    const session = musicSession();
    await installFakeSoundCloud(page.context());
    await openApp(page, session);
    await startTrack(page);
    await expect(page.getByTestId("music-card")).toBeVisible();

    await page.getByTestId("control-leave").click();
    await expect(page.getByTestId("music-card")).toBeHidden();
    await expect
      .poll(async () => (await storedMusic(page, session))?.music)
      .toBeNull();
  });

  test("a listener volume change stays local", async ({ page }) => {
    const session = musicSession();
    await installFakeSoundCloud(page.context());
    await openApp(page, session);
    await startTrack(page);
    const firstFrame = await fakeWidgetFrame(page);

    const second = await page.context().newPage();
    await openApp(second, session, 2);
    await expect(second.getByTestId("music-card")).toBeVisible();
    const secondFrame = await fakeWidgetFrame(second);

    await expect
      .poll(() => firstFrame.evaluate(() => window.__fakeWidget?.volume))
      .not.toBe(100);
    await expect
      .poll(() => secondFrame.evaluate(() => window.__fakeWidget?.volume))
      .not.toBe(100);
    const firstBefore = await firstFrame.evaluate(
      () => window.__fakeWidget?.volume,
    );
    const secondBefore = await secondFrame.evaluate(
      () => window.__fakeWidget?.volume,
    );

    const slider = second.getByTestId("music-volume");
    await slider.focus();
    const sliderBefore = Number(await slider.inputValue());
    await slider.press("ArrowLeft");
    await expect(slider).toHaveValue(String(sliderBefore - 1));
    await expect
      .poll(() => secondFrame.evaluate(() => window.__fakeWidget?.volume))
      .not.toBe(secondBefore);
    const secondAfter = await secondFrame.evaluate(
      () => window.__fakeWidget?.volume,
    );
    expect(secondAfter ?? 0).toBeGreaterThan(0);
    expect(secondAfter ?? 0).not.toBe(secondBefore);
    expect(await firstFrame.evaluate(() => window.__fakeWidget?.volume)).toBe(
      firstBefore,
    );
  });

  test("a blocked autoplay shows the listen button and recovers", async ({
    page,
  }) => {
    const session = musicSession();
    await installFakeSoundCloud(page.context());
    await page.goto(appUrl(session));
    await page.evaluate(() =>
      window.localStorage.setItem("rostalk.fixture.music.blocked", "1"),
    );
    await page.reload();
    await expect(page.getByTestId("start-music")).toBeVisible();
    await startTrack(page);

    await expect(page.getByTestId("music-listen")).toBeVisible({
      timeout: 8_000,
    });
    const frame = await fakeWidgetFrame(page);
    await frame.evaluate(() => window.__fakeWidget?.setBlocked(false));
    await page.getByTestId("music-listen").click();
    await expect(page.getByTestId("music-listen")).toBeHidden();
    await expect
      .poll(() => frame.evaluate(() => window.__fakeWidget?.paused))
      .toBe(false);
  });

  test("a listener widget error stays local", async ({ page }) => {
    const session = musicSession();
    await installFakeSoundCloud(page.context());
    await openApp(page, session);
    await startTrack(page);

    const second = await page.context().newPage();
    await openApp(second, session, 2);
    await expect(second.getByTestId("music-card")).toBeVisible();
    const secondFrame = await fakeWidgetFrame(second);

    await secondFrame.evaluate(() => window.__fakeWidget?.fail("invalid_url"));
    await expect(second.getByTestId("music-error")).toContainText(
      "У вас этот трек не воспроизводится",
    );
    await expect(page.getByTestId("music-card")).toBeVisible();
    await expect(page.getByTestId("music-error")).toHaveCount(0);
  });

  test("a short SoundCloud link is explained without starting a track", async ({
    page,
  }) => {
    const session = musicSession();
    await installFakeSoundCloud(page.context());
    await openApp(page, session);

    await page.getByTestId("start-music").click();
    await expect(page.getByTestId("music-start-dialog")).toBeVisible();
    await page
      .getByTestId("music-start-input")
      .fill("https://on.soundcloud.com/abc123");
    await page.getByTestId("music-start-submit").click();

    await expect(page.getByTestId("music-start-error")).toContainText(
      "Короткие ссылки не подходят",
    );

    // An unlisted track secret would be broadcast to every viewer of the room.
    await page
      .getByTestId("music-start-input")
      .fill("https://soundcloud.com/artist/fixture-track/s-AbC123");
    await page.getByTestId("music-start-submit").click();
    await expect(page.getByTestId("music-start-error")).toContainText(
      "Приватные ссылки не поддерживаются",
    );

    await expect(page.getByTestId("music-card")).toHaveCount(0);
    expect((await storedMusic(page, session))?.music ?? null).toBeNull();
  });

  // A listener who never opened the start dialog must not contact SoundCloud
  // before answering the disclosure (stage P41, ADR 0050 item 6).
  test("a first-time listener consents before the widget loads and can decline", async ({
    page,
  }) => {
    const session = musicSession();
    await installFakeSoundCloud(page.context());
    await openApp(page, session);
    await startTrack(page);

    // A separate installation has not answered the disclosure yet.
    await page.evaluate(() =>
      window.localStorage.removeItem("rostalk.fixture.music.consent"),
    );
    const listener = await page
      .context()
      .newPage();
    await openApp(listener, session, 2);

    await expect(listener.getByTestId("music-disclosure")).toBeVisible();
    await expect(listener.getByTestId("music-widget")).toHaveCount(0);
    await expect
      .poll(() =>
        listener.frames().some((frame) => frame.url().includes("/music/host")),
      )
      .toBe(false);

    await listener.getByTestId("music-disclosure-decline").click();
    await expect(listener.getByTestId("music-hidden")).toBeVisible();
    await expect(listener.getByTestId("music-widget")).toHaveCount(0);

    // The declined answer is an installation setting and survives a reload.
    await listener.reload();
    await expect(listener.getByTestId("music-hidden")).toBeVisible();
    await expect(listener.getByTestId("music-widget")).toHaveCount(0);

    // Enabling later asks again and loads only after "listen".
    await listener.getByTestId("music-enable").click();
    await expect(listener.getByTestId("music-disclosure")).toBeVisible();
    await listener.getByTestId("music-disclosure-listen").click();
    await expect(listener.getByTestId("music-widget")).toBeVisible();
  });
});
