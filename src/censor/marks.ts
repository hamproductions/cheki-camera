import { GEOMETRY_GRID } from "../imaging/origin";
import type { Mark } from "./types";

type Spot = { u: number; v: number };

const LAST = GEOMETRY_GRID - 1;
const node = (geometry: number[], i: number, j: number): Spot => ({ u: geometry[(j * GEOMETRY_GRID + i) * 2], v: geometry[(j * GEOMETRY_GRID + i) * 2 + 1] });

/** Where a spot of the crop (0-1 each way) falls in the original photo. */
function toScene(geometry: number[], { u, v }: Spot): Spot {
  const gx = Math.min(LAST, Math.max(0, u * LAST)), gy = Math.min(LAST, Math.max(0, v * LAST));
  const i = Math.min(LAST - 1, Math.floor(gx)), j = Math.min(LAST - 1, Math.floor(gy));
  const fx = gx - i, fy = gy - j;
  const a = node(geometry, i, j), b = node(geometry, i + 1, j), c = node(geometry, i, j + 1), d = node(geometry, i + 1, j + 1);
  const mix = (key: "u" | "v") => (a[key] * (1 - fx) + b[key] * fx) * (1 - fy) + (c[key] * (1 - fx) + d[key] * fx) * fy;
  return { u: mix("u"), v: mix("v") };
}

/** Where a spot of the original photo falls in the crop, or null when the crop does not show it. */
function toCrop(geometry: number[], spot: Spot): Spot | null {
  const inside = (a: Spot, b: Spot, c: Spot) => {
    const area = (b.v - c.v) * (a.u - c.u) + (c.u - b.u) * (a.v - c.v);
    if (!area) return null;
    const wa = ((b.v - c.v) * (spot.u - c.u) + (c.u - b.u) * (spot.v - c.v)) / area;
    const wb = ((c.v - a.v) * (spot.u - c.u) + (a.u - c.u) * (spot.v - c.v)) / area;
    const wc = 1 - wa - wb;
    return wa < 0 || wb < 0 || wc < 0 ? null : [wa, wb, wc];
  };
  for (let j = 0; j < LAST; j++) {
    for (let i = 0; i < LAST; i++) {
      const corners = [[i, j], [i + 1, j], [i + 1, j + 1], [i, j + 1]];
      const [a, b, c, d] = corners.map(([x, y]) => node(geometry, x, y));
      for (const [triangle, ids] of [[[a, b, c], [0, 1, 2]], [[a, c, d], [0, 2, 3]]] as [Spot[], number[]][]) {
        const weights = inside(triangle[0], triangle[1], triangle[2]);
        if (!weights) continue;
        const at = ids.map((id, k) => ({ u: corners[id][0] / LAST, v: corners[id][1] / LAST, w: weights[k] }));
        return { u: at.reduce((sum, p) => sum + p.u * p.w, 0), v: at.reduce((sum, p) => sum + p.v * p.w, 0) };
      }
    }
  }
  return null;
}

/** Moves the emoji circles from one crop of a photo onto another. A circle the new crop does not show is dropped. */
export function carryMarks(marks: Mark[], from: number[], to: number[], before: { width: number; height: number }, after: { width: number; height: number }): Mark[] {
  const beforeLong = Math.max(before.width, before.height), afterLong = Math.max(after.width, after.height);
  return marks.flatMap((mark) => {
    const reach = (mark.r * beforeLong) / before.width;
    const centre = toCrop(to, toScene(from, { u: mark.x, v: mark.y }));
    if (!centre) return [];
    const edges = [reach, -reach].flatMap((du) => {
      const edge = toCrop(to, toScene(from, { u: mark.x + du, v: mark.y }));
      if (!edge) return [];
      const dx = (edge.u - centre.u) * after.width, dy = (edge.v - centre.v) * after.height;
      return [{ length: Math.hypot(dx, dy), turn: Math.atan2(Math.sign(du) * dy, Math.sign(du) * dx) }];
    });
    if (!edges.length) return [];
    const a = (mark.a ?? 0) + edges[0].turn;
    return [{ x: centre.u, y: centre.v, r: Math.max(...edges.map((edge) => edge.length)) / afterLong, a: Math.atan2(Math.sin(a), Math.cos(a)) }];
  });
}
