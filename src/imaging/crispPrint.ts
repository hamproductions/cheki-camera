import { cleanerFor, cleanRow, MARGIN, tilesOver } from "./cleanPrint";
import { loadOpenCv } from "./openCvScan";
import { GainGrid } from "./printEnhance";
import { applyGain, Cv, FLAT_GAIN, Mat, smoothSkin, Strip } from "./printFilters";
import { RGBAImage } from "./raster";
import { SkinMask } from "./skinMask";
import { report, timedSync } from "../engine/progress";

/**
 * Undoes the softness of lens and resampling in brightness only, held near the darkest and brightest neighbour so that
 * ink gets no outline. The weighted blurs stand in for six Richardson–Lucy steps of sigma 1.3 with a light unsharp mask
 * on top, four times faster and within 0.6 of 255 levels. It needs a print without noise, or it sharpens that.
 */
export const CRISP = {
  /** Sigmas are for a print of `side`, and grow with it because a finer sensor spreads the same blur over more pixels. */
  blurs: [{ sigma: 1, weight: -3.877 }, { sigma: 1.6, weight: 5.231 }, { sigma: 2.6, weight: -1.199 }],
  side: 2400, scale: { min: 0.5, max: 1.6 },
  halo: 4, reach: 5
};

/** Further than the blurs reach. */
const REACH = 32;

/** `rgb` holds the cleaned rows `strip.top` to `strip.bottom`. */
function crispStrip(cv: Cv, rgb: Float32Array, { width, height }: RGBAImage, strip: Strip, scale: number, gain: GainGrid | null, out: Uint8ClampedArray) {
  const mats: Mat[] = [], planes = new cv.MatVector();
  const mat = (m: Mat = new cv.Mat()) => { mats.push(m); return m; };
  try {
    const ycc = mat(), blurred = mat(), low = mat(), high = mat(), merged = mat(), result = mat();
    cv.cvtColor(mat(cv.matFromArray(strip.bottom - strip.top, width, cv.CV_32FC3, rgb)), ycc, cv.COLOR_RGB2YCrCb);
    cv.split(ycc, planes);
    const luma = mat(planes.get(0)), sharp = mat();
    /** `clone()` in this OpenCV build only makes a second handle to the same pixels. */
    luma.convertTo(sharp, cv.CV_32F, 1);
    timedSync("sharpen", () => {
      for (const { sigma, weight } of CRISP.blurs) {
        cv.GaussianBlur(luma, blurred, new cv.Size(0, 0), sigma * scale, sigma * scale, cv.BORDER_DEFAULT);
        const seen = luma.data32F, out = sharp.data32F, soft = blurred.data32F;
        for (let i = 0; i < out.length; i++) out[i] += weight * (seen[i] - soft[i]);
      }
      const kernel = mat(cv.Mat.ones(CRISP.reach, CRISP.reach, cv.CV_8U)), halo = CRISP.halo / 255;
      cv.erode(luma, low, kernel);
      cv.dilate(luma, high, kernel);
      const out = sharp.data32F, l = low.data32F, h = high.data32F;
      for (let i = 0; i < out.length; i++) out[i] = Math.min(1, Math.max(0, Math.min(h[i] + halo, Math.max(l[i] - halo, out[i]))));
    });
    planes.set(0, sharp);
    cv.merge(planes, merged);
    cv.cvtColor(merged, result, cv.COLOR_YCrCb2RGB);
    timedSync("balance", () => applyGain(result.data32F, out, width, height, strip, gain ?? FLAT_GAIN));
  } finally {
    planes.delete();
    mats.forEach((m) => m.delete());
  }
}

/**
 * Cleaned, sharpened and white balanced, written over the pixels of `print`. Only a band of it is held as floats: a row
 * of tiles is cleaned, and what no later tile still has to read is finished, which `onRows` hears. After an error the print is unusable.
 */
export async function crispPrint(print: RGBAImage, gain: GainGrid | null, skin: SkinMask | null = null, onRows: (ready: number) => void = () => {}, careful = false): Promise<RGBAImage> {
  const cv = await loadOpenCv() as Cv, { width, height } = print, line = width * 3;
  const scale = Math.min(CRISP.scale.max, Math.max(CRISP.scale.min, Math.max(width, height) / CRISP.side));
  const { size: high, starts: tops } = tilesOver(height, careful), cleaner = cleanerFor(print, careful);
  const band = new Float32Array((high + REACH * 2 + MARGIN) * line);
  let first = 0, done = 0;
  for (const [index, top] of tops.entries()) {
    const keep = Math.max(0, done - REACH);
    band.copyWithin(0, (keep - first) * line);
    first = keep;
    await cleanRow(cleaner, print, top, high, band, first, (share) => report("denoise", (index + share) / tops.length), careful);
    const last = top + high >= height, cleaned = last ? height : top + high - MARGIN, to = last ? height : cleaned - REACH;
    crispStrip(cv, band.subarray(0, (cleaned - first) * line), print, { from: done, to, top: first, bottom: cleaned }, scale, gain, print.data);
    done = to;
    if (!skin) onRows(done);
  }
  if (skin) timedSync("beauty", () => smoothSkin(cv, print.data, width, height, skin));
  return print;
}
