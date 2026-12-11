import { Rect } from "./innerPhoto";
import { RGBAImage } from "./raster";

export type GainGrid = { cols: number; rows: number; data: Float32Array };

export const DENOISE = { diameter: 5, sigmaColor: 30, sigmaSpace: 3 };
export const SHARPEN = { sigma: 2, amount: 0.25 };

const GRID = 17;
const SAMPLE_SIDE = 240;
const TARGET = 0.86;
const MIN_GAIN = 0.8;
const MAX_GAIN = 2.5;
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

function frameSamples(print: RGBAImage, photo: Rect): Samples {
  const { width: w, height: h, data } = print;
  const step = Math.max(1, Math.round(Math.max(w, h) / SAMPLE_SIDE));
  const inset = Math.round(Math.max(w, h) * 0.012);
  const s: Samples = { x: [], y: [], r: [], g: [], b: [], lum: [] };
  for (let y = inset; y < h - inset; y += step) {
    for (let x = inset; x < w - inset; x += step) {
      const inPhoto = x > photo.x - inset && x < photo.x + photo.w + inset && y > photo.y - inset && y < photo.y + photo.h + inset;
      if (inPhoto) continue;
      const o = (y * w + x) * 4;
      const r = LINEAR[data[o]], g = LINEAR[data[o + 1]], b = LINEAR[data[o + 2]];
      s.x.push(x / w);
      s.y.push(y / h);
      s.r.push(r);
      s.g.push(g);
      s.b.push(b);
      s.lum.push((r + g + b) / 3);
    }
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

export function frameGainGrid(print: RGBAImage, photo: Rect | null): GainGrid | null {
  if (!photo) return null;
  const s = frameSamples(print, photo);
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
  const fields = new Float32Array(GRID * GRID * 3);
  let peak = [0, 0, 0];
  for (let gy = 0; gy < GRID; gy++) {
    for (let gx = 0; gx < GRID; gx++) {
      const x = gx / (GRID - 1), y = gy / (GRID - 1);
      const field = [fr, fg, fb].map((k) => Math.max(evaluate(k, x, y), 1e-3));
      field.forEach((f, c) => { fields[(gy * GRID + gx) * 3 + c] = f; });
      peak = peak.map((p, c) => Math.max(p, field[c]));
    }
  }
  const level = Math.max(TARGET, (peak[0] + peak[1] + peak[2]) / 3);
  const data = fields.map((f) => Math.min(MAX_GAIN, Math.max(MIN_GAIN, level / f)) ** (1 / 2.2));
  return { cols: GRID, rows: GRID, data };
}
