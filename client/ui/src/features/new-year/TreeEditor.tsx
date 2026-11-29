import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Slider } from "@/components/ui/slider";
import { itemName, MAX_PLACEMENTS, type Background, type GameState, type Placement } from "./api";
import { Scene } from "./art/Scene";
import { Ornament } from "./art/Ornament";
import type { ArtLocale } from "./locales/art";
import { GAME_NS } from "./locales/game";
import type { LayoutDraft } from "./store";
import { clampCrown, clampScale } from "./placement";
import "./editor.css";

/**
 * The scene layer: the tree itself, the ornament shelf under it, the panel for
 * the selected ornament and the layout controls.
 */
export function TreeEditor({ state, draft, busy, conflict, error, locale, onDraft, onSave, onReload, onReapply, children }: { state: GameState; draft: LayoutDraft | null; busy: boolean; conflict: boolean; error: string; locale: ArtLocale; onDraft: (draft: LayoutDraft) => void; onSave: () => void; onReload: () => void; onReapply: () => void; children?: ReactNode }) {
  const { t } = useTranslation(GAME_NS, { lng: locale });
  const editable = state.phase === "active";
  const current = (editable ? draft : null) ?? { baseVersion: state.layout.version, background: state.layout.background, placements: state.layout.placements };
  const [item, setItem] = useState<string | null>(null);
  const [selected, setSelected] = useState<number | null>(null);
  const crown = useRef<HTMLDivElement>(null);
  const shelf = useRef<HTMLDivElement>(null);
  const saveHadFocus = useRef(false);
  const dragging = useRef<number | null>(null);
  const active = selected === null ? undefined : current.placements[selected];
  useEffect(() => {
    if (draft) return;
    if (saveHadFocus.current && document.activeElement === document.body) shelf.current?.focus();
    saveHadFocus.current = false;
  }, [draft]);
  const update = (placements: Placement[]) => onDraft({ ...current, placements });
  const move = (index: number, x: number, y: number) => update(current.placements.map((p, i) => i === index ? { ...p, ...clampCrown(x, y) } : p));
  const point = (event: PointerEvent) => {
    const box = crown.current?.getBoundingClientRect();
    return box ? clampCrown((event.clientX - box.left) / box.width * 1000, (event.clientY - box.top) / box.height * 1000) : null;
  };
  const add = (x = 500, y = 600) => {
    if (!item || !editable || current.placements.length >= MAX_PLACEMENTS) return;
    const owned = state.inventory.find((entry) => entry.itemId === item)?.qty ?? 0;
    if (current.placements.filter((p) => p.itemId === item).length >= owned) return;
    update([...current.placements, { itemId: item, ...clampCrown(x, y), scale: 100, rotation: 0 }]);
    setSelected(current.placements.length);
  };
  const pointerDown = (event: PointerEvent<HTMLDivElement>) => {
    if (!editable || !crown.current?.contains(event.target as Node)) return;
    const button = (event.target as HTMLElement).closest("button.ny-placement");
    const index = button ? Array.from(crown.current.children).indexOf(button) : -1;
    if (index >= 0) { setSelected(index); dragging.current = index; event.currentTarget.setPointerCapture(event.pointerId); }
    else { const p = point(event); if (p) add(p.x, p.y); }
  };
  const remove = (index: number) => { update(current.placements.filter((_, i) => i !== index)); setSelected(null); };
  const key = (event: KeyboardEvent<HTMLDivElement>) => {
    const button = (event.target as HTMLElement).closest("button.ny-placement");
    if (!editable || !button || !crown.current?.contains(button)) return;
    const index = Array.from(crown.current.children).indexOf(button);
    const placement = current.placements[index];
    if (!placement) return;
    const step = event.shiftKey ? 50 : 10;
    const offsets: Record<string, [number, number]> = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] };
    const offset = offsets[event.key];
    if (offset) { event.preventDefault(); const [dx, dy] = offset; setSelected(index); move(index, placement.x + dx, placement.y + dy); }
    if (event.key === "Delete") { event.preventDefault(); remove(index); }
  };
  const edit = (change: Partial<Placement>) => { if (selected !== null) update(current.placements.map((p, i) => i === selected ? { ...p, ...change } : p)); };
  const reset = () => { onDraft({ ...current, background: "dusk", placements: [] }); setSelected(null); };

  return <div className="ny-board"
    onPointerDown={pointerDown}
    onPointerMove={(event) => { if (editable && dragging.current !== null) { const p = point(event); if (p) move(dragging.current, p.x, p.y); } }}
    onPointerUp={() => { dragging.current = null; }}
    onPointerCancel={() => { dragging.current = null; }}
    onKeyDown={key}>
    <Scene growthDays={state.growthDays} background={current.background} placements={current.placements} locale={locale} crownRef={crown} {...(editable ? { onSelect: setSelected } : {})} />

    {active && editable && <div className="ny-inspect">
      <div className="ny-inspect-row">
        <label htmlFor="ny-scale">{t("editor.scale")}</label>
        <Input id="ny-scale" type="number" min="60" max="140" step="1" value={active.scale} onChange={(e) => edit({ scale: clampScale(Number(e.target.value)) })} />
      </div>
      <Slider aria-label={t("editor.scale")} min="60" max="140" value={active.scale} onChange={(e) => edit({ scale: clampScale(Number(e.target.value)) })} />
      <div className="ny-inspect-row">
        <label htmlFor="ny-rotation">{t("editor.rotation")}</label>
        <Input id="ny-rotation" type="number" min="-45" max="45" step="1" value={active.rotation} onChange={(e) => edit({ rotation: Math.max(-45, Math.min(45, Math.round(Number(e.target.value)))) })} />
      </div>
      <Slider aria-label={t("editor.rotation")} min="-45" max="45" value={active.rotation} onChange={(e) => edit({ rotation: Number(e.target.value) })} />
      <div className="ny-inspect-actions">
        <span className="ny-hint">{t("editor.place")}</span>
        <Button variant="ghost" size="xs" className="ny-remove" onClick={() => { if (selected !== null) remove(selected); }}>{t("editor.remove")}</Button>
      </div>
    </div>}

    {editable && (draft || current.placements.length > 0 || current.background !== "dusk") && <div className="ny-save">
      {draft && <p>{t("editor.unsaved")}</p>}
      <Button variant="ghost" size="xs" disabled={busy} onClick={reset}>{t("editor.reset")}</Button>
      {draft && <Button size="xs" disabled={busy || conflict} onClick={(event) => {
        saveHadFocus.current = document.activeElement === event.currentTarget;
        onSave();
      }}>{t("editor.save")}</Button>}
    </div>}

    {editable && (conflict || error) && <div className="ny-board-error" role="alert">
      <p>{conflict ? t("editor.conflict") : error}</p>
      {conflict && <div><Button size="xs" onClick={onReload}>{t("editor.reload")}</Button><Button size="xs" onClick={onReapply}>{t("editor.reapply")}</Button></div>}
    </div>}

    {children}
    <div className="ny-shelf" ref={shelf} tabIndex={-1} role="group" aria-label={t("editor.inventory")}>
      <span className="ny-shelf-label">{t("editor.inventory")}</span>
      {state.inventory.length === 0
        ? <p className="ny-shelf-empty">{t("editor.empty")}</p>
        : <div className="ny-shelf-items" role="group" aria-label={t("editor.inventory")}>
          {state.inventory.map(({ itemId, qty }) => {
            const unused = qty - current.placements.filter((p) => p.itemId === itemId).length;
            return <Button variant="ghost" key={itemId} className="ny-slot" disabled={unused <= 0 || busy || !editable}
              aria-pressed={item === itemId} aria-label={t("editor.slotLabel", { item: itemName(itemId, locale), unused, qty })}
              onClick={() => setItem(itemId)}
              onKeyDown={(event) => { if (event.key === "Enter" && item === itemId) { event.preventDefault(); add(); } }}>
              <Ornament itemId={itemId} locale={locale} />
              {qty > 1 && <span className="ny-slot-count" aria-hidden="true">{unused}</span>}
            </Button>;
          })}
        </div>}
      <div className="ny-bg" role="group" aria-label={t("editor.background")}>
        {state.unlockedBackgrounds.map((background) => <Button variant="ghost" key={background} className="ny-bg-sw" data-bg={background} disabled={busy || !editable}
          aria-pressed={current.background === background} aria-label={t(`editor.${background}`)}
          onClick={() => onDraft({ ...current, background: background as Background })}>
          {background === "dusk"
            ? <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true"><path d="M20 14.5A8.5 8.5 0 0 1 9.5 4a8.5 8.5 0 1 0 10.5 10.5Z" /></svg>
            : <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true"><path d="M2 8c2.5-3 4.5 3 7 0s4.5 3 7 0 4.5 3 6 0M2 15c2.5-3 4.5 3 7 0s4.5 3 7 0 4.5 3 6 0" /></svg>}
        </Button>)}
      </div>
    </div>
  </div>;
}
