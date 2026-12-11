import { urlFor } from "../ui/dom";
import { canvasBlob, createCanvas, loadImage } from "./canvas";
import { FoilPaint, glossPaints, inkPaints } from "./composition";
import { FoilLight, REST_LIGHT } from "./light";
import { TEXTURE_SCALE } from "./patterns";
import { FoilOptions, hasInkFoil } from "./preview";
import { glossArea } from "./surface";

export type FoilImageOptions = FoilOptions & { light?: FoilLight; type?: "image/png" | "image/jpeg"; quality?: number };

function apply(context: CanvasRenderingContext2D, paints: FoilPaint[], light: FoilLight) {
  const { width, height } = context.canvas;
  for (const paint of paints) {
    context.globalCompositeOperation = paint.blend;
    context.globalAlpha = paint.opacity;
    if (paint.texture) {
      const x = (width - width * TEXTURE_SCALE) * (0.5 + (light.x - 0.5) * paint.shift);
      const y = (height - height * TEXTURE_SCALE) * (0.5 + (light.y - 0.5) * paint.shift);
      context.drawImage(paint.texture, x, y, width * TEXTURE_SCALE, height * TEXTURE_SCALE);
    } else {
      const x = light.x * width, y = light.y * height;
      const gradient = context.createRadialGradient(x, y, 0, x, y, Math.hypot(Math.max(x, width - x), Math.max(y, height - y)));
      for (const [offset, color] of paint.stops) gradient.addColorStop(offset, color);
      context.fillStyle = gradient;
      context.fillRect(0, 0, width, height);
    }
  }
}

export async function renderFoilImage(options: FoilImageOptions) {
  const { base, light = REST_LIGHT, type = "image/png", quality = 0.94 } = options;
  const [photo, signature, shield] = await Promise.all([
    loadImage(urlFor(base.image)),
    hasInkFoil(options) ? loadImage(urlFor(base.signature!)) : null,
    base.shield ? loadImage(urlFor(base.shield)) : null
  ]);
  const window = glossArea(options.surface);
  const { canvas, context } = createCanvas(photo.naturalWidth, photo.naturalHeight);
  const { width, height } = canvas;
  context.drawImage(photo, 0, 0);

  if (window) {
    context.save();
    context.beginPath();
    const left = Math.ceil(window.x * width), top = Math.ceil(window.y * height);
    context.rect(left, top, Math.floor((window.x + window.w) * width) - left, Math.floor((window.y + window.h) * height) - top);
    context.clip();
    apply(context, glossPaints(width / height), light);
    context.restore();
  }

  if (signature) {
    const ink = createCanvas(width, height);
    ink.context.drawImage(photo, 0, 0);
    apply(ink.context, inkPaints(width / height), light);
    ink.context.globalAlpha = 1;
    ink.context.globalCompositeOperation = "destination-in";
    ink.context.drawImage(signature, 0, 0, width, height);
    context.drawImage(ink.canvas, 0, 0);
  }

  if (shield) {
    const cover = createCanvas(width, height);
    cover.context.drawImage(photo, 0, 0);
    cover.context.globalCompositeOperation = "destination-in";
    cover.context.drawImage(shield, 0, 0, width, height);
    context.globalCompositeOperation = "source-over";
    context.globalAlpha = 1;
    context.drawImage(cover.canvas, 0, 0);
  }
  return canvasBlob(canvas, type, quality);
}
