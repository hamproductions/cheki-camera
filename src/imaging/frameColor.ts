import { Rect } from "./innerPhoto";
import { photoNeutrals, toLab } from "./photoNeutral";
import { RGBAImage } from "./raster";

export type FrameSample = { x: number; y: number; rgb: number[]; lab: number[] };
export type InkAt = (x: number, y: number) => boolean;
export type FrameFeatures = { brightness: number; chroma: number; offLocus: number; strokes: number; pattern: number };

const SAMPLE_SIDE = 200;
const INSET = 0.012;
const CLIPPED = 250;
const CELLS = 8;
const PAPER_PERCENTILE = 0.7;
const STROKE = { darker: 18, color: 14 };
const SCENE_PERCENTILE = 0.95;
const PHOTO_INSET = 0.04;
const ILLUMINANTS = [[10, 32], [-10, -26], [24, -18], [-22, -6], [18, 20]];

const percentile = (values: number[], p: number) => {
  const sorted = values.slice().sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))] ?? 0;
};

function sample({ width, data }: RGBAImage, x: number, y: number) {
  const o = (y * width + x) * 4;
  return [data[o], data[o + 1], data[o + 2]];
}

function ringPixels(print: RGBAImage, photo: Rect) {
  const { width, height } = print;
  const step = Math.max(1, Math.round(Math.max(width, height) / SAMPLE_SIDE));
  const inset = Math.round(Math.max(width, height) * INSET);
  const ring: FrameSample[] = [];
  for (let y = inset; y < height - inset; y += step) {
    for (let x = inset; x < width - inset; x += step) {
      if (x > photo.x - inset && x < photo.x + photo.w + inset && y > photo.y - inset && y < photo.y + photo.h + inset) continue;
      const rgb = sample(print, x, y);
      ring.push({ x: x / width, y: y / height, rgb, lab: toLab(rgb[0], rgb[1], rgb[2]) });
    }
  }
  return ring;
}

/** Pen strokes differ from the paper around them: clearly darker, or a clearly different colour. */
function splitStrokes(ring: FrameSample[], isInk?: InkAt) {
  const cellOf = ({ x, y }: FrameSample) => Math.floor(x * CELLS) + CELLS * Math.floor(y * CELLS * 1.5);
  const cells = new Map<number, FrameSample[]>();
  for (const pixel of ring) {
    const cell = cells.get(cellOf(pixel));
    if (cell) cell.push(pixel);
    else cells.set(cellOf(pixel), [pixel]);
  }
  const paper = new Map(Array.from(cells, ([key, pixels]) => {
    const light = percentile(pixels.map((p) => p.lab[0]), PAPER_PERCENTILE);
    const lit = pixels.filter((p) => p.lab[0] >= light - STROKE.darker / 2);
    return [key, [light, percentile(lit.map((p) => p.lab[1]), 0.5), percentile(lit.map((p) => p.lab[2]), 0.5)]];
  }));
  const fits = (lab: number[], [light, a, b]: number[]) => light - lab[0] < STROKE.darker && Math.hypot(lab[1] - a, lab[2] - b) < STROKE.color;
  return ring.map((pixel) => ({ pixel, marked: !fits(pixel.lab, paper.get(cellOf(pixel))!) || !!isInk?.(pixel.x, pixel.y) }));
}

function distanceToSegment([x, y]: number[], [ex, ey]: number[]) {
  const t = Math.max(0, Math.min(1, (x * ex + y * ey) / (ex * ex + ey * ey)));
  return Math.hypot(x - ex * t, y - ey * t);
}

/** The frame without ink, glare or clipped pixels. */
export function frameSample(print: RGBAImage, photo: Rect, isInk?: InkAt) {
  const split = splitStrokes(ringPixels(print, photo).filter((pixel) => Math.min(...pixel.rgb) < CLIPPED), isInk);
  const paper = split.filter((entry) => !entry.marked).map((entry) => entry.pixel);
  return { paper, strokes: split.length ? 1 - paper.length / split.length : 0 };
}

/** How far the photo's own neutrals lean the same way as the frame: coloured light reaches both, coloured paper does not. */
function castSupport(print: RGBAImage, photo: Rect, [a, b]: number[]) {
  const neutrals = photoNeutrals(print, photo, Math.max(print.width, print.height) * PHOTO_INSET).map(({ rgb }) => toLab(rgb[0], rgb[1], rgb[2]));
  const length = Math.hypot(a, b);
  if (!neutrals.length || !length) return 0;
  return Math.max(0, neutrals.reduce((sum, lab) => sum + (lab[1] * a + lab[2] * b) / length, 0) / neutrals.length);
}

export function frameFeatures(print: RGBAImage, photo: Rect, isInk?: InkAt): FrameFeatures | null {
  const { paper, strokes } = frameSample(print, photo, isInk);
  if (!paper.length) return null;
  const middle = [0, 1, 2].map((c) => percentile(paper.map((p) => p.lab[c]), 0.5));
  const scene: number[] = [];
  const step = Math.max(1, Math.round(Math.max(print.width, print.height) / SAMPLE_SIDE));
  for (let y = 0; y < print.height; y += step) {
    for (let x = 0; x < print.width; x += step) {
      const [r, g, b] = sample(print, x, y);
      scene.push(toLab(r, g, b)[0]);
    }
  }
  const color = [middle[1], middle[2]];
  return {
    brightness: percentile(paper.map((p) => p.lab[0]), 0.75) / Math.max(1, percentile(scene, SCENE_PERCENTILE)),
    chroma: Math.hypot(color[0], color[1]),
    offLocus: Math.max(0, Math.min(...ILLUMINANTS.map((end) => distanceToSegment(color, end))) - castSupport(print, photo, color)),
    strokes,
    pattern: percentile(paper.map((p) => Math.hypot(p.lab[1] - middle[1], p.lab[2] - middle[2])), 0.8)
  };
}
