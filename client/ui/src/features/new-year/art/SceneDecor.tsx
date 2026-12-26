import presentImage from "@/assets/newyear/decor/presents.webp";
import reindeerImage from "@/assets/newyear/decor/reindeer.webp";
import snowmanImage from "@/assets/newyear/decor/snowman.webp";
import { SCENE_DECOR } from "../api";

const rows = [
  { y: 15, half: 8, count: 6 },
  { y: 25, half: 13, count: 8 },
  { y: 36, half: 21, count: 11 },
  { y: 49, half: 29, count: 13 },
  { y: 63, half: 36, count: 15 },
  { y: 76, half: 42, count: 17 },
];
const bulbs = rows.flatMap(({ y, half, count }, row) => Array.from({ length: count }, (_, index) => {
  const across = (2 * index) / (count - 1) - 1;
  return { left: `${50 + across * half}%`, top: `${y + (1 - across ** 2) * (2 + row) + across * 2}%` };
}));

export function TreeLights() {
  return <div className="ny-tree-lights" aria-hidden="true">
    <svg className="ny-light-cord" viewBox="0 0 100 100" preserveAspectRatio="none">
      {rows.map(({ y, half }, row) =>
        <path key={y} d={`M${50 - half} ${y - 2} Q50 ${y + 2 * (2 + row)} ${50 + half} ${y + 2}`} />)}
    </svg>
    <div className="ny-garland">
      {bulbs.map((position, index) => <span className="ny-bulb" style={position} key={index} />)}
    </div>
  </div>;
}

export function GroundDecor({ decor }: { decor: number }) {
  return <div className="ny-scene-props" aria-hidden="true">
    {(decor & SCENE_DECOR.deer) !== 0 && <img className="ny-prop ny-reindeer" src={reindeerImage} alt="" draggable={false} />}
    {(decor & SCENE_DECOR.snowman) !== 0 && <img className="ny-prop ny-snowman" src={snowmanImage} alt="" draggable={false} />}
    {(decor & SCENE_DECOR.gifts) !== 0 && <img className="ny-prop ny-presents" src={presentImage} alt="" draggable={false} />}
  </div>;
}
