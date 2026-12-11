import { fromHalf, packTensor } from "./chekiModel";
import { runChekiModel } from "./chekiRuntime";
import { createImage, RGBAImage } from "./raster";
import { report } from "../engine/progress";

export const UPSCALE_MAX_SIDE = 640;

const TILE = 128;
const OVERLAP = 8;
const SCALE = 4;
const OUT = TILE * SCALE;

let halfToByte: Uint8Array | undefined;
const toByte = (half: number) => (halfToByte ??= Uint8Array.from({ length: 65536 }, (_, h) => Math.round(Math.min(1, Math.max(0, fromHalf(h) || 0)) * 255)))[half];

function tileStarts(length: number) {
  if (length <= TILE) return [0];
  const step = TILE - OVERLAP * 2;
  const starts: number[] = [];
  for (let s = 0; s + TILE < length; s += step) starts.push(s);
  starts.push(length - TILE);
  return starts;
}

function readTile(src: RGBAImage, x0: number, y0: number) {
  const tile = new Uint8ClampedArray(TILE * TILE * 4);
  for (let y = 0; y < TILE; y++) {
    const sy = Math.min(src.height - 1, y0 + y);
    for (let x = 0; x < TILE; x++) {
      const s = (sy * src.width + Math.min(src.width - 1, x0 + x)) * 4, o = (y * TILE + x) * 4;
      tile[o] = src.data[s]; tile[o + 1] = src.data[s + 1]; tile[o + 2] = src.data[s + 2];
    }
  }
  return tile;
}

const run = (tile: Uint16Array) => runChekiModel("upscale", tile, [1, 3, TILE, TILE]);

let warmed: Promise<unknown> | undefined;
const KEEP_MS = 60_000;
let last: { key: string; image: RGBAImage } | null = null;
let expiry: ReturnType<typeof setTimeout> | undefined;

function keep(key: string, image: RGBAImage) {
  last = { key, image };
  clearTimeout(expiry);
  expiry = setTimeout(() => { last = null; }, KEEP_MS);
}

export const warmUpscale = () => warmed ??= run(new Uint16Array(TILE * TILE * 3)).catch((error) => {
  warmed = undefined;
  throw error;
});

function fingerprint({ width, height, data }: RGBAImage) {
  let hash = 0x811c9dc5;
  for (const word of new Uint32Array(data.buffer, data.byteOffset, width * height)) hash = Math.imul(hash ^ word, 0x01000193);
  return `${width}x${height}:${hash >>> 0}`;
}

/** Real-ESRGAN x4 (denoise 0.2) in overlapping tiles. Returns the input unchanged when it is larger than UPSCALE_MAX_SIDE. */
export async function upscaleImage(src: RGBAImage): Promise<RGBAImage> {
  if (Math.max(src.width, src.height) > UPSCALE_MAX_SIDE) return src;
  const key = fingerprint(src);
  if (last?.key === key) return last.image;
  const started = Date.now();
  const out = createImage(src.width * SCALE, src.height * SCALE);
  const xs = tileStarts(src.width), ys = tileStarts(src.height);
  let finished = 0;
  for (const y0 of ys) {
    for (const x0 of xs) {
      const output = await run(packTensor(readTile(src, x0, y0), 4, TILE * TILE));
      const value = output instanceof Uint16Array ? (i: number) => toByte(output[i]) : (i: number) => Math.round(Math.min(1, Math.max(0, output[i])) * 255);
      const left = x0 === 0 ? 0 : OVERLAP * SCALE, top = y0 === 0 ? 0 : OVERLAP * SCALE;
      const right = Math.min(OUT, (src.width - x0) * SCALE), bottom = Math.min(OUT, (src.height - y0) * SCALE);
      for (let y = top; y < bottom; y++) {
        for (let x = left; x < right; x++) {
          const i = y * OUT + x, o = ((y0 * SCALE + y) * out.width + x0 * SCALE + x) * 4;
          out.data[o] = value(i); out.data[o + 1] = value(OUT * OUT + i); out.data[o + 2] = value(OUT * OUT * 2 + i); out.data[o + 3] = 255;
        }
      }
      report("upscale", ++finished / (xs.length * ys.length));
    }
  }
  console.info(`[upscale] ${src.width}x${src.height} -> ${out.width}x${out.height}, ${xs.length * ys.length} tiles, ${Date.now() - started} ms`);
  keep(key, out);
  return out;
}
