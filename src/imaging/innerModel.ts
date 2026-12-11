import { MIN_CONFIDENCE, photoRectFromInner, snapToImage } from "./chekiModel";
import { detectChekiQuads } from "./chekiVision";
import { homography } from "./geometry";
import { InnerPhoto, Rect } from "./innerPhoto";
import { RGBAImage } from "./raster";
import { rethrowModelError } from "../engine/errors";

export async function modelInnerPhoto(print: RGBAImage): Promise<InnerPhoto | null> {
  try {
    for (const card of await detectChekiQuads(print)) {
      const corners = card.confidence >= MIN_CONFIDENCE && snapToImage(card.outer, print);
      const toPrint = corners && homography(card.outer, corners.map((p) => ({ x: p.x / print.width, y: p.y / print.height })));
      if (!toPrint) continue;
      const { left, top, right, bottom } = photoRectFromInner(toPrint, card.inner);
      if (right <= left || bottom <= top) continue;
      return { rect: { x: left * print.width, y: top * print.height, w: (right - left) * print.width, h: (bottom - top) * print.height }, source: "model" };
    }
  } catch (e) {
    rethrowModelError(e);
    console.warn("Photo window detection failed", e);
  }
  return null;
}

export function turnRect(rect: Rect, turns: number): Rect {
  let { x, y, w, h } = rect;
  for (let i = 0; i < turns % 4; i++) [x, y, w, h] = [1 - y - h, x, h, w];
  return { x, y, w, h };
}
