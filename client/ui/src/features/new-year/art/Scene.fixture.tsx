import { createRoot } from "react-dom/client";
import { Scene } from "./Scene";

const root = createRoot(document.getElementById("art-test")!);
(window as unknown as { renderArt: (background: "dusk" | "aurora") => void }).renderArt = (background) => root.render(<Scene background={background} locale="en" placements={[
  { itemId: "ball-red", x: 500, y: 600, scale: 140, rotation: -20 },
  { itemId: "ball-blue", x: 500, y: 600, scale: 100, rotation: 15 },
  { itemId: "unknown", x: 500, y: 780, scale: 100, rotation: 0 },
  { itemId: "star-topper", x: 500, y: 0, scale: 100, rotation: 0 },
  { itemId: "ball-gold", x: 303, y: 480, scale: 115, rotation: -6 },
  { itemId: "deer-gold", x: 730, y: 665, scale: 130, rotation: 9 },
  { itemId: "snow-globe", x: 465, y: 830, scale: 110, rotation: 0 },
]} />);
