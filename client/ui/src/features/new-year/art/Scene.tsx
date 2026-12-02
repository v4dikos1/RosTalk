import { Maximize, Minus, Plus } from "lucide-react";
import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent, type ReactNode, type Ref } from "react";
import { useTranslation } from "react-i18next";
import backgroundImage from "@/assets/newyear/background-winter-night.webp";
import treeImage from "@/assets/newyear/tree-base.webp";
import stage0 from "@/assets/newyear/stages/stage-0.webp";
import stage1 from "@/assets/newyear/stages/stage-1.webp";
import stage2 from "@/assets/newyear/stages/stage-2.webp";
import stage3 from "@/assets/newyear/stages/stage-3.webp";
import stage4 from "@/assets/newyear/stages/stage-4.webp";
import type { ArtLocale } from "../locales/art";
import { Button } from "@/components/ui/button";
import { artLabels } from "../locales/art";
import { GAME_NS } from "../locales/game";
import { clampPan, DRAG_THRESHOLD, fit, isPanKey, keyPan, MAX_ZOOM, MIN_ZOOM, nextLevel, transformOf, wheelStep, zoomAt, type Camera, type PanKey, type Point } from "./camera";
import { Ornament } from "./Ornament";
import "./scene.css";

export type Placement = { itemId: string; x: number; y: number; scale: number; rotation: number };
export function growthImage(days: number) {
  return days >= 31 ? treeImage : days >= 24 ? stage4 : days >= 16 ? stage3 : days >= 8 ? stage2 : days >= 1 ? stage1 : stage0;
}
export function isWithinCrown(x: number, y: number) {
  return Number.isInteger(x) && Number.isInteger(y) && y >= 140 && y <= 930 && Math.abs(x - 500) <= Math.floor(0.42 * y) - 35;
}

type Press = { id: number; x: number; y: number; baseX: number; baseY: number; z: number; moved: boolean; pan: boolean };

export function Scene({ growthDays, background, placements, locale = "ru", crownRef, selected = null, onSelect, onPress, children }: {
  growthDays: number;
  background: "dusk" | "aurora";
  placements: Placement[];
  locale?: ArtLocale;
  crownRef?: Ref<HTMLDivElement>;
  selected?: number | null;
  onSelect?: (index: number) => void;
  /** A press shorter than DRAG_THRESHOLD on empty scene space, in viewport coordinates. */
  onPress?: (event: { clientX: number; clientY: number }) => void;
  /** Extra scene controls, under the zoom buttons. */
  children?: ReactNode;
}) {
  const { t } = useTranslation(GAME_NS, { lng: locale });
  const root = useRef<HTMLDivElement>(null);
  const press = useRef<Press | null>(null);
  const [camera, setCamera] = useState<Camera>(fit);
  const [panning, setPanning] = useState(false);

  const size = () => {
    const box = root.current?.getBoundingClientRect();
    return { width: box?.width ?? 0, height: box?.height ?? 0 };
  };
  /** The selected ornament, else the crown center, in viewport coordinates. */
  const anchor = (): Point => {
    const box = root.current?.getBoundingClientRect();
    if (!box) return { x: 0, y: 0 };
    const crown = root.current?.querySelector<HTMLElement>(".ny-crown");
    const node = selected === null ? null : crown?.children[selected];
    const spot = node instanceof HTMLElement ? node.getBoundingClientRect() : null;
    if (spot) return { x: spot.left + spot.width / 2 - box.left, y: spot.top + spot.height / 2 - box.top };
    const area = crown?.getBoundingClientRect();
    return area ? { x: area.left + area.width / 2 - box.left, y: area.top + area.height / 2 - box.top } : { x: box.width / 2, y: box.height / 2 };
  };
  const step = (direction: 1 | -1) => setCamera((current) => zoomAt(current, anchor(), nextLevel(current.z, direction), size()));

  useEffect(() => {
    const element = root.current;
    if (!element) return;
    let lastStep = Number.NEGATIVE_INFINITY;
    const wheel = (event: WheelEvent) => {
      if (event.deltaY === 0) return;
      // Only the wide layout zooms with the wheel; the narrow one scrolls.
      const host = element.closest<HTMLElement>(".ny-dialog");
      if (host && host.clientWidth < 700) return;
      // A trackpad sends a burst of events per gesture: one gesture, one level.
      if (!wheelStep(lastStep, event.timeStamp)) {
        event.preventDefault();
        return;
      }
      lastStep = event.timeStamp;
      event.preventDefault();
      const box = element.getBoundingClientRect();
      const point = { x: event.clientX - box.left, y: event.clientY - box.top };
      setCamera((current) => zoomAt(current, point, nextLevel(current.z, event.deltaY < 0 ? 1 : -1), { width: box.width, height: box.height }));
    };
    element.addEventListener("wheel", wheel, { passive: false });
    return () => element.removeEventListener("wheel", wheel);
  }, []);

  const key = (event: KeyboardEvent<HTMLDivElement>) => {
    // A focused control keeps its own keys: arrows move the selected ornament,
    // a button handles Enter/Space, a field takes the text. Only the scene
    // itself drives the camera.
    const target = event.target as HTMLElement;
    if (target !== event.currentTarget && target.closest("button, input, textarea, select, a[href], [contenteditable='true']")) return;
    if (event.key === "+" || event.key === "=") { event.preventDefault(); step(1); }
    else if (event.key === "-") { event.preventDefault(); step(-1); }
    else if (event.key === "0") { event.preventDefault(); setCamera(fit()); }
    else if (isPanKey(event.key)) {
      // Arrows pan the view at 1.5× and closer; they never scroll the page.
      event.preventDefault();
      setCamera((current) => keyPan(current, event.key as PanKey, event.shiftKey, size()));
    }
  };

  const pointerDown = (event: PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    // Ornaments and controls keep their own handlers.
    if ((event.target as HTMLElement).closest("button")) return;
    root.current?.focus({ preventScroll: true });
    press.current = { id: event.pointerId, x: event.clientX, y: event.clientY, baseX: camera.x, baseY: camera.y, z: camera.z, moved: false, pan: false };
    event.currentTarget.setPointerCapture?.(event.pointerId);
  };
  const pointerMove = (event: PointerEvent<HTMLDivElement>) => {
    const start = press.current;
    if (!start || start.id !== event.pointerId) return;
    if (!start.moved && Math.hypot(event.clientX - start.x, event.clientY - start.y) > DRAG_THRESHOLD) start.moved = true;
    if (!start.moved || start.z === MIN_ZOOM) return;
    start.pan = true;
    setPanning(true);
    setCamera(clampPan({ z: start.z, x: start.baseX + event.clientX - start.x, y: start.baseY + event.clientY - start.y }, size()));
  };
  const pointerUp = (event: PointerEvent<HTMLDivElement>) => {
    const start = press.current;
    if (!start || start.id !== event.pointerId) return;
    press.current = null;
    setPanning(false);
    if (!start.moved && !start.pan) onPress?.({ clientX: event.clientX, clientY: event.clientY });
  };
  const pointerCancel = () => { press.current = null; setPanning(false); };

  return <div
    className="new-year-game ny-scene"
    role="group"
    aria-label={artLabels[locale].scene}
    data-background={background}
    data-panning={panning || undefined}
    tabIndex={0}
    ref={root}
    onPointerDown={pointerDown}
    onPointerMove={pointerMove}
    onPointerUp={pointerUp}
    onPointerCancel={pointerCancel}
    onKeyDown={key}>
    <div className="ny-camera" style={{ transform: transformOf(camera) }}>
      <img className="ny-backdrop" src={backgroundImage} alt="" draggable={false} />
      {background === "aurora" && <div className="ny-aurora" aria-hidden="true" />}
      <div className="ny-snow" aria-hidden="true" />
      <div className="ny-tree">
        <div className="ny-tree-box">
          <img className="ny-tree-image" src={growthImage(growthDays)} alt="" draggable={false} />
          <div className="ny-crown" ref={crownRef}>
            {placements.map((placement, index) => {
              const style = { left: `${placement.x / 10}%`, top: `${placement.y / 10}%`, transform: `translate(-50%, -50%) rotate(${placement.rotation}deg) scale(${placement.scale / 100})` };
              const ornament = <Ornament itemId={placement.itemId} locale={locale} />;
              return onSelect
                ? <Button variant="ghost" key={index} className="ny-placement" style={style} onClick={() => onSelect(index)}>{ornament}</Button>
                : <div key={index} className="ny-placement" style={style}>{ornament}</div>;
            })}
          </div>
        </div>
      </div>
    </div>
    <div className="ny-camera-bar">
      <div className="ny-zoom">
        <Button variant="secondary" size="icon" aria-label={t("camera.zoomOut")} title={t("camera.zoomOut")} disabled={camera.z <= MIN_ZOOM} onClick={() => step(-1)}>
          <Minus size={16} aria-hidden="true" />
        </Button>
        <Button variant="secondary" size="icon" aria-label={t("camera.zoomIn")} title={t("camera.zoomIn")} disabled={camera.z >= MAX_ZOOM} onClick={() => step(1)}>
          <Plus size={16} aria-hidden="true" />
        </Button>
        {camera.z > MIN_ZOOM && <Button variant="secondary" size="icon" aria-label={t("camera.fit")} title={t("camera.fit")} onClick={() => setCamera(fit())}>
          <Maximize size={16} aria-hidden="true" />
        </Button>}
      </div>
      {children}
    </div>
  </div>;
}
