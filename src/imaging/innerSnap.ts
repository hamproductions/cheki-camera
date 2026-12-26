import { dist, Point, Quad } from "./geometry";
import { Rect } from "./innerPhoto";
import { RGBAImage, warpPatch } from "./raster";

const SNAP = {
  band: 0.03,
  minBand: 24,
  samples: 96,
  corner: 0.05,
  width: 2,
  gap: 2,
  minStep: 9,
  relativeStep: 0.5,
  peaks: 4,
  paperDistance: 150,
  onPaper: 16,
  offPaper: 60,
  maxSlope: 0.05,
  maxBow: 0.012,
  tolerance: 2.5,
  support: 0.45,
  outer: 0.8,
  strength: 40,
  trials: 300,
  inset: 0.00045,
  cropTrim: 0.0006
};

type Peak = { sample: number; t: number; depth: number; weight: number };
type Curve = { offset: number; slope: number; bow: number };
export type Edge = { at: (along: number) => number; bow: number };
export type Side = { vertical: boolean; at: number; from: number; to: number; inward: 1 | -1; size: number };

const median = (values: number[]) => values.slice().sort((a, b) => a - b)[values.length >> 1];

/** Colour along the normal at one place on a side; depth grows from the frame into the photo. */
function profile(image: RGBAImage, side: Side, along: number, band: number) {
  const { width, height, data } = image;
  const colors: number[][] = [];
  for (let depth = -band; depth <= band; depth++) {
    const across = side.at + depth * side.inward;
    const sum = [0, 0, 0];
    let count = 0;
    for (let step = -SNAP.width; step <= SNAP.width; step++) {
      const x = Math.floor(side.vertical ? across : along + step), y = Math.floor(side.vertical ? along + step : across);
      if (x < 0 || y < 0 || x >= width || y >= height) continue;
      const o = (y * width + x) * 4;
      sum[0] += data[o];
      sum[1] += data[o + 1];
      sum[2] += data[o + 2];
      count++;
    }
    colors.push(count ? sum.map((v) => v / count) : [NaN, NaN, NaN]);
  }
  return colors;
}

const distance = (a: number[], b: number[]) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

/**
 * Sharp steps whose outer side still looks like frame paper, which rejects ink and edges inside the photo.
 * A step that leads back onto paper is the far side of a pen stroke written on the frame.
 */
function peaks(colors: number[][], paper: number[], band: number) {
  const mean = (from: number, to: number) => [0, 1, 2].map((c) => {
    let sum = 0;
    for (let i = from; i <= to; i++) sum += colors[i]?.[c] ?? NaN;
    return sum / (to - from + 1);
  });
  const steps = colors.map((_, i) => {
    const value = distance(mean(i - SNAP.gap, i - 1), mean(i + 1, i + SNAP.gap));
    return Number.isFinite(value) ? value : 0;
  });
  const floor = Math.max(SNAP.minStep, SNAP.relativeStep * Math.max(...steps));
  const found: { depth: number; step: number }[] = [];
  for (let i = SNAP.gap + 1; i < colors.length - SNAP.gap - 1; i++) {
    if (steps[i] < floor || steps[i] < steps[i - 1] || steps[i] <= steps[i + 1]) continue;
    const outer = distance(mean(Math.max(0, i - SNAP.gap - 3), i - SNAP.gap), paper);
    if (!(outer < SNAP.paperDistance)) continue;
    if (outer > SNAP.offPaper && distance(mean(i + SNAP.gap, i + SNAP.gap + 3), paper) < SNAP.onPaper) continue;
    const bend = steps[i - 1] - 2 * steps[i] + steps[i + 1];
    found.push({ depth: i - band + (bend ? (steps[i - 1] - steps[i + 1]) / (2 * bend) : 0), step: steps[i] });
  }
  return found.sort((a, b) => b.step - a.step).slice(0, SNAP.peaks);
}

/** t runs from -1 to 1 along the side, so bow is the bulge at its middle. */
const depthAt = ({ offset, slope, bow }: Curve, t: number) => offset + slope * t + bow * (1 - t * t);

function support(candidates: Peak[], curve: Curve) {
  const best = new Map<number, Peak & { error: number }>();
  for (const peak of candidates) {
    const error = Math.abs(peak.depth - depthAt(curve, peak.t));
    if (error > SNAP.tolerance || error >= (best.get(peak.sample)?.error ?? Infinity)) continue;
    best.set(peak.sample, { ...peak, error });
  }
  const inliers = Array.from(best.values());
  return { inliers, score: inliers.reduce((sum, peak) => sum + peak.weight, 0) };
}

function leastSquares(points: Peak[]): Curve | null {
  const m = [[0, 0, 0, 0], [0, 0, 0, 0], [0, 0, 0, 0]];
  for (const { t, depth, weight } of points) {
    const basis = [1, t, 1 - t * t, depth];
    for (let r = 0; r < 3; r++) for (let c = 0; c < 4; c++) m[r][c] += weight * basis[r] * basis[c];
  }
  for (let c = 0; c < 3; c++) {
    let pivot = c;
    for (let r = c + 1; r < 3; r++) if (Math.abs(m[r][c]) > Math.abs(m[pivot][c])) pivot = r;
    if (Math.abs(m[pivot][c]) < 1e-9) return null;
    [m[c], m[pivot]] = [m[pivot], m[c]];
    for (let r = 0; r < 3; r++) {
      if (r === c) continue;
      const f = m[r][c] / m[c][c];
      for (let k = c; k < 4; k++) m[r][k] -= f * m[c][k];
    }
  }
  const [offset, slope, bow] = m.map((row, i) => row[3] / row[i]);
  return { offset, slope, bow };
}

function random(seed: number) {
  let state = seed;
  return () => (state = (state * 48271) % 2147483647) / 2147483647;
}

/** The outermost curve that nearly as many places along the side agree on as the best one. */
function fitSide(candidates: Peak[], half: number, size: number) {
  if (candidates.length < 3) return null;
  const next = random(candidates.length + 1);
  const pick = () => candidates[Math.floor(next() * candidates.length)];
  const plausible = (curve: Curve) => Math.abs(curve.slope) <= SNAP.maxSlope * half && Math.abs(curve.bow) <= SNAP.maxBow * size;
  const curves: (ReturnType<typeof support> & { curve: Curve })[] = [];
  for (let i = 0; i < SNAP.trials; i++) {
    const three = [pick(), pick(), pick()];
    if (Math.abs(three[0].t - three[1].t) < 0.15 || Math.abs(three[1].t - three[2].t) < 0.15 || Math.abs(three[0].t - three[2].t) < 0.15) continue;
    const curve = leastSquares(three);
    if (!curve || !plausible(curve)) continue;
    curves.push({ curve, ...support(candidates, curve) });
  }
  const top = Math.max(0, ...curves.map((entry) => entry.score));
  const strong = curves.filter((entry) => entry.score >= SNAP.outer * top);
  if (!strong.length) return null;
  const middle = (curve: Curve) => curve.offset + curve.bow * 2 / 3;
  const outermost = Math.min(...strong.map((entry) => middle(entry.curve)));
  let fitted = strong.filter((entry) => middle(entry.curve) < outermost + SNAP.tolerance * 2).reduce((a, b) => b.score > a.score ? b : a);
  for (let pass = 0; pass < 3; pass++) {
    const curve = leastSquares(fitted.inliers);
    if (!curve || !plausible(curve)) break;
    const refit = { curve, ...support(candidates, curve) };
    if (refit.inliers.length < 3) break;
    fitted = refit;
  }
  return fitted;
}

/** The frame-to-photo edge near one predicted side, or null when no sharp step runs along most of it. */
export function snapSide(image: RGBAImage, side: Side): Edge | null {
  const band = Math.round(Math.max(SNAP.minBand, side.size * SNAP.band));
  const length = side.to - side.from, middle = (side.from + side.to) / 2, half = length / 2;
  const profiles = Array.from({ length: SNAP.samples }, (_, i) => {
    const along = side.from + length * (SNAP.corner + (1 - 2 * SNAP.corner) * i / (SNAP.samples - 1));
    return { along, colors: profile(image, side, along, band) };
  });
  const outside = profiles.flatMap(({ colors }) => colors.slice(0, Math.ceil(band / 3))).filter((color) => Number.isFinite(color[0]));
  if (!outside.length) return null;
  const paper = [0, 1, 2].map((c) => median(outside.map((color) => color[c])));
  const candidates = profiles.flatMap(({ along, colors }, sample) => peaks(colors, paper, band).map(({ depth, step }) => ({ sample, t: (along - middle) / half, depth, weight: Math.min(step, SNAP.strength) })));
  const fit = fitSide(candidates, half, side.size);
  if (!fit || fit.inliers.length < SNAP.samples * SNAP.support) return null;
  const { curve } = fit;
  const inset = SNAP.inset * Math.max(image.width, image.height);
  return { at: (along) => side.at + (depthAt(curve, (along - middle) / half) + inset) * side.inward, bow: curve.bow * side.inward };
}

function cross(vertical: Edge, horizontal: Edge, start: Point): Point {
  let { x, y } = start;
  for (let i = 0; i < 4; i++) {
    x = vertical.at(y);
    y = horizontal.at(x);
  }
  return { x, y };
}

/** Bulge of an edge at the middle of its two corners, measured from the straight line between them. */
const bulge = (edge: Edge, from: number, to: number, a: number, b: number) => edge.at((from + to) / 2) - (a + b) / 2;

/**
 * Moves each side of a predicted photo window onto the visible edge. A side without a clear edge moves along
 * with the opposite side, so the window keeps the predicted size; with neither visible both stay put.
 */
export function snapWindow(image: RGBAImage, { x, y, w, h }: Rect): { rect: Rect; quad: Quad; bow: number[]; found: number } {
  const right = x + w, bottom = y + h;
  let found = 0;
  const straight = (at: number): Edge => ({ at: () => at, bow: 0 });
  const pair = (vertical: boolean, first: number, second: number, from: number, to: number) => {
    const size = vertical ? image.width : image.height;
    const a = snapSide(image, { vertical, at: first, from, to, inward: 1, size });
    const b = snapSide(image, { vertical, at: second, from, to, inward: -1, size });
    const middle = (from + to) / 2;
    found += Number(!!a) + Number(!!b);
    return [a ?? straight(first + (b ? b.at(middle) - second : 0)), b ?? straight(second + (a ? a.at(middle) - first : 0))];
  };
  const [top, low] = pair(false, y, bottom, x, right);
  const [left, far] = pair(true, x, right, y, bottom);
  const quad: Quad = [cross(left, top, { x, y }), cross(far, top, { x: right, y }), cross(far, low, { x: right, y: bottom }), cross(left, low, { x, y: bottom })];
  const [a, b, c, d] = quad;
  const bow = [bulge(top, a.x, b.x, a.y, b.y), bulge(far, b.y, c.y, b.x, c.x), bulge(low, d.x, c.x, d.y, c.y), bulge(left, a.y, d.y, a.x, d.x)];
  const side = (from: number, to: number, n: number) => (from + to) / 2 + bow[n] * 2 / 3;
  const x0 = side(a.x, d.x, 3), y0 = side(a.y, b.y, 0);
  return { rect: { x: x0, y: y0, w: side(b.x, c.x, 1) - x0, h: side(d.y, c.y, 2) - y0 }, quad, bow, found };
}

/** Flattens a window with bowed sides into a rectangle (a Coons patch), trimmed by a hair so no frame shows at the edges. */
export function cropWindow(image: RGBAImage, [a, b, c, d]: Quad, [top, right, bottom, left]: number[]) {
  const width = Math.round((dist(a, b) + dist(d, c)) / 2), height = Math.round((dist(a, d) + dist(b, c)) / 2);
  const trim = SNAP.cropTrim * Math.max(image.width, image.height);
  const w = Math.max(1, Math.round(width - 2 * trim)), h = Math.max(1, Math.round(height - 2 * trim));
  return warpPatch(image, w, h, (x, y) => {
    const u = (trim + x * (width - 2 * trim)) / width, v = (trim + y * (height - 2 * trim)) / height;
    const across = 4 * u * (1 - u), down = 4 * v * (1 - v);
    return {
      x: (a.x + (d.x - a.x) * v + left * down) * (1 - u) + (b.x + (c.x - b.x) * v + right * down) * u,
      y: (a.y + (b.y - a.y) * u + top * across) * (1 - v) + (d.y + (c.y - d.y) * u + bottom * across) * v
    };
  });
}
