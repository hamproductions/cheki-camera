import { isConvexQuad, lineIntersection, Point, Quad } from "./geometry";

const midpoint = (a: Point, b: Point) => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });
const cross = (a: Point, b: Point, p: Point) => ((b.x - a.x) * (p.y - a.y) - (b.y - a.y) * (p.x - a.x)) / Math.hypot(b.x - a.x, b.y - a.y);

export function constrainChekiQuad(outer: Quad, inner: Quad, proposed: Quad, protectedSides: boolean[]): Quad {
  if (!isConvexQuad(outer) || !isConvexQuad(inner) || !isConvexQuad(proposed)) return outer;
  const center = midpoint(midpoint(outer[0], outer[1]), midpoint(outer[2], outer[3]));
  const lines = outer.map((a, i) => {
    const b = outer[(i + 1) % 4], next = (i + 1) % 4;
    const sign = Math.sign(cross(a, b, center));
    const margin = Math.min(sign * cross(a, b, inner[i]), sign * cross(a, b, inner[next]));
    const moved = Math.min(sign * cross(proposed[i], proposed[next], inner[i]), sign * cross(proposed[i], proposed[next], inner[next]));
    const keep = protectedSides[i] && margin > 0 && moved < margin * 0.5;
    const p = keep ? a : proposed[i], q = keep ? b : proposed[next];
    return { p, d: { x: q.x - p.x, y: q.y - p.y } };
  });
  const result = lines.map((line, i) => lineIntersection(lines[(i + 3) % 4], line) ?? outer[i]) as Quad;
  return result.every(({ x, y }) => Number.isFinite(x) && Number.isFinite(y)) && isConvexQuad(result) ? result : outer;
}

