import { canvasBlob, createCanvas, loadImage } from "../effects/canvas";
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

/** Covers the censored areas of a canvas that already holds the picture. */
export async function censorCanvas({ canvas, context }: ReturnType<typeof createCanvas>, edit: CensorEdit) {
  const { width, height } = canvas;
  const bitmap = await createImageBitmap(edit.mask);
  drawMasked(context, effectLayer(canvas, width, height, edit.style, edit.strength), bitmap, createCanvas(width, height));
  withEmoji(context, edit);
  bitmap.close();
}

export async function renderCensoredImage(imageUrl: string, edit: CensorEdit): Promise<Blob> {
  const image = await loadImage(imageUrl);
  const output = createCanvas(image.naturalWidth, image.naturalHeight);
  output.context.drawImage(image, 0, 0);
  await censorCanvas(output, edit);
  return canvasBlob(output.canvas);
}
