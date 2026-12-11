import { applyHomography, homography, Point, Quad } from "./geometry";
import { derive } from "./origin";

export type RGBAImage = { width: number; height: number; data: Uint8ClampedArray };

export function createImage(width: number, height: number): RGBAImage {
  return { width, height, data: new Uint8ClampedArray(width * height * 4) };
}

/** Box-filter downscale so the longest side is at most maxSide. Returns the scale applied (<= 1). */
export function downscale(img: RGBAImage, maxSide: number): { image: RGBAImage; scale: number } {
  const scale = Math.min(1, maxSide / Math.max(img.width, img.height));
  if (scale >= 1) return { image: img, scale: 1 };
  const w = Math.max(1, Math.round(img.width * scale));
  const h = Math.max(1, Math.round(img.height * scale));
  const out = createImage(w, h);
  const sx = img.width / w;
  const sy = img.height / h;
  for (let y = 0; y < h; y++) {
    const y0 = Math.floor(y * sy);
    const y1 = Math.max(y0 + 1, Math.min(img.height, Math.floor((y + 1) * sy)));
    for (let x = 0; x < w; x++) {
      const x0 = Math.floor(x * sx);
      const x1 = Math.max(x0 + 1, Math.min(img.width, Math.floor((x + 1) * sx)));
      let r = 0;
      let g = 0;
      let b = 0;
      let n = 0;
      for (let yy = y0; yy < y1; yy++) {
        for (let xx = x0; xx < x1; xx++) {
          const i = (yy * img.width + xx) * 4;
          r += img.data[i];
          g += img.data[i + 1];
          b += img.data[i + 2];
          n++;
        }
      }
      const o = (y * w + x) * 4;
      out.data[o] = r / n;
      out.data[o + 1] = g / n;
      out.data[o + 2] = b / n;
      out.data[o + 3] = 255;
    }
  }
  return { image: out, scale: w / img.width };
}

const CUBIC = -0.75;
const across = new Float32Array(4), down = new Float32Array(4);

function cubicWeights(t: number, out: Float32Array) {
  const u = t + 1, v = 1 - t;
  out[0] = ((CUBIC * u - 5 * CUBIC) * u + 8 * CUBIC) * u - 4 * CUBIC;
  out[1] = ((CUBIC + 2) * t - (CUBIC + 3)) * t * t + 1;
  out[2] = ((CUBIC + 2) * v - (CUBIC + 3)) * v * v + 1;
  out[3] = 1 - out[0] - out[1] - out[2];
}

/**
 * Bicubic, which keeps edges that bilinear softens. Points outside the image repeat its nearest edge pixel, so a
 * corner past the photo never leaves a flat fill.
 */
function sample(img: RGBAImage, x: number, y: number, out: Uint8ClampedArray, o: number) {
  const { width, height, data } = img;
  const ix = Math.floor(x), iy = Math.floor(y);
  cubicWeights(x - ix, across);
  cubicWeights(y - iy, down);
  let r = 0, g = 0, b = 0;
  for (let j = 0; j < 4; j++) {
    const row = Math.max(0, Math.min(height - 1, iy + j - 1)) * width;
    for (let i = 0; i < 4; i++) {
      const p = (row + Math.max(0, Math.min(width - 1, ix + i - 1))) * 4, w = across[i] * down[j];
      r += data[p] * w;
      g += data[p + 1] * w;
      b += data[p + 2] * w;
    }
  }
  out[o] = r;
  out[o + 1] = g;
  out[o + 2] = b;
}

/** Resamples a w×h image, taking each output position (0–1 in both directions) from the source point `at` gives. */
export function warpPatch(src: RGBAImage, w: number, h: number, at: (u: number, v: number) => Point): RGBAImage {
  const out = createImage(w, h);
  for (let y = 0, o = 0; y < h; y++) {
    for (let x = 0; x < w; x++, o += 4) {
      const p = at((x + 0.5) / w, (y + 0.5) / h);
      sample(src, p.x - 0.5, p.y - 0.5, out.data, o);
      out.data[o + 3] = 255;
    }
  }
  return derive(src, out, (u, v) => {
    const p = at(u, v);
    return { x: p.x / src.width, y: p.y / src.height };
  });
}

/** Perspective-rectifies the region bounded by quad into a w×h image. */
export function warpQuad(src: RGBAImage, quad: Quad, w: number, h: number): RGBAImage | null {
  // Map destination rectangle back to source so every output pixel is sampled once.
  const dstRect: Point[] = [
    { x: 0, y: 0 },
    { x: w, y: 0 },
    { x: w, y: h },
    { x: 0, y: h }
  ];
  const hInv = homography(dstRect, quad);
  if (!hInv) return null;
  const [a, b, c, d, e, f, g, i, j] = hInv;
  const out = createImage(w, h);
  for (let y = 0, o = 0; y < h; y++) {
    const py = y + 0.5;
    for (let x = 0; x < w; x++, o += 4) {
      const px = x + 0.5;
      const z = g * px + i * py + j;
      sample(src, (a * px + b * py + c) / z - 0.5, (d * px + e * py + f) / z - 0.5, out.data, o);
      out.data[o + 3] = 255;
    }
  }
  return derive(src, out, (u, v) => {
    const p = applyHomography(hInv, { x: u * w, y: v * h });
    return { x: p.x / src.width, y: p.y / src.height };
  });
}

export function cropImage(src: RGBAImage, x: number, y: number, w: number, h: number): RGBAImage {
  const x0 = Math.max(0, Math.round(x));
  const y0 = Math.max(0, Math.round(y));
  const cw = Math.max(1, Math.min(src.width - x0, Math.round(w)));
  const ch = Math.max(1, Math.min(src.height - y0, Math.round(h)));
  const out = createImage(cw, ch);
  for (let r = 0; r < ch; r++) {
    const s = ((y0 + r) * src.width + x0) * 4;
    out.data.set(src.data.subarray(s, s + cw * 4), r * cw * 4);
  }
  return derive(src, out, (u, v) => ({ x: (x0 + u * cw) / src.width, y: (y0 + v * ch) / src.height }));
}

/** Rotates by quarter turns clockwise. */
export function rotateQuarterTurns(src: RGBAImage, turns: number): RGBAImage {
  const t = ((turns % 4) + 4) % 4;
  if (t === 0) return src;
  const swap = t % 2 === 1;
  const out = createImage(swap ? src.height : src.width, swap ? src.width : src.height);
  for (let y = 0; y < src.height; y++) {
    for (let x = 0; x < src.width; x++) {
      let nx: number;
      let ny: number;
      if (t === 1) {
        nx = src.height - 1 - y;
        ny = x;
      } else if (t === 2) {
        nx = src.width - 1 - x;
        ny = src.height - 1 - y;
      } else {
        nx = y;
        ny = src.width - 1 - x;
      }
      const s = (y * src.width + x) * 4;
      const o = (ny * out.width + nx) * 4;
      out.data[o] = src.data[s];
      out.data[o + 1] = src.data[s + 1];
      out.data[o + 2] = src.data[s + 2];
      out.data[o + 3] = src.data[s + 3];
    }
  }
  return derive(src, out, (u, v) => t === 1 ? { x: v, y: 1 - u } : t === 2 ? { x: 1 - u, y: 1 - v } : { x: 1 - v, y: u });
}
