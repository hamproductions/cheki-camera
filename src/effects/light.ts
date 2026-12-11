export type FoilLight = { x: number; y: number };
export type GradientStops = [offset: number, color: string][];

export const REST_LIGHT: FoilLight = { x: 0.32, y: 0.28 };

export const GLOSS_STOPS: GradientStops = [
  [0, "rgba(255,255,255,0.34)"],
  [0.09, "rgba(255,255,255,0.2)"],
  [0.24, "rgba(255,255,255,0.05)"],
  [0.4, "rgba(255,255,255,0)"]
];

export const SPECULAR_STOPS: GradientStops = [
  [0, "rgba(255,255,255,0.8)"],
  [0.07, "rgba(255,255,255,0.55)"],
  [0.16, "rgba(255,255,255,0.14)"],
  [0.28, "rgba(255,255,255,0)"]
];

export function attachTilt(stage: HTMLElement, restX: number, restY: number) {
  const abort = new AbortController();
  const options = { signal: abort.signal };
  stage.style.setProperty("--foil-x", String(restX));
  stage.style.setProperty("--foil-y", String(restY));

  for (const type of ["pointerdown", "pointermove"] as const) {
    stage.addEventListener(type, (event) => {
      if (!event.isPrimary || stage.closest("[data-zoomed]")) return;
      const box = stage.getBoundingClientRect();
      stage.dataset.active = "";
      stage.style.setProperty("--foil-x", String(Math.min(1, Math.max(0, (event.clientX - box.left) / box.width))));
      stage.style.setProperty("--foil-y", String(Math.min(1, Math.max(0, (event.clientY - box.top) / box.height))));
    }, options);
  }

  for (const type of ["pointerleave", "pointercancel", "blur"]) {
    stage.addEventListener(type, () => {
      delete stage.dataset.active;
      stage.style.setProperty("--foil-x", String(restX));
      stage.style.setProperty("--foil-y", String(restY));
    }, options);
  }

  stage.addEventListener("keydown", (event) => {
    const dx = event.key === "ArrowRight" ? 0.1 : event.key === "ArrowLeft" ? -0.1 : 0;
    const dy = event.key === "ArrowDown" ? 0.1 : event.key === "ArrowUp" ? -0.1 : 0;
    if (!dx && !dy && event.key !== "Escape") return;
    event.preventDefault();
    const reset = event.key === "Escape";
    const x = reset ? restX : Math.min(1, Math.max(0, Number(stage.style.getPropertyValue("--foil-x")) + dx));
    const y = reset ? restY : Math.min(1, Math.max(0, Number(stage.style.getPropertyValue("--foil-y")) + dy));
    stage.style.setProperty("--foil-x", String(x));
    stage.style.setProperty("--foil-y", String(y));
  }, options);

  return () => abort.abort();
}
