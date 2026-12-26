import { frameSample, InkAt } from "./frameColor";
import { Rect } from "./innerPhoto";
import { colorStrength, photoNeutrals, scaleColor } from "./photoNeutral";
import { RGBAImage } from "./raster";

export type GainGrid = { cols: number; rows: number; data: Float32Array };

const GRID = 129;
const PEAK_GRID = 17;
const FEATHER = 0.04;
const TARGET = 0.86;
const MIN_GAIN = 0.8;
const MAX_FRAME_GAIN = 5;
const MAX_PHOTO_GAIN = 2.5 ** (1 / 2.2);
const MIN_SAMPLES = 400;
const CHROMA_TOLERANCE = 0.12;

const LINEAR = Float32Array.from({ length: 256 }, (_, i) => {
  const v = i / 255;
  return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
});

type Samples = { x: number[]; y: number[]; r: number[]; g: number[]; b: number[]; lum: number[] };

const percentile = (values: number[], p: number) => {
  const sorted = values.slice().sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))];
};

function frameSamples(print: RGBAImage, photo: Rect, isInk?: InkAt): Samples {
  const s: Samples = { x: [], y: [], r: [], g: [], b: [], lum: [] };
  for (const { x, y, rgb } of frameSample(print, photo, isInk).paper) {
    const [r, g, b] = rgb.map((value) => LINEAR[value]);
    s.x.push(x);
    s.y.push(y);
    s.r.push(r);
    s.g.push(g);
    s.b.push(b);
    s.lum.push((r + g + b) / 3);
  }
  return s;
}

function solve4(m: number[][], v: number[]): number[] | null {
  const a = m.map((row, i) => [...row, v[i]]);
  for (let c = 0; c < 4; c++) {
    let pivot = c;
    for (let r = c + 1; r < 4; r++) if (Math.abs(a[r][c]) > Math.abs(a[pivot][c])) pivot = r;
    if (Math.abs(a[pivot][c]) < 1e-9) return null;
    [a[c], a[pivot]] = [a[pivot], a[c]];
    for (let r = 0; r < 4; r++) {
      if (r === c) continue;
      const f = a[r][c] / a[c][c];
      for (let k = c; k < 5; k++) a[r][k] -= f * a[c][k];
    }
  }
  return a.map((row, i) => row[4] / row[i]);
}

function fitBilinear(s: Samples, values: number[], keep: boolean[]): number[] | null {
  const m = [[0, 0, 0, 0], [0, 0, 0, 0], [0, 0, 0, 0], [0, 0, 0, 0]];
  const v = [0, 0, 0, 0];
  for (let i = 0; i < values.length; i++) {
    if (!keep[i]) continue;
    const basis = [1, s.x[i], s.y[i], s.x[i] * s.y[i]];
    for (let r = 0; r < 4; r++) {
      v[r] += basis[r] * values[i];
      for (let c = 0; c < 4; c++) m[r][c] += basis[r] * basis[c];
    }
  }
  return solve4(m, v);
}

const evaluate = (k: number[], x: number, y: number) => k[0] + k[1] * x + k[2] * y + k[3] * x * y;

export function frameGainGrid(print: RGBAImage, photo: Rect | null, isInk?: InkAt): GainGrid | null {
  if (!photo) return null;
  const s = frameSamples(print, photo, isInk);
  if (s.lum.length < MIN_SAMPLES) return null;
  const ratio = (c: number[], i: number) => c[i] / Math.max(s.lum[i], 1e-4);
  const ref = [s.r, s.g, s.b].map((c) => percentile(c.map((_, i) => ratio(c, i)), 0.5));
  const neutral = s.lum.map((_, i) => [s.r, s.g, s.b].every((c, k) => Math.abs(ratio(c, i) - ref[k]) < CHROMA_TOLERANCE));
  const neutralLum = s.lum.filter((_, i) => neutral[i]);
  if (neutralLum.length < MIN_SAMPLES) return null;
  const floor = percentile(neutralLum, 0.3) * 0.8;
  const candidate = s.lum.map((l, i) => neutral[i] && l > floor);
  let keep = candidate;
  for (let pass = 0; pass < 3; pass++) {
    if (keep.filter(Boolean).length < MIN_SAMPLES) return null;
    const k = fitBilinear(s, s.lum, keep);
    if (!k) return null;
    const residuals = s.lum.map((l, i) => l - evaluate(k, s.x[i], s.y[i]));
    const kept = residuals.filter((_, i) => keep[i]);
    const mean = kept.reduce((a, b) => a + b, 0) / kept.length;
    const sd = Math.sqrt(kept.reduce((a, b) => a + (b - mean) ** 2, 0) / kept.length);
    keep = candidate.map((c, i) => c && residuals[i] > -2 * sd);
  }
  const fits = [s.r, s.g, s.b].map((c) => fitBilinear(s, c, keep));
  if (fits.some((f) => !f)) return null;
  const [fr, fg, fb] = fits as number[][];
  const observed = [s.r, s.g, s.b].map((c) => {
    const ratios = c.map((_, i) => ratio(c, i)).filter((_, i) => keep[i]);
    return [percentile(ratios, 0.02), percentile(ratios, 0.98)];
  });
  const fieldAt = (x: number, y: number) => {
    const raw = [fr, fg, fb].map((k) => Math.max(evaluate(k, x, y), 1e-3));
    const brightness = (raw[0] + raw[1] + raw[2]) / 3;
    return raw.map((f, c) => brightness * Math.min(observed[c][1], Math.max(observed[c][0], f / brightness)));
  };
  let peak = [0, 0, 0];
  for (let gy = 0; gy < PEAK_GRID; gy++) {
    for (let gx = 0; gx < PEAK_GRID; gx++) {
      const field = fieldAt(gx / (PEAK_GRID - 1), gy / (PEAK_GRID - 1));
      peak = peak.map((p, c) => Math.max(p, field[c]));
    }
  }
  const level = Math.max(TARGET, (peak[0] + peak[1] + peak[2]) / 3);
  const gainsAt = (x: number, y: number) => {
    const gains = fieldAt(x, y).map((f) => level / f);
    const scale = Math.min(1, MAX_FRAME_GAIN / Math.max(...gains));
    return gains.map((gain) => Math.max(MIN_GAIN, gain * scale) ** (1 / 2.2));
  };
  return { cols: GRID, rows: GRID, data: blendedGains(print, photo, smoothed(gainsAt)) };
}

/** The part of the field that covers `rect` of the print, for a crop that keeps only the photo window. */
export function cropGain({ cols, rows, data }: GainGrid, rect: Rect): GainGrid {
  const out = new Float32Array(data.length);
  const place = (start: number, length: number, i: number, count: number) => Math.max(0, Math.min(count - 1, (start + (i + 0.5) / count * length) * count - 0.5));
  for (let j = 0; j < rows; j++) {
    const y = place(rect.y, rect.h, j, rows), y0 = Math.floor(y), y1 = Math.min(rows - 1, y0 + 1), fy = y - y0;
    for (let i = 0; i < cols; i++) {
      const x = place(rect.x, rect.w, i, cols), x0 = Math.floor(x), x1 = Math.min(cols - 1, x0 + 1), fx = x - x0;
      const at = (col: number, row: number, c: number) => data[(row * cols + col) * 3 + c];
      for (let c = 0; c < 3; c++) out[(j * cols + i) * 3 + c] = (at(x0, y0, c) * (1 - fx) + at(x1, y0, c) * fx) * (1 - fy) + (at(x0, y1, c) * (1 - fx) + at(x1, y1, c) * fx) * fy;
    }
  }
  return { cols, rows, data: out };
}

const toLinear = (v: number) => v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
const toEncoded = (v: number) => v <= 0.0031308 ? v * 12.92 : 1.055 * v ** (1 / 2.4) - 0.055;
const P3_FROM_SRGB = [[0.8225, 0.1774, 0], [0.0332, 0.9669, 0], [0.0171, 0.0724, 0.9108]];
const PAPER = 0.85;

/**
 * The field was measured on sRGB pixels. The same paper has other numbers in Display P3, so each gain is replaced by
 * the one that brings those to the same neutral.
 */
export function wideGain({ cols, rows, data }: GainGrid): GainGrid {
  const out = new Float32Array(data.length);
  for (let i = 0; i < data.length; i += 3) {
    const gain = [data[i], data[i + 1], data[i + 2]], neutral = PAPER * Math.min(...gain);
    const paper = gain.map((value) => toLinear(neutral / value));
    P3_FROM_SRGB.forEach((row, c) => { out[i + c] = neutral / toEncoded(row.reduce((sum, weight, k) => sum + weight * paper[k], 0)); });
  }
  return { cols, rows, data: out };
}

export function turnGain({ cols, rows, data }: GainGrid, turns: number): GainGrid {
  let turned: GainGrid = { cols, rows, data };
  for (let n = 0; n < turns % 4; n++) {
    const from = turned, out = new Float32Array(data.length);
    for (let y = 0; y < from.rows; y++) {
      for (let x = 0; x < from.cols; x++) for (let c = 0; c < 3; c++) out[(x * from.rows + from.rows - 1 - y) * 3 + c] = from.data[(y * from.cols + x) * 3 + c];
    }
    turned = { cols: from.rows, rows: from.cols, data: out };
  }
  return turned;
}

/** Samples on a coarse grid and interpolates, so the limits above leave no visible edges. */
function smoothed(gainsAt: (x: number, y: number) => number[]) {
  const last = PEAK_GRID - 1;
  const grid = Array.from({ length: PEAK_GRID * PEAK_GRID }, (_, i) => gainsAt(i % PEAK_GRID / last, Math.floor(i / PEAK_GRID) / last));
  return (x: number, y: number) => {
    const gx = Math.max(0, Math.min(last, x * last)), gy = Math.max(0, Math.min(last, y * last));
    const x0 = Math.min(last - 1, Math.floor(gx)), y0 = Math.min(last - 1, Math.floor(gy)), fx = gx - x0, fy = gy - y0;
    const at = (dx: number, dy: number, c: number) => grid[(y0 + dy) * PEAK_GRID + x0 + dx][c];
    return [0, 1, 2].map((c) => (at(0, 0, c) * (1 - fx) + at(1, 0, c) * fx) * (1 - fy) + (at(0, 1, c) * (1 - fx) + at(1, 1, c) * fx) * fy);
  };
}

const exposedWithin = (gain: number[], limit: number) => {
  const scale = Math.min(1, limit / Math.max(...gain));
  return gain.map((value) => value * scale);
};

/**
 * Full correction on the frame, which a dim capture needs to come out white. Inside the photo window it fades to
 * what the photo's own neutrals allow, with less brightening so faces don't wash out.
 */
function blendedGains(print: RGBAImage, photo: Rect, frameAt: (x: number, y: number) => number[]) {
  const { width, height } = print;
  const feather = Math.max(width, height) * FEATHER;
  const photoAt = (x: number, y: number) => exposedWithin(frameAt(x, y), MAX_PHOTO_GAIN);
  const strength = colorStrength(photoNeutrals(print, photo, feather), photoAt);
  const data = new Float32Array(GRID * GRID * 3);
  for (let gy = 0; gy < GRID; gy++) {
    for (let gx = 0; gx < GRID; gx++) {
      const x = (gx + 0.5) / GRID, y = (gy + 0.5) / GRID;
      const depth = Math.min(x * width - photo.x, photo.x + photo.w - x * width, y * height - photo.y, photo.y + photo.h - y * height);
      const t = Math.max(0, Math.min(1, depth / feather)), weight = t * t * (3 - 2 * t);
      const frame = frameAt(x, y), inside = weight ? scaleColor(photoAt(x, y), strength) : frame;
      frame.forEach((gain, c) => { data[(gy * GRID + gx) * 3 + c] = gain + (inside[c] - gain) * weight; });
    }
  }
  return data;
}
