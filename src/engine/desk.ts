import { carryCensor } from "../censor/carry";
import { effectLayer, renderCensoredImage } from "../censor/render";
import type { CensorEdit, CensorStyle } from "../censor/types";
import { canvasBlob, createCanvas } from "../effects/canvas";
import { openRaw } from "../photoFile";
import type { Area, BaseParts, CarryInput, ProcessResult } from "../types";

const LOOK_QUALITY = 0.85;

/** The photo as JPEGs of these long sides, all from one decode. A smaller photo keeps its size. */
export async function look(original: Blob, sides: number[]) {
  const bitmap = await createImageBitmap(original, { imageOrientation: "from-image" });
  try {
    return await Promise.all(sides.map((side) => {
      const scale = Math.min(1, side / Math.max(bitmap.width, bitmap.height));
      const { canvas, context } = createCanvas(bitmap.width * scale, bitmap.height * scale);
      context.fillStyle = "#ffffff";
      context.fillRect(0, 0, canvas.width, canvas.height);
      context.imageSmoothingQuality = "high";
      context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      return canvasBlob(canvas, "image/jpeg", LOOK_QUALITY);
    }));
  } finally {
    bitmap.close();
  }
}

export async function cut(source: Blob | ImageBitmap, { x, y, width, height }: Area) {
  const bitmap = source instanceof Blob ? await createImageBitmap(source) : source;
  const { canvas, context } = createCanvas(width, height);
  context.drawImage(bitmap, x, y, width, height, 0, 0, width, height);
  bitmap.close();
  return canvasBlob(canvas);
}

export async function develop(file: File) {
  let small = false;
  return { blob: await openRaw(file, () => { small = true; }), small };
}

const bitmapOf = (canvas: HTMLCanvasElement) => (canvas as unknown as OffscreenCanvas).transferToImageBitmap();

/** A picture to edit on, no larger than `side`. */
export async function picture(source: Blob, side: number) {
  const bitmap = await createImageBitmap(source), scale = side / Math.max(bitmap.width, bitmap.height);
  if (scale >= 1) return bitmap;
  const { canvas, context } = createCanvas(bitmap.width * scale, bitmap.height * scale);
  context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  return bitmapOf(canvas);
}

/** The whole picture blurred or pixelated, to be shown where something is hidden. */
export async function censorEffect(photo: ImageBitmap, style: CensorStyle, strength: number) {
  const effect = bitmapOf(effectLayer(photo, photo.width, photo.height, style, strength));
  photo.close();
  return effect;
}

const SHIELD_MARGIN = 0.003;

/** The censored area, grown by a hair so that resampling cannot let an effect touch it. */
async function shieldCanvas(mask: Blob, width: number, height: number) {
  const bitmap = await createImageBitmap(mask);
  const { canvas, context } = createCanvas(width, height);
  const reach = Math.max(2, Math.round(Math.max(width, height) * SHIELD_MARGIN));
  for (const dx of [-reach, 0, reach]) for (const dy of [-reach, 0, reach]) context.drawImage(bitmap, dx, dy, width, height);
  bitmap.close();
  const pixels = context.getImageData(0, 0, width, height);
  for (let i = 0; i < pixels.data.length; i += 4) {
    pixels.data[i] = pixels.data[i + 1] = pixels.data[i + 2] = 255;
    pixels.data[i + 3] = pixels.data[i + 3] ? 255 : 0;
  }
  context.putImageData(pixels, 0, 0);
  return canvas;
}

/** White where there is signature ink and nothing is censored; the saved layer's own colours are dropped. */
async function inkMask(ink: Blob, shield: HTMLCanvasElement | null, width: number, height: number) {
  const bitmap = await createImageBitmap(ink);
  const { canvas, context } = createCanvas(width, height);
  context.drawImage(bitmap, 0, 0, width, height);
  bitmap.close();
  context.globalCompositeOperation = "source-in";
  context.fillStyle = "#fff";
  context.fillRect(0, 0, width, height);
  if (shield) {
    context.globalCompositeOperation = "destination-out";
    context.drawImage(shield, 0, 0);
  }
  return canvasBlob(canvas);
}

export async function composeBase(source: Blob, edit: CensorEdit | null, ink: Blob | null): Promise<BaseParts> {
  const image = edit ? await renderCensoredImage(source, edit) : source;
  if (!edit && !ink) return { image, signature: null, shield: null };
  const bitmap = await createImageBitmap(image);
  const { width, height } = bitmap;
  bitmap.close();
  const shield = edit ? await shieldCanvas(edit.mask, width, height) : null;
  return { image, signature: ink ? await inkMask(ink, shield, width, height) : null, shield: shield ? await canvasBlob(shield) : null };
}

export const carryOver = (photo: CarryInput, result: Pick<ProcessResult, "geometry" | "output">, key: string) => carryCensor(photo, result, key);
