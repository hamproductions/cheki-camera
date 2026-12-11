import type { Rect } from "../imaging/innerPhoto";
import type { FoilLight, GradientStops } from "./light";

export const EDGES = ["top", "right", "bottom", "left"] as const;
export type Edge = (typeof EDGES)[number];

const NORMALS: Record<Edge, [number, number]> = { top: [0, 1], right: [-1, 0], bottom: [0, -1], left: [1, 0] };

export const FRESNEL_REST = 0.65;
export const RIM_ALPHA = 0.75;
export const STEP_SHADOW_ALPHA = 0.32;

export const SATIN_STOPS: GradientStops = [
  [0, "rgba(255,255,255,0.16)"],
  [0.2, "rgba(255,255,255,0.1)"],
  [0.5, "rgba(255,255,255,0.04)"],
  [0.9, "rgba(255,255,255,0)"]
];

export const hasFrame = (window: Rect) => window.w < 1 || window.h < 1;

export const fresnel = (tilt: number) => FRESNEL_REST + (1 - FRESNEL_REST) * Math.min(1, Math.max(0, tilt));

export function bevel(window: Rect, light: FoilLight) {
  const vx = (light.x - window.x - window.w / 2) / (window.w / 2);
  const vy = (light.y - window.y - window.h / 2) / (window.h / 2);
  const reach = Math.max(1, Math.hypot(vx, vy));
  return EDGES.map((edge) => {
    const [nx, ny] = NORMALS[edge];
    const facing = (nx * vx + ny * vy) / reach;
    return { edge, rim: Math.max(0, facing), shadow: Math.max(0, -facing) };
  });
}
