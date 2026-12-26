import { blendDetail, calmColour, CLARITY, Clarity, clarityFor, edgeStrength, noiseLevel } from "./clarity";
import { rollOff, shoulderScale } from "./highlights";
import { loadOpenCv } from "./openCvScan";
import { GainGrid } from "./printEnhance";
import { RGBAImage } from "./raster";
import { BEAUTY, SkinMask } from "./skinMask";
import { timedSync } from "../engine/progress";

type Mat = { delete(): void; convertTo(dst: Mat, type: number, alpha?: number): void; data: Uint8Array; data32F: Float32Array };
type Cv = {
  Mat: new () => Mat;
  Size: new (width: number, height: number) => unknown;
  CV_8U: number;
  CV_32F: number;
  CV_32FC3: number;
  CV_8UC3: number;
  CV_32FC1: number;
  COLOR_RGBA2RGB: number;
  COLOR_RGB2RGBA: number;
  COLOR_RGB2YCrCb: number;
  COLOR_YCrCb2RGB: number;
  BORDER_DEFAULT: number;
  INTER_LINEAR: number;
  INTER_AREA: number;
  matFromImageData(image: ImageData): Mat;
  matFromArray(rows: number, cols: number, type: number, data: ArrayLike<number>): Mat;
  cvtColor(src: Mat, dst: Mat, code: number): void;
  bilateralFilter(src: Mat, dst: Mat, d: number, sigmaColor: number, sigmaSpace: number, border: number): void;
  resize(src: Mat, dst: Mat, size: unknown, fx: number, fy: number, interpolation: number): void;
  multiply(a: Mat, b: Mat, dst: Mat, scale: number): void;
  add(a: Mat, b: Mat, dst: Mat): void;
  subtract(a: Mat, b: Mat, dst: Mat): void;
  GaussianBlur(src: Mat, dst: Mat, size: unknown, sigmaX: number, sigmaY: number, border: number): void;
  addWeighted(a: Mat, alpha: number, b: Mat, beta: number, gamma: number, dst: Mat): void;
};

const STRIP = 512;
/** Further than any filter below reaches, and even so that half-size colour lines up between strips. */
const OVERLAP = 32;

const DITHER = (() => {
  let state = 1;
  return Float32Array.from({ length: 1 << 14 }, () => (state = (state * 48271) % 2147483647) / 2147483647 - 0.5);
})();

type Strip = { from: number; to: number; top: number; bottom: number };

/**
 * Multiplies a strip by the gain field and rolls off highlights, rounding once. Brightening spreads 8-bit steps
 * apart, which shows as bands in dark backgrounds, so it is dithered by as much as it brightens.
 */
function applyGain(rgb: Uint8Array, out: Uint8ClampedArray, width: number, height: number, { from, to, top }: Strip, grid: GainGrid) {
  const columns = Float32Array.from({ length: width }, (_, x) => Math.max(0, Math.min(grid.cols - 1, (x + 0.5) * grid.cols / width - 0.5)));
  const line = new Float32Array(grid.cols * 3), gain = [1, 1, 1], lit = [0, 0, 0];
  for (let y = from; y < to; y++) {
    const gy = Math.max(0, Math.min(grid.rows - 1, (y + 0.5) * grid.rows / height - 0.5)), y0 = Math.floor(gy), y1 = Math.min(grid.rows - 1, y0 + 1), fy = gy - y0;
    for (let i = 0; i < line.length; i++) line[i] = grid.data[y0 * line.length + i] * (1 - fy) + grid.data[y1 * line.length + i] * fy;
    for (let x = 0, i = (y - top) * width * 3, o = y * width * 4; x < width; x++, i += 3, o += 4) {
      const x0 = Math.floor(columns[x]), x1 = Math.min(grid.cols - 1, x0 + 1), fx = columns[x] - x0;
      for (let c = 0; c < 3; c++) {
        gain[c] = line[x0 * 3 + c] * (1 - fx) + line[x1 * 3 + c] * fx;
        lit[c] = rgb[i + c] * gain[c];
      }
      const scale = shoulderScale(Math.max(lit[0], lit[1], lit[2]));
      const noise = DITHER[(x * 31 + y * 7919 + ((x * y) >> 3)) & (DITHER.length - 1)];
      for (let c = 0; c < 3; c++) out[o + c] = lit[c] * scale + noise * Math.max(0, gain[c] - 1);
      out[o + 3] = 255;
    }
  }
}

/** With `overwrite` the result replaces the pixels of `print`, which halves the memory a large one needs. */
export async function enhancePrint(print: RGBAImage, gain: GainGrid | null, skin: SkinMask | null = null, upscaled = false, overwrite = false): Promise<RGBAImage> {
  const cv = await loadOpenCv() as Cv;
  const { width, height } = print;
  const settings = clarityFor(upscaled, timedSync("denoise", () => noiseLevel(print.data, width, height)), Math.max(width, height));
  const out = overwrite ? print.data : new Uint8ClampedArray(width * height * 4);
  const rows = skin ? height : STRIP, line = width * 4;
  let above = new Uint8ClampedArray(0);
  for (let from = 0; from < height; from += rows) {
    const to = Math.min(height, from + rows), top = Math.max(0, from - OVERLAP), bottom = Math.min(height, to + OVERLAP);
    const source = new Uint8ClampedArray((bottom - top) * line);
    source.set(above);
    source.set(print.data.subarray(from * line, bottom * line), above.length);
    above = print.data.slice(Math.max(0, to - OVERLAP) * line, to * line);
    enhanceStrip(cv, source, { width, height }, { from, to, top, bottom }, settings, gain, skin, out);
  }
  return { width, height, data: out };
}

function enhanceStrip(cv: Cv, source: Uint8ClampedArray, print: { width: number; height: number }, strip: Strip, settings: Clarity, gain: GainGrid | null, skin: SkinMask | null, out: Uint8ClampedArray) {
  const { from, to, top, bottom } = strip;
  const { width } = print, height = bottom - top;
  const mats: Mat[] = [];
  const mat = (m: Mat = new cv.Mat()) => { mats.push(m); return m; };
  const toFloat = (src: Mat) => {
    const result = mat();
    src.convertTo(result, cv.CV_32F, 1);
    return result;
  };
  const blur = (src: Mat, sigma: number) => {
    const result = mat();
    cv.GaussianBlur(src, result, new cv.Size(0, 0), sigma, sigma, cv.BORDER_DEFAULT);
    return result;
  };
  const smoothed = (src: Mat, { diameter, space }: { diameter: number; space: number }, sigma: number) => {
    if (!sigma) return src;
    const result = mat();
    cv.bilateralFilter(src, result, diameter, sigma, space, cv.BORDER_DEFAULT);
    return result;
  };
  /** Smooths colour at half size, which is all the resolution a JPEG keeps for it. */
  const calmedColour = (image: Mat, edges: Mat) => {
    const ycc = mat(), half = mat(), full = mat(), result = mat();
    cv.cvtColor(image, ycc, cv.COLOR_RGB2YCrCb);
    cv.resize(ycc, half, new cv.Size(Math.ceil(width / 2), Math.ceil(height / 2)), 0, 0, cv.INTER_AREA);
    cv.resize(smoothed(half, CLARITY.colourFilter, settings.colour), full, new cv.Size(width, height), 0, 0, cv.INTER_LINEAR);
    cv.cvtColor(mat(cv.matFromArray(height, width, cv.CV_8UC3, calmColour(ycc.data, full.data, edges.data32F, settings))), result, cv.COLOR_YCrCb2RGB);
    return result;
  };
  const smoothSkin = (base: Mat, mask: SkinMask) => {
    const smooth = mat(), detail = mat(), soft = mat(), diff = mat(), weighted = mat(), blended = mat(), output = mat(), field = mat(), small = mat();
    const baseF = toFloat(base);
    const k = Math.min(1, BEAUTY.workSide / Math.max(width, height));
    cv.resize(base, small, new cv.Size(Math.round(width * k), Math.round(height * k)), 0, 0, cv.INTER_AREA);
    cv.resize(smoothed(small, { diameter: BEAUTY.diameter, space: BEAUTY.sigmaSpace }, BEAUTY.sigmaColor), smooth, new cv.Size(width, height), 0, 0, cv.INTER_LINEAR);
    cv.subtract(baseF, blur(baseF, 1), detail);
    cv.addWeighted(toFloat(smooth), BEAUTY.glow, detail, BEAUTY.texture * BEAUTY.glow, 0, soft);
    cv.subtract(soft, baseF, diff);
    cv.resize(mat(cv.matFromArray(mask.rows, mask.cols, cv.CV_32FC3, mask.data)), field, new cv.Size(width, height), 0, 0, cv.INTER_LINEAR);
    cv.multiply(field, diff, weighted, 1);
    cv.add(baseF, weighted, blended);
    rollOff(blended.data32F);
    blended.convertTo(output, cv.CV_8U);
    return output;
  };
  const toRgb = (pixels: Uint8ClampedArray) => {
    const result = mat();
    cv.cvtColor(mat(cv.matFromImageData(new ImageData(pixels as Uint8ClampedArray<ArrayBuffer>, width, height))), result, cv.COLOR_RGBA2RGB);
    return result;
  };
  const toRgba = (rgb: Mat) => {
    const result = mat();
    cv.cvtColor(rgb, result, cv.COLOR_RGB2RGBA);
    return result.data;
  };
  try {
    const rgb = toRgb(source);
    const [detail, flat] = timedSync("denoise", () => [smoothed(rgb, CLARITY.detailFilter, settings.detail), smoothed(rgb, CLARITY.flatFilter, settings.flat)]);
    const { blended, edges } = timedSync("sharpen", () => {
      const blurred = blur(detail, settings.radius), soft = blur(flat, CLARITY.edgeSoftness.before);
      const edges = blur(mat(cv.matFromArray(height, width, cv.CV_32FC1, edgeStrength(soft.data, width, height))), CLARITY.edgeSoftness.after);
      const pixels = blendDetail({ source: rgb.data, flat: flat.data, detail: detail.data, blurred: blurred.data, edges: edges.data32F }, width, height, settings);
      return { blended: mat(cv.matFromArray(height, width, cv.CV_8UC3, pixels)), edges };
    });
    const cleaned = timedSync("denoise", () => calmedColour(blended, edges));
    timedSync("balance", () => {
      if (gain) applyGain(cleaned.data, out, width, print.height, strip, gain);
      else out.set(toRgba(cleaned).subarray((from - top) * width * 4, (to - top) * width * 4), from * width * 4);
    });
    if (skin) timedSync("beauty", () => out.set(toRgba(smoothSkin(toRgb(out), skin))));
  } finally {
    mats.forEach((m) => m.delete());
  }
}
