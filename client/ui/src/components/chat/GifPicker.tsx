import { Search } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { Button } from "@/components/ui/button";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import type { GifError, GifItem } from "@/core/api";
import {
  GIF_DEBOUNCE_MS,
  GIF_MIN_QUERY,
  fetchGifFile,
  gifErrorCode,
  gifErrorKey,
  gifErrorRetryable,
  gifMediaUrl,
  gifRetryAfter,
  gifSearch,
  gifTrending,
  type GifLocale,
} from "@/lib/gifs";
import { cn } from "@/lib/utils";
import { useChatStore } from "@/store/chatStore";

/** Three previews per row, as the plan asks for. */
const GRID_COLUMNS = 3;

/** Distance from the bottom that starts the next page. */
const LOAD_MORE_GAP = 48;

type Phase = "loading" | "ready" | "empty" | "error";

/** A failed request: the closed category plus the wait the server asked for. */
interface GifFailure {
  code: GifError;
  retryAfter: number | null;
}

const UNAVAILABLE: GifFailure = { code: "unavailable", retryAfter: null };

function failureOf(error: unknown): GifFailure {
  return { code: gifErrorCode(error), retryAfter: gifRetryAfter(error) };
}

/**
 * A preview that cannot load becomes a labelled tile. The broken image is
 * dropped, so nothing asks for it again on the next render.
 */
function GifPreview({ url }: { url: string | undefined }) {
  const { t } = useTranslation();
  const [failed, setFailed] = useState(false);
  if (!url || failed) {
    return (
      <div
        data-testid="gif-preview-failed"
        className="flex aspect-square w-full items-center justify-center bg-hover p-1 text-center text-[10px] leading-tight text-faint"
      >
        {t("gif.previewFailed")}
      </div>
    );
  }
  return (
    <img
      src={url}
      alt=""
      loading="lazy"
      draggable={false}
      onError={() => setFailed(true)}
      data-testid="gif-preview"
      className="aspect-square w-full object-cover"
    />
  );
}

export interface GifPickerProps {
  /** Adds the chosen GIF to the composer's attachment queue. */
  onSelect: (file: File) => void;
  /** Returns the caret to the composer after a pick or Escape. */
  onReturnFocus?: () => void;
}

/**
 * GIF catalogue picker (P37, ADR 0044).
 *
 * The composer draws the trigger only while the server's catalogue is on and
 * the user may attach files. Search waits for a pause (`GIF_DEBOUNCE_MS`), a
 * shorter query shows trending, and the next page follows the server's opaque
 * cursor. A chosen item is fetched through the core's loopback media route and
 * handed to the composer as an ordinary `image/gif` file: the message is sent
 * by the user, not by the picker.
 */
export function GifPicker({ onSelect, onReturnFocus }: GifPickerProps) {
  const { t, i18n } = useTranslation();
  const locale: GifLocale = i18n.language === "ru" ? "ru" : "en";
  const proxy = useChatStore((store) => store.proxy);
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  // The query the current page was requested for, after the pause.
  const [applied, setApplied] = useState("");
  const [items, setItems] = useState<GifItem[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [phase, setPhase] = useState<Phase>("loading");
  const [failure, setFailure] = useState<GifFailure | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [selectFailure, setSelectFailure] = useState<GifFailure | null>(null);
  const [activeIndex, setActiveIndex] = useState(0);
  // Retry keeps the request in the effect instead of duplicating it here.
  const [reloadToken, setReloadToken] = useState(0);
  const gridRef = useRef<HTMLDivElement>(null);

  // One request per pause: three fast keystrokes leave one pending timer.
  useEffect(() => {
    if (!open) {
      return;
    }
    const timer = window.setTimeout(() => {
      const text = query.trim();
      if (text === applied) {
        return;
      }
      // A new question starts from an empty grid; the effect below fetches it.
      setPhase("loading");
      setItems([]);
      setCursor(null);
      setFailure(null);
      setSelectFailure(null);
      setActiveIndex(0);
      setApplied(text);
    }, GIF_DEBOUNCE_MS);
    return () => window.clearTimeout(timer);
  }, [query, open, applied]);

  // Every state update sits after an await, so the effect never renders twice
  // in a row; a reply of an older query is dropped by the cleanup flag.
  useEffect(() => {
    if (!open || !proxy) {
      return;
    }
    let cancelled = false;
    const text = applied;
    const run = async () => {
      try {
        const page =
          text.length >= GIF_MIN_QUERY
            ? await gifSearch(proxy, text, null, locale)
            : await gifTrending(proxy, null, locale);
        if (cancelled) {
          return;
        }
        setItems(page.items);
        setCursor(page.next ?? null);
        setActiveIndex(0);
        setPhase(page.items.length === 0 ? "empty" : "ready");
      } catch (error) {
        if (cancelled) {
          return;
        }
        setFailure(failureOf(error));
        setPhase("error");
      }
    };
    void run();
    return () => {
      cancelled = true;
    };
  }, [open, applied, reloadToken, proxy, locale]);

  const loadNextPage = useCallback(async () => {
    if (!cursor || loadingMore || !proxy) {
      return;
    }
    setLoadingMore(true);
    try {
      const page =
        applied.length >= GIF_MIN_QUERY
          ? await gifSearch(proxy, applied, cursor, locale)
          : await gifTrending(proxy, cursor, locale);
      setItems((current) => [...current, ...page.items]);
      setCursor(page.next ?? null);
    } catch (error) {
      setFailure(failureOf(error));
      setPhase("error");
    } finally {
      setLoadingMore(false);
    }
  }, [applied, cursor, loadingMore, proxy, locale]);

  function onGridScroll(event: React.UIEvent<HTMLDivElement>) {
    if (phase !== "ready") {
      return;
    }
    const node = event.currentTarget;
    if (node.scrollTop + node.clientHeight >= node.scrollHeight - LOAD_MORE_GAP) {
      void loadNextPage();
    }
  }

  const focusItem = useCallback(
    (index: number) => {
      if (items.length === 0) {
        return;
      }
      const next = Math.min(items.length - 1, Math.max(0, index));
      setActiveIndex(next);
      window.requestAnimationFrame(() => {
        gridRef.current
          ?.querySelector<HTMLButtonElement>(`[data-gif-index="${next}"]`)
          ?.focus();
      });
    },
    [items.length],
  );

  function onGridKeyDown(event: React.KeyboardEvent<HTMLDivElement>) {
    if (items.length === 0) {
      return;
    }
    const moves: Record<string, number> = {
      ArrowRight: 1,
      ArrowLeft: -1,
      ArrowDown: GRID_COLUMNS,
      ArrowUp: -GRID_COLUMNS,
    };
    if (event.key in moves) {
      event.preventDefault();
      focusItem(activeIndex + moves[event.key]!);
    } else if (event.key === "Home") {
      event.preventDefault();
      focusItem(0);
    } else if (event.key === "End") {
      event.preventDefault();
      focusItem(items.length - 1);
    }
  }

  function resetPicker() {
    setQuery("");
    setApplied("");
    setItems([]);
    setCursor(null);
    setPhase("loading");
    setFailure(null);
    setSelectFailure(null);
    setBusyId(null);
    setLoadingMore(false);
  }

  /** One failure line; a rate limit with a known wait names the seconds. */
  function failureText(failed: GifFailure): string {
    if (failed.code === "rateLimited" && failed.retryAfter !== null) {
      return t("gif.errors.rateLimitedWait", { seconds: failed.retryAfter });
    }
    return t(gifErrorKey(failed.code));
  }

  /**
   * A pick uses the shared line unless the server named a reason the user can
   * act on: too heavy, expired, a spent limit or a silent provider.
   */
  function selectText(failed: GifFailure): string {
    switch (failed.code) {
      case "tooLarge":
      case "expired":
      case "rateLimited":
      case "timeout":
        return failureText(failed);
      default:
        return t("gif.selectFailed");
    }
  }

  async function choose(item: GifItem) {
    if (busyId !== null) {
      return;
    }
    if (!proxy) {
      // The core has not published the loopback proxy yet; the item cannot be
      // fetched and the row explains why instead of doing nothing.
      setSelectFailure(UNAVAILABLE);
      return;
    }
    setBusyId(item.id);
    setSelectFailure(null);
    try {
      onSelect(await fetchGifFile(proxy, item));
      setOpen(false);
      // Closing through state alone skips `onOpenChange`; run the same reset so
      // the next open starts from a clean trending page.
      resetPicker();
    } catch (error) {
      setSelectFailure(failureOf(error));
    } finally {
      setBusyId(null);
    }
  }

  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (!next) {
          resetPicker();
        }
      }}
    >
      <PopoverTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          aria-label={t("gif.button")}
          title={t("gif.button")}
          className="text-faint"
          data-testid="chat-gif"
        >
          <span aria-hidden className="text-[10px] font-semibold tracking-tight">
            GIF
          </span>
        </Button>
      </PopoverTrigger>
      <PopoverContent
        side="top"
        align="end"
        sideOffset={6}
        className="w-80 p-2"
        data-testid="gif-picker"
        // Escape and a pick both land in the composer, where the message is
        // typed next; Radix would otherwise return focus to this trigger.
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          onReturnFocus?.();
        }}
      >
        <div className="flex items-center gap-1.5 border-b border-border pb-1.5">
          <Search className="size-3.5 shrink-0 text-faint" aria-hidden />
          <input
            autoFocus
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "ArrowDown") {
                event.preventDefault();
                focusItem(0);
              }
            }}
            placeholder={t("gif.search")}
            aria-label={t("gif.search")}
            data-testid="gif-search"
            className="h-7 min-w-0 flex-1 bg-transparent text-[12px] text-foreground placeholder:text-faint focus:outline-none"
          />
        </div>

        {phase === "loading" ? (
          <p
            role="status"
            className="px-1 py-3 text-center text-[11px] text-faint"
            data-testid="gif-loading"
          >
            {t("gif.loading")}
          </p>
        ) : phase === "error" ? (
          <div className="px-1 py-2 text-center" data-testid="gif-error">
            <p role="alert" className="text-[11px] text-danger">
              {failureText(failure ?? UNAVAILABLE)}
            </p>
            {gifErrorRetryable((failure ?? UNAVAILABLE).code) ? (
              <Button
                type="button"
                size="sm"
                variant="secondary"
                className="mt-1.5"
                onClick={() => {
                  setPhase("loading");
                  setItems([]);
                  setReloadToken((token) => token + 1);
                }}
                data-testid="gif-retry"
              >
                {t("chat.retry")}
              </Button>
            ) : null}
          </div>
        ) : phase === "empty" ? (
          <p
            className="px-1 py-3 text-center text-[11px] text-faint"
            data-testid="gif-empty"
          >
            {t("gif.empty")}
          </p>
        ) : (
          <div
            ref={gridRef}
            role="group"
            aria-label={t("gif.search")}
            data-testid="gif-grid"
            onKeyDown={onGridKeyDown}
            onScroll={onGridScroll}
            className="mt-1 max-h-64 overflow-y-auto"
          >
            <div className="grid grid-cols-3 gap-1">
              {items.map((item, index) => (
                <button
                  key={item.id}
                  type="button"
                  data-gif-index={index}
                  tabIndex={index === activeIndex ? 0 : -1}
                  aria-label={item.title || t("gif.button")}
                  aria-busy={busyId === item.id}
                  onClick={() => void choose(item)}
                  className={cn(
                    "relative overflow-hidden rounded-sm bg-hover",
                    "focus-visible:outline focus-visible:outline-1 focus-visible:outline-accent",
                    busyId === item.id && "opacity-60",
                  )}
                  data-testid={`gif-item-${index}`}
                >
                  <GifPreview
                    url={proxy ? gifMediaUrl(proxy, item.previewId) : undefined}
                  />
                </button>
              ))}
            </div>
            {loadingMore ? (
              <p className="py-1 text-center text-[10px] text-faint">
                {t("gif.loading")}
              </p>
            ) : null}
          </div>
        )}

        {selectFailure ? (
          <p
            role="alert"
            className="mt-1 px-1 text-center text-[11px] text-danger"
            data-testid="gif-select-error"
          >
            {selectText(selectFailure)}
          </p>
        ) : null}

        <p
          className="mt-1.5 border-t border-border pt-1.5 text-center text-[10px] text-faint"
          data-testid="gif-attribution"
        >
          {t("gif.attribution")}
        </p>
      </PopoverContent>
    </Popover>
  );
}
