import { applyHomography, homography, Point, Quad } from "../imaging/geometry";
import { noiseLevel } from "../imaging/clarity";
import { loadOpenCv } from "../imaging/openCvScan";
import { downscale, RGBAImage } from "../imaging/raster";
import type { BurstFrame, Size } from "../types";
import { readPixels } from "./codec";

/**
 * Extra frames of the same moment, laid onto the print of the first and averaged. A print is flat, so one
 * homography per frame aligns it to a fraction of a pixel, and averaging removes noise without touching detail.
 * Nothing is added that the camera did not see: every output pixel is a weighted mean of real ones.
 */
const ALIGN_SIDE = 1400;
const COARSE = { count: 600, quality: 0.005, spacing: 12, window: 21, levels: 4, roundTrip: 1, error: 2 };
const FINE = { count: 60, quality: 0.03, spacing: 10, window: 31, levels: 2, roundTrip: 0.7, error: 1.2 };
/** Full-size tiles for the exact step, as a share of the print's sides. */
const TILES = { side: 288, across: [0.12, 0.37, 0.63, 0.88], down: [0.08, 0.29, 0.5, 0.71, 0.92] };
/** Noise in flat areas makes points that agree with nothing, so what counts is how many agree, and on a small movement. */
const LEAST = { points: 40, agreeing: 0.2, reach: 0.12, settle: 12 };
const TONE = { cols: 12, rows: 16, least: 0.6, most: 1.6 };
const ROWS = 384;
const MARGIN = 8;
/** Smoothed difference, in levels, at which a place counts half: something moved there, or a reflection did. */
const APART = 10;
const SHARP = { side: 192, power: 4, least: 0.6 };

type Matrix = number[];
type Aligned = { image: RGBAImage; toFrame: Matrix; tone: Float32Array; weight: number };

const multiply = (a: Matrix, b: Matrix): Matrix => Array.from({ length: 9 }, (_, i) => [0, 1, 2].reduce((sum, k) => sum + a[Math.floor(i / 3) * 3 + k] * b[k * 3 + i % 3], 0));
const shift = (x: number, y: number): Matrix => [1, 0, x, 0, 1, y, 0, 0, 1];
const stretch = (x: number, y = x): Matrix => [x, 0, 0, 0, y, 0, 0, 0, 1];

type Cv = any;

function scoped<T>(run: (keep: <M extends { delete(): void }>(mat: M) => M) => T) {
  const mats: { delete(): void }[] = [];
  try {
    return run((mat) => { mats.push(mat); return mat; });
  } finally {
    mats.forEach((mat) => mat.delete());
  }
}

/** Rows `from`…`to` of the print, sampled from a frame. Pixels the frame doesn't cover have alpha 0, or repeat its edge. */
function warpRows(cv: Cv, { data, width, height }: RGBAImage, toFrame: Matrix, columns: number, from: number, to: number, repeat = false): Uint8Array {
  const corners = [{ x: 0, y: from }, { x: columns, y: from }, { x: columns, y: to }, { x: 0, y: to }].map((p) => applyHomography(toFrame, p));
  const ys = corners.map((p) => p.y);
  const top = Math.max(0, Math.min(height - 2, Math.floor(Math.min(...ys)) - 4)), bottom = Math.max(top + 2, Math.min(height, Math.ceil(Math.max(...ys)) + 4));
  return scoped((keep) => {
    const source = keep(new cv.Mat(bottom - top, width, cv.CV_8UC4)), out = keep(new cv.Mat());
    source.data.set(data.subarray(top * width * 4, bottom * width * 4));
    const matrix = keep(cv.matFromArray(3, 3, cv.CV_64F, multiply(shift(-0.5, -top - 0.5), multiply(toFrame, shift(0.5, from + 0.5)))));
    cv.warpPerspective(source, out, matrix, new cv.Size(columns, to - from), cv.INTER_CUBIC | cv.WARP_INVERSE_MAP, repeat ? cv.BORDER_REPLICATE : cv.BORDER_CONSTANT, new cv.Scalar(0, 0, 0, 0));
    return out.data.slice() as Uint8Array;
  });
}

function grayMat(cv: Cv, { data, width, height }: { data: ArrayLike<number>; width: number; height: number }) {
  return scoped((keep) => {
    const rgba = keep(new cv.Mat(height, width, cv.CV_8UC4)), gray = new cv.Mat();
    rgba.data.set(data);
    cv.cvtColor(rgba, gray, cv.COLOR_RGBA2GRAY);
    return gray;
  });
}

type Pairs = { from: number[]; to: number[] };

/** Noise makes corners of its own and moves real ones, so tracking looks at a softened picture. */
const SOFTEN = { least: 1.5, most: 4, perNoise: 2.5, from: 0.7 };
const softening = (noise: number) => Math.max(SOFTEN.least, Math.min(SOFTEN.most, SOFTEN.least + (noise - SOFTEN.from) * SOFTEN.perNoise));

function trackable(cv: Cv, pixels: Parameters<typeof grayMat>[1], blur: number) {
  const gray = grayMat(cv, pixels);
  cv.GaussianBlur(gray, gray, new cv.Size(0, 0), blur, blur, cv.BORDER_DEFAULT);
  return gray;
}

/** Places both pictures show, found by following corners from one to the other and back. */
function follow(cv: Cv, still: Cv, moved: Cv, { count, quality, spacing, window, levels, roundTrip }: typeof COARSE, slack: number): Pairs {
  return scoped((keep) => {
    const pairs: Pairs = { from: [], to: [] };
    const points = keep(new cv.Mat()), mask = keep(new cv.Mat());
    cv.goodFeaturesToTrack(still, points, count, quality, spacing, mask);
    if (!points.rows) return pairs;
    const [ahead, status, distance, back, backStatus, backDistance] = Array.from({ length: 6 }, () => keep(new cv.Mat()));
    const size = new cv.Size(window, window), stop = new cv.TermCriteria(3, 30, 0.01);
    cv.calcOpticalFlowPyrLK(still, moved, points, ahead, status, distance, size, levels, stop);
    cv.calcOpticalFlowPyrLK(moved, still, ahead, back, backStatus, backDistance, size, levels, stop);
    for (let i = 0; i < points.rows; i++) {
      const x = points.data32F[i * 2], y = points.data32F[i * 2 + 1];
      if (!status.data[i] || !backStatus.data[i] || Math.hypot(back.data32F[i * 2] - x, back.data32F[i * 2 + 1] - y) > roundTrip * slack) continue;
      pairs.from.push(x + 0.5, y + 0.5);
      pairs.to.push(ahead.data32F[i * 2] + 0.5, ahead.data32F[i * 2 + 1] + 0.5);
    }
    return pairs;
  });
}

/** The one movement of a flat print that explains the pairs, or null when too few of them agree. */
function motion(cv: Cv, { from, to }: Pairs, error: number): Matrix | null {
  const count = from.length / 2;
  if (count < LEAST.points) return null;
  return scoped((keep) => {
    const a = keep(cv.matFromArray(count, 1, cv.CV_32FC2, from)), b = keep(cv.matFromArray(count, 1, cv.CV_32FC2, to)), agreeing = keep(new cv.Mat());
    const found = keep(cv.findHomography(a, b, cv.RANSAC, error, agreeing));
    if (found.empty() || cv.countNonZero(agreeing) < Math.max(LEAST.points, LEAST.agreeing * count)) return null;
    return Array.from(found.data64F as Float64Array);
  });
}

function crop({ data, width }: RGBAImage, x: number, y: number, w: number, h: number) {
  const out = new Uint8ClampedArray(w * h * 4);
  for (let row = 0; row < h; row++) out.set(data.subarray(((y + row) * width + x) * 4, ((y + row) * width + x + w) * 4), row * w * 4);
  return out;
}

const corners = (width: number, height: number): Point[] => [{ x: 0, y: 0 }, { x: width, y: 0 }, { x: width, y: height }, { x: 0, y: height }];

const within = (step: Matrix | null, { width, height }: Size, limit: number) =>
  !!step && corners(width, height).every((p) => { const q = applyHomography(step, p); return Math.hypot(q.x - p.x, q.y - p.y) < limit; });

/** The movement left after a rough alignment, measured on tiles at full size. */
function settle(cv: Cv, print: RGBAImage, image: RGBAImage, toFrame: Matrix, blur: number): Matrix | null {
  const slack = blur / SOFTEN.least;
  const side = Math.min(TILES.side, print.width, print.height), pairs: Pairs = { from: [], to: [] };
  for (const down of TILES.down) {
    for (const across of TILES.across) {
      const x = Math.round((print.width - side) * across), y = Math.round((print.height - side) * down);
      scoped((keep) => {
        const still = keep(trackable(cv, { data: crop(print, x, y, side, side), width: side, height: side }, blur));
        const moved = keep(trackable(cv, { data: warpRows(cv, image, multiply(toFrame, shift(x, y)), side, 0, side), width: side, height: side }, blur));
        const found = follow(cv, still, moved, FINE, slack);
        for (let i = 0; i < found.from.length; i += 2) {
          pairs.from.push(found.from[i] + x, found.from[i + 1] + y);
          pairs.to.push(found.to[i] + x, found.to[i + 1] + y);
        }
      });
    }
  }
  return motion(cv, pairs, FINE.error * slack);
}

/** How much brighter the first frame is than another, place by place, since a still and a video frame are developed differently. */
function toneOf(still: ArrayLike<number>, moved: ArrayLike<number>, width: number, height: number) {
  const { cols, rows, least, most } = TONE;
  const sums = new Float64Array(cols * rows * 6);
  for (let y = 0; y < height; y += 2) {
    const row = Math.min(rows - 1, Math.floor(y / height * rows));
    for (let x = 0; x < width; x += 2) {
      const o = (y * width + x) * 4;
      if (moved[o + 3] < 255) continue;
      const cell = (row * cols + Math.min(cols - 1, Math.floor(x / width * cols))) * 6;
      for (let c = 0; c < 3; c++) {
        sums[cell + c] += still[o + c] + 1;
        sums[cell + 3 + c] += moved[o + c] + 1;
      }
    }
  }
  return Float32Array.from({ length: cols * rows * 3 }, (_, i) => {
    const cell = Math.floor(i / 3) * 6, c = i % 3;
    return sums[cell + 3 + c] ? Math.max(least, Math.min(most, sums[cell + c] / sums[cell + 3 + c])) : 1;
  });
}

function sharpness(cv: Cv, rows: (from: number, to: number) => ArrayLike<number>, width: number, height: number) {
  const side = Math.min(SHARP.side, width, height);
  const values: number[] = [];
  for (const place of [0.3, 0.5, 0.7]) {
    const from = Math.floor((height - side) * place), pixels = rows(from, from + side);
    scoped((keep) => {
      const gray = keep(grayMat(cv, { data: pixels, width, height: side })), soft = keep(new cv.Mat()), edges = keep(new cv.Mat());
      cv.GaussianBlur(gray, soft, new cv.Size(0, 0), 1.2, 1.2, cv.BORDER_DEFAULT);
      cv.Laplacian(soft, edges, cv.CV_32F);
      for (let i = 0; i < edges.data32F.length; i += 3) values.push(Math.abs(edges.data32F[i]));
    });
  }
  return values.sort((a, b) => a - b)[Math.floor(values.length * 0.98)];
}

function refused(reason: string) {
  console.info(`[burst] frame left out: ${reason}`);
  return null;
}

async function alignTo(cv: Cv, print: RGBAImage, small: RGBAImage, still: Cv, blur: number, sharp: number, frame: BurstFrame, toPhoto: Matrix, photo: Size, colorSpace: PredefinedColorSpace): Promise<Aligned | null> {
  const image = await readPixels(frame.blob, Infinity, colorSpace);
  const [x, y, w, h] = frame.area;
  const guess = multiply(multiply(stretch(image.width / (w * photo.width), image.height / (h * photo.height)), shift(-x * photo.width, -y * photo.height)), toPhoto);
  const k = print.width / small.width, up = stretch(k, print.height / small.height);
  const near = warpRows(cv, image, multiply(guess, up), small.width, 0, small.height);
  const moved = trackable(cv, { data: near, width: small.width, height: small.height }, blur / 2);
  const slack = blur / SOFTEN.least;
  const pairs = follow(cv, still, moved, COARSE, slack);
  moved.delete();
  const step = motion(cv, pairs, COARSE.error * slack);
  if (!step || !within(step, small, LEAST.reach * ALIGN_SIDE)) return refused("it shows something else");
  const rough = multiply(multiply(guess, up), multiply(step, stretch(1 / k, small.height / print.height)));
  const rest = settle(cv, print, image, rough, blur);
  if (!rest || !within(rest, print, LEAST.settle)) return refused("it does not line up");
  const toFrame = multiply(rough, rest);
  const own = sharpness(cv, (from, to) => warpRows(cv, image, toFrame, print.width, from, to), print.width, print.height);
  if (own < sharp * SHARP.least) return refused("it is blurred");
  const settled = warpRows(cv, image, multiply(toFrame, up), small.width, 0, small.height);
  return { image, toFrame, tone: toneOf(small.data, settled, small.width, small.height), weight: own };
}

/** Cuts a flat print out of a picture of any size, a strip at a time. */
export async function cutFlat(area: RGBAImage, quad: Quad, width: number, height: number): Promise<RGBAImage> {
  const cv: Cv = await loadOpenCv(), toFrame = homography(corners(width, height), quad);
  if (!toFrame) throw new Error("Couldn't crop with these corners.");
  const data = new Uint8ClampedArray(width * height * 4);
  for (let from = 0; from < height; from += ROWS) data.set(warpRows(cv, area, toFrame, width, from, Math.min(height, from + ROWS), true), from * width * 4);
  for (let i = 3; i < data.length; i += 4) data[i] = 255;
  return { width, height, data };
}

/** Averages the frames into `print`, whose pixels came from `quad` of the photo. Returns how many frames took part. */
export async function mergeBurst(print: RGBAImage, quad: Quad, photo: Size, frames: BurstFrame[], colorSpace: PredefinedColorSpace = "srgb") {
  const { width, height, data } = print;
  const toPhoto = homography(corners(width, height), quad);
  if (!toPhoto || !frames.length) return 0;
  const cv: Cv = await loadOpenCv();
  const small = downscale(print, ALIGN_SIDE).image;
  const blur = softening(noiseLevel(data, width, height));
  const still = trackable(cv, small, blur / 2);
  const sharp = sharpness(cv, (from, to) => data.subarray(from * width * 4, to * width * 4), width, height);
  const aligned: Aligned[] = [];
  try {
    for (const frame of frames) {
      const found = await alignTo(cv, print, small, still, blur, sharp, frame, toPhoto, photo, colorSpace).catch((error) => {
        console.warn("Could not use an extra frame", error);
        return null;
      });
      if (found) aligned.push(found);
    }
  } finally {
    still.delete();
  }
  if (!aligned.length) return 0;
  const best = Math.max(sharp, ...aligned.map(({ weight }) => weight));
  const first = (sharp / best) ** SHARP.power;
  aligned.forEach((frame) => { frame.weight = (frame.weight / best) ** SHARP.power; });
  let above = new Uint8ClampedArray(0);
  for (let from = 0; from < height; from += ROWS) {
    const to = Math.min(height, from + ROWS), top = Math.max(0, from - MARGIN), bottom = Math.min(height, to + MARGIN);
    const source = new Uint8ClampedArray((bottom - top) * width * 4);
    source.set(above);
    source.set(data.subarray(from * width * 4, bottom * width * 4), above.length);
    above = data.slice(Math.max(0, to - MARGIN) * width * 4, to * width * 4);
    blendRows(cv, source, data, width, height, { from, to, top, bottom }, first, aligned);
  }
  return aligned.length;
}

type Strip = { from: number; to: number; top: number; bottom: number };

function softened(cv: Cv, pixels: ArrayLike<number>, width: number, rows: number): Uint8Array {
  return scoped((keep) => {
    const source = keep(new cv.Mat(rows, width, cv.CV_8UC4)), out = keep(new cv.Mat());
    source.data.set(pixels);
    cv.GaussianBlur(source, out, new cv.Size(0, 0), 2, 2, cv.BORDER_DEFAULT);
    return out.data.slice();
  });
}

function toneRow(tone: Float32Array, y: number, width: number) {
  const { cols, rows } = TONE;
  const gy = Math.max(0, Math.min(rows - 1, y * rows - 0.5)), y0 = Math.floor(gy), y1 = Math.min(rows - 1, y0 + 1), fy = gy - y0;
  const out = new Float32Array(width * 3);
  for (let x = 0; x < width; x++) {
    const gx = Math.max(0, Math.min(cols - 1, (x + 0.5) / width * cols - 0.5)), x0 = Math.floor(gx), x1 = Math.min(cols - 1, x0 + 1), fx = gx - x0;
    for (let c = 0; c < 3; c++) out[x * 3 + c] = (tone[(y0 * cols + x0) * 3 + c] * (1 - fx) + tone[(y0 * cols + x1) * 3 + c] * fx) * (1 - fy) + (tone[(y1 * cols + x0) * 3 + c] * (1 - fx) + tone[(y1 * cols + x1) * 3 + c] * fx) * fy;
  }
  return out;
}

function blendRows(cv: Cv, source: Uint8ClampedArray, out: Uint8ClampedArray, width: number, height: number, { from, to, top, bottom }: Strip, first: number, frames: Aligned[]) {
  const rows = bottom - top;
  const soft = softened(cv, source, width, rows);
  const sum = new Float32Array((to - from) * width * 3), weights = new Float32Array((to - from) * width).fill(first);
  for (let i = (from - top) * width * 4, o = 0; o < sum.length; i += 4, o += 3) for (let c = 0; c < 3; c++) sum[o + c] = source[i + c] * first;
  for (const { image, toFrame, tone, weight } of frames) {
    const pixels = warpRows(cv, image, toFrame, width, top, bottom), blurred = softened(cv, pixels, width, rows);
    for (let y = from; y < to; y++) {
      const gain = toneRow(tone, (y + 0.5) / height, width);
      for (let x = 0, i = (y - top) * width * 4, p = (y - from) * width; x < width; x++, i += 4, p++) {
        if (blurred[i + 3] < 255 || pixels[i + 3] < 255) continue;
        let apart = 0;
        for (let c = 0; c < 3; c++) apart = Math.max(apart, Math.abs(blurred[i + c] * gain[x * 3 + c] - soft[i + c]));
        const share = weight / (1 + (apart / APART) ** 4);
        weights[p] += share;
        for (let c = 0; c < 3; c++) sum[p * 3 + c] += pixels[i + c] * gain[x * 3 + c] * share;
      }
    }
  }
  for (let p = 0, o = from * width * 4; p < weights.length; p++, o += 4) for (let c = 0; c < 3; c++) out[o + c] = sum[p * 3 + c] / weights[p];
}
