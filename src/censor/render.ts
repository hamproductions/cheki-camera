import { canvasBlob, createCanvas, loadImage } from "../effects/canvas";
import { downscale, RGBAImage } from "../imaging/raster";
import { drawMarks } from "./emoji";
import { boxBlur, hexMosaic, pixelate } from "./pixels";
import type { CensorEdit, CensorStyle } from "./types";

const MIN_CELL = 0.015;
const MAX_CELL = 0.07;
const BLUR_PER_CELL = 0.8;
const BLUR_WORK_RADIUS = 4;
const MOSAIC_PER_CELL = 1.15;

export const clampStrength = (strength: number) => Number.isFinite(strength) ? Math.min(1, Math.max(0, strength)) : 0.5;

export function effectLayer(source: CanvasImageSource, width: number, height: number, requested: CensorStyle, requestedStrength: number) {
  const style = requested === "emoji" ? "pixelate" : requested;
  const strength = requested === "emoji" ? 1 : requestedStrength;
  const cell = Math.max(width, height) * (MIN_CELL + (MAX_CELL - MIN_CELL) * clampStrength(strength));
  const radius = cell * BLUR_PER_CELL;
  const scale = style === "blur" ? Math.min(1, BLUR_WORK_RADIUS / radius) : 1;
  const work = createCanvas(width * scale, height * scale);
  const w = work.canvas.width, h = work.canvas.height;
  work.context.imageSmoothingQuality = "high";
  work.context.drawImage(source, 0, 0, w, h);
  const image = work.context.getImageData(0, 0, w, h);
  if (style === "blur") boxBlur(image.data, w, h, Math.max(1, Math.round(radius * scale)));
  else if (style === "mosaic") hexMosaic(image.data, w, h, cell * MOSAIC_PER_CELL);
  else pixelate(image.data, w, h, cell);
  work.context.putImageData(image, 0, 0);
  if (scale === 1) return work.canvas;
  const full = createCanvas(width, height);
  full.context.imageSmoothingQuality = "high";
  full.context.drawImage(work.canvas, 0, 0, full.canvas.width, full.canvas.height);
  return full.canvas;
}

export function drawMasked(target: CanvasRenderingContext2D, effect: CanvasImageSource, mask: CanvasImageSource, scratch: ReturnType<typeof createCanvas>) {
  const { width, height } = scratch.canvas;
  scratch.context.globalCompositeOperation = "copy";
  scratch.context.drawImage(effect, 0, 0, width, height);
  scratch.context.globalCompositeOperation = "destination-in";
  scratch.context.drawImage(mask, 0, 0, width, height);
  scratch.context.globalCompositeOperation = "source-over";
  target.drawImage(scratch.canvas, 0, 0);
}

export const withEmoji = (context: CanvasRenderingContext2D, { style, emoji, marks }: Pick<CensorEdit, "style" | "emoji" | "marks">) => {
  if (style === "emoji" && emoji && marks?.length) drawMarks(context, emoji, marks, context.canvas.width, context.canvas.height);
};

const LAYER_SIDE = 2048;

/** Only the censored areas, on a transparent layer to lay over the picture at any size. */
export async function censorLayer(image: RGBAImage, edit: CensorEdit, colorSpace: PredefinedColorSpace) {
  const scale = Math.min(1, LAYER_SIDE / Math.max(image.width, image.height));
  const small = scale < 1 ? downscale(image, LAYER_SIDE).image : image;
  const { width, height } = small;
  const picture = createCanvas(width, height, colorSpace), layer = createCanvas(width, height, colorSpace);
  picture.context.putImageData(new ImageData(small.data as Uint8ClampedArray<ArrayBuffer>, width, height, { colorSpace }), 0, 0);
  const bitmap = await createImageBitmap(edit.mask);
  drawMasked(layer.context, effectLayer(picture.canvas, width, height, edit.style, edit.strength), bitmap, createCanvas(width, height, colorSpace));
  withEmoji(layer.context, edit);
  bitmap.close();
  return layer.canvas;
}

export async function renderCensoredImage(imageUrl: string, edit: CensorEdit): Promise<Blob> {
  const { mask, style, strength } = edit;
  const [image, bitmap] = await Promise.all([loadImage(imageUrl), createImageBitmap(mask)]);
  const output = createCanvas(image.naturalWidth, image.naturalHeight);
  const { width, height } = output.canvas;
  output.context.drawImage(image, 0, 0);
  drawMasked(output.context, effectLayer(image, width, height, style, strength), bitmap, createCanvas(width, height));
  withEmoji(output.context, edit);
  bitmap.close();
  return canvasBlob(output.canvas);
}
