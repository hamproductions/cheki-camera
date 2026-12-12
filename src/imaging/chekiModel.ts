import { applyHomography, dist, homography, Point, Quad, quadSides } from "./geometry";

export type ChekiDetectionResult = { outer: Quad; inner: Quad; confidence: number };
export type PhotoRect = { top: number; bottom: number; left: number; right: number };
export type ChekiInk = {
  photoRect: PhotoRect | null;
  cardFromImage: number[];
  quarterTurn: boolean;
  alpha: Uint8Array;
  color: Uint8Array;
};
export type InkMatte = Pick<ChekiInk, "alpha" | "color">;
export type Letterbox = { scale: number; width: number; height: number; left: number; top: number };
export type ModelOutput = ArrayLike<number>;

export const POSE_SIZE = 640;
export const POSE_CONTENT = 480;
export const POSE_PAD = 114;
export const INK_WIDTH = 1024;
export const INK_HEIGHT = 1536;
export const MIN_CONFIDENCE = 0.5;

const POSE_ROWS = 29;
const CANDIDATE_SCORE = 0.3;
const NMS_IOU = 0.5;
const MATTE_SCALE = INK_WIDTH / 512;
export const MATTE = {
  band: 7 * MATTE_SCALE,
  sigma: 9 * MATTE_SCALE,
  backgroundReach: 3,
  inkReach: 4,
  minComponent: 24 * MATTE_SCALE * MATTE_SCALE,
  keep: 2 * MATTE_SCALE,
  support: 0.02,
  projectionFloor: 0.15,
  projectionRange: 0.35,
  rawFloor: 0.35,
  rawRange: 0.3,
  contrastFloor: 25,
  contrastRange: 35,
  alphaFloor: 0.3,
  edgeLevel: 0.3,
  edgeReach: 0.04,
  edgeRun: 0.12,
  edgeGrowAcross: 2,
  edgeGrowAlong: 7
};
const FILL_TOLERANCE = 0.09;
const BOUNDS_TOLERANCE = 0.5;
const UNIT: Point[] = [{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 1, y: 1 }, { x: 0, y: 1 }];

const scratch = new Float32Array(1);
const scratchBits = new Uint32Array(scratch.buffer);

function toHalf(value: number) {
  scratch[0] = value;
  const bits = scratchBits[0];
  const exponent = ((bits >>> 23) & 0xff) - 112;
  if (exponent <= 0) return 0;
  const mantissa = bits & 0x7fffff;
  return ((exponent << 10) | (mantissa >> 13)) + ((mantissa >> 12) & 1);
}

export function fromHalf(half: number) {
  const exponent = (half >> 10) & 0x1f;
  const mantissa = half & 0x3ff;
  const sign = half & 0x8000 ? -1 : 1;
  if (exponent === 0) return sign * mantissa * 2 ** -24;
  if (exponent === 31) return mantissa ? NaN : sign * Infinity;
  return sign * (1 + mantissa / 1024) * 2 ** (exponent - 15);
}

const BYTE_HALF = Uint16Array.from({ length: 256 }, (_, value) => toHalf(value / 255));
let halfProbability: Uint8Array | undefined;

const inkProbability = (logit: number) => Math.round(255 / (1 + Math.exp(-logit)));
const reader = (data: ModelOutput) => data instanceof Uint16Array ? (i: number) => fromHalf(data[i]) : (i: number) => data[i];

export function packTensor(bytes: ArrayLike<number>, stride: number, count: number) {
  const tensor = new Uint16Array(count * 3);
  for (let i = 0, o = 0; i < count; i++, o += stride) {
    tensor[i] = BYTE_HALF[bytes[o]];
    tensor[count + i] = BYTE_HALF[bytes[o + 1]];
    tensor[count * 2 + i] = BYTE_HALF[bytes[o + 2]];
  }
  return tensor;
}

export function packLetterbox(bytes: Uint8ClampedArray, box: Letterbox) {
  const plane = POSE_SIZE * POSE_SIZE;
  const tensor = new Uint16Array(plane * 3).fill(BYTE_HALF[POSE_PAD]);
  let source = 0;
  for (let y = 0; y < box.height; y++) {
    const row = (box.top + y) * POSE_SIZE + box.left;
    for (let x = 0; x < box.width; x++, source += 4) {
      const target = row + x;
      tensor[target] = BYTE_HALF[bytes[source]];
      tensor[plane + target] = BYTE_HALF[bytes[source + 1]];
      tensor[plane * 2 + target] = BYTE_HALF[bytes[source + 2]];
    }
  }
  return tensor;
}

export function letterbox(width: number, height: number): Letterbox {
  const scale = POSE_CONTENT / Math.max(width, height);
  const w = Math.max(1, Math.round(width * scale)), h = Math.max(1, Math.round(height * scale));
  return { scale, width: w, height: h, left: (POSE_SIZE - w) >> 1, top: (POSE_SIZE - h) >> 1 };
}

export function decodePose(data: ModelOutput, box: Letterbox): ChekiDetectionResult[] {
  const anchors = data.length / POSE_ROWS;
  const at = reader(data);
  const candidates: { score: number; index: number }[] = [];
  for (let i = 0; i < anchors; i++) {
    const score = at(4 * anchors + i);
    if (score > CANDIDATE_SCORE) candidates.push({ score, index: i });
  }
  candidates.sort((a, b) => b.score - a.score);
  const kept: { score: number; index: number; rect: number[] }[] = [];
  for (const { score, index } of candidates) {
    const cx = at(index), cy = at(anchors + index), w = at(2 * anchors + index), h = at(3 * anchors + index);
    const rect = [cx - w / 2, cy - h / 2, cx + w / 2, cy + h / 2];
    const overlaps = kept.some(({ rect: other }) => {
      const inter = Math.max(0, Math.min(rect[2], other[2]) - Math.max(rect[0], other[0])) * Math.max(0, Math.min(rect[3], other[3]) - Math.max(rect[1], other[1]));
      return inter / (w * h + (other[2] - other[0]) * (other[3] - other[1]) - inter + 1e-6) >= NMS_IOU;
    });
    if (!overlaps) kept.push({ score, index, rect });
  }
  return kept.map(({ score, index }) => {
    const points = Array.from({ length: 8 }, (_, k) => ({
      x: (at((5 + k * 3) * anchors + index) - box.left) / box.scale,
      y: (at((6 + k * 3) * anchors + index) - box.top) / box.scale
    }));
    return { outer: points.slice(0, 4) as Quad, inner: points.slice(4) as Quad, confidence: score };
  });
}

export function decodeInk(data: ModelOutput) {
  const probability = new Uint8Array(data.length);
  let half = data instanceof Uint16Array ? data : null;
  if (!half && ArrayBuffer.isView(data) && Object.prototype.toString.call(data) === "[object Float16Array]") {
    half = new Uint16Array(data.buffer, data.byteOffset, data.length);
  }
  if (half) {
    halfProbability ??= Uint8Array.from({ length: 65536 }, (_, half) => inkProbability(fromHalf(half)) || 0);
    for (let i = 0; i < probability.length; i++) probability[i] = halfProbability[half[i]];
  } else {
    for (let i = 0; i < probability.length; i++) probability[i] = inkProbability(data[i]);
  }
  return probability;
}

export function fullImageQuad({ width, height }: { width: number; height: number }): Quad {
  return [{ x: 0, y: 0 }, { x: width, y: 0 }, { x: width, y: height }, { x: 0, y: height }];
}

export function snapToImage(outer: Quad, size: { width: number; height: number }): Quad | null {
  const corners = fullImageQuad(size);
  const limit = FILL_TOLERANCE * Math.hypot(size.width, size.height);
  const turn = [0, 1, 2, 3].find((shift) => outer.every((p, i) => dist(p, corners[(i + shift) % 4]) <= limit));
  return turn === undefined ? null : (outer.map((_, i) => corners[(i + turn) % 4]) as Quad);
}

export function imageBoundsTurn(quad: Quad, size: { width: number; height: number }) {
  const corners = fullImageQuad(size);
  const turn = [0, 1, 2, 3].find((shift) => quad.every((p, i) => dist(p, corners[(i + shift) % 4]) <= BOUNDS_TOLERANCE));
  return turn ?? null;
}

export function fillsImage(outer: Quad, size: { width: number; height: number }) {
  return snapToImage(outer, size) !== null;
}

export function cardQuad(outer: Quad): Quad {
  const sides = quadSides(outer);
  return sides.top + sides.bottom > sides.left + sides.right ? [outer[3], outer[0], outer[1], outer[2]] : outer;
}

export function cardHomography(outer: Quad, size: { width: number; height: number }) {
  return homography(cardQuad(outer).map((p) => ({ x: p.x / size.width, y: p.y / size.height })), UNIT);
}

export function photoRectFromInner(cardFromImage: number[], inner: Point[], size: { width: number; height: number } = { width: 1, height: 1 }): PhotoRect {
  const points = inner.map((p) => applyHomography(cardFromImage, { x: p.x / size.width, y: p.y / size.height }));
  const clamp = (value: number) => Math.max(0, Math.min(1, value));
  return {
    top: clamp(Math.min(...points.map((p) => p.y))),
    bottom: clamp(Math.max(...points.map((p) => p.y))),
    left: clamp(Math.min(...points.map((p) => p.x))),
    right: clamp(Math.max(...points.map((p) => p.x)))
  };
}

export function projectPhotoRect(cardFromImage: number[], rect: PhotoRect) {
  return photoRectFromInner(cardFromImage, [{ x: rect.left, y: rect.top }, { x: rect.right, y: rect.top }, { x: rect.right, y: rect.bottom }, { x: rect.left, y: rect.bottom }]);
}
