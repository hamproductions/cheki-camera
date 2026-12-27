import type { Point } from "./geometry";
import type { Rect } from "./innerPhoto";
import { createImage, RGBAImage } from "./raster";
import { checkpoint } from "../engine/background";

export type FaceMarks = { score: number; eyes: [Point, Point]; mouth: Point };
export type ReadFaces = (image: RGBAImage) => Promise<FaceMarks[]>;

const SIDE = 512;
const STEPS = 8;
const DIAGONAL_FIT = 400;
const BACKGROUND = 128;
const MIN_SCORE = 0.55;
const SCORE_POWER = 4;
const OPPOSING_LEAD = 1.5;
const CARD = { weight: 0.7, lead: 1.2 };
const PHOTO = { weight: 0.3, lead: 5 };
const CLOSER = { weight: 1.8, lead: 5 };
const PHOTO_CROPS = [[0, 0, 1], [0.175, 0.175, 0.65], [0, 0, 0.6], [0.4, 0, 0.6], [0, 0.4, 0.6], [0.4, 0.4, 0.6]];

const LEVELS = { samples: 60, low: 0.02, high: 0.98, span: 235, strongest: 5, needed: 1.6 };

/** Stretches each colour of a dark or tinted window over the full range, since the face model finds little there. */
function levelsOf({ width, data }: RGBAImage, { x, y, w, h }: Rect) {
  const values: number[][] = [[], [], []];
  for (let j = 0; j < LEVELS.samples; j++) {
    for (let i = 0; i < LEVELS.samples; i++) {
      const o = (Math.floor(y + h * (j + 0.5) / LEVELS.samples) * width + Math.floor(x + w * (i + 0.5) / LEVELS.samples)) * 4;
      for (let c = 0; c < 3; c++) values[c].push(data[o + c]);
    }
  }
  const levels = values.map((channel) => {
    channel.sort((a, b) => a - b);
    const low = channel[Math.floor(LEVELS.low * channel.length)], high = channel[Math.floor(LEVELS.high * channel.length)];
    return { low, gain: Math.min(LEVELS.strongest, Math.max(1, LEVELS.span / Math.max(1, high - low))) };
  });
  return levels.some(({ gain }) => gain >= LEVELS.needed) ? levels : null;
}

function tilted({ width, data }: RGBAImage, window: Rect, step: number, levels: ReturnType<typeof levelsOf>) {
  const output = createImage(SIDE, SIDE);
  output.data.fill(BACKGROUND);
  const angle = step * 2 * Math.PI / STEPS, cos = Math.cos(angle), sin = Math.sin(angle);
  const scale = step % 2 ? DIAGONAL_FIT / Math.hypot(window.w, window.h) : SIDE / Math.max(window.w, window.h);
  const left = Math.ceil(window.x), top = Math.ceil(window.y);
  const right = Math.floor(window.x + window.w) - 1, bottom = Math.floor(window.y + window.h) - 1;
  for (let y = 0, o = 0; y < SIDE; y++) {
    for (let x = 0; x < SIDE; x++, o += 4) {
      const dx = x + 0.5 - SIDE / 2, dy = y + 0.5 - SIDE / 2;
      const u = window.x + window.w / 2 + (cos * dx + sin * dy) / scale - 0.5;
      const v = window.y + window.h / 2 + (cos * dy - sin * dx) / scale - 0.5;
      if (u < left || v < top || u >= right || v >= bottom) continue;
      const x0 = Math.floor(u), y0 = Math.floor(v), fx = u - x0, fy = v - y0;
      const i = (y0 * width + x0) * 4, j = i + width * 4;
      for (let c = 0; c < 3; c++) {
        const value = (data[i + c] * (1 - fx) + data[i + 4 + c] * fx) * (1 - fy) + (data[j + c] * (1 - fx) + data[j + 4 + c] * fx) * fy;
        output.data[o + c] = levels ? Math.max(0, Math.min(255, (value - levels[c].low) * levels[c].gain)) : value;
      }
      output.data[o + 3] = 255;
    }
  }
  return output;
}

async function faceVotes(print: RGBAImage, windows: Rect[], readFaces: ReadFaces, careful: boolean) {
  const weights = [0, 0, 0, 0];
  for (const window of windows) {
    const levels = careful ? levelsOf(print, window) : null;
    for (let step = 0; step < STEPS; step++) {
      await checkpoint();
      for (const { score, eyes: [a, b], mouth } of await readFaces(tilted(print, window, step, levels))) {
        if (score < MIN_SCORE) continue;
        const lean = Math.atan2((a.x + b.x) / 2 - mouth.x, mouth.y - (a.y + b.y) / 2) * 180 / Math.PI;
        const quarter = Math.round((lean - step * 360 / STEPS) / 90);
        weights[((-quarter % 4) + 4) % 4] += score ** SCORE_POWER;
      }
    }
  }
  return weights;
}

function turnFrom(weights: number[], { weight, lead }: typeof CARD, halfTurn = false) {
  const best = weights.indexOf(Math.max(...weights));
  return (best % 2 || halfTurn) && weights[best] >= weight && weights[best] >= lead * weights[0] && weights[best] >= OPPOSING_LEAD * weights[(best + 2) % 4] ? best : 0;
}

const whole = ({ width, height }: RGBAImage): Rect => ({ x: 0, y: 0, w: width, h: height });
const cropsOf = ({ x, y, w, h }: Rect) => PHOTO_CROPS.map(([left, top, size]) => ({ x: x + left * w, y: y + top * h, w: size * w, h: size * h }));

/** Looks closer only when the whole picture shows no face. `careful` is false for prints stored before those rules, see `carefulTurns`. */
export async function cardTurns(print: RGBAImage, photoWindow: Rect | undefined, readFaces: ReadFaces, careful: boolean) {
  const window = photoWindow ?? whole(print), votes = await faceVotes(print, [window], readFaces, careful);
  if (!careful || Math.max(...votes) >= CARD.weight) return turnFrom(votes, CARD);
  return turnFrom(await faceVotes(print, cropsOf(window).slice(1), readFaces, careful), CLOSER);
}

/** `halfTurn`: also turns a print that stands on its head, for one whose corners say nothing about that. */
export const photoTurns = async (print: RGBAImage, readFaces: ReadFaces, careful: boolean, halfTurn = false) =>
  turnFrom(await faceVotes(print, cropsOf(whole(print)), readFaces, careful), PHOTO, halfTurn);
