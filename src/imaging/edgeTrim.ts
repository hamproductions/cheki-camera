import { Quad } from "./geometry";
import { cropImage, RGBAImage } from "./raster";

/** Of the print's shorter side: 2.2 mm on a mini and 3.4 mm on a wide print, both less than their white margin. */
const BAND = 0.04;
const STRENGTH = 2.5;
const MIN_STEP = 6;
/** A row of bare sleeve: nearly every pixel light and colourless. Printed rows (text, name plates) are not. */
const BARE = { luma: 170, spread: 30, share: 0.97 };

type Side = "top" | "bottom" | "left" | "right";

function luma(img: RGBAImage) {
  const out = new Float32Array(img.width * img.height);
  for (let i = 0; i < out.length; i++) out[i] = .299 * img.data[i * 4] + .587 * img.data[i * 4 + 1] + .114 * img.data[i * 4 + 2];
  return out;
}

const median = (values: number[]) => values.sort((a, b) => a - b)[values.length >> 1];

function sideCut(img: RGBAImage, gray: Float32Array, side: Side, sleeveOnly: boolean) {
  const { width, height } = img;
  const vertical = side === "top" || side === "bottom";
  const depth = vertical ? height : width, span = vertical ? width : height;
  const index = (d: number, s: number) => {
    const dd = side === "bottom" || side === "right" ? depth - 1 - d : d;
    return vertical ? dd * width + s : s * width + dd;
  };
  const at = (d: number, s: number) => gray[index(d, s)];
  const bare = (d: number) => {
    let light = 0, total = 0;
    for (let s = from; s < to; s++, total++) {
      const o = index(d, s) * 4;
      const r = img.data[o], g = img.data[o + 1], b = img.data[o + 2];
      if (at(d, s) > BARE.luma && Math.max(r, g, b) - Math.min(r, g, b) < BARE.spread) light++;
    }
    return light >= total * BARE.share;
  };
  const band = Math.max(3, Math.floor(Math.min(width, height) * BAND));
  const from = Math.floor(span * .1), to = Math.floor(span * .9);
  const step = (d: number) => {
    const diffs: number[] = [];
    for (let s = from; s < to; s += 2) diffs.push(Math.abs(at(d + 1, s) - at(d, s)));
    return median(diffs);
  };
  const base = median(Array.from({ length: band * 2 }, (_, i) => step(band + i))) + 1;
  let cut = 0;
  for (let d = 0; d < band; d++) {
    if (sleeveOnly && !bare(d)) break;
    const value = step(d);
    if (value > STRENGTH * base && value > MIN_STEP) cut = d + (sleeveOnly ? 1 : 2);
  }
  return cut;
}

/**
 * Trims thin background or sleeve strips that a loose corner fit leaves along a print's edges. With
 * `sleeveOnly`, for photo prints that may be printed right up to the edge, only a bare light band is cut.
 */
export function trimEdges(img: RGBAImage, sleeveOnly = false): RGBAImage {
  if (img.width < 64 || img.height < 64) return img;
  const gray = luma(img);
  const [top, bottom, left, right] = (["top", "bottom", "left", "right"] as const).map((side) => sideCut(img, gray, side, sleeveOnly));
  if (!top && !bottom && !left && !right) return img;
  return cropImage(img, left, top, img.width - left - right, img.height - top - bottom);
}

const SLEEVE = { band: 0.04, minLuma: 170, lumaTolerance: 28, maxSpread: 30, cover: 0.4, minWidth: 1, lead: 4, step: 40, outlier: 3, overcut: 0.05 };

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

function sleeveSide(img: RGBAImage, side: Side, sleeveOnly: boolean): Line | null {
  const vertical = side === "top" || side === "bottom";
  const depthMax = vertical ? img.height : img.width, span = vertical ? img.width : img.height;
  const band = Math.max(3, Math.floor(Math.min(img.width, img.height) * SLEEVE.band));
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
  const line = xs.length >= span * SLEEVE.cover ? fitLine(xs, ys) : null;
  if (!line || !sleeveOnly) return line;
  const tooDeep = xs.filter((x, i) => line.intercept + line.slope * x - ys[i] > SLEEVE.outlier).length;
  return tooDeep > xs.length * SLEEVE.overcut ? null : line;
}

/**
 * Quad of a print inside a light sleeve margin (tilt-tolerant), or null when no sleeve strip is found. With
 * `sleeveOnly`, a side whose edge bows away from a straight cut is left alone so no print is lost.
 */
export function sleeveQuad(img: RGBAImage, sleeveOnly = false): { quad: Quad; width: number; height: number } | null {
  const [top, bottom, left, right] = (["top", "bottom", "left", "right"] as const).map((side) => sleeveSide(img, side, sleeveOnly));
  const lines = { top, bottom, left, right };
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
