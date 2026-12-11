import { urlFor } from "../ui/dom";
import { canvasBlob, createCanvas, loadImage } from "./canvas";
import { FoilPaint, glossPaints, inkPaints, satinPaints } from "./composition";
import { FoilLight, REST_LIGHT } from "./light";
import { bevel, FRESNEL_REST, hasFrame, RIM_ALPHA, STEP_SHADOW_ALPHA } from "./material";
import { TEXTURE_SCALE } from "./patterns";
import { FoilOptions, hasInkFoil } from "./preview";
import { glossArea } from "./surface";

export type FoilImageOptions = FoilOptions & { light?: FoilLight; type?: "image/png" | "image/jpeg"; quality?: number };

function apply(context: CanvasRenderingContext2D, paints: FoilPaint[], light: FoilLight, strength = 1) {
  const { width, height } = context.canvas;
  for (const paint of paints) {
    context.globalCompositeOperation = paint.blend;
    context.globalAlpha = paint.opacity * strength;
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

type Box = { left: number; top: number; right: number; bottom: number };

function drawBevel(context: CanvasRenderingContext2D, box: Box, faces: ReturnType<typeof bevel>, unit: number) {
  context.globalCompositeOperation = "source-over";
  const rim = Math.max(1, 2 * unit), shadow = Math.max(1, 3 * unit);
  for (const { edge, rim: lit, shadow: dark } of faces) {
    const vertical = edge === "left" || edge === "right";
    const along = vertical ? box.bottom - box.top : box.right - box.left;
    const start = edge === "top" ? box.top : edge === "bottom" ? box.bottom : edge === "left" ? box.left : box.right;
    const inward = edge === "top" || edge === "left" ? 1 : -1;
    const strip = (depth: number, from: string, to: string, alpha: number) => {
      if (alpha <= 0) return;
      const end = start + inward * depth;
      const gradient = vertical ? context.createLinearGradient(start, 0, end, 0) : context.createLinearGradient(0, start, 0, end);
      gradient.addColorStop(0, from);
      gradient.addColorStop(1, to);
      context.globalAlpha = alpha;
      context.fillStyle = gradient;
      const a = Math.min(start, end);
      if (vertical) context.fillRect(a, box.top, depth, along);
      else context.fillRect(box.left, a, along, depth);
    };
    strip(rim, `rgba(255,255,255,${RIM_ALPHA})`, `rgba(255,255,255,${RIM_ALPHA})`, lit);
    strip(shadow, `rgba(0,0,0,${STEP_SHADOW_ALPHA})`, "rgba(0,0,0,0)", dark);
  }
  context.globalAlpha = 1;
}

export async function renderFoilImage(options: FoilImageOptions) {
  const { base, light = REST_LIGHT, type = "image/png", quality = 0.94 } = options;
  const [photo, signature] = await Promise.all([
    loadImage(urlFor(base.image)),
    hasInkFoil(options) ? loadImage(urlFor(base.signature!)) : null
  ]);
  const window = glossArea(options.surface);
  const { canvas, context } = createCanvas(photo.naturalWidth, photo.naturalHeight);
  const { width, height } = canvas;
  context.drawImage(photo, 0, 0);

  if (window) {
    const left = Math.ceil(window.x * width), top = Math.ceil(window.y * height);
    const right = Math.floor((window.x + window.w) * width), bottom = Math.floor((window.y + window.h) * height);
    const framed = hasFrame(window);
    if (framed) {
      context.save();
      context.beginPath();
      context.rect(0, 0, width, height);
      context.rect(left, top, right - left, bottom - top);
      context.clip("evenodd");
      apply(context, satinPaints(), light);
      context.restore();
    }
    context.save();
    context.beginPath();
    context.rect(left, top, right - left, bottom - top);
    context.clip();
    apply(context, glossPaints(width / height), light, FRESNEL_REST);
    if (framed) drawBevel(context, { left, top, right, bottom }, bevel(window, light), width / 412);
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

  return canvasBlob(canvas, type, quality);
}
