import { photoNeutrals, toLab } from "./photoNeutral";
import { GainGrid, toEncoded, toLinear } from "./printEnhance";
import { RGBAImage } from "./raster";

const MAX_GAIN = 30;
/** The brightest hundredth of the picture ends here, so highlights keep some room. */
const WHITE = { share: 0.99, level: 0.92 };
/** Share of a colour cast that is taken out. A slight one may belong to the picture: 25 prints in white light all measured 4 Lab units or less. A strong one is the light. */
const STRENGTH = { slight: 0.25, strong: 1, from: 4, to: 10 };
const SAMPLE_SIDE = 300;

const mean = (values: number[]) => values.reduce((sum, value) => sum + value, 0) / values.length;

/**
 * Colour and brightness for a picture without a white frame to go by: the light is read from its own greys and whites.
 * On prints with the frame cut away this brought skin under tinted dim light from 20.7 to 5.9 Lab units off the
 * original, and moved pictures that were already right by 0.8.
 */
export function pictureGain(picture: RGBAImage): GainGrid | null {
  const { width, height, data } = picture;
  const neutrals = photoNeutrals(picture, { x: 0, y: 0, w: width, h: height }, 0);
  if (!neutrals.length) return null;
  const light = [0, 1, 2].map((c) => Math.max(1e-4, mean(neutrals.map(({ rgb }) => toLinear(rgb[c] / 255)))));
  const [, a, b] = toLab(...light.map((value) => toEncoded(value) * 255) as [number, number, number]);
  const strong = Math.min(1, Math.max(0, (Math.hypot(a, b) - STRENGTH.from) / (STRENGTH.to - STRENGTH.from)));
  const strength = STRENGTH.slight + (STRENGTH.strong - STRENGTH.slight) * strong;
  const colour = light.map((value) => (mean(light) / value) ** strength), brightness = 0.2126 * colour[0] + 0.7152 * colour[1] + 0.0722 * colour[2];

  const step = Math.max(1, Math.round(Math.max(width, height) / SAMPLE_SIDE)), peaks: number[] = [];
  for (let y = 0; y < height; y += step) {
    for (let x = 0; x < width; x += step) {
      const o = (y * width + x) * 4;
      peaks.push(Math.max(...colour.map((gain, c) => toLinear(data[o + c] / 255) * gain / brightness)));
    }
  }
  const white = Math.max(1e-4, peaks.sort((p, q) => p - q)[Math.floor(peaks.length * WHITE.share)]);
  const lift = Math.min(MAX_GAIN, Math.max(1, WHITE.level / white));
  return { cols: 1, rows: 1, data: Float32Array.from(light, (value, c) => toEncoded(value * colour[c] / brightness * lift) / toEncoded(value)) };
}
