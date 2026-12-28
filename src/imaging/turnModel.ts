import { runChekiModel } from "./chekiRuntime";
import type { Rect } from "./innerPhoto";
import { RGBAImage } from "./raster";

const SIDE = 128;
/** The same stretch the network was trained with. */
const LEVELS = { low: 0.02, high: 0.98, span: 235, strongest: 5 };

/** The window squeezed into a small square, as RGB planes from 0 to 255. */
function shrink({ width, height, data }: RGBAImage, { x, y, w, h }: Rect) {
  const planes = [0, 1, 2].map(() => new Float32Array(SIDE * SIDE));
  for (let j = 0; j < SIDE; j++) {
    const top = Math.max(0, Math.floor(y + h * j / SIDE)), bottom = Math.min(height, Math.max(top + 1, Math.floor(y + h * (j + 1) / SIDE)));
    for (let i = 0; i < SIDE; i++) {
      const left = Math.max(0, Math.floor(x + w * i / SIDE)), right = Math.min(width, Math.max(left + 1, Math.floor(x + w * (i + 1) / SIDE)));
      const sum = [0, 0, 0];
      for (let row = top; row < bottom; row++) for (let o = (row * width + left) * 4, end = (row * width + right) * 4; o < end; o += 4) for (let c = 0; c < 3; c++) sum[c] += data[o + c];
      const count = Math.max(1, (bottom - top) * (right - left));
      for (let c = 0; c < 3; c++) planes[c][j * SIDE + i] = sum[c] / count;
    }
  }
  return planes;
}

function stretched(plane: Float32Array) {
  const sorted = plane.slice().sort(), low = sorted[Math.floor(LEVELS.low * sorted.length)], high = sorted[Math.floor(LEVELS.high * sorted.length)];
  const gain = Math.min(LEVELS.strongest, Math.max(1, LEVELS.span / Math.max(1, high - low)));
  return plane.map((value) => Math.min(255, Math.max(0, (value - low) * gain)) / 127.5 - 1);
}

/**
 * How likely each number of quarter turns to the right brings the picture of a mini cheki upright. A small network
 * trained on public-domain photographs (`assets/models/which-way-up.md`); it needs no visible face.
 */
export async function turnOdds(print: RGBAImage, window: Rect): Promise<number[]> {
  const input = new Float32Array(3 * SIDE * SIDE);
  shrink(print, window).forEach((plane, c) => input.set(stretched(plane), c * SIDE * SIDE));
  const output = Array.from(await runChekiModel("turn", input, [1, 3, SIDE, SIDE]), Number), most = Math.max(...output);
  const odds = output.map((value) => Math.exp(value - most)), total = odds.reduce((a, b) => a + b, 0);
  /** The network counts turns to the left. */
  return [0, 3, 2, 1].map((left) => odds[left] / total);
}
