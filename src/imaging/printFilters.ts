import { blendDetail, calmColour, CLARITY, Clarity, clarityFor, noiseLevel } from "./clarity";
import { rollOff, shoulderScale } from "./highlights";
import { loadOpenCv } from "./openCvScan";
import { GainGrid } from "./printEnhance";
import { downscale, RGBAImage } from "./raster";
import { BEAUTY, SkinMask } from "./skinMask";
import { timedSync } from "../engine/progress";

export type Mat = { delete(): void; clone(): Mat; convertTo(dst: Mat, type: number, alpha?: number, beta?: number): void; data: Uint8Array; data32F: Float32Array };
export type Cv = {
  Mat: { new (): Mat; ones(rows: number, cols: number, type: number): Mat };
  MatVector: new () => { get(index: number): Mat; set(index: number, mat: Mat): void; delete(): void };
  split(src: Mat, planes: unknown): void;
  merge(planes: unknown, dst: Mat): void;
  blur(src: Mat, dst: Mat, size: unknown): void;
  Sobel(src: Mat, dst: Mat, depth: number, dx: number, dy: number): void;
  magnitude(x: Mat, y: Mat, dst: Mat): void;
  erode(src: Mat, dst: Mat, kernel: Mat): void;
  dilate(src: Mat, dst: Mat, kernel: Mat): void;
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
  matFromImageData(image: ImageData): Mat;
  matFromArray(rows: number, cols: number, type: number, data: ArrayLike<number>): Mat;
  cvtColor(src: Mat, dst: Mat, code: number): void;
  bilateralFilter(src: Mat, dst: Mat, d: number, sigmaColor: number, sigmaSpace: number, border: number): void;
  warpPerspective(src: Mat, dst: Mat, matrix: Mat, size: unknown, flags: number, border: number): void;
  WARP_INVERSE_MAP: number;
  BORDER_REPLICATE: number;
  CV_64F: number;
  multiply(a: Mat, b: Mat, dst: Mat, scale: number): void;
  add(a: Mat, b: Mat, dst: Mat): void;
  subtract(a: Mat, b: Mat, dst: Mat): void;
  GaussianBlur(src: Mat, dst: Mat, size: unknown, sigmaX: number, sigmaY: number, border: number): void;
  addWeighted(a: Mat, alpha: number, b: Mat, beta: number, gamma: number, dst: Mat): void;
};

export const STRIP = 512;
/** Further than any filter below reaches. */
const OVERLAP = 64;

const DITHER = (() => {
  let state = 1;
  return Float32Array.from({ length: 1 << 14 }, () => (state = (state * 48271) % 2147483647) / 2147483647 - 0.5);
})();

export type Strip = { from: number; to: number; top: number; bottom: number };

/**
 * Multiplies a strip by the gain field and rolls off highlights, rounding once. Brightening spreads 8-bit steps
 * apart, which shows as bands in dark backgrounds, so it is dithered by as much as it brightens.
 */
export function applyGain(rgb: Float32Array, out: Uint8ClampedArray, width: number, height: number, { from, to, top }: Strip, grid: GainGrid) {
  const columns = Float32Array.from({ length: width }, (_, x) => Math.max(0, Math.min(grid.cols - 1, (x + 0.5) * grid.cols / width - 0.5)));
  const line = new Float32Array(grid.cols * 3), gain = [1, 1, 1], lit = [0, 0, 0];
  for (let y = from; y < to; y++) {
    const gy = Math.max(0, Math.min(grid.rows - 1, (y + 0.5) * grid.rows / height - 0.5)), y0 = Math.floor(gy), y1 = Math.min(grid.rows - 1, y0 + 1), fy = gy - y0;
    for (let i = 0; i < line.length; i++) line[i] = grid.data[y0 * line.length + i] * (1 - fy) + grid.data[y1 * line.length + i] * fy;
    for (let x = 0, i = (y - top) * width * 3, o = y * width * 4; x < width; x++, i += 3, o += 4) {
      const x0 = Math.floor(columns[x]), x1 = Math.min(grid.cols - 1, x0 + 1), fx = columns[x] - x0;
      for (let c = 0; c < 3; c++) {
        gain[c] = line[x0 * 3 + c] * (1 - fx) + line[x1 * 3 + c] * fx;
        lit[c] = rgb[i + c] * 255 * gain[c];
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
  const line = width * 4;
  let above = new Uint8ClampedArray(0);
  for (let from = 0; from < height; from += STRIP) {
    const to = Math.min(height, from + STRIP), top = Math.max(0, from - OVERLAP), bottom = Math.min(height, to + OVERLAP);
    const source = new Uint8ClampedArray((bottom - top) * line);
    source.set(above);
    source.set(print.data.subarray(from * line, bottom * line), above.length);
    above = print.data.slice(Math.max(0, to - OVERLAP) * line, to * line);
    enhanceStrip(cv, source, { width, height }, { from, to, top, bottom }, settings, gain, out);
  }
  if (skin) timedSync("beauty", () => smoothSkin(cv, out, width, height, skin));
  return { width, height, data: out };
}

export const FLAT_GAIN: GainGrid = { cols: 1, rows: 1, data: new Float32Array([1, 1, 1]) };

function enhanceStrip(cv: Cv, source: Uint8ClampedArray, print: { width: number; height: number }, strip: Strip, settings: Clarity, gain: GainGrid | null, out: Uint8ClampedArray) {
  const { width } = print, height = strip.bottom - strip.top, { noise, scale, radius } = settings;
  const mats: Mat[] = [];
  const mat = (m: Mat = new cv.Mat()) => { mats.push(m); return m; };
  const toFloat = (src: Mat, factor = 1) => {
    const result = mat();
    src.convertTo(result, cv.CV_32F, factor);
    return result;
  };
  const blur = (src: Mat, sigma: number) => {
    const result = mat();
    cv.GaussianBlur(src, result, new cv.Size(0, 0), sigma, sigma, cv.BORDER_DEFAULT);
    return result;
  };
  /** Smooths each channel along with a softened copy of the brightness: flat where that is flat, and no further than its edges. */
  const guidedBy = (guide: Mat) => {
    const box = (src: Mat, side: number) => {
      const result = mat();
      cv.blur(src, result, new cv.Size(side, side));
      return result;
    };
    const times = (a: Mat, b: Mat) => {
      const result = mat();
      cv.multiply(a, b, result, 1);
      return result;
    };
    const means = new Map<number, { mean: Mat; variance: Mat }>();
    return (src: Mat, reach: number, contrast: number) => {
      const side = Math.max(1, Math.round(reach * scale)) * 2 + 1;
      if (!means.has(side)) {
        const mean = box(guide, side), variance = box(times(guide, guide), side);
        for (let i = 0, m = mean.data32F, v = variance.data32F; i < v.length; i++) v[i] -= m[i] * m[i];
        means.set(side, { mean, variance });
      }
      const { mean, variance } = means.get(side)!, own = box(src, side), slope = box(times(guide, src), side), eps = (contrast * noise) ** 2;
      const offset = mat(own.clone());
      const m = mean.data32F, v = variance.data32F, o = own.data32F, s = slope.data32F, b = offset.data32F;
      for (let i = 0; i < s.length; i++) {
        s[i] = (s[i] - m[i] * o[i]) / (Math.max(0, v[i]) + eps);
        b[i] = o[i] - s[i] * m[i];
      }
      const result = times(box(slope, side), guide), level = box(offset, side), r = result.data32F, l = level.data32F;
      for (let i = 0; i < r.length; i++) r[i] += l[i];
      return result;
    };
  };
  const clean = (rgba: Uint8ClampedArray) => {
    const picture = mat(), planes = new cv.MatVector(), merged = mat(), result = mat(), low = mat(), high = mat(), across = mat(), down = mat(), strength = mat();
    try {
      cv.cvtColor(mat(cv.matFromImageData(new ImageData(rgba as Uint8ClampedArray<ArrayBuffer>, width, height))), picture, cv.COLOR_RGBA2RGB);
      const ycc = mat();
      cv.cvtColor(toFloat(picture, 1 / 255), ycc, cv.COLOR_RGB2YCrCb);
      cv.split(ycc, planes);
      const [luma, ...colours] = [0, 1, 2].map((i) => toFloat(mat(planes.get(i)), 255));
      const guide = blur(luma, CLARITY.guideBlur), smooth = guidedBy(guide);
      const base = timedSync("denoise", () => smooth(luma, CLARITY.base.radius, CLARITY.base.contrast));
      const edges = timedSync("sharpen", () => {
        cv.Sobel(base, across, cv.CV_32F, 1, 0);
        cv.Sobel(base, down, cv.CV_32F, 0, 1);
        cv.magnitude(across, down, strength);
        const edges = blur(strength, CLARITY.edge.blur), fine = mat();
        cv.addWeighted(luma, 1 - CLARITY.fine.share, blur(luma, CLARITY.fine.blur), CLARITY.fine.share, 0, fine);
        const blurred = blur(fine, radius), kernel = mat(cv.Mat.ones(3, 3, cv.CV_8U));
        cv.erode(fine, low, kernel);
        cv.dilate(fine, high, kernel);
        blendDetail({ base: base.data32F, fine: fine.data32F, blurred: blurred.data32F, low: low.data32F, high: high.data32F, edges: edges.data32F }, settings);
        fine.convertTo(luma, cv.CV_32F, 1);
        return edges;
      });
      timedSync("denoise", () => {
        for (const colour of colours) {
          let calm = colour;
          for (let pass = 0; pass < CLARITY.colour.passes; pass++) calm = smooth(calm, CLARITY.colour.radius, CLARITY.colour.contrast);
          calmColour(colour.data32F, calm.data32F, edges.data32F, settings);
        }
      });
      [luma, ...colours].forEach((plane, i) => planes.set(i, toFloat(plane, 1 / 255)));
      cv.merge(planes, merged);
      cv.cvtColor(merged, result, cv.COLOR_YCrCb2RGB);
      return result;
    } finally {
      planes.delete();
    }
  };
  try {
    const cleaned = clean(source);
    timedSync("balance", () => applyGain(cleaned.data32F, out, width, print.height, strip, gain ?? FLAT_GAIN));
  } finally {
    mats.forEach((m) => m.delete());
  }
}

/** Softens skin where the mask says so. The smooth layer comes from a small copy; only strips are held at full size. */
export function smoothSkin(cv: Cv, pixels: Uint8ClampedArray, width: number, height: number, mask: SkinMask) {
  const kept: Mat[] = [];
  const keep = (m: Mat = new cv.Mat()) => { kept.push(m); return m; };
  const k = Math.min(1, BEAUTY.workSide / Math.max(width, height));
  const small = downscale({ width, height, data: pixels }, Math.round(Math.max(width, height) * k)).image;
  const before = pixels.slice();
  try {
    const rgb = keep(), smooth = keep(), field = keep(cv.matFromArray(mask.rows, mask.cols, cv.CV_32FC3, mask.data));
    cv.cvtColor(keep(cv.matFromImageData(new ImageData(new Uint8ClampedArray(small.data), small.width, small.height))), rgb, cv.COLOR_RGBA2RGB);
    cv.bilateralFilter(rgb, smooth, BEAUTY.diameter, BEAUTY.sigmaColor, BEAUTY.sigmaSpace, cv.BORDER_DEFAULT);
    for (let from = 0; from < height; from += STRIP) {
      const to = Math.min(height, from + STRIP), top = Math.max(0, from - OVERLAP), bottom = Math.min(height, to + OVERLAP), rows = bottom - top;
      const mats: Mat[] = [];
      const mat = (m: Mat = new cv.Mat()) => { mats.push(m); return m; };
      const toFloat = (src: Mat) => {
        const result = mat();
        src.convertTo(result, cv.CV_32F, 1);
        return result;
      };
      /** These rows of a picture that covers the whole print at another size. */
      const rowsOf = (src: Mat, columns: number, lines: number) => {
        const x = columns / width, y = lines / height, result = mat();
        const matrix = mat(cv.matFromArray(3, 3, cv.CV_64F, [x, 0, x / 2 - 0.5, 0, y, (top + 0.5) * y - 0.5, 0, 0, 1]));
        cv.warpPerspective(src, result, matrix, new cv.Size(width, rows), cv.INTER_LINEAR | cv.WARP_INVERSE_MAP, cv.BORDER_REPLICATE);
        return result;
      };
      try {
        const base = mat(), blurred = mat(), detail = mat(), soft = mat(), diff = mat(), weighted = mat(), blended = mat(), whole = mat(), rgba = mat();
        cv.cvtColor(mat(cv.matFromImageData(new ImageData(before.slice(top * width * 4, bottom * width * 4), width, rows))), base, cv.COLOR_RGBA2RGB);
        const baseF = toFloat(base);
        cv.GaussianBlur(baseF, blurred, new cv.Size(0, 0), 1, 1, cv.BORDER_DEFAULT);
        cv.subtract(baseF, blurred, detail);
        cv.addWeighted(toFloat(rowsOf(smooth, small.width, small.height)), BEAUTY.glow, detail, BEAUTY.texture * BEAUTY.glow, 0, soft);
        cv.subtract(soft, baseF, diff);
        cv.multiply(rowsOf(field, mask.cols, mask.rows), diff, weighted, 1);
        cv.add(baseF, weighted, blended);
        rollOff(blended.data32F);
        blended.convertTo(whole, cv.CV_8U);
        cv.cvtColor(whole, rgba, cv.COLOR_RGB2RGBA);
        pixels.set(rgba.data.subarray((from - top) * width * 4, (to - top) * width * 4), from * width * 4);
      } finally {
        mats.forEach((m) => m.delete());
      }
    }
  } finally {
    kept.forEach((m) => m.delete());
  }
}
