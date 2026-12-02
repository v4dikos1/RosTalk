import { mkdirSync, readFileSync } from "node:fs";
import path from "node:path";

import { expect, test, type Page } from "@playwright/test";

// Stage P38: the composer preview is a blob: URL, and the packaged WebView
// enforces the policy from tauri.conf.json. The browser preview has no CSP, so
// this spec injects the real img-src as a header and proves the difference with
// the policy from before the change.
const outDir = path.resolve(process.cwd(), "../../docs/assets/p38/composer");
mkdirSync(outDir, { recursive: true });

const conf = JSON.parse(
  readFileSync(
    path.resolve(process.cwd(), "../src-tauri/tauri.conf.json"),
    "utf8",
  ),
) as { app: { security: { csp: string; devCsp: string } } };

function imgSrcOf(policy: string): string {
  const part = policy
    .split(";")
    .map((item) => item.trim())
    .find((item) => item.startsWith("img-src "));
  if (!part) {
    throw new Error("img-src is missing from the policy");
  }
  return part.slice("img-src ".length);
}

/** The csp value at c6a757c; the negative control. */
const BASE_IMG_SRC =
  "'self' asset: http://asset.localhost data: http://127.0.0.1:*";

// P38_CSP_BASE=1 runs the proof against the policy from before blob: so the
// same spec fails, instead of only claiming that it would.
const configuredImgSrc =
  process.env.P38_CSP_BASE === "1"
    ? BASE_IMG_SRC
    : imgSrcOf(conf.app.security.csp);

// A 1×1 red GIF. Small is fine: the check is naturalWidth, not the pixels.
const GIF = Buffer.from(
  "R0lGODlhAQABAPAAAP8AAAAAACH5BAAAAAAALAAAAAABAAEAAAICRAEAOw==",
  "base64",
);

/** A real 64×64 PNG so the thumbnail and the naturalWidth are visible. */
async function pngFixture(page: Page, fill: string): Promise<Buffer> {
  const dataUrl = await page.evaluate((color) => {
    const canvas = document.createElement("canvas");
    canvas.width = 64;
    canvas.height = 64;
    const context = canvas.getContext("2d");
    if (!context) {
      throw new Error("no 2d context");
    }
    context.fillStyle = color;
    context.fillRect(0, 0, 64, 64);
    context.fillStyle = "#f4efe6";
    context.fillRect(12, 12, 40, 40);
    return canvas.toDataURL("image/png");
  }, fill);
  return Buffer.from(dataUrl.slice(dataUrl.indexOf(",") + 1), "base64");
}

async function openClient(page: Page, imgSrc: string, query: string) {
  await page.route("**/*", async (route) => {
    if (route.request().resourceType() !== "document") {
      await route.continue();
      return;
    }
    const response = await route.fetch();
    await route.fulfill({
      response,
      headers: {
        ...response.headers(),
        "content-security-policy": `img-src ${imgSrc}`,
      },
    });
  });
  await page.goto(`/?fixtures=1&theme=dark&${query}`);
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

async function setScale(page: Page, scale: number) {
  await page.evaluate((value) => {
    document.documentElement.style.setProperty("--fixed-scale", value);
  }, String(scale / 100));
}

function fileInput(page: Page) {
  return page.locator('input[type="file"]').first();
}

async function addGifAndPng(page: Page) {
  const png = await pngFixture(page, "#5f8a6a");
  await fileInput(page).setInputFiles([
    { name: "wave.gif", mimeType: "image/gif", buffer: GIF },
    { name: "window.png", mimeType: "image/png", buffer: png },
  ]);
}

test.describe("stage P38 composer previews and CSP", () => {
  test("a GIF preview loads under the packaged image policy", async ({
    page,
  }) => {
    await openClient(page, configuredImgSrc, "lang=ru&channel=1&view=chat");

    await fileInput(page).setInputFiles({
      name: "wave.gif",
      mimeType: "image/gif",
      buffer: GIF,
    });

    const preview = page.getByTestId("upload-queue").locator("img").first();
    await expect(preview).toBeVisible();
    await expect
      .poll(
        () =>
          preview.evaluate(
            (image: HTMLImageElement) => image.naturalWidth,
          ) as Promise<number>,
      )
      .toBeGreaterThan(0);
    await expect(page.getByTestId("upload-thumb-fallback")).toHaveCount(0);
    await expect(page.getByTestId("upload-queue")).toContainText("wave.gif");
  });

  test("the base image policy without blob: refuses the preview", async ({
    page,
  }) => {
    await openClient(page, BASE_IMG_SRC, "lang=ru&channel=1&view=chat");

    // The same blob URL outside the component: the policy alone decides.
    const naturalWidth = await page.evaluate(async (bytes: number[]) => {
      const file = new File([new Uint8Array(bytes)], "wave.gif", {
        type: "image/gif",
      });
      const url = URL.createObjectURL(file);
      try {
        const image = new Image();
        const loaded = new Promise<number>((resolve) => {
          image.onload = () => resolve(image.naturalWidth);
          image.onerror = () => resolve(0);
        });
        image.src = url;
        return await loaded;
      } finally {
        URL.revokeObjectURL(url);
      }
    }, Array.from(GIF));
    expect(naturalWidth).toBe(0);

    // In the composer the refused image becomes the neutral tile, never the
    // browser's broken-image icon.
    await fileInput(page).setInputFiles({
      name: "wave.gif",
      mimeType: "image/gif",
      buffer: GIF,
    });
    await expect(page.getByTestId("upload-thumb-fallback")).toBeVisible();
    await expect(page.getByTestId("upload-queue").locator("img")).toHaveCount(
      0,
    );
  });

  for (const lang of ["ru", "en"]) {
    for (const scale of [100, 112, 125]) {
      test(`attachment screenshots ${lang} ${scale} %`, async ({ page }) => {
        await openClient(
          page,
          configuredImgSrc,
          `lang=${lang}&channel=1&view=chat`,
        );
        await setScale(page, scale);

        await addGifAndPng(page);
        const queue = page.getByTestId("upload-queue");
        await expect(queue.locator('[data-testid="upload-item"]')).toHaveCount(
          2,
        );
        await expect(queue).not.toContainText("%");
        await expect(queue.locator("img")).toHaveCount(2);
        await shot(page, `composer-attachments-${lang}-${scale}`);

        // Progress: the fixture uploads in four 40 ms steps. Waiting for a
        // non-zero percentage catches the bar while it is still moving.
        const png = await pngFixture(page, "#7a5f8a");
        await fileInput(page).setInputFiles({
          name: "photo.png",
          mimeType: "image/png",
          buffer: png,
        });
        await page.waitForFunction(
          () => {
            const item = Array.from(
              document.querySelectorAll('[data-testid="upload-item"]'),
            ).find((element) => element.textContent?.includes("photo.png"));
            return /(25|50|75)%/.test(item?.textContent ?? "");
          },
          undefined,
          { polling: 10 },
        );
        await shot(page, `composer-progress-${lang}-${scale}`);

        // A file over the 25 MiB server limit: no thumbnail, no blob.
        await fileInput(page).setInputFiles({
          name: "archive.zip",
          mimeType: "application/zip",
          buffer: Buffer.alloc((26 << 20) + 1, 7),
        });
        await expect(queue.getByText("archive.zip")).toBeVisible();
        await expect(queue).toContainText(
          lang === "ru"
            ? "Файл больше разрешённого размера"
            : "The file is larger than allowed",
        );
        await shot(page, `composer-oversize-${lang}-${scale}`);
      });
    }
  }
});
