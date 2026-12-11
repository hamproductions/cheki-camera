import { shoulderScale } from "./highlights";
import { Rect } from "./innerPhoto";
import { RGBAImage } from "./raster";

export type NeutralPixel = { x: number; y: number; rgb: number[] };
type GainAt = (x: number, y: number) => number[];

const SAMPLE_SIDE = 160;
const MIN_PIXELS = 80;
const CLIPPED = 250;
const MAX_CHROMA = 35;
const SKIN = { from: 20, to: 80, chroma: 15 };
const NEUTRAL_SHARE = 0.3;
const MARGIN = 0.5;
const STEPS = 12;

const linear = (value: number) => {
  const v = value / 255;
  return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
};
const curve = (t: number) => t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116;

export function toLab(r: number, g: number, b: number) {
  const lr = linear(r), lg = linear(g), lb = linear(b);
  const x = curve((0.4124 * lr + 0.3576 * lg + 0.1805 * lb) / 0.95047), y = curve(0.2126 * lr + 0.7152 * lg + 0.0722 * lb), z = curve((0.0193 * lr + 0.1192 * lg + 0.9505 * lb) / 1.08883);
  return [116 * y - 16, 500 * (x - y), 200 * (y - z)];
}

/** The photo's own greys and whites: the least colourful of its brighter pixels, without skin, saturated or clipped ones. */
export function photoNeutrals({ width, height, data }: RGBAImage, photo: Rect, inset: number): NeutralPixel[] {
  const step = Math.max(1, Math.round(Math.max(photo.w, photo.h) / SAMPLE_SIDE));
  const all: (NeutralPixel & { light: number; chroma: number; skin: boolean })[] = [];
  const right = Math.min(width, photo.x + photo.w - inset), bottom = Math.min(height, photo.y + photo.h - inset);
  for (let y = Math.max(0, Math.round(photo.y + inset)); y < bottom; y += step) {
    for (let x = Math.max(0, Math.round(photo.x + inset)); x < right; x += step) {
      const o = (y * width + x) * 4;
      const rgb = [data[o], data[o + 1], data[o + 2]];
      if (Math.max(...rgb) >= CLIPPED) continue;
      const [light, a, b] = toLab(rgb[0], rgb[1], rgb[2]);
      const chroma = Math.hypot(a, b), hue = Math.atan2(b, a) * 180 / Math.PI;
      all.push({ x: x / width, y: y / height, rgb, light, chroma, skin: chroma > SKIN.chroma && hue > SKIN.from && hue < SKIN.to });
    }
  }
  const muted = all.filter((pixel) => pixel.chroma < MAX_CHROMA && !pixel.skin);
  const pool = muted.length >= MIN_PIXELS ? muted : all;
  const median = pool.map((pixel) => pixel.light).sort((a, b) => a - b)[pool.length >> 1];
  const bright = pool.filter((pixel) => pixel.light >= median).sort((a, b) => a.chroma - b.chroma);
  return bright.slice(0, Math.ceil(bright.length * NEUTRAL_SHARE));
}

/** Splits a gain into brightness, red-green and blue-yellow parts and scales the two colour parts. */
export function scaleColor(gain: number[], [redGreen, blueYellow]: number[]) {
  const [r, g, b] = gain.map(Math.log);
  const brightness = (r + g + b) / 3;
  const a = (r - g) / 2 * redGreen, y = (brightness - b) * blueYellow;
  return [brightness + a + y / 2, brightness - a + y / 2, brightness - y].map(Math.exp);
}

function meanColor(pixels: NeutralPixel[], gains: number[][]) {
  let a = 0, b = 0;
  pixels.forEach(({ rgb }, i) => {
    const lit = rgb.map((value, c) => value * gains[i][c]);
    const scale = shoulderScale(Math.max(...lit));
    const lab = toLab(lit[0] * scale, lit[1] * scale, lit[2] * scale);
    a += lab[1];
    b += lab[2];
  });
  return [a / pixels.length, b / pixels.length];
}

/** How much of each colour correction the photo can take before its neutrals cross grey into the opposite hue. */
export function colorStrength(pixels: NeutralPixel[], gainAt: GainAt) {
  const strength = [1, 1];
  if (!pixels.length) return strength;
  const gains = pixels.map(({ x, y }) => gainAt(x, y));
  const at = (next: number[]) => meanColor(pixels, gains.map((gain) => scaleColor(gain, next)));
  const before = meanColor(pixels, pixels.map(() => [1, 1, 1]));
  const brightened = at([0, 0]);
  for (let round = 0; round < 2; round++) {
    for (const axis of [0, 1]) {
      const sign = before[axis] < 0 ? -1 : 1;
      const floor = Math.min(MARGIN, before[axis] * sign, brightened[axis] * sign);
      const ceiling = Math.max(brightened[axis] * sign, floor);
      const fits = (value: number) => {
        const after = at(strength.map((s, i) => i === axis ? value : s))[axis] * sign;
        return after >= floor && after <= ceiling + MARGIN;
      };
      if (fits(1)) {
        strength[axis] = 1;
        continue;
      }
      let low = 0, high = 1;
      for (let i = 0; i < STEPS; i++) {
        const middle = (low + high) / 2;
        if (fits(middle)) low = middle;
        else high = middle;
      }
      strength[axis] = low;
    }
  }
  return strength;
}
