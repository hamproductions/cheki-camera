import { resizeCard } from "./chekiVision";
import { cleanPrint } from "./cleanPrint";
import { RGBAImage } from "./raster";
import { MAX_OUTPUT_SIDE } from "./scan";
import { UPSCALE_MAX_SIDE, upscaleImage } from "./upscale";

const KEEP_MS = 60_000;
let last: { key: string; image: RGBAImage } | null = null;
let expiry: ReturnType<typeof setTimeout> | undefined;

function keep(key: string, image: RGBAImage) {
  last = { key, image };
  clearTimeout(expiry);
  expiry = setTimeout(() => { last = null; }, KEEP_MS);
}

function fingerprint({ width, height, data }: RGBAImage) {
  let hash = 0x811c9dc5;
  for (const word of new Uint32Array(data.buffer, data.byteOffset, width * height)) hash = Math.imul(hash ^ word, 0x01000193);
  return `${width}x${height}:${hash >>> 0}`;
}

/** A small print at four times its size, cleaned first, since the enlarging network takes grain for texture and draws it out. Larger prints come back unchanged. */
export async function enlargePrint(print: RGBAImage, careful = false): Promise<RGBAImage> {
  if (Math.max(print.width, print.height) > UPSCALE_MAX_SIDE) return print;
  const key = fingerprint(print);
  if (last?.key === key) return last.image;
  const large = await upscaleImage(await cleanPrint(print, careful), careful);
  const fit = Math.min(1, MAX_OUTPUT_SIDE / Math.max(large.width, large.height));
  const image = fit < 1 ? resizeCard(large, Math.round(large.width * fit), Math.round(large.height * fit), false) : large;
  keep(key, image);
  return image;
}
