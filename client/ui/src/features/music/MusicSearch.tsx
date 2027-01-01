import { useEffect, useRef, useState, type FormEvent } from "react";
import { useTranslation } from "react-i18next";

import { Button } from "@/components/ui/button";
import { parseSoundCloudUrl } from "@/lib/soundcloudUrl";
import { useChatStore } from "@/store/chatStore";

interface SearchTrack {
  url: string;
  title: string;
  author: string;
}

export function MusicSearch({ onSelect }: { onSelect: (url: string) => void }) {
  const { t } = useTranslation();
  const proxy = useChatStore((store) => store.proxy);
  const [query, setQuery] = useState("");
  const [tracks, setTracks] = useState<SearchTrack[] | null>(null);
  const [status, setStatus] = useState<"searching" | "unconfigured" | "limited" | "failed" | null>(null);
  const requestSeq = useRef(0);
  const abortRef = useRef<AbortController | null>(null);

  useEffect(
    () => () => {
      requestSeq.current += 1;
      abortRef.current?.abort();
    },
    [],
  );

  function changeQuery(value: string) {
    setQuery(value);
    if (status === "searching") {
      abortRef.current?.abort();
      abortRef.current = null;
      requestSeq.current += 1;
      setStatus(null);
      setTracks(null);
    }
  }

  async function search(event: FormEvent) {
    event.preventDefault();
    const submitted = query.trim();
    if (!proxy || status === "searching" || submitted.length < 2) return;
    const request = ++requestSeq.current;
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    setStatus("searching");
    setTracks(null);
    try {
      const params = new URLSearchParams({ q: submitted });
      const response = await fetch(`${proxy.baseUrl}/music/search?${params}`, {
        headers: { "X-RosTalk-Proxy-Token": proxy.token },
        signal: controller.signal,
      });
      if (request !== requestSeq.current || controller.signal.aborted) return;
      if (!response.ok) {
        setStatus(response.status === 404 || response.status === 501
          ? "unconfigured"
          : response.status === 429 ? "limited" : "failed");
        return;
      }
      const items = (await response.json()) as SearchTrack[];
      if (request !== requestSeq.current || controller.signal.aborted) return;
      setTracks(items);
      setStatus(null);
    } catch {
      if (request !== requestSeq.current || controller.signal.aborted) return;
      setStatus("failed");
    } finally {
      if (abortRef.current === controller) {
        abortRef.current = null;
      }
    }
  }

  if (!proxy || proxy.baseUrl.startsWith("fixture://")) return null;

  return (
    <details className="space-y-2 border-y border-border py-2">
      <summary className="cursor-pointer text-sm">{t("music.search.title")}</summary>
      <form className="flex gap-2" onSubmit={(event) => void search(event)}>
        <input
          type="search"
          className="min-w-0 flex-1 rounded-md border border-border bg-background px-2 text-sm"
          aria-label={t("music.search.query")}
          placeholder={t("music.search.query")}
          value={query}
          maxLength={100}
          onChange={(event) => changeQuery(event.target.value)}
        />
        <Button size="sm" type="submit" disabled={status === "searching" || query.trim().length < 2}>
          {t("music.search.submit")}
        </Button>
      </form>
      {status ? <p role="status" className="text-xs text-muted">{t(`music.search.${status}`)}</p> : null}
      {status === "unconfigured" ? (
        <p className="text-xs text-muted">{t("music.search.setup")}</p>
      ) : null}
      {tracks?.length === 0 ? <p role="status" className="text-xs text-muted">{t("music.search.empty")}</p> : null}
      {tracks?.length ? (
        <ul className="max-h-40 space-y-1 overflow-auto">
          {tracks.map((track) => (
            <li key={track.url}>
              <button
                type="button"
                className="block w-full truncate rounded-md px-2 py-1 text-left text-sm hover:bg-raised"
                onClick={() => {
                  const link = parseSoundCloudUrl(track.url);
                  if (link.ok) onSelect(link.url);
                }}
              >
                {track.title}{track.author ? <span className="text-muted"> · {track.author}</span> : null}
              </button>
            </li>
          ))}
        </ul>
      ) : null}
    </details>
  );
}
