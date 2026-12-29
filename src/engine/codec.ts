import type { RGBAImage } from "../imaging/raster";
import { downscale } from "../imaging/raster";
import { asOriginal } from "../imaging/origin";
import { timed } from "./progress";

const MAX_DECODE_SIDE = 4096;

const sources = new Map<string, Blob>();
const images = new Map<string, RGBAImage>();
let decoded: { uri: string; image: Promise<RGBAImage> } | null = null;
let next = 0;

export function holdBlob(id: string, blob: Blob) {
  const uri = `photo:${id}`;
  sources.set(uri, blob);
  return uri;
}

export function releaseImages() {
  images.clear();
  sources.clear();
  decoded = null;
}

/** Gives the pixels of a canvas back at once instead of whenever the browser tidies up. A photo takes 100 MB. */
function release<T>(canvas: OffscreenCanvas, result: T) {
  canvas.width = canvas.height = 0;
  return result;
}

export function readBitmap(bitmap: ImageBitmap, width = bitmap.width, height = bitmap.height): RGBAImage {
  const context = new OffscreenCanvas(width, height).getContext("2d", { willReadFrequently: true });
  if (!context) throw new Error("Couldn't show the photo. Close other tabs, then try again.");
  context.fillStyle = "#ffffff";
  context.fillRect(0, 0, width, height);
  context.imageSmoothingQuality = "high";
  context.drawImage(bitmap, 0, 0, width, height);
  bitmap.close();
  return release(context.canvas, { width, height, data: context.getImageData(0, 0, width, height).data });
}

const READ_ROWS = 1024;

/** Reads one area of a picture without ever holding a canvas of the whole of it. */
export function readArea(bitmap: ImageBitmap, x: number, y: number, width: number, height: number, colorSpace: PredefinedColorSpace = "srgb"): RGBAImage {
  const context = new OffscreenCanvas(width, Math.min(READ_ROWS, height)).getContext("2d", { willReadFrequently: true, colorSpace });
  if (!context) throw new Error("Couldn't show the photo. Close other tabs, then try again.");
  const data = new Uint8ClampedArray(width * height * 4);
  for (let row = 0; row < height; row += READ_ROWS) {
    const rows = Math.min(READ_ROWS, height - row);
    context.fillStyle = "#ffffff";
    context.fillRect(0, 0, width, rows);
    context.drawImage(bitmap, -x, -y - row);
    data.set(context.getImageData(0, 0, width, rows).data, row * width * 4);
  }
  return release(context.canvas, { width, height, data });
}

export async function readPixels(blob: Blob, side = Infinity, colorSpace: PredefinedColorSpace = "srgb") {
  const bitmap = await createImageBitmap(blob);
  const scale = side / Math.max(bitmap.width, bitmap.height);
  if (scale < 1) return readBitmap(bitmap, Math.round(bitmap.width * scale), Math.round(bitmap.height * scale));
  const image = readArea(bitmap, 0, 0, bitmap.width, bitmap.height, colorSpace);
  bitmap.close();
  return image;
}

async function decodeBlob(blob: Blob) {
  const bitmap = await createImageBitmap(blob, { imageOrientation: "from-image" }).catch(() => {
    throw new Error("This browser can't open that image format. Try a JPEG or PNG.");
  });
  const scale = Math.min(1, MAX_DECODE_SIDE / Math.max(bitmap.width, bitmap.height));
  return readBitmap(bitmap, Math.round(bitmap.width * scale), Math.round(bitmap.height * scale));
}

export function decodeToRGBA(uri: string): Promise<RGBAImage> {
  const held = images.get(uri);
  if (held) return Promise.resolve(held);
  if (decoded?.uri === uri) return decoded.image;
  const blob = sources.get(uri);
  if (!blob) return Promise.reject(new Error("Open the photo again: go back to the gallery and tap it."));
  const image = timed("decode", () => decodeBlob(blob).then(asOriginal));
  decoded = { uri, image };
  image.catch(() => { decoded = null; });
  return image;
}

export function encodeJpegDataUrl(image: RGBAImage, _quality?: number): string {
  const key = `rgba:${++next}`;
  images.set(key, image);
  return key;
}

export function heldImage(key: string) {
  const image = images.get(key);
  if (!image) throw new Error("Open the photo again: go back to the gallery and tap it.");
  return image;
}

function canvasOf(image: RGBAImage) {
  const canvas = new OffscreenCanvas(image.width, image.height);
  const context = canvas.getContext("2d");
  if (!context) throw new Error("Couldn't show the photo. Close other tabs, then try again.");
  context.putImageData(new ImageData(new Uint8ClampedArray(image.data), image.width, image.height), 0, 0);
  return canvas;
}

export async function toJpeg(image: RGBAImage, quality: number) {
  const canvas = canvasOf(image);
  return release(canvas, await canvas.convertToBlob({ type: "image/jpeg", quality }));
}

export async function toPng(frame: ImageBitmap) {
  const canvas = new OffscreenCanvas(frame.width, frame.height);
  canvas.getContext("2d")?.drawImage(frame, 0, 0);
  frame.close();
  return release(canvas, await canvas.convertToBlob({ type: "image/png" }));
}

export function toThumbnail(image: RGBAImage) {
  return toJpeg(downscale(image, 240).image, 0.8);
}
