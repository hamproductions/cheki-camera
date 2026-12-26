/**
 * Cleaner and sharper at once. Anything with texture or an edge is kept and gets an unsharp mask, flat areas get an
 * edge-preserving denoise, and a soft mask blends the two. Colour speckle is then removed from the flat areas. How
 * hard follows the measured noise: a clean capture keeps nearly all its texture, a dim one is smoothed. Calibrated on
 * known prints photographed at 12 MP.
 */
export const CLARITY = {
  /**
   * For a print at its captured size, by measured noise (see `noiseLevel`), blended in between. An averaged burst or a
   * very clean capture reads up to 0.45, daylight captures up to 0.65, dark venues 1.3 and more. `detail` and `flat`
   * are bilateral colour sigmas (0 leaves the layer untouched), `grain` is how much of the original stays in flat
   * areas, `halo` is how far a sharpened pixel may leave the range of its neighbours, and `from`/`to` is the edge
   * strength (Sobel) where the blend starts to favour detail and where it is all detail.
   */
  captured: [
    { noise: 0.45, radius: 1.2, amount: 1.1, halo: 4, detail: 0, flat: 20, colour: 14, grain: 0.15, from: 3, to: 9 },
    { noise: 0.6, radius: 1.2, amount: 1.1, halo: 4, detail: 0, flat: 28, colour: 18, grain: 0.08, from: 4, to: 14 },
    { noise: 0.7, radius: 1.2, amount: 1.1, halo: 4, detail: 0, flat: 30, colour: 20, grain: 0.05, from: 4, to: 15 },
    { noise: 1.3, radius: 1.2, amount: 1.4, halo: 4, detail: 36, flat: 60, colour: 40, grain: 0, from: 9, to: 32 }
  ],
  /** For a print the 4× upscaler has just enlarged and already cleaned. */
  upscaled: { radius: 2, amount: 2, halo: 6, detail: 4, flat: 30, colour: 16, grain: 0, from: 5, to: 22 },
  /** `radius` is for a print this long; it scales with the output so edges look equally crisp at 100%. */
  radiusSide: 1600,
  radiusRange: { min: 0.75, max: 1.5 },
  edgeSoftness: { before: 1, after: 2 },
  detailFilter: { diameter: 5, space: 3 },
  flatFilter: { diameter: 7, space: 4 },
  colourFilter: { diameter: 5, space: 2.5 }
};

export type Clarity = typeof CLARITY.upscaled;

const clamp = (value: number, low: number, high: number) => Math.min(high, Math.max(low, value));

/** Filter strengths for one print from its measured noise. */
export function clarityFor(upscaled: boolean, noise: number, longSide: number): Clarity {
  const mode = { ...CLARITY.upscaled };
  if (!upscaled) {
    const steps = CLARITY.captured, found = steps.findIndex((step) => step.noise > noise);
    const next = found < 0 ? steps.length - 1 : Math.max(1, found), above = steps[next], below = steps[next - 1];
    const share = clamp((noise - below.noise) / (above.noise - below.noise), 0, 1);
    for (const key of Object.keys(mode) as (keyof Clarity)[]) mode[key] = below[key] + (above[key] - below[key]) * share;
  }
  mode.radius *= clamp(longSide / CLARITY.radiusSide, CLARITY.radiusRange.min, CLARITY.radiusRange.max);
  return mode;
}

const edgeWeight = (edge: number, { from, to }: Pick<Clarity, "from" | "to">) => clamp((edge - from) / (to - from), 0, 1);

const luma = (rgb: Uint8Array, o: number) => 0.299 * rgb[o] + 0.587 * rgb[o + 1] + 0.114 * rgb[o + 2];

/**
 * Sensor noise from the second derivative in the quietest fifth of 16 px blocks, so texture doesn't count. Measured
 * at half size, because phone noise spreads over neighbouring pixels and hardly shows at full size.
 */
export function noiseLevel(pixels: ArrayLike<number>, width: number, height: number, channels = 4) {
  const BLOCK = 16, SIDE = BLOCK + 2, STEP = SIDE * 2;
  const blocks: number[] = [];
  const rows = new Float32Array(SIDE * SIDE);
  const at = (x: number, y: number) => {
    const o = (y * width + x) * channels;
    return 0.299 * pixels[o] + 0.587 * pixels[o + 1] + 0.114 * pixels[o + 2];
  };
  for (let by = 0, row = 0; by + STEP <= height; by += BLOCK * 2, row++) {
    for (let bx = (row % 2) * BLOCK * 2; bx + STEP <= width; bx += BLOCK * 4) {
      for (let y = 0; y < SIDE; y++) {
        for (let x = 0; x < SIDE; x++) {
          const px = bx + x * 2, py = by + y * 2;
          rows[y * SIDE + x] = (at(px, py) + at(px + 1, py) + at(px, py + 1) + at(px + 1, py + 1)) / 4;
        }
      }
      let sum = 0;
      for (let y = 1; y <= BLOCK; y++) {
        for (let x = 1; x <= BLOCK; x++) {
          const i = y * SIDE + x, up = i - SIDE, down = i + SIDE;
          sum += Math.abs(rows[up - 1] - 2 * rows[up] + rows[up + 1] - 2 * rows[i - 1] + 4 * rows[i] - 2 * rows[i + 1] + rows[down - 1] - 2 * rows[down] + rows[down + 1]);
        }
      }
      blocks.push(sum / (BLOCK * BLOCK));
    }
  }
  if (!blocks.length) return 0;
  blocks.sort((a, b) => a - b);
  return blocks[Math.floor(blocks.length * 0.2)] * Math.sqrt(Math.PI / 2) / 6;
}

/** Sobel gradient magnitude of the luma. */
export function edgeStrength(rgb: Uint8Array, width: number, height: number) {
  const grey = new Float32Array(width * height);
  for (let i = 0; i < grey.length; i++) grey[i] = luma(rgb, i * 3);
  const out = new Float32Array(width * height);
  for (let y = 0; y < height; y++) {
    const above = Math.max(0, y - 1) * width, row = y * width, below = Math.min(height - 1, y + 1) * width;
    for (let x = 0; x < width; x++) {
      const l = Math.max(0, x - 1), r = Math.min(width - 1, x + 1);
      const gx = grey[above + r] - grey[above + l] + 2 * (grey[row + r] - grey[row + l]) + grey[below + r] - grey[below + l];
      const gy = grey[below + l] - grey[above + l] + 2 * (grey[below + x] - grey[above + x]) + grey[below + r] - grey[above + r];
      out[row + x] = Math.sqrt(gx * gx + gy * gy);
    }
  }
  return out;
}

type Layers = { source: Uint8Array; flat: Uint8Array; detail: Uint8Array; blurred: Uint8Array; edges: Float32Array };

/** Blends the flat layer with the sharpened detail layer according to how much edge there is at each pixel. */
export function blendDetail({ source, flat, detail, blurred, edges }: Layers, width: number, height: number, settings: Clarity) {
  const { amount, halo, grain } = settings;
  const out = new Uint8ClampedArray(flat.length);
  const line = width * 3;
  for (let y = 0, p = 0; y < height; y++) {
    const up = y > 0 ? -line : 0, down = y < height - 1 ? line : 0;
    for (let x = 0; x < width; x++, p++) {
      const weight = edgeWeight(edges[p], settings);
      if (!weight) {
        for (let c = 0, i = p * 3; c < 3; c++, i++) out[i] = flat[i] + (source[i] - flat[i]) * grain;
        continue;
      }
      const left = x > 0 ? -3 : 0, right = x < width - 1 ? 3 : 0;
      for (let c = 0, i = p * 3; c < 3; c++, i++) {
        let low = 255, high = 0;
        for (let row = i + up, rows = 0; rows < 3; rows++, row = rows === 1 ? i : i + down) {
          const a = detail[row + left], b = detail[row], d = detail[row + right];
          if (a < low) low = a;
          if (a > high) high = a;
          if (b < low) low = b;
          if (b > high) high = b;
          if (d < low) low = d;
          if (d > high) high = d;
        }
        let sharp = detail[i] + amount * (detail[i] - blurred[i]);
        if (sharp < low - halo) sharp = low - halo;
        else if (sharp > high + halo) sharp = high + halo;
        const base = flat[i] + (source[i] - flat[i]) * grain;
        out[i] = base + (sharp - base) * weight;
      }
    }
  }
  return out;
}

/** Colour speckle shows next to weak edges too, so colour is kept as photographed only at clearer ones. */
const COLOUR_EDGE = 2.5;

/** Replaces the two colour channels of a YCrCb image with their smoothed version, away from edges. */
export function calmColour(ycc: Uint8Array, smooth: Uint8Array, edges: Float32Array, { from, to }: Clarity) {
  const out = new Uint8ClampedArray(ycc);
  const range = { from: from * COLOUR_EDGE, to: to * COLOUR_EDGE };
  for (let p = 0, i = 0; p < edges.length; p++, i += 3) {
    const keep = edgeWeight(edges[p], range);
    if (keep === 1) continue;
    out[i + 1] = ycc[i + 1] + (smooth[i + 1] - ycc[i + 1]) * (1 - keep);
    out[i + 2] = ycc[i + 2] + (smooth[i + 2] - ycc[i + 2]) * (1 - keep);
  }
  return out;
}
