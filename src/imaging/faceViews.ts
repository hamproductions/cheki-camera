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
/** Views in a full turn, and in a quarter of it. */
const VIEWS = 12, QUARTER = 3;
/** A face that points less far to the side than this (degrees) belongs to somebody who leans their head. */
const LEANING = 54;
/** Nearer than this (degrees) to standing on its head, a face doesn't ask for a quarter turn. */
const LEAST_DOWN = 40;
/** How much the surest views count more than the others when a face's direction is measured. */
const DIRECTION_POWER = 16;

type Small = { width: number; height: number; planes: Float32Array[] };
/** `view`: how many steps to the right the picture was turned when the face was found. */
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

/** A picture turned to the right inside the square the model reads: how to get a point of the square back, and its scale. */
function turned({ width, height }: Small, view: number) {
  const angle = view * 2 * Math.PI / VIEWS, cos = Math.round(Math.cos(angle) * 1e9) / 1e9, sin = Math.round(Math.sin(angle) * 1e9) / 1e9;
  const w = Math.abs(width * cos) + Math.abs(height * sin), h = Math.abs(width * sin) + Math.abs(height * cos), scale = Math.min(1, SIDE / Math.max(w, h));
  const back = (x: number, y: number) => {
    const dx = (x - w * scale / 2) / scale, dy = (y - h * scale / 2) / scale;
    return [width / 2 + cos * dx + sin * dy, height / 2 - sin * dx + cos * dy];
  };
  return { back, scale, width: Math.min(SIDE, Math.round(w * scale)), height: Math.min(SIDE, Math.round(h * scale)) };
}

async function findIn(small: Small, view: number): Promise<Find[]> {
  const input = new Float32Array(3 * SIDE * SIDE), { back, scale, width, height } = turned(small, view);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const [u, v] = back(x + 0.5, y + 0.5), left = Math.floor(u - 0.5), top = Math.floor(v - 0.5), fx = u - 0.5 - left, fy = v - 0.5 - top;
      if (u < 0 || v < 0 || u > small.width || v > small.height) continue;
      const x0 = Math.max(0, left), x1 = Math.min(small.width - 1, left + 1), y0 = Math.max(0, top) * small.width, y1 = Math.min(small.height - 1, top + 1) * small.width;
      for (let c = 0; c < 3; c++) {
        const plane = small.planes[c];
        input[(c * SIDE + y) * SIDE + x] = (plane[y0 + x0] * (1 - fx) + plane[y0 + x1] * fx) * (1 - fy) + (plane[y1 + x0] * (1 - fx) + plane[y1 + x1] * fx) * fy;
      }
    }
  }
  const output = await runChekiModel("face", input, [1, 3, SIDE, SIDE]), finds: Find[] = [];
  let o = 0;
  for (const stride of STRIDES) {
    const cells = SIDE / stride;
    for (let i = 0; i < cells * cells; i++, o += VALUES) {
      const score = Math.sqrt(Math.max(0, Number(output[o]) * Number(output[o + 1])));
      if (score < MIN_SCORE) continue;
      const [x, y] = back((i % cells + Number(output[o + 2])) * stride, (Math.floor(i / cells) + Number(output[o + 3])) * stride);
      finds.push({ view, score, size: Math.exp(Number(output[o + 5])) * stride / SIDE / scale, x, y });
    }
  }
  return finds;
}

function facesOf(finds: Find[]) {
  const faces: (Find & { scores: number[] })[] = [];
  for (const find of finds.slice().sort((a, b) => b.score - a.score)) {
    const known = faces.find(({ x, y, size }) => Math.hypot(x - find.x, y - find.y) < SAME_FACE * SIDE * Math.max(size, find.size));
    if (known) known.scores[find.view] = Math.max(known.scores[find.view], find.score);
    else faces.push({ ...find, scores: Array.from({ length: VIEWS }, (_, view) => view === find.view ? find.score : 0) });
  }
  return faces;
}

const weightOf = ({ size, score }: Find) => Math.min(1, size / FULL_SIZE) * score ** SCORE_POWER;

/** Which quarter turn the faces want, judged by the view in which each is found most surely. 0 when that isn't clear. */
function wantedTurn(finds: Find[]) {
  const votes = [0, 0, 0, 0];
  for (const face of facesOf(finds)) {
    const shares = votes.map((_, turn) => Math.exp((face.scores[turn * QUARTER] - face.score) / SOFTNESS)), total = shares.reduce((a, b) => a + b, 0);
    shares.forEach((share, turn) => { votes[turn] += weightOf(face) * share / total; });
  }
  const side = votes[1] >= votes[3] ? 1 : 3;
  return votes[side] >= TURN.weight && votes[side] >= TURN.lead * Math.max(TURN.least, votes[0]) && votes[side] >= TURN.opposing * votes[(side + 2) % 4] ? side : 0;
}

/** Degrees to the right by which a face has to be turned to stand upright, from all views. */
function direction(scores: number[]) {
  const sum = (part: (angle: number) => number) => scores.reduce((total, score, view) => total + score ** DIRECTION_POWER * part(view * 2 * Math.PI / VIEWS), 0);
  return Math.atan2(sum(Math.sin), sum(Math.cos)) * 180 / Math.PI;
}

/** Tells a picture that lies on its side from an upright one of somebody who leans their head far over. Only the faces that wanted the turn are asked: the others were already counted against it. */
function liesOnSide(finds: Find[], turn: number) {
  let lying = 0, other = 0;
  for (const face of facesOf(finds)) {
    const upright = [0, 1, 2, 3].map((quarter) => face.scores[quarter * QUARTER]);
    if (upright.some((score) => score > upright[turn])) continue;
    const towards = direction(face.scores) * (turn === 1 ? 1 : -1);
    if (towards >= LEANING && towards <= 180 - LEAST_DOWN) lying += weightOf(face);
    else other += weightOf(face);
  }
  return lying >= other;
}

/**
 * Quarter turns to the right that bring the picture upright, or 0 when its faces don't clearly say so. A face is found
 * in several of the four views, but most surely in the one where it stands upright. That flips at 45 degrees, so before a
 * print is turned the views in between tell how far the faces really point to the side. `leaning` is false for prints
 * stored before that was looked at.
 */
export async function faceTurns(print: RGBAImage, window: Rect, leaning: boolean) {
  const small = shrink(print, window), finds: Find[] = [];
  const look = async (view: number) => {
    await checkpoint();
    finds.push(...await findIn(small, view));
  };
  for (let view = 0; view < VIEWS; view += QUARTER) await look(view);
  const turn = wantedTurn(finds);
  if (!turn || !leaning) return turn;
  for (let view = 0; view < VIEWS; view++) if (view % QUARTER) await look(view);
  return liesOnSide(finds, turn) ? turn : 0;
}
