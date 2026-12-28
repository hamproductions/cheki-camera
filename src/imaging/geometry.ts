export type Point = { x: number; y: number };
/** Corners in order: top-left, top-right, bottom-right, bottom-left. */
export type Quad = [Point, Point, Point, Point];

export function polygonArea(pts: Point[]): number {
  let a = 0;
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i];
    const q = pts[(i + 1) % pts.length];
    a += p.x * q.y - q.x * p.y;
  }
  return Math.abs(a) / 2;
}

export function dist(a: Point, b: Point): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

/** Andrew's monotone chain. Returns hull in counter-clockwise order (y-down screen: clockwise). */
export function convexHull(points: Point[]): Point[] {
  const pts = points
    .slice()
    .sort((a, b) => (a.x === b.x ? a.y - b.y : a.x - b.x));
  if (pts.length < 3) return pts;
  const cross = (o: Point, a: Point, b: Point) =>
    (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);
  const lower: Point[] = [];
  for (const p of pts) {
    while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], p) <= 0) lower.pop();
    lower.push(p);
  }
  const upper: Point[] = [];
  for (let i = pts.length - 1; i >= 0; i--) {
    const p = pts[i];
    while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], p) <= 0) upper.pop();
    upper.push(p);
  }
  lower.pop();
  upper.pop();
  return lower.concat(upper);
}

type Line = { p: Point; d: Point };

export function lineIntersection(a: Line, b: Line): Point | null {
  const den = a.d.x * b.d.y - a.d.y * b.d.x;
  if (Math.abs(den) < 1e-9) return null;
  const t = ((b.p.x - a.p.x) * b.d.y - (b.p.y - a.p.y) * b.d.x) / den;
  return { x: a.p.x + a.d.x * t, y: a.p.y + a.d.y * t };
}

/**
 * Reduce a convex polygon to four vertices by repeatedly removing the edge
 * whose neighbouring edges, when extended, add the least area. This keeps
 * true corners instead of the clipped ones a plain vertex-drop would give.
 */
export function reduceToQuad(hull: Point[]): Point[] | null {
  let poly = hull.slice();
  if (poly.length < 4) return null;
  while (poly.length > 4) {
    const n = poly.length;
    let best = -1;
    let bestAdd = Infinity;
    let bestPt: Point | null = null;
    for (let i = 0; i < n; i++) {
      const p0 = poly[(i - 1 + n) % n];
      const p1 = poly[i];
      const p2 = poly[(i + 1) % n];
      const p3 = poly[(i + 2) % n];
      const x = lineIntersection(
        { p: p0, d: { x: p1.x - p0.x, y: p1.y - p0.y } },
        { p: p3, d: { x: p2.x - p3.x, y: p2.y - p3.y } }
      );
      if (!x) continue;
      const add = polygonArea([p1, x, p2]);
      if (add < bestAdd) {
        bestAdd = add;
        best = i;
        bestPt = x;
      }
    }
    if (best < 0 || !bestPt) return null;
    const next: Point[] = [];
    for (let k = 0; k < n; k++) {
      if (k === best) next.push(bestPt);
      else if (k === (best + 1) % n) continue;
      else next.push(poly[k]);
    }
    poly = next;
  }
  return poly;
}

/** Orders four points as TL, TR, BR, BL (screen coordinates, y down). */
export function orderQuad(pts: Point[]): Quad {
  const cx = pts.reduce((s, p) => s + p.x, 0) / pts.length;
  const cy = pts.reduce((s, p) => s + p.y, 0) / pts.length;
  const sorted = pts
    .slice()
    .sort((a, b) => Math.atan2(a.y - cy, a.x - cx) - Math.atan2(b.y - cy, b.x - cx));
  // Clockwise on screen starting from the angle closest to the top-left diagonal.
  let start = 0;
  let bestScore = Infinity;
  sorted.forEach((p, i) => {
    const s = p.x + p.y;
    if (s < bestScore) {
      bestScore = s;
      start = i;
    }
  });
  const r = [0, 1, 2, 3].map((k) => sorted[(start + k) % 4]);
  return r as Quad;
}

/** Total-least-squares line through points, with iterative outlier trimming. */
export function fitLine(points: Point[], iterations = 3): Line | null {
  let pts = points;
  let line: Line | null = null;
  for (let it = 0; it < iterations; it++) {
    if (pts.length < 2) break;
    let mx = 0;
    let my = 0;
    for (const p of pts) {
      mx += p.x;
      my += p.y;
    }
    mx /= pts.length;
    my /= pts.length;
    let sxx = 0;
    let syy = 0;
    let sxy = 0;
    for (const p of pts) {
      const dx = p.x - mx;
      const dy = p.y - my;
      sxx += dx * dx;
      syy += dy * dy;
      sxy += dx * dy;
    }
    const theta = 0.5 * Math.atan2(2 * sxy, sxx - syy);
    line = { p: { x: mx, y: my }, d: { x: Math.cos(theta), y: Math.sin(theta) } };
    const res = pts.map((p) => Math.abs((p.x - mx) * -line!.d.y + (p.y - my) * line!.d.x));
    const sorted = res.slice().sort((a, b) => a - b);
    const cut = Math.max(1.5, sorted[Math.floor(sorted.length * 0.5)] * 2.5);
    const kept = pts.filter((_, i) => res[i] <= cut);
    if (kept.length === pts.length || kept.length < 8) break;
    pts = kept;
  }
  return line;
}

/** Solves A x = b for small dense systems (Gaussian elimination with pivoting). */
function solve(A: number[][], b: number[]): number[] | null {
  const n = b.length;
  const M = A.map((row, i) => [...row, b[i]]);
  for (let c = 0; c < n; c++) {
    let piv = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(M[r][c]) > Math.abs(M[piv][c])) piv = r;
    if (Math.abs(M[piv][c]) < 1e-12) return null;
    [M[c], M[piv]] = [M[piv], M[c]];
    for (let r = c + 1; r < n; r++) {
      const f = M[r][c] / M[c][c];
      for (let k = c; k <= n; k++) M[r][k] -= f * M[c][k];
    }
  }
  const x = new Array<number>(n).fill(0);
  for (let r = n - 1; r >= 0; r--) {
    let s = M[r][n];
    for (let k = r + 1; k < n; k++) s -= M[r][k] * x[k];
    x[r] = s / M[r][r];
  }
  return x;
}

/** Homography (3x3, row-major, h22 = 1) mapping each src[i] to dst[i]. */
export function homography(src: Point[], dst: Point[]): number[] | null {
  const A: number[][] = [];
  const b: number[] = [];
  for (let i = 0; i < 4; i++) {
    const { x, y } = src[i];
    const { x: u, y: v } = dst[i];
    A.push([x, y, 1, 0, 0, 0, -u * x, -u * y]);
    b.push(u);
    A.push([0, 0, 0, x, y, 1, -v * x, -v * y]);
    b.push(v);
  }
  const h = solve(A, b);
  return h ? [...h, 1] : null;
}

export function applyHomography(h: number[], p: Point): Point {
  const w = h[6] * p.x + h[7] * p.y + h[8];
  return {
    x: (h[0] * p.x + h[1] * p.y + h[2]) / w,
    y: (h[3] * p.x + h[4] * p.y + h[5]) / w
  };
}

export function quadSides(q: Quad) {
  return {
    top: dist(q[0], q[1]),
    right: dist(q[1], q[2]),
    bottom: dist(q[2], q[3]),
    left: dist(q[3], q[0])
  };
}

/** Largest deviation (degrees) of any interior corner from 90°. */
export function maxAngleDeviation(q: Quad): number {
  let worst = 0;
  for (let i = 0; i < 4; i++) {
    const a = q[(i + 3) % 4];
    const b = q[i];
    const c = q[(i + 1) % 4];
    const v1 = { x: a.x - b.x, y: a.y - b.y };
    const v2 = { x: c.x - b.x, y: c.y - b.y };
    const cos =
      (v1.x * v2.x + v1.y * v2.y) / (Math.hypot(v1.x, v1.y) * Math.hypot(v2.x, v2.y) || 1);
    const deg = (Math.acos(Math.max(-1, Math.min(1, cos))) * 180) / Math.PI;
    worst = Math.max(worst, Math.abs(deg - 90));
  }
  return worst;
}

export function isConvexQuad(q: Quad): boolean {
  let sign = 0;
  for (let i = 0; i < 4; i++) {
    const a = q[i];
    const b = q[(i + 1) % 4];
    const c = q[(i + 2) % 4];
    const z = (b.x - a.x) * (c.y - b.y) - (b.y - a.y) * (c.x - b.x);
    if (Math.abs(z) < 1e-9) return false;
    const s = z > 0 ? 1 : -1;
    if (sign === 0) sign = s;
    else if (s !== sign) return false;
  }
  return true;
}

/** Focal lengths, as multiples of the frame's long side: the range a solved value is trusted in, and a phone's typical one. */
const MIN_FOCAL = 0.6;
const MAX_FOCAL = 2.5;
const PHONE_FOCAL = 0.85;
/** Below this foreshortening on either axis the focal length can't be solved from the corners. */
const MIN_FORESHORTENING = 0.01;

/** The rectangle that a quad shows in perspective: its two sides per unit of distance, and the camera's focal length if the quad tells it. */
function rectangleOf(q: Quad, frame: { width: number; height: number }) {
  const centered = (p: Point) => [p.x - frame.width / 2, p.y - frame.height / 2, 1];
  const cross = (a: number[], b: number[]) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  const dot = (a: number[], b: number[]) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const m1 = centered(q[0]), m2 = centered(q[1]), m3 = centered(q[3]), m4 = centered(q[2]);
  const k2 = dot(cross(m1, m4), m3) / dot(cross(m2, m4), m3), k3 = dot(cross(m1, m4), m2) / dot(cross(m3, m4), m2);
  const n2 = m2.map((value, i) => k2 * value - m1[i]), n3 = m3.map((value, i) => k3 * value - m1[i]);
  const planar2 = n2[0] * n2[0] + n2[1] * n2[1], planar3 = n3[0] * n3[0] + n3[1] * n3[1];
  if (![k2, k3].every(Number.isFinite) || planar2 < 1e-12 || planar3 < 1e-12) return null;
  const reach = Math.max(frame.width, frame.height), solved = -(n2[0] * n3[0] + n2[1] * n3[1]) / (n2[2] * n3[2]);
  const trusted = Math.min(Math.abs(n2[2]), Math.abs(n3[2])) > MIN_FORESHORTENING && solved >= (MIN_FOCAL * reach) ** 2 && solved <= (MAX_FOCAL * reach) ** 2;
  return { n2, n3, planar2, planar3, focalSquared: trusted ? solved : (PHONE_FOCAL * reach) ** 2 };
}

export function quadAspect(q: Quad, frame?: { width: number; height: number }): number {
  const sides = quadSides(q);
  const observed = (sides.top + sides.bottom) / Math.max(1e-9, sides.left + sides.right);
  const flat = frame && rectangleOf(q, frame);
  if (!flat) return observed;
  const { n2, n3, planar2, planar3, focalSquared } = flat;
  return Math.sqrt((planar2 / focalSquared + n2[2] * n2[2]) / (planar3 / focalSquared + n3[2] * n3[2]));
}

/** How far the corner of the rectangle that a quad shows is from a right angle, as the cosine. A quad with one wrong side can't be a rectangle seen by any likely camera. */
export function quadSkew(q: Quad, frame: { width: number; height: number }): number {
  const flat = rectangleOf(q, frame);
  if (!flat) return 1;
  const { n2, n3, planar2, planar3, focalSquared } = flat;
  return Math.abs((n2[0] * n3[0] + n2[1] * n3[1]) / focalSquared + n2[2] * n3[2]) / Math.sqrt((planar2 / focalSquared + n2[2] * n2[2]) * (planar3 / focalSquared + n3[2] * n3[2]));
}
