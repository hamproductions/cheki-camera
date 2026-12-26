/**
 * Cleaner and sharper at once, with brightness and colour treated apart. Flat areas become a smooth base; hair, ink
 * and other edges keep their own pixels with an unsharp mask. What counts as an edge is judged on a softened copy and
 * against the measured noise, so speckle is never taken for detail. Colour is smoothed harder than brightness, since
 * its noise is what the eye minds most. Calibrated on known prints photographed at 12 MP.
 */
export const CLARITY = {
  /** `radius` is for a print of `side`; everything in pixels scales with the output so 100% looks alike. */
  captured: { radius: 1.8, amount: 1.25, halo: 5 },
  /** For a print the 4× upscaler has just enlarged and already cleaned. */
  upscaled: { radius: 2.4, amount: 1.6, halo: 6 },
  side: 2400,
  scale: { min: 0.5, max: 1 },
  guideBlur: 1.2,
  /** Box radius, and the contrast (in noise levels) at which the smoothing gives way. */
  base: { radius: 4, contrast: 6 },
  colour: { radius: 6, contrast: 8, passes: 2, keep: 0.5 },
  /** Edge strength (Sobel, in noise levels) where the blend starts to favour detail and where it is all detail. */
  edge: { from: 15, to: 40, colour: 20, blur: 2 },
  /** Takes the finest pixel noise off the detail before it is sharpened. */
  fine: { blur: 0.7, share: 0.5 },
  /** An averaged burst reads lower than this, but the grain of the print itself doesn't. */
  leastNoise: 0.43
};

export type Clarity = { noise: number; scale: number; radius: number; amount: number; halo: number };

const clamp = (value: number, low: number, high: number) => Math.min(high, Math.max(low, value));

/** Filter strengths for one print from its measured noise and its size. */
export function clarityFor(upscaled: boolean, noise: number, longSide: number): Clarity {
  const { radius, amount, halo } = upscaled ? CLARITY.upscaled : CLARITY.captured;
  const scale = clamp(longSide / CLARITY.side, CLARITY.scale.min, CLARITY.scale.max);
  return { noise: Math.max(CLARITY.leastNoise, noise), scale, radius: radius * scale, amount, halo };
}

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

type Layers = { base: Float32Array; fine: Float32Array; blurred: Float32Array; low: Float32Array; high: Float32Array; edges: Float32Array };

/** The smooth base in flat areas and the sharpened picture where there is an edge, written into `fine`. */
export function blendDetail({ base, fine, blurred, low, high, edges }: Layers, { noise, amount, halo }: Clarity) {
  const from = CLARITY.edge.from * noise, range = (CLARITY.edge.to - CLARITY.edge.from) * noise;
  for (let i = 0; i < fine.length; i++) {
    const weight = clamp((edges[i] - from) / range, 0, 1);
    const sharp = weight && clamp(fine[i] + amount * (fine[i] - blurred[i]), low[i] - halo, high[i] + halo);
    fine[i] = base[i] + (sharp - base[i]) * weight;
  }
}

/** Swaps a colour channel for its smoothed version, leaving some of its own at strong edges. */
export function calmColour(channel: Float32Array, calm: Float32Array, edges: Float32Array, { noise }: Clarity) {
  const from = CLARITY.edge.colour * noise;
  for (let i = 0; i < channel.length; i++) channel[i] = calm[i] + (channel[i] - calm[i]) * clamp((edges[i] - from) / from, 0, 1) * CLARITY.colour.keep;
}
