import { INK_HEIGHT, INK_WIDTH, InkMatte, MATTE, PhotoRect } from "./chekiModel";
import { RGBAImage } from "./raster";

type Field = Float32Array[];

const W = INK_WIDTH, H = INK_HEIGHT, N = W * H;
const FIELD_SHIFT = 2, FIELD_STEP = 1 << FIELD_SHIFT;
const FIELD_W = W >> FIELD_SHIFT, FIELD_H = H >> FIELD_SHIFT, FIELD_N = FIELD_W * FIELD_H;
const FIELD_SHARE = 1 / (FIELD_STEP * FIELD_STEP);
const FAR = 65535;
const DIFFERENCE_SCALE = 4, DIFFERENCE_BINS = 442 * DIFFERENCE_SCALE;

const clamp = (value: number) => (value < 0 ? 0 : value > 1 ? 1 : value);

function filterComponents(on: Uint8Array, keep: (pixels: Int32Array, size: number) => boolean) {
  const seen = new Uint8Array(N);
  const pixels = new Int32Array(N);
  for (let start = 0; start < N; start++) {
    if (!on[start] || seen[start]) continue;
    let size = 0, next = 0;
    pixels[size++] = start;
    seen[start] = 1;
    while (next < size) {
      const index = pixels[next++], x = index % W, y = (index - x) / W;
      const x0 = x > 0 ? x - 1 : x, x1 = x < W - 1 ? x + 1 : x, y1 = y < H - 1 ? y + 1 : y;
      for (let ny = y > 0 ? y - 1 : y; ny <= y1; ny++) {
        for (let neighbor = ny * W + x0, end = ny * W + x1; neighbor <= end; neighbor++) {
          if (!on[neighbor] || seen[neighbor]) continue;
          seen[neighbor] = 1;
          pixels[size++] = neighbor;
        }
      }
    }
    if (!keep(pixels, size)) for (let i = 0; i < size; i++) on[pixels[i]] = 0;
  }
}

function chamferDistance(core: Uint8Array) {
  const distance = new Uint16Array(N).fill(FAR);
  for (let y = 0, i = 0; y < H; y++) {
    for (let x = 0; x < W; x++, i++) {
      if (core[i]) {
        distance[i] = 0;
        continue;
      }
      let best = FAR;
      if (x > 0) best = Math.min(best, distance[i - 1] + 3);
      if (y > 0) {
        best = Math.min(best, distance[i - W] + 3);
        if (x > 0) best = Math.min(best, distance[i - W - 1] + 4);
        if (x < W - 1) best = Math.min(best, distance[i - W + 1] + 4);
      }
      distance[i] = best;
    }
  }
  for (let y = H - 1, i = N - 1; y >= 0; y--) {
    for (let x = W - 1; x >= 0; x--, i--) {
      let best = distance[i];
      if (x < W - 1) best = Math.min(best, distance[i + 1] + 3);
      if (y < H - 1) {
        best = Math.min(best, distance[i + W] + 3);
        if (x < W - 1) best = Math.min(best, distance[i + W + 1] + 4);
        if (x > 0) best = Math.min(best, distance[i + W - 1] + 4);
      }
      distance[i] = best;
    }
  }
  return distance;
}

function boxRadii(sigma: number) {
  const ideal = Math.sqrt(4 * sigma * sigma + 1);
  let lower = Math.floor(ideal);
  if (lower % 2 === 0) lower--;
  const lowerCount = Math.round((12 * sigma * sigma - 3 * lower * lower - 12 * lower - 9) / (-4 * lower - 4));
  return [0, 1, 2].map((pass) => ((pass < lowerCount ? lower : lower + 2) - 1) / 2);
}

function boxPass(source: Float32Array, target: Float32Array, radius: number, horizontal: boolean) {
  const lines = horizontal ? FIELD_H : FIELD_W, length = horizontal ? FIELD_W : FIELD_H;
  const step = horizontal ? 1 : FIELD_W, lineStep = horizontal ? FIELD_W : 1;
  const scale = 1 / (2 * radius + 1);
  for (let line = 0; line < lines; line++) {
    const base = line * lineStep;
    let sum = 0;
    for (let i = 0; i < radius && i < length; i++) sum += source[base + i * step];
    for (let i = 0; i < length; i++) {
      if (i + radius < length) sum += source[base + (i + radius) * step];
      if (i - radius > 0) sum -= source[base + (i - radius - 1) * step];
      target[base + i * step] = sum * scale;
    }
  }
}

function blur(plane: Float32Array, sigma: number, scratch: Float32Array) {
  for (const radius of boxRadii(sigma)) {
    boxPass(plane, scratch, radius, true);
    boxPass(scratch, plane, radius, false);
  }
  return plane;
}

function colorField(weight: Float32Array, colors: Field, sigma: number, reach: number): Field {
  const scratch = new Float32Array(FIELD_N);
  const far = [weight, ...colors].map((plane) => blur(plane.slice(), sigma * reach, scratch));
  const near = [weight, ...colors].map((plane) => blur(plane, sigma, scratch));
  for (let i = 0; i < FIELD_N; i++) {
    const source = near[0][i] > MATTE.support ? near : far;
    const support = Math.max(source[0][i], 1e-4);
    for (let c = 1; c < 4; c++) near[c][i] = source[c][i] / support;
  }
  return near.slice(1);
}

function sampler(planes: Field) {
  const out = new Float32Array(planes.length);
  return (x: number, y: number) => {
    const fieldX = Math.max(0, Math.min(FIELD_W - 1, (x + 0.5) / FIELD_STEP - 0.5)), fieldY = Math.max(0, Math.min(FIELD_H - 1, (y + 0.5) / FIELD_STEP - 0.5));
    const x0 = Math.floor(fieldX), y0 = Math.floor(fieldY);
    const x1 = Math.min(FIELD_W - 1, x0 + 1), y1 = Math.min(FIELD_H - 1, y0 + 1);
    const fx = fieldX - x0, fy = fieldY - y0;
    const a = (1 - fx) * (1 - fy), b = fx * (1 - fy), c = (1 - fx) * fy, d = fx * fy;
    const i00 = y0 * FIELD_W + x0, i01 = y0 * FIELD_W + x1, i10 = y1 * FIELD_W + x0, i11 = y1 * FIELD_W + x1;
    for (let k = 0; k < planes.length; k++) {
      const plane = planes[k];
      out[k] = plane[i00] * a + plane[i01] * b + plane[i10] * c + plane[i11] * d;
    }
    return out;
  };
}

function accumulate(pixels: Uint8ClampedArray, include: (index: number) => boolean) {
  const weight = new Float32Array(FIELD_N);
  const colors = [new Float32Array(FIELD_N), new Float32Array(FIELD_N), new Float32Array(FIELD_N)];
  for (let y = 0, i = 0; y < H; y++) {
    const row = (y >> FIELD_SHIFT) * FIELD_W;
    for (let x = 0; x < W; x++, i++) {
      if (!include(i)) continue;
      const cell = row + (x >> FIELD_SHIFT);
      weight[cell] += FIELD_SHARE;
      colors[0][cell] += FIELD_SHARE * pixels[i * 4];
      colors[1][cell] += FIELD_SHARE * pixels[i * 4 + 1];
      colors[2][cell] += FIELD_SHARE * pixels[i * 4 + 2];
    }
  }
  return { weight, colors };
}

function dropEdgeRuns(source: Uint8Array, rect: PhotoRect) {
  const probability = source.slice();
  const level = MATTE.edgeLevel * 255;
  const reach = Math.max(2, Math.floor(MATTE.edgeReach * W)), need = Math.floor(MATTE.edgeRun * W);
  const sweep = (edge: number, horizontal: boolean) => {
    const length = horizontal ? W : H, span = horizontal ? H : W;
    const along = horizontal ? 1 : W, across = horizontal ? W : 1;
    const first = Math.max(0, edge - reach), last = Math.min(span, edge + reach) - 1;
    const runs: number[] = [];
    for (let line = first; line <= last; line++) {
      for (let i = 0, run = 0; i <= length; i++) {
        if (i < length && probability[line * across + i * along] > level) {
          run++;
          continue;
        }
        if (run >= need) runs.push(line, i - run, i - 1);
        run = 0;
      }
    }
    for (let k = 0; k < runs.length; k += 3) {
      const from = Math.max(0, runs[k + 1] - MATTE.edgeGrowAlong), to = Math.min(length - 1, runs[k + 2] + MATTE.edgeGrowAlong);
      for (let line = Math.max(first, runs[k] - MATTE.edgeGrowAcross); line <= Math.min(last, runs[k] + MATTE.edgeGrowAcross); line++) {
        for (let i = from; i <= to; i++) probability[line * across + i * along] = 0;
      }
    }
  };
  sweep(Math.round(rect.top * H), true);
  sweep(Math.round(rect.bottom * H), true);
  sweep(Math.round(rect.left * W), false);
  sweep(Math.round(rect.right * W), false);
  return probability;
}

export function matteInk(card: RGBAImage, likelihood: Uint8Array, photoRect: PhotoRect | null): InkMatte {
  const probability = photoRect ? dropEdgeRuns(likelihood, photoRect) : likelihood;
  const pixels = card.data;
  const alpha = new Uint8Array(N);
  const color = new Uint8Array(pixels);
  for (let i = 3; i < color.length; i += 4) color[i] = 0;
  const core = new Uint8Array(N);
  for (let i = 0; i < N; i++) core[i] = probability[i] > 127 ? 1 : 0;
  filterComponents(core, (_, size) => size >= MATTE.minComponent);
  const coreIndices = new Int32Array(N);
  let coreCount = 0;
  for (let i = 0; i < N; i++) if (core[i]) coreIndices[coreCount++] = i;
  if (!coreCount) return { alpha, color };

  const distance = chamferDistance(core);
  const band = MATTE.band * 3, keep = MATTE.keep * 3;
  const outside = accumulate(pixels, (i) => distance[i] > band);
  const backgroundField = colorField(outside.weight, outside.colors, MATTE.sigma / FIELD_STEP, MATTE.backgroundReach);
  const background = sampler(backgroundField);

  const difference = new Float32Array(coreCount);
  const histogram = new Uint32Array(DIFFERENCE_BINS);
  for (let k = 0; k < coreCount; k++) {
    const i = coreIndices[k], x = i % W, y = (i - x) / W;
    const bg = background(x, y);
    difference[k] = Math.hypot(pixels[i * 4] - bg[0], pixels[i * 4 + 1] - bg[1], pixels[i * 4 + 2] - bg[2]);
    histogram[Math.min(DIFFERENCE_BINS - 1, Math.floor(difference[k] * DIFFERENCE_SCALE))]++;
  }
  let median = 0;
  for (let seen = histogram[0]; seen * 2 < coreCount; seen += histogram[++median]);
  const strong = new Uint8Array(N);
  for (let k = 0; k < coreCount; k++) if (difference[k] * DIFFERENCE_SCALE >= median + 1) strong[coreIndices[k]] = 1;
  const strokes = accumulate(pixels, (i) => strong[i] === 1);
  const fields = sampler([...backgroundField, ...colorField(strokes.weight, strokes.colors, MATTE.sigma / FIELD_STEP, MATTE.inkReach)]);

  const rawFloor = MATTE.rawFloor * 255;
  const on = new Uint8Array(N);
  for (let y = 0, i = 0; y < H; y++) {
    for (let x = 0; x < W; x++, i++) {
      const inZone = distance[i] <= band;
      if (!inZone && probability[i] <= rawFloor) continue;
      const field = fields(x, y), bgR = field[0], bgG = field[1], bgB = field[2];
      const axisR = field[3] - bgR, axisG = field[4] - bgG, axisB = field[5] - bgB;
      const length = axisR * axisR + axisG * axisG + axisB * axisB;
      const o = i * 4;
      const projection = clamp(((pixels[o] - bgR) * axisR + (pixels[o + 1] - bgG) * axisG + (pixels[o + 2] - bgB) * axisB) / Math.max(length, 1));
      const matted = inZone ? clamp((projection - MATTE.projectionFloor) / MATTE.projectionRange) : 0;
      const raw = clamp((probability[i] / 255 - MATTE.rawFloor) / MATTE.rawRange);
      const contrast = clamp((Math.sqrt(length) - MATTE.contrastFloor) / MATTE.contrastRange);
      const value = matted * contrast + raw * (1 - contrast);
      if (value <= MATTE.alphaFloor) continue;
      on[i] = 1;
      alpha[i] = Math.round(value * 255);
      if (contrast > 0.5) {
        color[o] = field[3];
        color[o + 1] = field[4];
        color[o + 2] = field[5];
      }
    }
  }

  filterComponents(on, (list, size) => {
    for (let k = 0; k < size; k++) if (distance[list[k]] <= keep) return true;
    return false;
  });
  for (let i = 0; i < N; i++) {
    if (!on[i]) alpha[i] = 0;
    color[i * 4 + 3] = alpha[i];
  }
  return { alpha, color };
}
