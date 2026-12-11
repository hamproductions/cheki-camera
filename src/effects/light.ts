import type { Rect } from "../imaging/innerPhoto";
import { bevel, fresnel } from "./material";

export type FoilLight = { x: number; y: number };
export type GradientStops = [offset: number, color: string][];

export const REST_LIGHT: FoilLight = { x: 0.32, y: 0.28 };

export const GLOSS_STOPS: GradientStops = [
  [0, "rgba(255,255,255,0.46)"],
  [0.08, "rgba(255,255,255,0.25)"],
  [0.3, "rgba(255,255,255,0.08)"],
  [0.6, "rgba(255,255,255,0)"]
];

export const SPECULAR_STOPS: GradientStops = [
  [0, "rgba(255,255,255,0.8)"],
  [0.07, "rgba(255,255,255,0.55)"],
  [0.16, "rgba(255,255,255,0.14)"],
  [0.28, "rgba(255,255,255,0)"]
];

const TILT_DEG = 16;
const FOLLOW = { stiffness: 700, damping: 53 };
const RELEASE = { stiffness: 170, damping: 14 };
const SETTLED = 0.0005;

export const lightRadius = (width: number, height: number) => Math.hypot(Math.max(REST_LIGHT.x, 1 - REST_LIGHT.x) * width, Math.max(REST_LIGHT.y, 1 - REST_LIGHT.y) * height);

export function attachTilt(stage: HTMLElement, restX: number, restY: number) {
  const abort = new AbortController();
  const options = { signal: abort.signal };
  const card = stage.querySelector<HTMLElement>(".foil-card")!;
  const lights = Array.from(stage.querySelectorAll<HTMLElement>(".foil-light"));
  const textures = Array.from(stage.querySelectorAll<HTMLElement>(".foil-layer")).map((node) => ({ node, drift: Number(node.dataset.drift) }));
  const coats = Array.from(stage.querySelectorAll<HTMLElement>(".foil-gloss"));
  const rim = stage.querySelector<HTMLElement>(".foil-bevel");
  const window: Rect | null = rim && JSON.parse(rim.dataset.window!);
  const edges = rim ? Array.from(rim.children as HTMLCollectionOf<HTMLElement>) : [];
  const still = matchMedia("(prefers-reduced-motion: reduce)");
  const rest = { x: restX, y: restY };
  let target = rest;
  let at = { ...rest };
  let speed = { x: 0, y: 0 };
  let pointer: number | null = null;
  let frame = 0;
  let last = 0;

  const lean = (value: number, from: number) => (value < from ? (value - from) / from : (value - from) / (1 - from)) * TILT_DEG;
  const paint = () => {
    const { x, y } = at;
    card.style.transform = still.matches ? "" : `rotateY(${lean(x, rest.x)}deg) rotateX(${-lean(y, rest.y)}deg)`;
    for (const light of lights) light.style.transform = `translate(${(x - 0.5) / 3 * 100}%, ${(y - 0.5) / 3 * 100}%)`;
    for (const { node, drift } of textures) node.style.transform = `translate(${(x - 0.5) * drift}%, ${(y - 0.5) * drift}%)`;
    const grazing = still.matches ? 0 : Math.max(Math.abs(lean(x, rest.x)), Math.abs(lean(y, rest.y))) / TILT_DEG;
    for (const coat of coats) coat.style.opacity = String(fresnel(grazing));
    if (window) {
      const faces = new Map(bevel(window, at).map((face) => [face.edge, face]));
      for (const edge of edges) edge.style.opacity = String(faces.get(edge.dataset.edge as never)![edge.dataset.tone === "rim" ? "rim" : "shadow"]);
    }
  };

  const step = (now: number) => {
    const dt = Math.min(0.032, (now - (last || now - 16)) / 1000);
    last = now;
    const { stiffness, damping } = pointer === null ? RELEASE : FOLLOW;
    for (const axis of ["x", "y"] as const) {
      speed[axis] += ((target[axis] - at[axis]) * stiffness - speed[axis] * damping) * dt;
      at[axis] += speed[axis] * dt;
    }
    paint();
    const moving = Math.abs(target.x - at.x) + Math.abs(target.y - at.y) + (Math.abs(speed.x) + Math.abs(speed.y)) * 0.016 > SETTLED;
    if (moving) frame = requestAnimationFrame(step);
    else {
      at = { ...target };
      speed = { x: 0, y: 0 };
      frame = 0;
      last = 0;
      paint();
    }
  };

  const aim = (next: FoilLight) => {
    target = next;
    if (still.matches) {
      at = { ...next };
      return paint();
    }
    frame ||= requestAnimationFrame(step);
  };

  const follow = (event: PointerEvent) => {
    const box = card.getBoundingClientRect();
    aim({ x: Math.min(1, Math.max(0, (event.clientX - box.left) / box.width)), y: Math.min(1, Math.max(0, (event.clientY - box.top) / box.height)) });
  };

  const release = () => {
    pointer = null;
    delete stage.dataset.active;
    aim(rest);
  };

  stage.addEventListener("pointerdown", (event) => {
    if (!event.isPrimary || stage.closest("[data-zoomed]")) return;
    pointer = event.pointerId;
    stage.setPointerCapture(event.pointerId);
    stage.dataset.active = "";
    follow(event);
  }, options);
  stage.addEventListener("pointermove", (event) => {
    if (!event.isPrimary || stage.closest("[data-zoomed]")) return;
    if (pointer === null && event.pointerType !== "mouse") return;
    follow(event);
  }, options);
  for (const type of ["pointerup", "pointercancel"] as const) stage.addEventListener(type, (event) => {
    if (event.pointerId !== pointer) return;
    if (event.pointerType === "mouse" && type === "pointerup") pointer = null;
    else release();
  }, options);
  stage.addEventListener("pointerleave", () => { if (pointer === null) release(); }, options);
  stage.addEventListener("blur", release, options);
  stage.addEventListener("zoomtakeover", release, options);

  stage.addEventListener("keydown", (event) => {
    const dx = event.key === "ArrowRight" ? 0.1 : event.key === "ArrowLeft" ? -0.1 : 0;
    const dy = event.key === "ArrowDown" ? 0.1 : event.key === "ArrowUp" ? -0.1 : 0;
    if (!dx && !dy && event.key !== "Escape") return;
    event.preventDefault();
    aim(event.key === "Escape" ? rest : { x: Math.min(1, Math.max(0, target.x + dx)), y: Math.min(1, Math.max(0, target.y + dy)) });
  }, options);

  const size = new ResizeObserver(() => stage.style.setProperty("--light-r", `${lightRadius(card.offsetWidth, card.offsetHeight)}px`));
  size.observe(card);
  paint();

  return () => {
    abort.abort();
    size.disconnect();
    cancelAnimationFrame(frame);
  };
}
