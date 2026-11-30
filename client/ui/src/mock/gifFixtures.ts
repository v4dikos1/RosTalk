import type { GifItem, GifPage } from "@/core/api";
import type { GifSettingsView } from "@/lib/gifs";

/**
 * GIF catalogue fixture for the component gallery and Playwright (P36).
 *
 * The browser preview has no core and no provider: search and trending come
 * from this list, previews are inline SVG and the full media is one of three
 * embedded animated GIFs. The desktop client never loads this file.
 */

/** Three 96×96 animated GIFs used for every chosen item. */
const FULL_GIF = [
  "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",
] as const;

const PREVIEW_COLORS = [
  ["#ff5c3c", "#ffd278"],
  ["#4a8cff", "#aadcff"],
  ["#28c88c", "#c8ffe1"],
  ["#c0587e", "#f0a04b"],
  ["#8ab4f8", "#4c7dd8"],
  ["#e0b050", "#7a4cff"],
] as const;

const TITLES = [
  "Кот танцует",
  "Радостный пёс",
  "Овации",
  "Хлопаю в ладоши",
  "Смешной танец",
  "Киваю головой",
  "Happy dance",
  "Surprised cat",
  "Applause",
  "Slow nod",
  "Смущённый смайл",
  "Взрыв смеха",
  "Ракета взлетает",
  "Качаю головой",
  "Подмигиваю",
  "Удивление",
  "Сердечки",
  "Печаль",
  "Thumbs up",
  "Shrug",
  "Кружка кофе",
  "Новогодняя ёлка",
  "Снег идёт",
  "Фейерверк",
  "Пишущий карандаш",
  "Планета вращается",
  "Танцующий робот",
  "Прыжок радости",
  "Вращающийся глобус",
  "Волна рукой",
] as const;

/** 24 items per page, the same size the core asks the provider for. */
export const FIXTURE_GIF_PAGE_SIZE = 24;

const catalogue: GifItem[] = TITLES.map((title, index) => ({
  id: `g${index}`,
  previewId: `p${index}`,
  width: 96,
  height: index % 3 === 0 ? 128 : 96,
  title,
}));

function previewSvg(index: number): string {
  const [from, to] = PREVIEW_COLORS[index % PREVIEW_COLORS.length]!;
  return `data:image/svg+xml;utf8,${encodeURIComponent(
    `<svg xmlns="http://www.w3.org/2000/svg" width="96" height="96"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${from}"/><stop offset="1" stop-color="${to}"/></linearGradient></defs><rect width="96" height="96" fill="url(#g)"/><circle cx="${24 + (index % 4) * 14}" cy="44" r="18" fill="rgba(255,255,255,0.45)"/><path d="M0 78 Q 24 62 48 76 T 96 70 L96 96 L0 96 Z" fill="rgba(0,0,0,0.18)"/></svg>`,
  )}`;
}

/** Media URL of one fixture id: a still preview or an animated full GIF. */
export function fixtureGifMediaUrl(id: string): string {
  const index = Number(id.slice(1));
  if (id.startsWith("p") && Number.isFinite(index)) {
    return previewSvg(index);
  }
  const gif = FULL_GIF[Number.isFinite(index) ? index % FULL_GIF.length : 0]!;
  return `data:image/gif;base64,${gif}`;
}

/**
 * One page of the fixture catalogue. `пусто`/`empty` returns nothing and
 * `ошибка`/`error` fails like an unreachable provider, so the gallery and
 * Playwright can show all three states without a real key.
 */
export function fixtureGifPage(
  query: string,
  cursor: string | null,
): Promise<GifPage> {
  const text = query.trim().toLocaleLowerCase();
  if (text === "ошибка" || text === "error") {
    return Promise.reject("network");
  }
  const matches =
    text === ""
      ? catalogue
      : text === "пусто" || text === "empty"
        ? []
        : catalogue.filter((item) =>
            item.title.toLocaleLowerCase().includes(text),
          );
  const start = cursor ? Number(cursor) : 0;
  const page = matches.slice(start, start + FIXTURE_GIF_PAGE_SIZE);
  const next = start + FIXTURE_GIF_PAGE_SIZE;
  return Promise.resolve({
    items: page,
    next: next < matches.length ? String(next) : null,
  });
}

/**
 * Browser preview of the administrator screen. `?gif=1` means a stored key on
 * the server; `?gif=env` means `ROSTALK_GIF_API_KEY`, which locks the key
 * controls; without the parameter the catalogue is off and unconfigured.
 */
function fixtureGifFromQuery(): GifSettingsView {
  const param =
    typeof window === "undefined"
      ? null
      : new URLSearchParams(window.location.search).get("gif");
  if (param === "env") {
    return {
      enabled: true,
      configured: true,
      source: "env",
      health: "ok",
    };
  }
  if (param === "1" || param === "on") {
    return {
      enabled: true,
      configured: true,
      source: "file",
      health: "ok",
    };
  }
  return {
    enabled: false,
    configured: false,
    source: "none",
    health: "unknown",
  };
}

let fixtureGifAdmin: GifSettingsView = fixtureGifFromQuery();

export function fixtureGifSettings(): GifSettingsView {
  return { ...fixtureGifAdmin };
}

export function fixtureSetGifEnabled(enabled: boolean): GifSettingsView {
  fixtureGifAdmin = { ...fixtureGifAdmin, enabled };
  return fixtureGifSettings();
}

export function fixtureSetGifKey(key: string): GifSettingsView {
  if (key.trim().length === 0) {
    throw "keyRejected";
  }
  fixtureGifAdmin = {
    ...fixtureGifAdmin,
    configured: true,
    source: "file",
    health: "ok",
  };
  return fixtureGifSettings();
}

export function fixtureClearGifKey(): GifSettingsView {
  fixtureGifAdmin = {
    ...fixtureGifAdmin,
    configured: false,
    source: "none",
    health: "unknown",
  };
  return fixtureGifSettings();
}

/** Test helper: reset the administrator fixture between tests. */
export function resetFixtureGifSettings(): void {
  fixtureGifAdmin = fixtureGifFromQuery();
}
