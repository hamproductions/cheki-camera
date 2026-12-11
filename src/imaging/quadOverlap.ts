import { Point, polygonArea, Quad } from "./geometry";

export function quadContains(outer: Quad, inner: Quad): boolean {
  const tolerance = Math.sqrt(polygonArea(outer)) * .03;
  return inner.every((point) => outer.every((start, i) => {
    const end = outer[(i + 1) % 4];
    return (end.x - start.x) * (point.y - start.y) - (end.y - start.y) * (point.x - start.x) >= -tolerance * Math.hypot(end.x - start.x, end.y - start.y);
  }));
}

export function quadOverlap(a: Quad, b: Quad): number {
  let intersection: Point[] = [...a];
  const cross = (start: Point, end: Point, point: Point) => (end.x - start.x) * (point.y - start.y) - (end.y - start.y) * (point.x - start.x);
  for (let edge = 0; edge < 4; edge++) {
    const start = b[edge], end = b[(edge + 1) % 4];
    const input = intersection;
    intersection = [];
    for (let i = 0; i < input.length; i++) {
      const previous = input[(i + input.length - 1) % input.length], current = input[i];
      const before = cross(start, end, previous), after = cross(start, end, current);
      if ((before >= 0) !== (after >= 0)) {
        const t = before / (before - after);
        intersection.push({ x: previous.x + (current.x - previous.x) * t, y: previous.y + (current.y - previous.y) * t });
      }
      if (after >= 0) intersection.push(current);
    }
  }
  const area = intersection.length >= 3 ? polygonArea(intersection) : 0;
  return area / Math.max(1, polygonArea(a) + polygonArea(b) - area);
}
