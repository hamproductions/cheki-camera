import { runChekiModel } from "./chekiRuntime";
import type { Rect } from "./innerPhoto";
import type { RGBAImage } from "./raster";
import { checkpoint } from "../engine/background";

const SIDE = 320;
const STRIDES = [8, 16, 32];
const VALUES = 16;
const MIN_SCORE = 0.5;
const LEVELS = { low: 0.02, high: 0.98, span: 235, strongest: 5 };
/** Finds closer together than this part of a face are the same face. */
const SAME_FACE = 0.6;
/** A face as tall as this part of the picture counts in full. */
const FULL_SIZE = 0.12;
const SCORE_POWER = 3;
/** How much less certain a view may be before it hardly counts. */
const SOFTNESS = 0.06;
const TURN = { weight: 0.3, lead: 2.5, opposing: 1.3, least: 0.02 };

type Small = { width: number; height: number; planes: Float32Array[] };
type Find = { view: number; score: number; size: number; x: number; y: number };

/** The window at the size the model reads, as blue, green and red planes. */
function shrink({ width, height, data }: RGBAImage, window: Rect): Small {
  const scale = SIDE / Math.max(window.w, window.h), w = Math.min(SIDE, Math.max(1, Math.round(window.w * scale))), h = Math.min(SIDE, Math.max(1, Math.round(window.h * scale)));
  const planes = STRIDES.map(() => new Float32Array(w * h));
  const span = (start: number, length: number, i: number, count: number, limit: number) => {
    const from = Math.min(limit - 1, Math.max(0, Math.floor(start + length * i / count)));
    return [from, Math.min(limit, Math.max(from + 1, Math.floor(start + length * (i + 1) / count)))];
  };
  for (let y = 0; y < h; y++) {
    const [top, bottom] = span(window.y, window.h, y, h, height);
    for (let x = 0; x < w; x++) {
      const [left, right] = span(window.x, window.w, x, w, width);
      let red = 0, green = 0, blue = 0;
      for (let row = top; row < bottom; row++) {
        for (let o = (row * width + left) * 4, end = (row * width + right) * 4; o < end; o += 4) {
          red += data[o]; green += data[o + 1]; blue += data[o + 2];
        }
      }
      const count = (bottom - top) * (right - left);
      [blue, green, red].forEach((sum, c) => { planes[c][y * w + x] = sum / count; });
    }
  }
  return { width: w, height: h, planes: planes.map(stretched) };
}

/** Coloured or dim light leaves a channel only a small range, in which the model finds little. */
function stretched(plane: Float32Array) {
  const sorted = plane.slice().sort(), low = sorted[Math.floor(LEVELS.low * sorted.length)], high = sorted[Math.floor(LEVELS.high * sorted.length)];
  const gain = Math.min(LEVELS.strongest, Math.max(1, LEVELS.span / Math.max(1, high - low)));
  return plane.map((value) => Math.min(255, Math.max(0, (value - low) * gain)));
}

/** Where a point of the picture turned clockwise by `view` quarters lies in the picture itself. */
function unturned(view: number, x: number, y: number, { width, height }: Small) {
  return view === 0 ? [x, y] : view === 1 ? [y, height - 1 - x] : view === 2 ? [width - 1 - x, height - 1 - y] : [width - 1 - y, x];
}

async function findIn(small: Small, view: number): Promise<Find[]> {
  const input = new Float32Array(3 * SIDE * SIDE), [w, h] = view % 2 ? [small.height, small.width] : [small.width, small.height];
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const [u, v] = unturned(view, x, y, small);
      for (let c = 0; c < 3; c++) input[(c * SIDE + y) * SIDE + x] = small.planes[c][v * small.width + u];
    }
  }
  const output = await runChekiModel("face", input, [1, 3, SIDE, SIDE]), finds: Find[] = [];
  let o = 0;
  for (const stride of STRIDES) {
    const cells = SIDE / stride;
    for (let i = 0; i < cells * cells; i++, o += VALUES) {
      const score = Math.sqrt(Math.max(0, Number(output[o]) * Number(output[o + 1])));
      if (score < MIN_SCORE) continue;
      const [x, y] = unturned(view, (i % cells + Number(output[o + 2])) * stride, (Math.floor(i / cells) + Number(output[o + 3])) * stride, small);
      finds.push({ view, score, size: Math.exp(Number(output[o + 5])) * stride / SIDE, x, y });
    }
  }
  return finds;
}

function facesOf(finds: Find[]) {
  const faces: (Find & { scores: number[] })[] = [];
  for (const find of finds.sort((a, b) => b.score - a.score)) {
    const known = faces.find(({ x, y, size }) => Math.hypot(x - find.x, y - find.y) < SAME_FACE * SIDE * Math.max(size, find.size));
    if (known) known.scores[find.view] = Math.max(known.scores[find.view], find.score);
    else faces.push({ ...find, scores: [0, 1, 2, 3].map((view) => view === find.view ? find.score : 0) });
  }
  return faces;
}

/**
 * Quarter turns to the right that bring the picture upright, or 0 when its faces don't clearly say so. A face is found
 * in several of the four views, but most surely in the one where it stands upright.
 */
export async function faceTurns(print: RGBAImage, window: Rect) {
  const small = shrink(print, window), finds: Find[] = [], votes = [0, 0, 0, 0];
  for (let view = 0; view < votes.length; view++) {
    await checkpoint();
    finds.push(...await findIn(small, view));
  }
  for (const { scores, score, size } of facesOf(finds)) {
    const shares = scores.map((value) => Math.exp((value - score) / SOFTNESS)), total = shares.reduce((a, b) => a + b, 0);
    shares.forEach((share, view) => { votes[view] += Math.min(1, size / FULL_SIZE) * score ** SCORE_POWER * share / total; });
  }
  const side = votes[1] >= votes[3] ? 1 : 3;
  return votes[side] >= TURN.weight && votes[side] >= TURN.lead * Math.max(TURN.least, votes[0]) && votes[side] >= TURN.opposing * votes[(side + 2) % 4] ? side : 0;
}
