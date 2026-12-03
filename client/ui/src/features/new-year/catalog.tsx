import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from "react";

import type { ChatProxyView } from "@/core/api";
import { CATALOG, itemName, rarityOf, type Rarity } from "./api";
import type { ArtLocale } from "./locales/art";

export interface CatalogItem {
  id: string;
  title: string;
  rarity: Rarity;
  weight: number;
  imageHash?: string;
}

export const catalogRarities = ["common", "rare", "epic", "legendary"] as const;
export const catalogUploadLimit = 2 * 1024 * 1024;
const path = "/events/new-year/catalog";

type CatalogWrite =
  | (CatalogItem & { image?: string; preserveWeight?: boolean })
  | { chances: { id: string; weight: number; expectedWeight: number }[] };

export async function catalogRequest<T>(proxy: ChatProxyView, item?: CatalogWrite, signal?: AbortSignal): Promise<T> {
  const headers = { "X-RosTalk-Proxy-Token": proxy.token, "Content-Type": "application/json" };
  const response = await fetch(`${proxy.baseUrl}${path}`, item
    ? { method: "PUT", headers, body: JSON.stringify(item), signal: signal ?? null }
    : { headers, signal: signal ?? null });
  if (!response.ok) throw new Error(String(response.status));
  const result: unknown = await response.json();
  if (!item && (!Array.isArray(result) || result.length === 0)) throw new Error("invalid_catalog");
  return result as T;
}

const CatalogContext = createContext<{
  proxy: ChatProxyView | null;
  items: readonly CatalogItem[] | null;
  byId: ReadonlyMap<string, CatalogItem>;
}>({ proxy: null, items: null, byId: new Map() });

export function CatalogProvider({ proxy, items, children }: { proxy: ChatProxyView; items: readonly CatalogItem[] | null; children: ReactNode }) {
  const value = useMemo(() => ({ proxy, items, byId: new Map(items?.map((item) => [item.id, item])) }), [proxy, items]);
  return <CatalogContext.Provider value={value}>{children}</CatalogContext.Provider>;
}

export function PlayerCatalog({ proxy, ready, children }: { proxy: ChatProxyView; ready: boolean; children: ReactNode }) {
  const [result, setResult] = useState<{ token: string; items: CatalogItem[] } | null>(null);
  useEffect(() => {
    if (!ready) return;
    const abort = new AbortController();
    void catalogRequest<CatalogItem[]>(proxy, undefined, abort.signal)
      .then((items) => { if (!abort.signal.aborted) setResult({ token: proxy.token, items }); })
      .catch(() => {});
    return () => abort.abort();
  }, [proxy, ready]);
  return <CatalogProvider proxy={proxy} items={result?.token === proxy.token ? result.items : null}>{children}</CatalogProvider>;
}

export function useOrnamentCatalog() {
  const { proxy, items, byId } = useContext(CatalogContext);
  return {
    items: items ?? CATALOG,
    name: (id: string, locale: ArtLocale) => byId.get(id)?.title || itemName(id, locale),
    rarity: (id: string) => byId.get(id)?.rarity ?? rarityOf(id),
    image: (id: string) => {
      const hash = byId.get(id)?.imageHash;
      return proxy && hash && /^[a-f0-9]{64}$/.test(hash)
        ? `${proxy.baseUrl}${path}/images/${hash}?pt=${encodeURIComponent(proxy.token)}`
        : undefined;
    },
  };
}
