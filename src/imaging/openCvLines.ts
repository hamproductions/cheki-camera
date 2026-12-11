import { lineIntersection, maxAngleDeviation, orderQuad, polygonArea, Quad, quadSides } from "./geometry";

type Line = { p: { x: number; y: number }; d: { x: number; y: number }; length: number };
type LinesMat = { data32S: Int32Array; delete(): void };
type Runtime = {
  Mat: new () => LinesMat;
  HoughLinesP(source: unknown, lines: LinesMat, rho: number, theta: number, threshold: number, minLength: number, maxGap: number): void;
};

export function houghQuads(cv: Runtime, edges: unknown, width: number, height: number): Quad[] {
  const matrix = new cv.Mat();
  try {
    cv.HoughLinesP(edges, matrix, 1, Math.PI / 180, 25, 30, 10);
    return quadsFromSegments(matrix.data32S, width, height);
  } finally {
    matrix.delete();
  }
}

export function quadsFromSegments(segments: Int32Array, width: number, height: number): Quad[] {
    const lines: Line[] = [];
    for (let i = 0; i < segments.length; i += 4) {
      const [x, y, endX, endY] = segments.subarray(i, i + 4);
      const length = Math.hypot(endX - x, endY - y);
      if (length) lines.push({ p: { x, y }, d: { x: (endX - x) / length, y: (endY - y) / length }, length });
    }
    const ranked: Line[] = [];
    for (const line of lines.sort((a, b) => b.length - a.length)) {
      const duplicate = ranked.some((other) => Math.abs(line.d.x * other.d.x + line.d.y * other.d.y) > .998 && Math.abs((line.p.x - other.p.x) * other.d.y - (line.p.y - other.p.y) * other.d.x) < 4);
      if (!duplicate) ranked.push(line);
      if (ranked.length === 96) break;
    }
    const pairs: [Line, Line][] = [];
    for (let i = 0; i < ranked.length; i++) for (let j = i + 1; j < ranked.length; j++) {
      const a = ranked[i], b = ranked[j];
      const parallel = Math.abs(a.d.x * b.d.x + a.d.y * b.d.y);
      const gap = Math.abs((b.p.x - a.p.x) * a.d.y - (b.p.y - a.p.y) * a.d.x);
      if (parallel > .94 && gap > 30 && gap < Math.min(width, height) * .65) pairs.push([a, b]);
    }
    const candidates: { quad: Quad; score: number }[] = [];
    for (let i = 0; i < pairs.length; i++) for (let j = i + 1; j < pairs.length; j++) {
      const [a, b] = pairs[i], [c, d] = pairs[j];
      if (Math.abs(a.d.x * c.d.x + a.d.y * c.d.y) > .4) continue;
      const points = [lineIntersection(a, c), lineIntersection(a, d), lineIntersection(b, d), lineIntersection(b, c)];
      if (points.some((p) => !p || p.x < 0 || p.y < 0 || p.x >= width || p.y >= height)) continue;
      const quad = orderQuad(points as Quad), area = polygonArea(quad) / (width * height);
      if (area < .005 || area > .5 || maxAngleDeviation(quad) > 25) continue;
      const side = quadSides(quad), w = (side.top + side.bottom) / 2, h = (side.left + side.right) / 2;
      const aspectError = Math.abs(Math.log(Math.min(w, h) / Math.max(w, h) / (54 / 86)));
      if (aspectError > .25) continue;
      const coverage = [a, d, b, c].map((line, edge) => {
        const start = points[edge]!, end = points[(edge + 1) % 4]!;
        const t0 = (start.x - line.p.x) * line.d.x + (start.y - line.p.y) * line.d.y;
        const t1 = (end.x - line.p.x) * line.d.x + (end.y - line.p.y) * line.d.y;
        return Math.max(0, Math.min(line.length, Math.max(t0, t1)) - Math.max(0, Math.min(t0, t1))) / Math.max(1, Math.abs(t1 - t0));
      });
      if (Math.min(...coverage) < .3) continue;
      candidates.push({ quad, score: coverage.reduce((sum, value) => sum + value, 0) / 4 * Math.exp(-((aspectError / .2) ** 2)) });
    }
    return candidates.sort((a, b) => b.score - a.score).slice(0, 2000).map((candidate) => candidate.quad);
}
