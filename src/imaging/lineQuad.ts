import { isConvexQuad, lineIntersection, maxAngleDeviation, orderQuad, Point, polygonArea, Quad, quadSides } from "./geometry";
import { matchProfile } from "./profiles";
import { downscale, RGBAImage } from "./raster";

const WORK_SIDE = 640;
const THETA_BINS = 360;
const VOTE_SPREAD = 6;
const MAX_LINES = 64;
const PARALLEL_TOL_DEG = 12;
const SEARCH_PX = 3;
const NORMAL_COS = 0.8;

export type LineQuadCandidate = {
  /** Corners (TL,TR,BR,BL) in source-image pixels. */
  quad: Quad;
  confidence: number;
  aspect: number;
  /** Fraction of each side (in quad order) backed by an image edge perpendicular to it. */
  support: number[];
};

type Edges = { w: number; h: number; gx: Float32Array; gy: Float32Array; mag: Float32Array; threshold: number };

type HoughLine = { theta: number; rho: number; weight: number; alpha: number; nrho: number };

const clamp01 = (v: number) => Math.max(0, Math.min(1, v));

function computeEdges(img: RGBAImage): Edges {
  const { width: w, height: h, data } = img;
  const gray = new Float32Array(w * h);
  for (let i = 0; i < w * h; i++) {
    gray[i] = 0.299 * data[i * 4] + 0.587 * data[i * 4 + 1] + 0.114 * data[i * 4 + 2];
  }
  const gx = new Float32Array(w * h);
  const gy = new Float32Array(w * h);
  const mag = new Float32Array(w * h);
  const hist = new Int32Array(1024);
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      const i = y * w + x;
      const a = gray[i - w - 1];
      const b = gray[i - w];
      const c = gray[i - w + 1];
      const d = gray[i - 1];
      const f = gray[i + 1];
      const g = gray[i + w - 1];
      const hh = gray[i + w];
      const k = gray[i + w + 1];
      const sx = c + 2 * f + k - a - 2 * d - g;
      const sy = g + 2 * hh + k - a - 2 * b - c;
      gx[i] = sx;
      gy[i] = sy;
      const m = Math.hypot(sx, sy);
      mag[i] = m;
      hist[Math.min(1023, Math.round(m))]++;
    }
  }
  const total = (w - 2) * (h - 2);
  let acc = 0;
  let p88 = 0;
  for (let v = 0; v < 1024; v++) {
    acc += hist[v];
    if (acc >= total * 0.88) {
      p88 = v;
      break;
    }
  }
  return { w, h, gx, gy, mag, threshold: Math.max(48, p88) };
}

function houghLines(e: Edges): HoughLine[] {
  const { w, h } = e;
  const R = Math.ceil(Math.hypot(w, h) / 2);
  const rhoW = 2 * R + 1;
  const acc = new Float32Array(THETA_BINS * rhoW);
  const cos = new Float32Array(THETA_BINS);
  const sin = new Float32Array(THETA_BINS);
  for (let b = 0; b < THETA_BINS; b++) {
    cos[b] = Math.cos((b * Math.PI * 2) / THETA_BINS);
    sin[b] = Math.sin((b * Math.PI * 2) / THETA_BINS);
  }
  const cx = w / 2;
  const cy = h / 2;
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      const i = y * w + x;
      const m = e.mag[i];
      if (m < e.threshold) continue;
      let deg = (Math.atan2(e.gy[i], e.gx[i]) * 180) / Math.PI;
      if (deg < 0) deg += 360;
      const b0 = Math.round(deg) % THETA_BINS;
      for (let k = -VOTE_SPREAD; k <= VOTE_SPREAD; k++) {
        const b = (b0 + k + THETA_BINS) % THETA_BINS;
        const rho = (x - cx) * cos[b] + (y - cy) * sin[b];
        acc[b * rhoW + Math.round(rho) + R] += m * (1 - Math.abs(k) / (VOTE_SPREAD + 1));
      }
    }
  }
  let max = 0;
  for (let i = 0; i < acc.length; i++) if (acc[i] > max) max = acc[i];
  const floor = max * 0.1;
  const peaks: { b: number; r: number; v: number }[] = [];
  const W = 3;
  for (let b = 0; b < THETA_BINS; b++) {
    for (let r = W; r < rhoW - W; r++) {
      const v = acc[b * rhoW + r];
      if (v < floor) continue;
      let isMax = true;
      for (let db = -W; db <= W && isMax; db++) {
        const bb = (b + db + THETA_BINS) % THETA_BINS;
        for (let dr = -W; dr <= W; dr++) {
          if ((db || dr) && acc[bb * rhoW + r + dr] > v) {
            isMax = false;
            break;
          }
        }
      }
      if (isMax) peaks.push({ b, r, v });
    }
  }
  peaks.sort((p, q) => q.v - p.v);
  const lines: HoughLine[] = [];
  for (const p of peaks) {
    const theta = (p.b * Math.PI * 2) / THETA_BINS;
    const rho = p.r - R;
    const flip = theta >= Math.PI;
    const alpha = flip ? theta - Math.PI : theta;
    const nrho = flip ? -rho : rho;
    const dup = lines.some((l) => {
      let da = Math.abs(l.alpha - alpha);
      da = Math.min(da, Math.PI - da);
      const sameSide = Math.abs(l.alpha - alpha) < Math.PI / 2 ? l.nrho - nrho : l.nrho + nrho;
      return da < (6 * Math.PI) / 180 && Math.abs(sameSide) < 8;
    });
    if (dup) continue;
    lines.push({ theta, rho, weight: p.v, alpha, nrho });
    if (lines.length >= MAX_LINES) break;
  }
  return lines;
}

const toLine = (l: HoughLine, w: number, h: number) => {
  const n = { x: Math.cos(l.theta), y: Math.sin(l.theta) };
  return { p: { x: w / 2 + l.rho * n.x, y: h / 2 + l.rho * n.y }, d: { x: -n.y, y: n.x } };
};

const angDiff = (a: number, b: number) => {
  const d = Math.abs(a - b);
  return Math.min(d, Math.PI - d);
};

function sideSupport(e: Edges, a: Point, b: Point): number {
  const len = Math.hypot(b.x - a.x, b.y - a.y);
  if (len < 4) return 0;
  const dx = (b.x - a.x) / len;
  const dy = (b.y - a.y) / len;
  const nx = -dy;
  const ny = dx;
  const n = Math.max(8, Math.round(len / 1.5));
  let hits = 0;
  let used = 0;
  for (let k = 0; k < n; k++) {
    const t = 0.06 + (0.88 * k) / (n - 1);
    const px = a.x + dx * len * t;
    const py = a.y + dy * len * t;
    if (px < 2 || py < 2 || px > e.w - 3 || py > e.h - 3) continue;
    used++;
    for (let s = -SEARCH_PX; s <= SEARCH_PX; s++) {
      const x = Math.round(px + nx * s);
      const y = Math.round(py + ny * s);
      if (x < 1 || y < 1 || x >= e.w - 1 || y >= e.h - 1) continue;
      const i = y * e.w + x;
      const m = e.mag[i];
      if (m < e.threshold) continue;
      if (Math.abs((e.gx[i] * nx + e.gy[i] * ny) / m) >= NORMAL_COS) {
        hits++;
        break;
      }
    }
  }
  return used < 8 ? 0 : hits / used;
}

/**
 * Finds print outlines from straight edges instead of region colour, so it works when
 * the background is cluttered. Returns candidates best first, in source-image pixels.
 */
export function findLineQuads(source: RGBAImage, limit = 5): LineQuadCandidate[] {
  const { image, scale } = downscale(source, WORK_SIDE);
  const e = computeEdges(image);
  const lines = houghLines(e);
  const minSep = Math.max(e.w, e.h) * 0.07;
  const maxSep = Math.max(e.w, e.h) * 0.95;

  const pairs: [number, number][] = [];
  for (let i = 0; i < lines.length; i++) {
    for (let j = i + 1; j < lines.length; j++) {
      if (angDiff(lines[i].alpha, lines[j].alpha) > (PARALLEL_TOL_DEG * Math.PI) / 180) continue;
      const flipped = Math.abs(lines[i].alpha - lines[j].alpha) > Math.PI / 2;
      const sep = Math.abs(flipped ? lines[i].nrho + lines[j].nrho : lines[i].nrho - lines[j].nrho);
      if (sep >= minSep && sep <= maxSep) pairs.push([i, j]);
    }
  }
  const mean = (p: [number, number]) => {
    const a = lines[p[0]].alpha;
    const b = lines[p[1]].alpha;
    return Math.abs(a - b) > Math.PI / 2 ? ((a + b + Math.PI) / 2) % Math.PI : (a + b) / 2;
  };

  const found: LineQuadCandidate[] = [];
  const bounds = { lo: -0.03, hiX: e.w * 1.03, hiY: e.h * 1.03 };
  for (let pa = 0; pa < pairs.length; pa++) {
    for (let pb = pa + 1; pb < pairs.length; pb++) {
      const [a1, a2] = pairs[pa];
      const [b1, b2] = pairs[pb];
      if (a1 === b1 || a1 === b2 || a2 === b1 || a2 === b2) continue;
      const turn = angDiff(mean(pairs[pa]), mean(pairs[pb]));
      if (turn < (55 * Math.PI) / 180 || turn > (125 * Math.PI) / 180) continue;
      const la1 = toLine(lines[a1], e.w, e.h);
      const la2 = toLine(lines[a2], e.w, e.h);
      const lb1 = toLine(lines[b1], e.w, e.h);
      const lb2 = toLine(lines[b2], e.w, e.h);
      const pts = [
        lineIntersection(la1, lb1),
        lineIntersection(la1, lb2),
        lineIntersection(la2, lb2),
        lineIntersection(la2, lb1)
      ];
      if (pts.some((p) => !p)) continue;
      const quad = orderQuad(pts as Point[]);
      if (!isConvexQuad(quad)) continue;
      if (quad.some((p) => p.x < e.w * bounds.lo || p.y < e.h * bounds.lo || p.x > bounds.hiX || p.y > bounds.hiY)) continue;
      const areaFrac = polygonArea(quad) / (e.w * e.h);
      if (areaFrac < 0.015 || areaFrac > 0.9) continue;
      const s = quadSides(quad);
      const wAvg = (s.top + s.bottom) / 2;
      const hAvg = (s.left + s.right) / 2;
      const aspect = Math.max(wAvg, hAvg) / Math.max(1, Math.min(wAvg, hAvg));
      const { error } = matchProfile(aspect);
      if (error > 0.22) continue;
      const skew = maxAngleDeviation(quad);
      if (skew > 28) continue;
      const support = [0, 1, 2, 3].map((k) => sideSupport(e, quad[k], quad[(k + 1) % 4]));
      const sorted = support.slice().sort((p, q) => p - q);
      const edgeScore = 0.35 * sorted[0] + (0.65 * (sorted[1] + sorted[2] + sorted[3])) / 3;
      const aspectScore = clamp01(1 - Math.max(0, error - 0.06) / 0.2) * 0.8 + 0.2;
      const angleScore = clamp01(1 - skew / 30);
      const sizeScore = clamp01((areaFrac - 0.015) / 0.06);
      const confidence = clamp01(edgeScore * aspectScore * angleScore * (0.5 + 0.5 * sizeScore));
      found.push({
        quad: quad.map((p) => ({ x: p.x / scale, y: p.y / scale })) as Quad,
        confidence,
        aspect,
        support
      });
    }
  }
  const edgeRank = (c: LineQuadCandidate) => 0.5 * Math.min(...c.support) + 0.125 * c.support.reduce((sum, v) => sum + v, 0);
  found.sort((p, q) => edgeRank(q) - edgeRank(p) || q.confidence - p.confidence);
  return found.slice(0, limit);
}
