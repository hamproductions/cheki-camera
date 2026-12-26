import { MIN_CONFIDENCE, photoRectFromInner, POSE_PAD, snapToImage } from "./chekiModel";
import { detectChekiQuads } from "./chekiVision";
import { applyHomography, homography, Quad } from "./geometry";
import { InnerPhoto, Rect } from "./innerPhoto";
import { snapWindow } from "./innerSnap";
import { cornersInPhoto } from "./origin";
import { createImage, RGBAImage } from "./raster";
import { rethrowModelError } from "../engine/errors";

const MARGIN = 0.15;

function padded(print: RGBAImage, margin: number) {
  if (!margin) return print;
  const out = createImage(print.width + margin * 2, print.height + margin * 2);
  out.data.fill(POSE_PAD);
  for (let y = 0; y < print.height; y++) out.data.set(print.data.subarray(y * print.width * 4, (y + 1) * print.width * 4), ((y + margin) * out.width + margin) * 4);
  return out;
}

async function windowAt(print: RGBAImage, margin: number): Promise<InnerPhoto | null> {
  const unpad = (quad: Quad) => quad.map((p) => ({ x: p.x - margin, y: p.y - margin })) as Quad;
  for (const card of await detectChekiQuads(padded(print, margin))) {
    const outer = unpad(card.outer);
    const corners = card.confidence >= MIN_CONFIDENCE && snapToImage(outer, print);
    const toPrint = corners && homography(outer, corners.map((p) => ({ x: p.x / print.width, y: p.y / print.height })));
    if (!toPrint) continue;
    const { left, top, right, bottom } = photoRectFromInner(toPrint, unpad(card.inner));
    if (right <= left || bottom <= top) continue;
    return { rect: { x: left * print.width, y: top * print.height, w: (right - left) * print.width, h: (bottom - top) * print.height }, source: "model" };
  }
  return null;
}

const EDGES_NEEDED = 3;
const SMALLEST = 0.3;

/**
 * The window the corner model already saw when it found the print in the photo, laid onto the finished crop. Null when
 * too few of its sides turn out to lie on real edges; the crop is then looked at on its own.
 */
export function knownInnerPhoto(print: RGBAImage, inner: Quad, photo: { width: number; height: number }): InnerPhoto | null {
  const corners = cornersInPhoto(print);
  const toPrint = corners && homography(corners, [{ x: 0, y: 0 }, { x: print.width, y: 0 }, { x: print.width, y: print.height }, { x: 0, y: print.height }]);
  if (!toPrint) return null;
  const points = inner.map((p) => applyHomography(toPrint, { x: p.x / photo.width, y: p.y / photo.height }));
  const side = (key: "x" | "y") => points.map((p) => p[key]).sort((a, b) => a - b);
  const xs = side("x"), ys = side("y");
  const left = (xs[0] + xs[1]) / 2, right = (xs[2] + xs[3]) / 2, top = (ys[0] + ys[1]) / 2, bottom = (ys[2] + ys[3]) / 2;
  if (left <= 0 || top <= 0 || right >= print.width || bottom >= print.height || right - left < SMALLEST * print.width || bottom - top < SMALLEST * print.height) return null;
  const snapped = snapWindow(print, { x: left, y: top, w: right - left, h: bottom - top });
  return snapped.found >= EDGES_NEEDED ? { source: "model", ...snapped } : null;
}

/** The pose model can miss a print that fills the whole image, so a second pass adds a margin around it. */
export async function modelInnerPhoto(print: RGBAImage): Promise<InnerPhoto | null> {
  try {
    const found = await windowAt(print, 0) ?? await windowAt(print, Math.round(Math.max(print.width, print.height) * MARGIN));
    return found && { ...found, ...snapWindow(print, found.rect) };
  } catch (e) {
    rethrowModelError(e);
    console.warn("Photo window detection failed", e);
    return null;
  }
}

export function turnRect(rect: Rect, turns: number): Rect {
  let { x, y, w, h } = rect;
  for (let i = 0; i < turns % 4; i++) [x, y, w, h] = [1 - y - h, x, h, w];
  return { x, y, w, h };
}
