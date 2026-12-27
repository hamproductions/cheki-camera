import { photoNeutrals, toLab } from "./photoNeutral";
import { GainGrid, toEncoded, toLinear } from "./printEnhance";
import { downscale, RGBAImage } from "./raster";

const MAX_GAIN = 30;
/** The brightest hundredth of the picture ends here, so highlights keep some room. */
const WHITE = { share: 0.99, level: 0.92 };
/**
 * Share of a colour cast that is taken out. A slight one may belong to the picture: 25 prints in white light measured
 * 7 Lab units at most. A strong one is the light. Judged at one brightness, because a cast looks weaker in the dark.
 */
const STRENGTH = { slight: 0.25, strong: 1, from: 6, to: 12, brightness: 0.6 };
/** No light is this coloured (linear). Beyond it the picture itself is one colour, such as a red stage, and keeps it. */
const MAX_CHANNEL = 6, MUTED = 35;
/** Averaging takes the sensor noise out, which makes single grey pixels look coloured. */
const SIDE = 400;

const mean = (values: number[]) => values.reduce((sum, value) => sum + value, 0) / values.length;

/**
 * Colour and brightness for a picture without a white frame to go by: the light is read from its own greys and whites.
 * On five prints under tinted dim light with the frame cut away, skin in the app went from 14.1 to 7.9 Lab units off
 * the original in colour and from 47.6 to 5.7 in lightness.
 */
export function pictureGain(picture: RGBAImage): GainGrid | null {
  const { width, height, data } = downscale(picture, SIDE).image;
  const neutrals = photoNeutrals({ width, height, data }, { x: 0, y: 0, w: width, h: height }, 0);
  if (!neutrals.length) return null;
  const light = [0, 1, 2].map((c) => Math.max(1e-4, mean(neutrals.map(({ rgb }) => toLinear(rgb[c] / 255))))), level = mean(light);
  const [red, green, blue] = light.map((value) => toEncoded(value / level * STRENGTH.brightness) * 255), [, a, b] = toLab(red, green, blue);
  const strong = Math.min(1, Math.max(0, (Math.hypot(a, b) - STRENGTH.from) / (STRENGTH.to - STRENGTH.from)));
  const [, seenA, seenB] = toLab(...light.map((value) => toEncoded(value) * 255) as [number, number, number]), muted = Math.hypot(seenA, seenB) < MUTED;
  const strength = !muted ? 0 : STRENGTH.slight + (STRENGTH.strong - STRENGTH.slight) * strong;
  const colour = light.map((value) => Math.min(MAX_CHANNEL, (level / value) ** strength)), brightness = 0.2126 * colour[0] + 0.7152 * colour[1] + 0.0722 * colour[2];

  const peaks: number[] = [];
  for (let o = 0; o < data.length; o += 4) peaks.push(Math.max(...colour.map((gain, c) => toLinear(data[o + c] / 255) * gain / brightness)));
  const white = Math.max(1e-4, peaks.sort((p, q) => p - q)[Math.floor(peaks.length * WHITE.share)]);
  const lift = Math.min(MAX_GAIN, Math.max(1, WHITE.level / white));
  /** Exact for white, where too much would clip; darker tones follow closely. */
  return { cols: 1, rows: 1, data: Float32Array.from(colour, (gain) => toEncoded(white * lift) / toEncoded(white * brightness / gain)) };
}
