import { useEffect, useRef, useState, type FormEvent } from "react";
import { useTranslation } from "react-i18next";

import { Button } from "@/components/ui/button";
import { useChatStore } from "@/store/chatStore";
import { Ornament } from "./art/Ornament";
import { catalogChanceUnits, CHANCE_TOTAL, parseChance } from "./chances";
import { catalogRarities, catalogRequest, catalogUploadLimit, CatalogProvider, useOrnamentCatalog, type CatalogItem } from "./catalog";

const empty: CatalogItem = { id: "", title: "", rarity: "common", weight: 0 };
const input = "w-full rounded-md border border-border bg-background px-2 py-1 text-sm";

function imagePayload(file: File): Promise<string> {
  if (file.size > catalogUploadLimit) return Promise.reject(new Error("413"));
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(",", 2)[1] ?? "");
    reader.onerror = reject;
    reader.readAsDataURL(file);
  });
}

export default function CatalogAdmin() {
  const { t } = useTranslation();
  const proxy = useChatStore((state) => state.proxy);
  if (!proxy) return <p>{t("admin.ornaments.unavailable")}</p>;
  return <Editor key={proxy.token} proxy={proxy} />;
}

function Editor({ proxy }: { proxy: NonNullable<ReturnType<typeof useChatStore.getState>["proxy"]> }) {
  const { t, i18n } = useTranslation();
  const locale = i18n.language.startsWith("ru") ? "ru" : "en";
  const [items, setItems] = useState<CatalogItem[] | null>(null);
  const [draft, setDraft] = useState<CatalogItem>(empty);
  const [files, setFiles] = useState<File[]>([]);
  const [query, setQuery] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [chances, setChances] = useState<Record<string, string>>({});
  const [chanceStatus, setChanceStatus] = useState<"saved" | "failed" | "conflict" | null>(null);
  const pending = useRef<AbortController | null>(null);
  const names = useOrnamentCatalog();
  useEffect(() => {
    const abort = new AbortController();
    void catalogRequest<CatalogItem[]>(proxy, undefined, abort.signal)
      .then(setItems).catch(() => { if (!abort.signal.aborted) setError("unavailable"); });
    return () => {
      abort.abort();
      pending.current?.abort();
    };
  }, [proxy]);

  function choose(item: CatalogItem) {
    setDraft(item);
    setFiles([]);
    setError("");
    setMessage("");
  }

  async function save(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setError("");
    setMessage("");
    const requestScope = new AbortController();
    pending.current = requestScope;
    let remaining = files;
    const batch = !draft.id && files.length > 1;
    try {
      do {
        if (requestScope.signal.aborted) return;
        const file = remaining[0];
        const title = batch && file ? file.name.replace(/\.[^.]+$/, "").slice(0, 100) : draft.title;
        const image = file ? await imagePayload(file) : undefined;
        const request = { ...draft, title, ...(draft.id ? { preserveWeight: true } : {}), ...(image ? { image } : {}) };
        let saved: CatalogItem;
        try {
          saved = await catalogRequest<CatalogItem>(proxy, request, requestScope.signal);
        } catch (reason) {
          if (!batch || !(reason instanceof Error) || reason.message !== "429") throw reason;
          await new Promise((resolve) => window.setTimeout(resolve, 1100));
          saved = await catalogRequest<CatalogItem>(proxy, request, requestScope.signal);
        }
        const previous = items?.find((item) => item.id === saved.id);
        if (previous && previous.weight !== saved.weight && Object.keys(chances).length > 0) {
          setChances({});
          setChanceStatus("conflict");
        }
        setItems((current) => current?.some((item) => item.id === saved.id)
          ? current.map((item) => item.id === saved.id ? saved : item)
          : [...(current ?? []), saved]);
        if (!batch) setDraft(saved);
        remaining = remaining.slice(1);
        setFiles(remaining);
      } while (batch && remaining.length > 0);
      setMessage("saved");
    } catch (reason) {
      if (!requestScope.signal.aborted) {
        setError(reason instanceof Error && reason.message === "413" ? "tooLarge" : "failed");
      }
    } finally {
      if (!requestScope.signal.aborted) setBusy(false);
    }
  }

  if (!items) return <p role="status">{t(`admin.ornaments.${error || "loading"}`)}</p>;
  const baseChances = catalogChanceUnits(items);
  const changed = Object.keys(chances).length > 0;
  const table = items.map((item) => ({
    id: item.id,
    expectedWeight: item.weight,
    weight: chances[item.id] === undefined ? baseChances.get(item.id)! : (parseChance(chances[item.id]!) ?? -1),
  }));
  const valid = table.every(({ weight }) => weight >= 0);
  const total = table.reduce((sum, item) => sum + item.weight, 0);
  const format = (units: number) => (units / 100).toLocaleString(locale, { maximumFractionDigits: 2 });
  const shown = items.filter((item) => (item.title || names.name(item.id, locale)).toLowerCase().includes(query.trim().toLowerCase()));

  async function saveChances() {
    if (busy || !changed || !valid || total !== CHANCE_TOTAL) return;
    const scope = new AbortController();
    pending.current = scope;
    setBusy(true);
    setChanceStatus(null);
    try {
      setItems(await catalogRequest<CatalogItem[]>(proxy, { chances: table }, scope.signal));
      setChances({});
      setChanceStatus("saved");
    } catch (reason) {
      if (!scope.signal.aborted) {
        setChanceStatus(reason instanceof Error && reason.message === "409" ? "conflict" : "failed");
      }
    } finally {
      if (!scope.signal.aborted) setBusy(false);
    }
  }
  return (
    <CatalogProvider proxy={proxy} items={items}>
      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
        <section className="space-y-2">
          <div className="flex items-center gap-2">
            <input className={input} value={query} onChange={(event) => setQuery(event.target.value)} aria-label={t("admin.ornaments.filter")} placeholder={t("admin.ornaments.filter")} />
            <Button size="sm" disabled={busy} onClick={() => choose(empty)}>{t("admin.ornaments.add")}</Button>
          </div>
          <ul className="max-h-[55vh] divide-y divide-border overflow-auto rounded-md border border-border">
            {shown.map((item) => {
              const label = item.title || names.name(item.id, locale);
              const value = chances[item.id] ?? format(baseChances.get(item.id)!);
              return (
                <li key={item.id} className="flex min-w-0 items-center gap-2 pr-2">
                  <button
                    type="button"
                    className="flex min-w-0 flex-1 items-center gap-2 p-2 text-left text-sm hover:bg-raised aria-pressed:bg-active"
                    aria-pressed={draft.id === item.id}
                    disabled={busy}
                    onClick={() => choose(item)}
                  >
                    <span className="new-year-game size-9 shrink-0"><Ornament itemId={item.id} locale={locale} /></span>
                    <span className="min-w-0 flex-1 truncate">{label}</span>
                  </button>
                  <div className="flex w-20 shrink-0 items-center gap-1">
                    <input
                      className={`${input} text-right tabular-nums aria-invalid:border-danger`}
                      inputMode="decimal"
                      maxLength={6}
                      value={value}
                      aria-label={t("admin.ornaments.chance", { name: label })}
                      aria-invalid={parseChance(value) === null}
                      disabled={busy}
                      onChange={(event) => {
                        const next = event.target.value;
                        setChances((current) => ({ ...current, [item.id]: next }));
                        setChanceStatus(null);
                      }}
                    />
                    <span className="text-xs text-muted" aria-hidden>%</span>
                  </div>
                </li>
              );
            })}
          </ul>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-xs tabular-nums text-muted" aria-live="polite">
              {valid ? t("admin.ornaments.chanceTotal", { total: format(total) }) : t("admin.ornaments.chanceInvalid")}
            </p>
            <Button size="sm" onClick={() => void saveChances()} disabled={busy || !changed || !valid || total !== CHANCE_TOTAL}>
              {t("admin.ornaments.chanceSave")}
            </Button>
          </div>
          <p className="text-xs text-muted">{t("admin.ornaments.chanceHint")}</p>
          {chanceStatus && <p role={chanceStatus === "saved" ? "status" : "alert"} className="text-xs">
            {t(chanceStatus === "conflict" ? "admin.ornaments.chanceConflict" : `admin.ornaments.${chanceStatus}`)}
          </p>}
        </section>
        <form className="space-y-3 rounded-md border border-border p-3" onSubmit={(event) => void save(event)}>
          <fieldset className="space-y-2" disabled={busy}>
            {files.length < 2 && <label className="block text-xs">{t("admin.ornaments.name")}
              <input className={input} maxLength={100} value={draft.title} placeholder={draft.id ? names.name(draft.id, locale) : undefined}
                onChange={(event) => setDraft({ ...draft, title: event.target.value })} required={!draft.id} />
            </label>}
            <label className="block text-xs">{t("admin.ornaments.rarity")}
              <select className={input} value={draft.rarity} onChange={(event) => setDraft({ ...draft, rarity: event.target.value as CatalogItem["rarity"] })}>
                {catalogRarities.map((rarity) => <option value={rarity} key={rarity}>{t(`admin.ornaments.levels.${rarity}`)}</option>)}
              </select>
            </label>
            <label className="block text-xs">{t("admin.ornaments.image")}
              <input key={draft.id || "new"} className={input} type="file" accept="image/png,image/webp,image/jpeg" multiple={!draft.id}
                onChange={(event) => {
                  const selected = Array.from(event.target.files ?? []);
                  setFiles(selected);
                  if (selected.length === 1 && !draft.id) {
                    setDraft({ ...draft, title: selected[0]!.name.replace(/\.[^.]+$/, "").slice(0, 100) });
                  }
                }} />
            </label>
          </fieldset>
          <Button size="sm" type="submit" disabled={busy || (!draft.id && files.length === 0)}>{t("admin.ornaments.save")}</Button>
          {busy && files.length > 1 && <p role="status" className="text-xs text-muted">{t("admin.ornaments.remaining", { count: files.length })}</p>}
          {error && <p role="alert" className="text-xs text-danger">{t(`admin.ornaments.${error}`)}</p>}
          {message && <p role="status" className="text-xs text-muted">{t(`admin.ornaments.${message}`)}</p>}
        </form>
      </div>
    </CatalogProvider>
  );
}
