import { Rect } from "./innerPhoto";
import { RGBAImage } from "./raster";

export type SkinMask = { cols: number; rows: number; data: Float32Array };

export const BEAUTY = { workSide: 1200, diameter: 9, sigmaColor: 45, sigmaSpace: 7, texture: 0.35, glow: 1.04, strength: 0.8 };

const MASK_SIDE = 256;
const MAX_DISTANCE = 9;
const MIN_LUMA = 40;
const COVARIANCE_FLOOR = 4;
const FEATHER = 2;

function ycc(data: Uint8ClampedArray, o: number) {
  const r = data[o], g = data[o + 1], b = data[o + 2];
  return [0.299 * r + 0.587 * g + 0.114 * b, 128 + 0.5 * r - 0.4187 * g - 0.0813 * b, 128 - 0.1687 * r - 0.3313 * g + 0.5 * b];
}

function boxBlur(src: Float32Array, cols: number, rows: number, radius: number) {
  const tmp = new Float32Array(src.length), out = new Float32Array(src.length);
  for (let y = 0; y < rows; y++) {
    for (let x = 0; x < cols; x++) {
      let sum = 0, n = 0;
      for (let k = Math.max(0, x - radius); k <= Math.min(cols - 1, x + radius); k++, n++) sum += src[y * cols + k];
      tmp[y * cols + x] = sum / n;
    }
  }
  for (let y = 0; y < rows; y++) {
    for (let x = 0; x < cols; x++) {
      let sum = 0, n = 0;
      for (let k = Math.max(0, y - radius); k <= Math.min(rows - 1, y + radius); k++, n++) sum += tmp[k * cols + x];
      out[y * cols + x] = sum / n;
    }
  }
  return out;
}

export function skinMask(print: RGBAImage, faces: Rect[]): SkinMask | null {
  const { width: w, height: h, data } = print;
  const k = Math.min(1, MASK_SIDE / Math.max(w, h));
  const cols = Math.max(2, Math.round(w * k)), rows = Math.max(2, Math.round(h * k));
  const at = (x: number, y: number) => (Math.min(h - 1, Math.floor(y / k)) * w + Math.min(w - 1, Math.floor(x / k))) * 4;
  const samples: number[][] = [];
  for (const face of faces) {
    const x0 = Math.max(0, Math.floor((face.x + face.w / 4) * k)), x1 = Math.min(cols, Math.ceil((face.x + face.w * 3 / 4) * k));
    const y0 = Math.max(0, Math.floor((face.y + face.h / 4) * k)), y1 = Math.min(rows, Math.ceil((face.y + face.h * 3 / 4) * k));
    for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) samples.push(ycc(data, at(x, y)).slice(1));
  }
  if (samples.length < 8) return null;
  const mean = [0, 1].map((c) => samples.reduce((s, v) => s + v[c], 0) / samples.length);
  const cov = [[0, 0], [0, 0]];
  for (const v of samples) for (let i = 0; i < 2; i++) for (let j = 0; j < 2; j++) cov[i][j] += (v[i] - mean[i]) * (v[j] - mean[j]) / samples.length;
  const a = cov[0][0] + COVARIANCE_FLOOR, b = cov[0][1], d = cov[1][1] + COVARIANCE_FLOOR;
  const det = a * d - b * b;
  if (det <= 0) return null;
  const hard = new Float32Array(cols * rows);
  for (let y = 0; y < rows; y++) {
    for (let x = 0; x < cols; x++) {
      const [luma, cr, cb] = ycc(data, at(x, y));
      const dr = cr - mean[0], db = cb - mean[1];
      const distance = (d * dr * dr - 2 * b * dr * db + a * db * db) / det;
      hard[y * cols + x] = distance < MAX_DISTANCE && luma > MIN_LUMA ? 1 : 0;
    }
  }
  const soft = boxBlur(boxBlur(hard, cols, rows, FEATHER), cols, rows, FEATHER);
  const weights = new Float32Array(cols * rows * 3);
  soft.forEach((v, i) => weights.fill(v * BEAUTY.strength, i * 3, i * 3 + 3));
  return { cols, rows, data: weights };
}
