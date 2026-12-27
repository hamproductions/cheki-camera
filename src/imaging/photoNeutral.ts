import { Rect } from "./innerPhoto";
import { RGBAImage } from "./raster";

export type NeutralPixel = { x: number; y: number; rgb: number[] };

const SAMPLE_SIDE = 160;
const MIN_PIXELS = 80;
const CLIPPED = 250;
const MAX_CHROMA = 35;
const SKIN = { from: 20, to: 80, chroma: 15 };
const NEUTRAL_SHARE = 0.3;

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
