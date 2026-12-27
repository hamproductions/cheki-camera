import type { Point } from "./geometry";
import type { Rect } from "./innerPhoto";
import { createImage, RGBAImage } from "./raster";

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
const PHOTO_CROPS = [[0, 0, 1], [0.175, 0.175, 0.65], [0, 0, 0.6], [0.4, 0, 0.6], [0, 0.4, 0.6], [0.4, 0.4, 0.6]];

function tilted({ width, data }: RGBAImage, window: Rect, step: number) {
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
        output.data[o + c] = (data[i + c] * (1 - fx) + data[i + 4 + c] * fx) * (1 - fy) + (data[j + c] * (1 - fx) + data[j + 4 + c] * fx) * fy;
      }
      output.data[o + 3] = 255;
    }
  }
  return output;
}

async function faceTurns(print: RGBAImage, windows: Rect[], readFaces: ReadFaces, { weight, lead }: typeof CARD, halfTurn = false) {
  const weights = [0, 0, 0, 0];
  for (const window of windows) {
    for (let step = 0; step < STEPS; step++) {
      for (const { score, eyes: [a, b], mouth } of await readFaces(tilted(print, window, step))) {
        if (score < MIN_SCORE) continue;
        const lean = Math.atan2((a.x + b.x) / 2 - mouth.x, mouth.y - (a.y + b.y) / 2) * 180 / Math.PI;
        const quarter = Math.round((lean - step * 360 / STEPS) / 90);
        weights[((-quarter % 4) + 4) % 4] += score ** SCORE_POWER;
      }
    }
  }
  const best = weights.indexOf(Math.max(...weights));
  return (best % 2 || halfTurn) && weights[best] >= weight && weights[best] >= lead * weights[0] && weights[best] >= OPPOSING_LEAD * weights[(best + 2) % 4] ? best : 0;
}

const whole = ({ width, height }: RGBAImage): Rect => ({ x: 0, y: 0, w: width, h: height });

export const cardTurns = (print: RGBAImage, photoWindow: Rect | undefined, readFaces: ReadFaces) =>
  faceTurns(print, [photoWindow ?? whole(print)], readFaces, CARD);

/** `halfTurn`: also turns a print that stands on its head, for one whose corners say nothing about that. */
export const photoTurns = (print: RGBAImage, readFaces: ReadFaces, halfTurn = false) =>
  faceTurns(print, PHOTO_CROPS.map(([x, y, size]) => ({ x: x * print.width, y: y * print.height, w: size * print.width, h: size * print.height })), readFaces, PHOTO, halfTurn);
