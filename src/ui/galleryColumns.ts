import { $ } from "./dom";
import { onPinch } from "./pinch";

const KEY = "cheki-gallery-columns";
const MIN = 2;
const WIDE = 700;
const STEP_OUT = 1.25;

const stored = () => {
  try {
    return Number(localStorage.getItem(KEY));
  } catch {
    return 0;
  }
};

export function setUpGalleryColumns() {
  const grid = $("photos-grid");
  let spread = 1;

  const apply = (columns: number) => { grid.style.gridTemplateColumns = `repeat(${columns}, minmax(0, 1fr))`; };

  const limit = (columns: number) => Math.min(innerWidth >= WIDE ? 8 : 5, Math.max(MIN, columns));
  const restore = () => { if (stored() >= MIN) apply(limit(stored())); };

  const step = (change: number) => {
    const current = getComputedStyle(grid).gridTemplateColumns.split(" ").length;
    const columns = limit(current + change);
    apply(columns);
    try {
      localStorage.setItem(KEY, String(columns));
    } catch (error) {
      console.warn("Could not save the gallery layout", error);
    }
  };

  restore();
  window.addEventListener("resize", restore);
  onPinch($("gallery-body"), (ratio) => {
    spread *= ratio;
    if (spread < STEP_OUT && spread > 1 / STEP_OUT) return;
    step(spread > 1 ? -1 : 1);
    spread = 1;
  }, () => { spread = 1; });
}
