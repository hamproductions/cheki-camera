import { Quad } from "./geometry";
import { cropImage, RGBAImage } from "./raster";

const BAND = 0.04;
const STRENGTH = 2.5;
const MIN_STEP = 6;

type Side = "top" | "bottom" | "left" | "right";

function luma(img: RGBAImage) {
  const out = new Float32Array(img.width * img.height);
  for (let i = 0; i < out.length; i++) out[i] = .299 * img.data[i * 4] + .587 * img.data[i * 4 + 1] + .114 * img.data[i * 4 + 2];
  return out;
}

const median = (values: number[]) => values.sort((a, b) => a - b)[values.length >> 1];

function sideCut(gray: Float32Array, width: number, height: number, side: Side) {
  const vertical = side === "top" || side === "bottom";
  const depth = vertical ? height : width, span = vertical ? width : height;
  const at = (d: number, s: number) => {
    const dd = side === "bottom" || side === "right" ? depth - 1 - d : d;
    return vertical ? gray[dd * width + s] : gray[s * width + dd];
  };
  const band = Math.max(3, Math.floor(depth * BAND));
  const from = Math.floor(span * .1), to = Math.floor(span * .9);
  const step = (d: number) => {
    const diffs: number[] = [];
    for (let s = from; s < to; s += 2) diffs.push(Math.abs(at(d + 1, s) - at(d, s)));
    return median(diffs);
  };
  const base = median(Array.from({ length: band * 2 }, (_, i) => step(band + i))) + 1;
  let cut = 0;
  for (let d = 0; d < band; d++) {
    const value = step(d);
    if (value > STRENGTH * base && value > MIN_STEP) cut = d + 2;
  }
  return cut;
}

/** Trims thin background or sleeve strips that a loose corner fit leaves along a print's edges. */
export function trimEdges(img: RGBAImage): RGBAImage {
  if (img.width < 64 || img.height < 64) return img;
  const gray = luma(img);
  const [top, bottom, left, right] = (["top", "bottom", "left", "right"] as const).map((side) => sideCut(gray, img.width, img.height, side));
  if (!top && !bottom && !left && !right) return img;
  return cropImage(img, left, top, img.width - left - right, img.height - top - bottom);
}

const SLEEVE = { band: 0.04, minLuma: 170, lumaTolerance: 28, maxSpread: 30, cover: 0.4, minWidth: 1, lead: 4, step: 40, outlier: 3 };

type Line = { intercept: number; slope: number };

function fitLine(xs: number[], ys: number[]): Line | null {
  let keep = xs.map(() => true);
  let line: Line | null = null;
  for (let pass = 0; pass < 3; pass++) {
    const idx = xs.map((_, i) => i).filter((i) => keep[i]);
    if (idx.length < 10) return null;
    const mx = idx.reduce((s, i) => s + xs[i], 0) / idx.length, my = idx.reduce((s, i) => s + ys[i], 0) / idx.length;
    const sxx = idx.reduce((s, i) => s + (xs[i] - mx) ** 2, 0), sxy = idx.reduce((s, i) => s + (xs[i] - mx) * (ys[i] - my), 0);
    const slope = sxx ? sxy / sxx : 0;
    line = { intercept: my - slope * mx, slope };
    const fitted = line;
    keep = xs.map((x, i) => Math.abs(fitted.intercept + fitted.slope * x - ys[i]) < SLEEVE.outlier);
  }
  return line;
}

function sleeveSide(img: RGBAImage, side: Side): Line | null {
  const vertical = side === "top" || side === "bottom";
  const depthMax = vertical ? img.height : img.width, span = vertical ? img.width : img.height;
  const band = Math.max(3, Math.floor(depthMax * SLEEVE.band));
  const pixel = (d: number, s: number) => {
    const dd = side === "bottom" || side === "right" ? depthMax - 1 - d : d;
    const o = (vertical ? dd * img.width + s : s * img.width + dd) * 4;
    const r = img.data[o], g = img.data[o + 1], b = img.data[o + 2];
    return { luma: (299 * r + 587 * g + 114 * b) / 1000, spread: Math.max(r, g, b) - Math.min(r, g, b) };
  };
  const xs: number[] = [], ys: number[] = [];
  for (let s = 0; s < span; s++) {
    let start = -1;
    for (let d = 0; d < SLEEVE.lead; d++) {
      const p = pixel(d, s);
      if (p.luma > SLEEVE.minLuma && p.spread < SLEEVE.maxSpread) { start = d; break; }
    }
    if (start < 0) continue;
    const edge = pixel(start, s).luma;
    let depth = start;
    while (depth < band) {
      const p = pixel(depth, s);
      if (Math.abs(p.luma - edge) >= SLEEVE.lumaTolerance || p.spread >= SLEEVE.maxSpread) break;
      depth++;
    }
    if (depth - start < SLEEVE.minWidth || depth >= band || Math.abs(pixel(depth, s).luma - edge) <= SLEEVE.step) continue;
    xs.push(s);
    ys.push(depth);
  }
  return xs.length >= span * SLEEVE.cover ? fitLine(xs, ys) : null;
}

/** Quad of a print inside a light sleeve margin (tilt-tolerant), or null when no sleeve strip is found. */
export function sleeveQuad(img: RGBAImage): { quad: Quad; width: number; height: number } | null {
  const lines = { top: sleeveSide(img, "top"), bottom: sleeveSide(img, "bottom"), left: sleeveSide(img, "left"), right: sleeveSide(img, "right") };
  if (!lines.top && !lines.bottom && !lines.left && !lines.right) return null;
  const w = img.width, h = img.height;
  const at = (line: Line | null, t: number) => line ? Math.max(0, line.intercept + line.slope * t) : 0;
  const quad: Quad = [
    { x: at(lines.left, 0), y: at(lines.top, 0) },
    { x: w - 1 - at(lines.right, 0), y: at(lines.top, w - 1) },
    { x: w - 1 - at(lines.right, h - 1), y: h - 1 - at(lines.bottom, w - 1) },
    { x: at(lines.left, h - 1), y: h - 1 - at(lines.bottom, 0) }
  ];
  const side = (a: number, b: number) => Math.hypot(quad[a].x - quad[b].x, quad[a].y - quad[b].y);
  return { quad, width: Math.round((side(0, 1) + side(3, 2)) / 2), height: Math.round((side(0, 3) + side(1, 2)) / 2) };
}
