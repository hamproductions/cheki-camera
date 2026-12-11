import { Point, Quad, quadSides } from "./geometry";

export function pickPrint(point: Point, candidates: Quad[]): Quad | null {
  let best: Quad | null = null;
  let distance = Infinity;
  for (const quad of candidates) {
    const crosses = quad.map((a, i) => {
      const b = quad[(i + 1) % 4];
      return (b.x - a.x) * (point.y - a.y) - (b.y - a.y) * (point.x - a.x);
    });
    if (!crosses.every((value) => value >= 0) && !crosses.every((value) => value <= 0)) continue;
    const center = quad.reduce((sum, p) => ({ x: sum.x + p.x / 4, y: sum.y + p.y / 4 }), { x: 0, y: 0 });
    const sides = quadSides(quad);
    const short = Math.min(sides.top, sides.bottom, sides.left, sides.right);
    const next = Math.hypot(point.x - center.x, point.y - center.y) / Math.max(1, short);
    if (next < distance) { distance = next; best = quad; }
  }
  return best;
}
