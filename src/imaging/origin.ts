import type { Point } from "./geometry";
import type { RGBAImage } from "./raster";

/** Where a point of an image (0–1 both ways) came from in the original photo (0–1 both ways). */
type Origin = (u: number, v: number) => Point;

export const GEOMETRY_GRID = 33;

const origins = new WeakMap<RGBAImage, Origin>();

export function asOriginal(image: RGBAImage) {
  origins.set(image, (u, v) => ({ x: u, y: v }));
  return image;
}

/** Records that `to` was cut or warped out of `from`; `at` gives the point of `from` behind each point of `to`. */
export function derive(from: RGBAImage, to: RGBAImage, at: Origin) {
  const origin = origins.get(from);
  if (origin) origins.set(to, (u, v) => {
    const p = at(u, v);
    return origin(p.x, p.y);
  });
  return to;
}

export const sameFrame = (from: RGBAImage, to: RGBAImage) => derive(from, to, (u, v) => ({ x: u, y: v }));

/** Where an image's own corners lie in the original photo (0–1 both ways), or null if any step lost track. */
export function cornersInPhoto(image: RGBAImage) {
  const origin = origins.get(image);
  return origin ? [origin(0, 0), origin(1, 0), origin(1, 1), origin(0, 1)] : null;
}

/** The image's footprint in the original photo as a grid of x,y pairs, or null if any step lost track. */
export function sampleOrigin(image: RGBAImage) {
  const origin = origins.get(image);
  if (!origin) return null;
  const points: number[] = [];
  for (let j = 0; j < GEOMETRY_GRID; j++) {
    for (let i = 0; i < GEOMETRY_GRID; i++) {
      const p = origin(i / (GEOMETRY_GRID - 1), j / (GEOMETRY_GRID - 1));
      points.push(Math.round(p.x * 1e5) / 1e5, Math.round(p.y * 1e5) / 1e5);
    }
  }
  return points.every(Number.isFinite) ? points : null;
}
