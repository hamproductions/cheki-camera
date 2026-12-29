import { analyzeChekiInk } from "../imaging/chekiAnalysis";
import { ChekiInk, INK_HEIGHT, INK_WIDTH } from "../imaging/chekiModel";
import type { Rect } from "../imaging/innerPhoto";
import { RGBAImage } from "../imaging/raster";
import type { SignatureLayer } from "../types";
import { readBitmap } from "./codec";

const MAX_SIDE = 2048;
const SOLID = 127;

function alphaAt(mask: Uint8Array, u: number, v: number) {
  if (u < -0.5 || v < -0.5 || u > INK_WIDTH - 0.5 || v > INK_HEIGHT - 0.5) return 0;
  const x0 = Math.max(0, Math.floor(u)), y0 = Math.max(0, Math.floor(v));
  const x1 = Math.min(INK_WIDTH - 1, x0 + 1), y1 = Math.min(INK_HEIGHT - 1, y0 + 1);
  const fx = Math.max(0, u - x0), fy = Math.max(0, v - y0);
  const top = mask[y0 * INK_WIDTH + x0] * (1 - fx) + mask[y0 * INK_WIDTH + x1] * fx;
  const bottom = mask[y1 * INK_WIDTH + x0] * (1 - fx) + mask[y1 * INK_WIDTH + x1] * fx;
  return top * (1 - fy) + bottom * fy;
}

function projectInk({ cardFromImage: h, alpha }: ChekiInk, source: RGBAImage) {
  const scale = Math.min(1, MAX_SIDE / Math.max(source.width, source.height));
  const canvas = new OffscreenCanvas(Math.max(1, Math.round(source.width * scale)), Math.max(1, Math.round(source.height * scale)));
  const context = canvas.getContext("2d");
  if (!context) throw new Error("Couldn't show the photo. Close other tabs, then try again.");
  const { width, height } = canvas;
  const output = context.createImageData(width, height);
  let solid = 0;
  for (let y = 0, o = 0; y < height; y++) {
    const ny = (y + 0.5) / height;
    for (let x = 0; x < width; x++, o += 4) {
      const nx = (x + 0.5) / width;
      const w = h[6] * nx + h[7] * ny + h[8];
      const u = ((h[0] * nx + h[1] * ny + h[2]) / w) * INK_WIDTH - 0.5;
      const v = ((h[3] * nx + h[4] * ny + h[5]) / w) * INK_HEIGHT - 0.5;
      const value = alphaAt(alpha, u, v);
      if (!value) continue;
      const i = (Math.min(source.height - 1, Math.floor(ny * source.height)) * source.width + Math.min(source.width - 1, Math.floor(nx * source.width))) * 4;
      output.data[o] = source.data[i];
      output.data[o + 1] = source.data[i + 1];
      output.data[o + 2] = source.data[i + 2];
      output.data[o + 3] = value;
      if (value > SOLID) solid++;
    }
  }
  context.putImageData(output, 0, 0);
  return { canvas, coverage: solid / (width * height) };
}

export async function findSignature(image: Blob, window?: Rect | null, asked = false): Promise<SignatureLayer | null> {
  const source = readBitmap(await createImageBitmap(image, { imageOrientation: "from-image" }));
  const ink = await analyzeChekiInk(source, window, asked);
  const { canvas, coverage } = projectInk(ink, source);
  if (!coverage) return null;
  return { blob: await canvas.convertToBlob({ type: "image/png" }), width: canvas.width, height: canvas.height, coverage };
}
