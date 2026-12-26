import { createCanvas } from "./canvas";
import { FoilPaint, glossPaints, inkPaints, satinPaints } from "./composition";
import { FoilLight, REST_LIGHT } from "./light";
import { bevel, FRESNEL_REST, hasFrame, RIM_ALPHA, STEP_SHADOW_ALPHA } from "./material";
import { TEXTURE_SCALE } from "./patterns";
import { FoilSurface, glossArea } from "./surface";

type Area = { width: number; height: number };

function apply(context: CanvasRenderingContext2D, { width, height }: Area, paints: FoilPaint[], light: FoilLight, strength = 1) {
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

/**
 * The gloss and the ink reflection for a picture that is drawn a strip at a time. `draw` expects a context that
 * holds the strip starting at row `top` and is moved up by that much.
 */
export async function createFoil(width: number, height: number, surface: FoilSurface, signature: Blob | null, colorSpace: PredefinedColorSpace, light: FoilLight = REST_LIGHT) {
  const area = { width, height }, aspect = width / height;
  const window = glossArea(surface);
  const mask = signature && await createImageBitmap(signature);
  if (!window && !mask) return null;
  const gloss = window ? glossPaints(aspect) : [], satin = satinPaints(), reflection = mask ? inkPaints(aspect) : [];
  let ink: ReturnType<typeof createCanvas> | null = null;

  const drawInk = (context: CanvasRenderingContext2D, top: number) => {
    const { canvas } = context;
    ink ??= createCanvas(canvas.width, canvas.height, colorSpace);
    const layer = ink.context;
    layer.resetTransform();
    layer.globalAlpha = 1;
    layer.globalCompositeOperation = "copy";
    layer.drawImage(canvas, 0, 0);
    layer.setTransform(1, 0, 0, 1, 0, -top);
    apply(layer, area, reflection, light);
    layer.globalAlpha = 1;
    layer.globalCompositeOperation = "destination-in";
    layer.drawImage(mask!, 0, 0, width, height);
    return ink.canvas;
  };

  const drawGloss = (context: CanvasRenderingContext2D) => {
    if (!window) return;
    const left = Math.ceil(window.x * width), top = Math.ceil(window.y * height);
    const right = Math.floor((window.x + window.w) * width), bottom = Math.floor((window.y + window.h) * height);
    const framed = hasFrame(window);
    if (framed) {
      context.save();
      context.beginPath();
      context.rect(0, 0, width, height);
      context.rect(left, top, right - left, bottom - top);
      context.clip("evenodd");
      apply(context, area, satin, light);
      context.restore();
    }
    context.save();
    context.beginPath();
    context.rect(left, top, right - left, bottom - top);
    context.clip();
    apply(context, area, gloss, light, FRESNEL_REST);
    if (framed) drawBevel(context, { left, top, right, bottom }, bevel(window, light), width / 412);
    context.restore();
  };

  return {
    close: () => mask?.close(),
    draw: (context: CanvasRenderingContext2D, top: number) => {
      const reflected = mask && drawInk(context, top);
      drawGloss(context);
      if (reflected) context.drawImage(reflected, 0, top);
    }
  };
}
