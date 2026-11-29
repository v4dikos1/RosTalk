import type { ChatProxyView } from "@/core/api";

export type Support = { apiVersion: number; season: string; phase: "upcoming" | "active" | "gallery" | "closed"; refreshAt?: number };
const memory = new Map<string, string>();
export function read(key: string): string | null { try { return localStorage.getItem(key) ?? memory.get(key) ?? null; } catch { return memory.get(key) ?? null; } }
export function write(key: string, value: string) { memory.set(key, value); try { localStorage.setItem(key, value); } catch { /* memory fallback */ } }
export function clearPreferences() {
  for (const key of memory.keys()) if (key.startsWith("rostalk.newYear.") || key === "rostalk.pendingNewYearSpins") memory.delete(key);
  try { for (let i = localStorage.length - 1; i >= 0; i--) { const key = localStorage.key(i); if (key?.startsWith("rostalk.newYear.") || key === "rostalk.pendingNewYearSpins") localStorage.removeItem(key); } } catch { /* memory fallback */ }
}
const pending = new Map<string, Promise<Support | null>>();
export const supportClock = () => performance.timeOrigin + performance.now();

export function support(proxy: ChatProxyView, scope: string): Promise<Support | null> {
  const key = "rostalk.newYear.probe";
  const existing = pending.get(scope);
  if (existing) return existing;
  const cached = read(key);
  if (cached) {
    try {
      const record = JSON.parse(cached) as { scope: string; pending?: boolean; result?: Support | null };
      const complete = record.pending === false || (record.pending === undefined && record.result != null);
      const refreshAt = record.result?.refreshAt;
      if (record.scope === scope && complete && (refreshAt === undefined || refreshAt > supportClock())) return Promise.resolve(record.result ?? null);
    } catch { /* retry */ }
  }
  write(key, JSON.stringify({ scope, pending: true }));
  const request = fetch(`${proxy.baseUrl}/events/new-year/support`, { headers: { "X-RosTalk-Proxy-Token": proxy.token }, cache: "no-store" }).then(async (response): Promise<Support | null> => {
    if (!response.ok || Number(response.headers.get("content-length")) > 256) return null;
    const reader = response.body?.getReader();
    if (!reader) return null;
    const chunks: Uint8Array[] = [];
    let size = 0;
    for (;;) { const part = await reader.read(); if (part.done) break; size += part.value.byteLength; if (size > 256) { void reader.cancel(); return null; } chunks.push(part.value); }
    const bytes = new Uint8Array(size); let offset = 0; for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.length; }
    const text = new TextDecoder().decode(bytes);
    const value: unknown = JSON.parse(text);
    if (!value || typeof value !== "object") return null;
    const v = value as Record<string, unknown>;
    const { apiVersion, season, phase, phaseEndsInMs } = v;
    if (typeof apiVersion !== "number" || typeof season !== "string" || (phase !== "upcoming" && phase !== "active" && phase !== "gallery" && phase !== "closed")) return null;
    if (phaseEndsInMs === undefined) return { apiVersion, season, phase };
    if (typeof phaseEndsInMs !== "number" || !Number.isSafeInteger(phaseEndsInMs) || phaseEndsInMs < 0 || ((phaseEndsInMs === 0) !== (phase === "closed"))) return null;
    return phaseEndsInMs > 0 ? { apiVersion, season, phase, refreshAt: supportClock() + phaseEndsInMs } : { apiVersion, season, phase };
  }).catch(() => null).then((result) => { const current = read(key); if (current && JSON.parse(current).scope === scope) write(key, JSON.stringify({ scope, pending: false, result })); return result; }).finally(() => pending.delete(scope));
  pending.set(scope, request);
  return request;
}
