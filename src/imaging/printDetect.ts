import {
  convexHull,
  dist,
  fitLine,
  isConvexQuad,
  lineIntersection,
  maxAngleDeviation,
  orderQuad,
  Point,
  polygonArea,
  Quad,
  quadSides,
  reduceToQuad
} from "./geometry";
import { findContourQuads } from "./contourQuad";
import { matchProfile } from "./profiles";
import { downscale, RGBAImage } from "./raster";

export type DetectionStatus = "ok" | "low-confidence" | "none";

export type PrintDetection = {
  status: DetectionStatus;
  confidence: number;
  /** Corners (TL,TR,BR,BL) in source-image pixels. */
  quad: Quad | null;
  /** long side / short side of the print as observed. */
  aspect: number | null;
  reason?: string;
};

const WORK_SIDE = 480;
/** Stop trying further segmentations once one is this sure. */
const EARLY_EXIT_CONFIDENCE = 0.9;
export const OK_CONFIDENCE = 0.72;
export const LOW_CONFIDENCE = 0.5;

const clamp01 = (v: number) => Math.max(0, Math.min(1, v));

function median(values: number[]): number {
  const s = values.slice().sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)];
}

function otsu(values: Uint8Array | number[], bins = 256): number {
  const hist = new Array<number>(bins).fill(0);
  for (const v of values) hist[Math.min(bins - 1, v)]++;
  const total = values.length;
  let sum = 0;
  for (let i = 0; i < bins; i++) sum += i * hist[i];
  let sumB = 0;
  let wB = 0;
  let best = 0;
  let thr = 0;
  for (let i = 0; i < bins; i++) {
    wB += hist[i];
    if (!wB) continue;
    const wF = total - wB;
    if (!wF) break;
    sumB += i * hist[i];
    const mB = sumB / wB;
    const mF = (sum - sumB) / wF;
    const between = wB * wF * (mB - mF) * (mB - mF);
    if (between > best) {
      best = between;
      thr = i;
    }
  }
  return thr;
}

/** Separable square min/max filter on a binary mask (erode when fg=true, dilate when false). */
function morph(mask: Uint8Array, w: number, h: number, r: number, erode: boolean): Uint8Array {
  const pass = (src: Uint8Array, horizontal: boolean) => {
    const out = new Uint8Array(src.length);
    const len = horizontal ? w : h;
    const lines = horizontal ? h : w;
    for (let l = 0; l < lines; l++) {
      // prefix counts of ones along the line
      const pre = new Int32Array(len + 1);
      for (let i = 0; i < len; i++) {
        const idx = horizontal ? l * w + i : i * w + l;
        pre[i + 1] = pre[i] + src[idx];
      }
      for (let i = 0; i < len; i++) {
        const a = Math.max(0, i - r);
        const b = Math.min(len - 1, i + r);
        const ones = pre[b + 1] - pre[a];
        const full = b - a + 1;
        const idx = horizontal ? l * w + i : i * w + l;
        // Out-of-bounds counts as background for erosion so borders don't survive artificially.
        const needed = erode ? 2 * r + 1 : 1;
        out[idx] = erode ? (ones === needed ? 1 : 0) : ones > 0 && full > 0 ? 1 : 0;
      }
    }
    return out;
  };
  return pass(pass(mask, true), false);
}

/** Fills background regions that are not connected to the image border. */
function fillHoles(mask: Uint8Array, w: number, h: number): Uint8Array {
  const outside = new Uint8Array(mask.length);
  const stack: number[] = [];
  const push = (i: number) => {
    if (!mask[i] && !outside[i]) {
      outside[i] = 1;
      stack.push(i);
    }
  };
  for (let x = 0; x < w; x++) {
    push(x);
    push((h - 1) * w + x);
  }
  for (let y = 0; y < h; y++) {
    push(y * w);
    push(y * w + w - 1);
  }
  while (stack.length) {
    const p = stack.pop()!;
    const x = p % w;
    if (x > 0) push(p - 1);
    if (x < w - 1) push(p + 1);
    if (p >= w) push(p - w);
    if (p < mask.length - w) push(p + w);
  }
  const out = new Uint8Array(mask.length);
  for (let i = 0; i < mask.length; i++) out[i] = outside[i] ? 0 : 1;
  return out;
}

/** Largest 4-connected component. Returns a mask and its pixel count. */
function largestComponent(mask: Uint8Array, w: number, h: number) {
  const label = new Int32Array(mask.length);
  let bestLabel = 0;
  let bestSize = 0;
  let next = 1;
  const stack: number[] = [];
  for (let i = 0; i < mask.length; i++) {
    if (!mask[i] || label[i]) continue;
    let size = 0;
    stack.push(i);
    label[i] = next;
    while (stack.length) {
      const p = stack.pop()!;
      size++;
      const x = p % w;
      const y = (p - x) / w;
      const visit = (q: number) => {
        if (mask[q] && !label[q]) {
          label[q] = next;
          stack.push(q);
        }
      };
      if (x > 0) visit(p - 1);
      if (x < w - 1) visit(p + 1);
      if (y > 0) visit(p - w);
      if (y < h - 1) visit(p + w);
    }
    if (size > bestSize) {
      bestSize = size;
      bestLabel = next;
    }
    next++;
  }
  const out = new Uint8Array(mask.length);
  if (bestLabel) for (let i = 0; i < mask.length; i++) if (label[i] === bestLabel) out[i] = 1;
  return { mask: out, size: bestSize };
}

function backgroundColour(img: RGBAImage): [number, number, number] {
  const ring = Math.max(2, Math.round(Math.min(img.width, img.height) * 0.03));
  const ch: number[][] = [[], [], []];
  const take = (x: number, y: number) => {
    const i = (y * img.width + x) * 4;
    for (let c = 0; c < 3; c++) ch[c].push(img.data[i + c]);
  };
  for (let y = 0; y < img.height; y++) {
    for (let x = 0; x < img.width; x++) {
      if (x < ring || y < ring || x >= img.width - ring || y >= img.height - ring) {
        if ((x + y) % 2 === 0) take(x, y);
      }
    }
  }
  return [median(ch[0]), median(ch[1]), median(ch[2])];
}

/** Median absolute colour distance of the border ring from its median: how busy the background is. */
function backgroundSpread(img: RGBAImage, bg: [number, number, number]): number {
  const ring = Math.max(2, Math.round(Math.min(img.width, img.height) * 0.03));
  const ds: number[] = [];
  for (let y = 0; y < img.height; y++) {
    for (let x = 0; x < img.width; x++) {
      if ((x < ring || y < ring || x >= img.width - ring || y >= img.height - ring) && (x + y) % 3 === 0) {
        const i = (y * img.width + x) * 4;
        ds.push(Math.hypot(img.data[i] - bg[0], img.data[i + 1] - bg[1], img.data[i + 2] - bg[2]));
      }
    }
  }
  return median(ds);
}

/** Foreground = colour distance from the border-median background, Otsu-thresholded. */
function maskByBackground(img: RGBAImage, lowThreshold = false): Uint8Array | null {
  const bg = backgroundColour(img);
  const n = img.width * img.height;
  const d = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    const dr = img.data[i * 4] - bg[0];
    const dg = img.data[i * 4 + 1] - bg[1];
    const db = img.data[i * 4 + 2] - bg[2];
    d[i] = Math.min(255, Math.sqrt(dr * dr + dg * dg + db * db) * 0.58);
  }
  // The low threshold also catches a pale print frame on a similar-coloured table.
  const t = lowThreshold ? 13 : Math.max(14, otsu(d));
  const mask = new Uint8Array(n);
  let ones = 0;
  for (let i = 0; i < n; i++) {
    if (d[i] > t) {
      mask[i] = 1;
      ones++;
    }
  }
  return ones > n * 0.02 ? mask : null;
}

/** Foreground = bright, low-saturation pixels (the white print frame). */
function maskByWhiteFrame(img: RGBAImage): Uint8Array | null {
  const n = img.width * img.height;
  const lum = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    const r = img.data[i * 4];
    const g = img.data[i * 4 + 1];
    const b = img.data[i * 4 + 2];
    const mx = Math.max(r, g, b);
    const mn = Math.min(r, g, b);
    const sat = mx ? (mx - mn) / mx : 0;
    lum[i] = sat < 0.2 ? mn : 0;
  }
  const t = Math.max(150, otsu(lum));
  const mask = new Uint8Array(n);
  let ones = 0;
  for (let i = 0; i < n; i++) {
    if (lum[i] >= t) {
      mask[i] = 1;
      ones++;
    }
  }
  return ones > n * 0.02 ? mask : null;
}

type Candidate = { quad: Quad; confidence: number; aspect: number; reason?: string };

function boundaryPoints(mask: Uint8Array, w: number, h: number): Point[] {
  const pts: Point[] = [];
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      if (!mask[i]) continue;
      if (
        x === 0 || y === 0 || x === w - 1 || y === h - 1 ||
        !mask[i - 1] || !mask[i + 1] || !mask[i - w] || !mask[i + w]
      ) {
        pts.push({ x, y });
      }
    }
  }
  return pts;
}

function pointLineDistance(p: Point, a: Point, b: Point): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  return Math.abs((p.x - a.x) * dy - (p.y - a.y) * dx) / (Math.hypot(dx, dy) || 1);
}

function refineQuad(quad: Quad, boundary: Point[], tol: number, bounds: { w: number; h: number }): Quad {
  const lines = [];
  for (let e = 0; e < 4; e++) {
    const a = quad[e];
    const b = quad[(e + 1) % 4];
    const len = dist(a, b) || 1;
    const dx = (b.x - a.x) / len;
    const dy = (b.y - a.y) / len;
    const pts = boundary.filter((p) => {
      const t = ((p.x - a.x) * dx + (p.y - a.y) * dy) / len;
      // Points on the image border are truncated print, not edge evidence.
      const onBorder = p.x <= 1 || p.y <= 1 || p.x >= bounds.w - 2 || p.y >= bounds.h - 2;
      return t > 0.12 && t < 0.88 && !onBorder && pointLineDistance(p, a, b) < tol;
    });
    const line = pts.length >= 12 ? fitLine(pts) : null;
    lines.push(line ?? { p: a, d: { x: dx, y: dy } });
  }
  const out: Point[] = [];
  for (let c = 0; c < 4; c++) {
    const x = lineIntersection(lines[(c + 3) % 4], lines[c]);
    out.push(x && dist(x, quad[c]) < tol * 4 ? x : quad[c]);
  }
  return out as Quad;
}

/** Median colour step across one quad edge (inside vs. outside), measured on the working image. */
function edgeContrast(img: RGBAImage, a: Point, b: Point, centre: Point): number {
  const len = dist(a, b) || 1;
  const dx = (b.x - a.x) / len;
  const dy = (b.y - a.y) / len;
  let nx = -dy;
  let ny = dx;
  // Normal pointing towards the quad centre = inside.
  if ((centre.x - a.x) * nx + (centre.y - a.y) * ny < 0) {
    nx = -nx;
    ny = -ny;
  }
  const off = Math.max(3, Math.max(img.width, img.height) * 0.012);
  const gap = off * 0.5;
  const at = (x: number, y: number): [number, number, number] | null => {
    const xi = Math.round(x);
    const yi = Math.round(y);
    if (xi < 0 || yi < 0 || xi >= img.width || yi >= img.height) return null;
    const i = (yi * img.width + xi) * 4;
    return [img.data[i], img.data[i + 1], img.data[i + 2]];
  };
  const steps: number[] = [];
  for (let k = 0; k < 40; k++) {
    const t = 0.1 + (0.8 * k) / 39;
    const px = a.x + dx * len * t;
    const py = a.y + dy * len * t;
    const inside = at(px + nx * (gap + off), py + ny * (gap + off));
    const outside = at(px - nx * (gap + off), py - ny * (gap + off));
    if (!inside || !outside) continue; // edge runs off the image: no evidence either way
    steps.push(Math.hypot(inside[0] - outside[0], inside[1] - outside[1], inside[2] - outside[2]));
  }
  if (steps.length < 8) return 0;
  steps.sort((x, y) => x - y);
  return steps[Math.floor(steps.length / 2)];
}

/** Median colour distance between the strip just outside an edge and the image's background colour. */
function haloDistance(img: RGBAImage, a: Point, b: Point, centre: Point, bg: [number, number, number]): number {
  const len = dist(a, b) || 1;
  const dx = (b.x - a.x) / len;
  const dy = (b.y - a.y) / len;
  let nx = -dy;
  let ny = dx;
  if ((centre.x - a.x) * nx + (centre.y - a.y) * ny > 0) {
    nx = -nx;
    ny = -ny;
  }
  const off = Math.max(4, Math.max(img.width, img.height) * 0.015);
  const ds: number[] = [];
  for (let k = 0; k < 30; k++) {
    const t = 0.15 + (0.7 * k) / 29;
    const x = Math.round(a.x + dx * len * t + nx * off);
    const y = Math.round(a.y + dy * len * t + ny * off);
    if (x < 0 || y < 0 || x >= img.width || y >= img.height) continue;
    const i = (y * img.width + x) * 4;
    ds.push(Math.hypot(img.data[i] - bg[0], img.data[i + 1] - bg[1], img.data[i + 2] - bg[2]));
  }
  if (ds.length < 6) return 0;
  ds.sort((p, q) => p - q);
  return ds[Math.floor(ds.length / 2)];
}

function evaluate(img: RGBAImage, mask: Uint8Array, w: number, h: number): Candidate | null {
  const r = Math.max(2, Math.round(Math.max(w, h) * 0.008));
  let m = morph(morph(mask, w, h, r, false), w, h, r, true); // close
  m = fillHoles(m, w, h);
  m = morph(morph(m, w, h, r * 2, true), w, h, r * 2, false); // open (drop fingers/noise)
  const { mask: comp, size } = largestComponent(m, w, h);
  if (size < w * h * 0.04 || size > w * h * 0.88) return null;

  const boundary = boundaryPoints(comp, w, h);
  const hull = convexHull(boundary);
  const reduced = reduceToQuad(hull);
  if (!reduced) return null;
  const tol = Math.max(3, Math.max(w, h) * 0.02);
  const quad = refineQuad(orderQuad(reduced), boundary, tol, { w, h });

  const reasons: string[] = [];
  if (!isConvexQuad(quad)) return null;
  const area = polygonArea(quad);
  const areaFrac = area / (w * h);
  const fill = size / Math.max(1, area);
  const skew = maxAngleDeviation(quad);
  const s = quadSides(quad);
  const wAvg = (s.top + s.bottom) / 2;
  const hAvg = (s.left + s.right) / 2;
  const aspect = Math.max(wAvg, hAvg) / Math.max(1, Math.min(wAvg, hAvg));
  const { error } = matchProfile(aspect);

  const fillScore = clamp01((fill - 0.72) / 0.24);
  const angleScore = clamp01(1 - skew / 30);
  const aspectScore = clamp01(1 - Math.max(0, error - 0.06) / 0.2) * 0.8 + 0.2;
  const sizeScore = clamp01((areaFrac - 0.04) / 0.14);
  // Quads that are more than a little outside the frame are truncated prints.
  let outside = 0;
  for (const p of quad) {
    outside = Math.max(outside, -p.x, -p.y, p.x - w, p.y - h);
  }
  const clipScore = clamp01(1 - Math.max(0, outside - 0.01 * Math.max(w, h)) / (0.05 * Math.max(w, h)));

  const centre = { x: (quad[0].x + quad[2].x) / 2, y: (quad[0].y + quad[2].y) / 2 };
  const contrasts = [0, 1, 2, 3].map((e) => edgeContrast(img, quad[e], quad[(e + 1) % 4], centre));
  const edgeScore = clamp01((Math.min(...contrasts) - 14) / 30);
  // A print sits inside the frame; a region that rides the image border is usually a lighting gradient.
  const onBorder = boundary.filter((p) => p.x <= 1 || p.y <= 1 || p.x >= w - 2 || p.y >= h - 2).length;
  const borderFrac = onBorder / Math.max(1, boundary.length);
  const borderScore = clamp01(1 - Math.max(0, borderFrac - 0.04) / 0.2);

  // If the strip just outside most edges is not background-coloured, this outline is
  // probably an inner feature (e.g. the photo window) of a larger print.
  const bgColour = backgroundColour(img);
  const halos = [0, 1, 2, 3].map((e) => haloDistance(img, quad[e], quad[(e + 1) % 4], centre, bgColour));
  const haloLimit = 22 + 4 * backgroundSpread(img, bgColour);
  const haloEdges = halos.filter((d) => d > haloLimit).length;
  const haloScore = haloEdges >= 2 ? 0.45 : 1;
  if (haloScore < 1) reasons.push("outline looks like part of a larger object");

  let confidence =
    (0.3 * fillScore + 0.2 * angleScore + 0.15 * aspectScore + 0.15 * sizeScore + 0.2 * edgeScore) *
    clipScore *
    borderScore *
    haloScore *
    (0.4 + 0.6 * edgeScore);
  if (edgeScore < 0.5) reasons.push("print edges are faint against the background");
  if (borderScore < 1) reasons.push("outline runs along the image border");
  if (fill < 0.8) reasons.push("print outline is irregular");
  if (skew > 20) reasons.push("corners are far from square");
  if (error > 0.2) reasons.push("shape does not match a known print size");
  if (areaFrac < 0.08) reasons.push("print is small in the frame");
  if (clipScore < 1) reasons.push("print touches the image edge");
  confidence = clamp01(confidence);
  return { quad, confidence, aspect, reason: reasons.join("; ") || undefined };
}

/**
 * Finds the four corners of a photographed instant-film print. Never returns a
 * quad as "ok" unless geometry checks pass; callers should fall back to manual
 * adjustment otherwise.
 */
export function detectPrint(source: RGBAImage): PrintDetection {
  const { image, scale } = downscale(source, WORK_SIDE);
  // Cheapest/most common segmentation first; masks are built lazily so an early exit skips the rest.
  const makers = [
    () => maskByBackground(image),
    () => maskByWhiteFrame(image),
    () => maskByBackground(image, true)
  ];
  let best: Candidate | null = null;
  for (const make of makers) {
    const m = make();
    if (!m) continue;
    const c = evaluate(image, m, image.width, image.height);
    if (c && (!best || c.confidence > best.confidence)) best = c;
    if (best && best.confidence >= EARLY_EXIT_CONFIDENCE) break;
  }
  if (!best || best.confidence < OK_CONFIDENCE) {
    const contour = findContourQuads(source, 1)[0];
    if (contour && contour.confidence >= OK_CONFIDENCE && contour.edge >= 0.8 && contour.frame >= 0.6) {
      return { status: "ok", confidence: contour.confidence, quad: contour.quad, aspect: contour.aspect };
    }
  }
  if (!best) {
    return { status: "none", confidence: 0, quad: null, aspect: null, reason: "no print outline found" };
  }
  const quad = best.quad.map((p) => ({ x: p.x / scale, y: p.y / scale })) as Quad;
  const status: DetectionStatus =
    best.confidence >= OK_CONFIDENCE ? "ok" : best.confidence >= LOW_CONFIDENCE ? "low-confidence" : "none";
  return {
    status,
    confidence: best.confidence,
    quad: status === "none" ? null : quad,
    aspect: best.aspect,
    reason: status === "ok" ? undefined : best.reason
  };
}
