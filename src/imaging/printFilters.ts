import { blendDetail, calmColour, CLARITY, clarityFor, edgeStrength, noiseLevel } from "./clarity";
import { rollOff } from "./highlights";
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

export async function enhancePrint(print: RGBAImage, frameGain: () => GainGrid | null, skin: SkinMask | null = null, upscaled = false): Promise<RGBAImage> {
  const cv = await loadOpenCv() as Cv;
  const { width, height } = print;
  const mats: Mat[] = [];
  const mat = (m: Mat = new cv.Mat()) => { mats.push(m); return m; };
  const upsample = (grid: { cols: number; rows: number; data: Float32Array }) => {
    const field = mat();
    cv.resize(mat(cv.matFromArray(grid.rows, grid.cols, cv.CV_32FC3, grid.data)), field, new cv.Size(width, height), 0, 0, cv.INTER_LINEAR);
    return field;
  };
  const toFloat = (src: Mat, scale = 1) => {
    const out = mat();
    src.convertTo(out, cv.CV_32F, scale);
    return out;
  };
  const blur = (src: Mat, sigma: number) => {
    const out = mat();
    cv.GaussianBlur(src, out, new cv.Size(0, 0), sigma, sigma, cv.BORDER_DEFAULT);
    return out;
  };
  /** Smooths colour at half size, which is all the resolution a JPEG keeps for it. */
  const calmedColour = (image: Mat, edges: Mat, sigma: number) => {
    const ycc = mat(), half = mat(), smoothed = mat(), full = mat(), out = mat();
    const { diameter, space } = CLARITY.colourFilter;
    cv.cvtColor(image, ycc, cv.COLOR_RGB2YCrCb);
    cv.resize(ycc, half, new cv.Size(Math.ceil(width / 2), Math.ceil(height / 2)), 0, 0, cv.INTER_AREA);
    cv.bilateralFilter(half, smoothed, diameter, sigma, space, cv.BORDER_DEFAULT);
    cv.resize(smoothed, full, new cv.Size(width, height), 0, 0, cv.INTER_LINEAR);
    const calm = mat(cv.matFromArray(height, width, cv.CV_8UC3, calmColour(ycc.data, full.data, edges.data32F)));
    cv.cvtColor(calm, out, cv.COLOR_YCrCb2RGB);
    return out;
  };
  const smoothSkin = (base: Mat, sharpened: Mat, mask: SkinMask) => {
    const smooth = mat(), blurred = mat(), detail = mat(), soft = mat(), diff = mat(), weighted = mat(), blended = mat(), output = mat();
    const baseF = toFloat(base), sharpF = toFloat(sharpened);
    const k = Math.min(1, BEAUTY.workSide / Math.max(width, height));
    const small = mat(), smoothed = mat();
    cv.resize(base, small, new cv.Size(Math.round(width * k), Math.round(height * k)), 0, 0, cv.INTER_AREA);
    cv.bilateralFilter(small, smoothed, BEAUTY.diameter, BEAUTY.sigmaColor, BEAUTY.sigmaSpace, cv.BORDER_DEFAULT);
    cv.resize(smoothed, smooth, new cv.Size(width, height), 0, 0, cv.INTER_LINEAR);
    cv.GaussianBlur(baseF, blurred, new cv.Size(0, 0), 1, 1, cv.BORDER_DEFAULT);
    cv.subtract(baseF, blurred, detail);
    cv.addWeighted(toFloat(smooth), BEAUTY.glow, detail, BEAUTY.texture * BEAUTY.glow, 0, soft);
    cv.subtract(soft, sharpF, diff);
    cv.multiply(upsample(mask), diff, weighted, 1);
    cv.add(sharpF, weighted, blended);
    rollOff(blended.data32F);
    blended.convertTo(output, cv.CV_8U);
    return output;
  };
  try {
    const rgba = mat(cv.matFromImageData(new ImageData(new Uint8ClampedArray(print.data), width, height)));
    const rgb = mat(), detail = mat(), flat = mat(), output = mat();
    cv.cvtColor(rgba, rgb, cv.COLOR_RGBA2RGB);
    const gain = timedSync("balance", frameGain);
    const lift = gain ? gain.data.reduce((sum, value) => sum + value, 0) / gain.data.length : 1;
    const settings = clarityFor(upscaled ? CLARITY.upscaled : CLARITY.captured, noiseLevel(rgb.data, width, height), lift, Math.max(width, height));
    timedSync("denoise", () => {
      const { detailFilter, flatFilter } = CLARITY;
      cv.bilateralFilter(rgb, detail, detailFilter.diameter, settings.detail, detailFilter.space, cv.BORDER_DEFAULT);
      cv.bilateralFilter(rgb, flat, flatFilter.diameter, settings.flat, flatFilter.space, cv.BORDER_DEFAULT);
    });
    const { blended, edges } = timedSync("sharpen", () => {
      const blurred = blur(detail, settings.radius), soft = blur(flat, CLARITY.edgeSoftness.before);
      const raw = mat(cv.matFromArray(height, width, cv.CV_32FC1, edgeStrength(soft.data, width, height)));
      const edges = blur(raw, CLARITY.edgeSoftness.after);
      const pixels = blendDetail({ flat: flat.data, detail: detail.data, blurred: blurred.data, edges: edges.data32F }, width, height, settings);
      return { blended: mat(cv.matFromArray(height, width, cv.CV_8UC3, pixels)), edges };
    });
    const cleaned = timedSync("denoise", () => calmedColour(blended, edges, settings.colour));
    let balanced = cleaned;
    timedSync("balance", () => {
      if (!gain) return;
      const scaled = mat();
      balanced = mat();
      cv.multiply(toFloat(cleaned), upsample(gain), scaled, 1);
      rollOff(scaled.data32F);
      scaled.convertTo(balanced, cv.CV_8U);
    });
    cv.cvtColor(skin ? timedSync("beauty", () => smoothSkin(balanced, balanced, skin)) : balanced, output, cv.COLOR_RGB2RGBA);
    return { width, height, data: new Uint8ClampedArray(output.data) };
  } finally {
    mats.forEach((m) => m.delete());
  }
}
