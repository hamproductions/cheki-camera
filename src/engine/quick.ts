import type { Quad } from "../imaging/geometry";
import { warpQuad } from "../imaging/raster";
import { outputSize } from "../imaging/scan";
import { readBitmap, toJpeg } from "./codec";

const SIDE = 1000;

/** A first look at the crop, cut along the outline that was on screen. The exact crop replaces it. */
export async function quickCrop(frame: ImageBitmap, quad: Quad): Promise<Blob> {
  const source = readBitmap(frame);
  const { w, h } = outputSize(quad, undefined, source), scale = Math.min(1, SIDE / Math.max(w, h));
  const print = warpQuad(source, quad, Math.round(w * scale), Math.round(h * scale));
  if (!print) throw new Error("The outline has no area");
  return toJpeg(print, 0.9);
}
