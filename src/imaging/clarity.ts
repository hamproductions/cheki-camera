/**
 * Cleaner and sharper at once. Flat areas get a strong edge-preserving denoise, anything with texture or an edge
 * gets a light one followed by an unsharp mask, and a soft mask blends the two. Colour speckle is then removed
 * from the flat areas. All of it always runs; how hard follows the measured noise and how far the print is about
 * to be brightened. Calibrated on the owner's prints against their originals.
 */
export const CLARITY = {
  /**
   * For a print at its captured size, and for one the 4× upscaler has just enlarged and already cleaned.
   * `detail` and `flat` are bilateral colour sigmas on a clean capture. `halo` is how far a sharpened pixel may
   * leave the range of its neighbours, which stops bright and dark rims.
   */
  captured: { radius: 1.2, amount: 1.3, halo: 3, detail: 16, flat: 45 },
  upscaled: { radius: 2, amount: 2, halo: 6, detail: 4, flat: 30 },
  /** `radius` is for a print this long; it scales with the output so edges look equally crisp at 100%. */
  radiusSide: 1600,
  radiusRange: { min: 0.75, max: 1.5 },
  /** Edge strength (Sobel) where the blend starts to favour detail, and where it is all detail. */
  edge: { from: 5, to: 22 },
  edgeSoftness: { before: 1, after: 2 },
  detailFilter: { diameter: 5, space: 3 },
  flatFilter: { diameter: 7, space: 4 },
  colourFilter: { diameter: 5, space: 2.5 }
};

export type ClarityMode = typeof CLARITY.captured;

const clamp = (value: number, low: number, high: number) => Math.min(high, Math.max(low, value));

/**
 * Filter strengths for one print. `noise` is the measured level and `gain` how much brightening follows, which
 * multiplies the noise of a dim shot; a noisy result also gets less sharpening so grain isn't amplified.
 */
export function clarityFor(mode: ClarityMode, noise: number, gain: number, longSide: number) {
  const lift = Math.max(1, gain);
  const effective = noise * lift;
  const extra = Math.max(0, effective - 0.6);
  return {
    detail: Math.min(40, mode.detail / Math.sqrt(lift) + extra * 8 / lift),
    flat: Math.min(64, mode.flat / Math.sqrt(lift) + extra * 9.6 / lift),
    colour: Math.min(60, 16 + extra * 12 / lift),
    amount: mode.amount / (1 + Math.max(0, effective - 1.5) * 0.35),
    radius: mode.radius * clamp(longSide / CLARITY.radiusSide, CLARITY.radiusRange.min, CLARITY.radiusRange.max),
    halo: mode.halo
  };
}

const edgeWeight = (edge: number) => clamp((edge - CLARITY.edge.from) / (CLARITY.edge.to - CLARITY.edge.from), 0, 1);

const luma = (rgb: Uint8Array, o: number) => 0.299 * rgb[o] + 0.587 * rgb[o + 1] + 0.114 * rgb[o + 2];

/**
 * Sensor noise from the second derivative in the quietest fifth of 16 px blocks, so texture doesn't count.
 * The owner's prints read 0.35–1.5; added noise of sigma 4 reads about 2.7.
 */
export function noiseLevel(rgb: Uint8Array, width: number, height: number) {
  const BLOCK = 16;
  const blocks: number[] = [];
  const rows = new Float32Array((BLOCK + 2) * (BLOCK + 2));
  for (let by = 1; by + BLOCK < height - 1; by += BLOCK) {
    for (let bx = 1 + (Math.floor(by / BLOCK) % 2) * BLOCK; bx + BLOCK < width - 1; bx += BLOCK * 2) {
      for (let y = 0; y < BLOCK + 2; y++) {
        for (let x = 0; x < BLOCK + 2; x++) rows[y * (BLOCK + 2) + x] = luma(rgb, ((by + y - 1) * width + bx + x - 1) * 3);
      }
      let sum = 0;
      for (let y = 1; y <= BLOCK; y++) {
        for (let x = 1; x <= BLOCK; x++) {
          const i = y * (BLOCK + 2) + x, up = i - BLOCK - 2, down = i + BLOCK + 2;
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

type Layers = { flat: Uint8Array; detail: Uint8Array; blurred: Uint8Array; edges: Float32Array };

/** Blends the flat layer with the sharpened detail layer according to how much edge there is at each pixel. */
export function blendDetail({ flat, detail, blurred, edges }: Layers, width: number, height: number, { amount, halo }: { amount: number; halo: number }) {
  const out = new Uint8ClampedArray(flat);
  const line = width * 3;
  for (let y = 0, p = 0; y < height; y++) {
    const up = y > 0 ? -line : 0, down = y < height - 1 ? line : 0;
    for (let x = 0; x < width; x++, p++) {
      const weight = edgeWeight(edges[p]);
      if (!weight) continue;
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
        out[i] = flat[i] + (sharp - flat[i]) * weight;
      }
    }
  }
  return out;
}

/** Replaces the two colour channels of a YCrCb image with their smoothed version, away from edges. */
export function calmColour(ycc: Uint8Array, smooth: Uint8Array, edges: Float32Array) {
  const out = new Uint8ClampedArray(ycc);
  for (let p = 0, i = 0; p < edges.length; p++, i += 3) {
    const keep = edgeWeight(edges[p]);
    if (keep === 1) continue;
    out[i + 1] = ycc[i + 1] + (smooth[i + 1] - ycc[i + 1]) * (1 - keep);
    out[i + 2] = ycc[i + 2] + (smooth[i + 2] - ycc[i + 2]) * (1 - keep);
  }
  return out;
}
