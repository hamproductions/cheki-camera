import { resizeTaps, roundEven, StripSampler } from "./chekiRefine";
import { RGBAImage } from "./raster";

const CHANNELS = 3;
const FIXED = 1024;
const STEPS = 32;
const BLUR = [0.05448868454964294, 0.24420134200323332, 0.40261994689424746, 0.24420134200323332, 0.05448868454964294];

function warp(source: RGBAImage, matrix: number[], width: number, height: number) {
  const strip = new Float32Array(width * height * CHANNELS);
  const { data } = source;
  const maxX = source.width - 1, maxY = source.height - 1;
  const stepX = new Int32Array(width), stepY = new Int32Array(width);
  for (let u = 0; u < width; u++) {
    stepX[u] = roundEven(matrix[0] * u * FIXED);
    stepY[u] = roundEven(matrix[3] * u * FIXED);
  }
  for (let v = 0, o = 0; v < height; v++) {
    const baseX = roundEven((matrix[1] * v + matrix[2]) * FIXED) + FIXED / STEPS / 2;
    const baseY = roundEven((matrix[4] * v + matrix[5]) * FIXED) + FIXED / STEPS / 2;
    for (let u = 0; u < width; u++, o += CHANNELS) {
      const fixedX = (stepX[u] + baseX) >> 5, fixedY = (stepY[u] + baseY) >> 5;
      const x = fixedX >> 5, y = fixedY >> 5, fx = (fixedX & (STEPS - 1)) / STEPS, fy = (fixedY & (STEPS - 1)) / STEPS;
      const x0 = Math.max(0, Math.min(maxX, x)), x1 = Math.max(0, Math.min(maxX, x + 1));
      const y0 = Math.max(0, Math.min(maxY, y)) * source.width, y1 = Math.max(0, Math.min(maxY, y + 1)) * source.width;
      const a = (1 - fx) * (1 - fy), b = fx * (1 - fy), c = (1 - fx) * fy, d = fx * fy;
      const i00 = (y0 + x0) * 4, i01 = (y0 + x1) * 4, i10 = (y1 + x0) * 4, i11 = (y1 + x1) * 4;
      for (let k = 0; k < CHANNELS; k++) strip[o + k] = Math.round(data[i00 + k] * a + data[i01 + k] * b + data[i10 + k] * c + data[i11 + k] * d);
    }
  }
  return strip;
}

function resize(strip: Float32Array, width: number, height: number, columns: number, rows: number) {
  const area = width >= columns && height >= rows;
  const across = resizeTaps(width, columns, area), down = resizeTaps(height, rows, area);
  const narrow = new Float32Array(height * columns * CHANNELS);
  for (let y = 0; y < height; y++) {
    for (let c = 0; c < columns; c++) {
      for (const { index, weight } of across[c]) {
        for (let k = 0; k < CHANNELS; k++) narrow[(y * columns + c) * CHANNELS + k] += weight * strip[(y * width + index) * CHANNELS + k];
      }
    }
  }
  const small = new Float32Array(rows * columns * CHANNELS);
  for (let row = 0; row < rows; row++) {
    for (const { index, weight } of down[row]) {
      for (let i = 0; i < columns * CHANNELS; i++) small[row * columns * CHANNELS + i] += weight * narrow[index * columns * CHANNELS + i];
    }
  }
  return small;
}

function gradient(small: Float32Array, columns: number, rows: number) {
  const line = columns * CHANNELS;
  const blurred = new Float32Array(small.length), smooth = new Float32Array(small.length), output = new Float32Array(small.length);
  const row = (value: number) => Math.max(0, Math.min(rows - 1, value)) * line;
  for (let y = 0; y < rows; y++) {
    for (let i = 0; i < line; i++) {
      let sum = 0;
      for (let tap = -2; tap <= 2; tap++) sum += BLUR[tap + 2] * small[row(y + tap) + i];
      blurred[y * line + i] = sum;
    }
  }
  for (let y = 0; y < rows; y++) {
    for (let c = 0; c < columns; c++) {
      const left = Math.max(0, c - 1) * CHANNELS, right = Math.min(columns - 1, c + 1) * CHANNELS;
      for (let k = 0; k < CHANNELS; k++) smooth[y * line + c * CHANNELS + k] = blurred[y * line + left + k] + 2 * blurred[y * line + c * CHANNELS + k] + blurred[y * line + right + k];
    }
  }
  for (let y = 0; y < rows; y++) {
    for (let i = 0; i < line; i++) output[y * line + i] = (smooth[row(y + 1) + i] - smooth[row(y - 1) + i]) / 4;
  }
  return output;
}

export function openStrips(source: RGBAImage): { sample: StripSampler; close: () => void } {
  return {
    sample: (matrix, width, height, columns, rows) => gradient(resize(warp(source, matrix, width, height), width, height, columns, rows), columns, rows),
    close: () => undefined
  };
}
