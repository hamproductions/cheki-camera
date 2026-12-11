import type { Quad } from "../imaging/geometry";
import { quadOverlap } from "../imaging/quadOverlap";
import type { Format, Size } from "../types";
import { $ } from "./dom";
import { createPrintOutlines } from "./printOutlines";

const SAME_PRINT = 0.5;
const HOLD_MS = 1500;

export type Picked = { quads: Quad[]; frame: Size; format?: Format };

export function createLivePicker(onCapture: (picked: Picked) => void) {
  const bar = $("live-pick");
  const use = $<HTMLButtonElement>("live-use");
  const all = $<HTMLButtonElement>("live-all");
  let prints: Quad[] = [];
  let selected: Quad[] = [];
  let frame: Size = { width: 0, height: 0 };
  let format: Format | undefined;
  let seenAt = 0;

  const same = (a: Quad, b: Quad) => quadOverlap(a, b) >= SAME_PRINT;
  const isSelected = (print: Quad) => selected.some((other) => same(print, other));
  const outlines = createPrintOutlines($<SVGGElement>("live-prints"), (print) => {
    selected = isSelected(print) ? selected.filter((other) => !same(print, other)) : [...selected, print];
    render();
  });

  function render() {
    const active = prints.length > 1;
    const chosen = prints.filter(isSelected);
    bar.hidden = !active;
    $("live-overlay").classList.toggle("multi", active);
    outlines.show(active ? prints : [], isSelected);
    use.textContent = `Use selected (${chosen.length})`;
    use.disabled = !chosen.length;
    all.textContent = `Extract all (${prints.length})`;
  }

  use.addEventListener("click", () => onCapture({ quads: prints.filter(isSelected), frame, format }));
  all.addEventListener("click", () => onCapture({ quads: prints, frame, format }));

  return {
    update: (found: Quad[], size: Size, detected?: Format) => {
      const now = performance.now();
      if (found.length < 2 && now - seenAt < HOLD_MS) return;
      if (found.length > 1) seenAt = now;
      prints = found.length > 1 ? found : [];
      selected = prints.filter(isSelected);
      frame = size;
      format = detected;
      render();
    },
    clear: () => {
      prints = selected = [];
      seenAt = 0;
      render();
    }
  };
}
