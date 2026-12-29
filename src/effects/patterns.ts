import { createCanvas } from "./canvas";
import { GradientStops } from "./light";

export const FOIL_PATTERNS = ["none", "metallic", "rainbow", "galaxy", "prism", "etched"] as const;
export type FoilPattern = (typeof FOIL_PATTERNS)[number];

export type FoilBlend = "screen" | "hard-light";
export type FoilLayer = { texture: HTMLCanvasElement; blend: FoilBlend; opacity: number; shift: number };

export const TEXTURE_SCALE = 2;

const TEXTURE_SIDE = 1024;

const REFLECTION: GradientStops = [
  [0, "#808080"],
  [0.18, "#a0a0a0"],
  [0.34, "#404040"],
  [0.47, "#585858"],
  [0.5, "#e4e4e4"],
  [0.57, "#c8c8c8"],
  [0.6, "#4c4c4c"],
  [0.75, "#808080"],
  [1, "#808080"]
];

const GLINT: GradientStops = [
  [0, "rgba(255,255,255,0)"],
  [0.45, "rgba(255,255,255,0)"],
  [0.49, "rgba(255,255,255,0.95)"],
  [0.52, "rgba(255,255,255,0.8)"],
  [0.56, "rgba(255,255,255,0)"],
  [1, "rgba(255,255,255,0)"]
];

const SHEEN: GradientStops = [
  [0, "rgba(255,255,255,0)"],
  [0.44, "rgba(255,255,255,0)"],
  [0.47, "rgba(255,255,255,0.49)"],
  [0.5, "rgba(255,255,255,0.62)"],
  [0.53, "rgba(255,255,255,0.49)"],
  [0.56, "rgba(255,255,255,0)"],
  [1, "rgba(255,255,255,0)"]
];

const WASH: GradientStops = [
  [0, "rgba(255,255,255,0.15)"],
  [0.35, "rgba(255,255,255,0.06)"],
  [0.6, "rgba(255,255,255,0)"],
  [1, "rgba(255,255,255,0)"]
];

const drawn = new Map<string, HTMLCanvasElement>();
/** Four for each of the last shapes. */
const KEPT_TEXTURES = 16;

/** Prints of the same shape share their textures, since drawing them takes longer than anything else about a preview. */
function stripes(aspect: number, angle: number, repeats: number, period: GradientStops) {
  const key = `${aspect}|${angle}|${repeats}`, known = drawn.get(key) ?? drawStripes(aspect, angle, repeats, period);
  drawn.delete(key);
  drawn.set(key, known);
  for (const old of drawn.keys()) if (drawn.size > KEPT_TEXTURES) drawn.delete(old);
  return known;
}

function drawStripes(aspect: number, angle: number, repeats: number, period: GradientStops) {
  const { canvas, context } = createCanvas(Math.min(TEXTURE_SIDE, TEXTURE_SIDE * aspect), Math.min(TEXTURE_SIDE, TEXTURE_SIDE / aspect));
  const { width, height } = canvas;
  const x = Math.cos(angle), y = Math.sin(angle);
  const reach = Math.abs(width * x) + Math.abs(height * y);
  const gradient = context.createLinearGradient(
    width / 2 - (x * reach) / 2, height / 2 - (y * reach) / 2,
    width / 2 + (x * reach) / 2, height / 2 + (y * reach) / 2
  );
  for (let i = 0; i < repeats; i++) {
    for (const [offset, color] of period) gradient.addColorStop((i + offset) / repeats, color);
  }
  context.fillStyle = gradient;
  context.fillRect(0, 0, width, height);
  return canvas;
}

export const glossReflection = (aspect: number) => stripes(aspect, 0.55, 1, SHEEN);
export const glossWash = (aspect: number) => stripes(aspect, 0.8, 1, WASH);

export const metallicLayers = (aspect: number): FoilLayer[] => [
  { texture: stripes(aspect, 0.75, 9, REFLECTION), blend: "hard-light", opacity: 0.85, shift: 0.8 },
  { texture: stripes(aspect, 0.55, 4, GLINT), blend: "screen", opacity: 0.75, shift: -1 }
];
