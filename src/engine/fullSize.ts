import { applyHomography, homography, Point, Quad } from "../imaging/geometry";
import { GEOMETRY_GRID } from "../imaging/origin";
import { wideGain } from "../imaging/printEnhance";
import { crispPrint } from "../imaging/crispPrint";
import { enhancePrint } from "../imaging/printFilters";
import { downscale, RGBAImage, warpPatch } from "../imaging/raster";
import { skinMask } from "../imaging/skinMask";
import type { FullSizeInput, MergeInput, Negative, Size } from "../types";
import FaceDetector from "./faces";
import { colourChunks, createPngWriter } from "./png";
import { CANCELLED, checkpoint } from "./background";
import { cutFlat, mergeBurst } from "./burst";
import { encodeJpegDataUrl, readArea, releaseImages } from "./codec";

const FACE_SIDE = 1200;
const MARGIN = 3;
const ROWS = 256;
const FLAT = 0.25;

const LAST = GEOMETRY_GRID - 1;
const distance = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y);

/** The crop's footprint in original pixels: a grid of points, and a way to look up any place between them. */
function footprint(geometry: number[], { width, height }: Size, origin: Point = { x: 0, y: 0 }) {
  const node = (i: number, j: number): Point => ({ x: geometry[(j * GEOMETRY_GRID + i) * 2] * width - origin.x, y: geometry[(j * GEOMETRY_GRID + i) * 2 + 1] * height - origin.y });
  const corners: Quad = [node(0, 0), node(LAST, 0), node(LAST, LAST), node(0, LAST)];
  const at = (u: number, v: number): Point => {
    const x = Math.max(0, Math.min(LAST, u * LAST)), y = Math.max(0, Math.min(LAST, v * LAST));
    const i = Math.min(LAST - 1, Math.floor(x)), j = Math.min(LAST - 1, Math.floor(y)), fx = x - i, fy = y - j;
    const [a, b, c, d] = [node(i, j), node(i + 1, j), node(i, j + 1), node(i + 1, j + 1)];
    const mix = (key: "x" | "y") => (a[key] * (1 - fx) + b[key] * fx) * (1 - fy) + (c[key] * (1 - fx) + d[key] * fx) * fy;
    return { x: mix("x"), y: mix("y") };
  };
  return { node, corners, at };
}

function bound(points: Point[], key: "x" | "y", side: number, margin: number) {
  const values = points.map((point) => point[key]);
  const from = Math.max(0, Math.min(side - 1, Math.floor(Math.min(...values)) - margin));
  return [from, Math.max(1, Math.min(side, Math.ceil(Math.max(...values)) + margin) - from)];
}

async function sizeOf(blob: Blob): Promise<Size> {
  const view = new DataView(await blob.slice(16, 24).arrayBuffer());
  return { width: view.getUint32(0), height: view.getUint32(4) };
}

/** Corners moved later may reach past the merged picture; the original then takes over. */
function covers({ x, y, photo }: Negative, { width, height }: Size, geometry: number[]) {
  const right = Math.min(photo.width, x + width), bottom = Math.min(photo.height, y + height);
  return geometry.every((value, i) => i % 2
    ? (!y || value * photo.height >= y - 1) && (value * photo.height <= bottom + 1 || bottom === photo.height)
    : (!x || value * photo.width >= x - 1) && (value * photo.width <= right + 1 || right === photo.width));
}

async function skinOf(print: RGBAImage) {
  const { image } = downscale(print, FACE_SIDE);
  const faces = await FaceDetector.detect(encodeJpegDataUrl(image)).catch((error) => {
    console.warn("Face detection failed", error);
    return [];
  });
  return faces.length ? skinMask(image, faces.map(({ frame }) => ({ x: frame.left, y: frame.top, w: frame.width, h: frame.height }))) : null;
}

/** The crop cut from the original once more, at the resolution the camera delivered and in a single resample. */
async function cutFullSize({ original, burst, negative, geometry, size, colorSpace }: FullSizeInput): Promise<RGBAImage | null> {
  const merged = negative && covers(negative, await sizeOf(negative.blob), geometry) ? negative : null;
  const bitmap = await createImageBitmap(merged?.blob ?? original, { imageOrientation: "from-image" });
  const photo = merged?.photo ?? { width: bitmap.width, height: bitmap.height }, origin = { x: merged?.x ?? 0, y: merged?.y ?? 0 };
  try {
    const { node, corners, at } = footprint(geometry, photo, origin);
    const across = Math.max(distance(corners[0], corners[1]), distance(corners[3], corners[2]));
    const down = Math.max(distance(corners[0], corners[3]), distance(corners[1], corners[2]));
    const natural = Math.max(across / size.width, down / size.height);
    if (natural < 0.95) return null;
    const width = Math.round(size.width * natural), height = Math.round(size.height * natural);

    const nodes = Array.from({ length: GEOMETRY_GRID ** 2 }, (_, i) => node(i % GEOMETRY_GRID, Math.floor(i / GEOMETRY_GRID)));
    const [left, areaWidth] = bound(nodes, "x", bitmap.width, MARGIN), [top, areaHeight] = bound(nodes, "y", bitmap.height, MARGIN);
    const area = readArea(bitmap, left, top, areaWidth, areaHeight, colorSpace);
    const local = ({ x, y }: Point) => ({ x: x - left, y: y - top });
    const quad = corners.map(local) as Quad;
    const plane = homography([{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 1, y: 1 }, { x: 0, y: 1 }], quad);
    const flat = plane && nodes.every((point, i) => distance(local(point), applyHomography(plane, { x: i % GEOMETRY_GRID / LAST, y: Math.floor(i / GEOMETRY_GRID) / LAST })) < FLAT);
    await checkpoint();
    const print = flat ? await cutFlat(area, quad, width, height) : warpPatch(area, width, height, (u, v) => local(at(u, v)));
    if (flat && burst.length && !merged) {
      await checkpoint();
      const started = performance.now(), used = await mergeBurst(print, corners, photo, burst, colorSpace);
      console.info(`[burst] averaged ${used + 1} of ${burst.length + 1} frames in ${Math.round(performance.now() - started)} ms`);
    }
    return print;
  } finally {
    bitmap.close();
  }
}

/** `rough` when only the simple filter could run, so the result should be made again another time. */
export type FullSize = { image: RGBAImage; rough: boolean };

/** The finished crop at full size, never encoded on the way. `onRows` hears of rows that are done before the rest; another picture may still replace them. Null when the stored crop is larger, as it is after upscaling. */
export async function renderFullSize(input: FullSizeInput, onRows?: (image: RGBAImage, ready: number) => void): Promise<FullSize | null> {
  const started = performance.now();
  try {
    const print = await cutFullSize(input), cut = performance.now();
    await checkpoint();
    if (!print || !input.enhance) return print && { image: print, rough: false };
    const field = input.gain && { ...input.gain, data: new Float32Array(await input.gain.data.arrayBuffer()) };
    const gain = field && input.colorSpace === "display-p3" ? wideGain(field) : field;
    const skin = input.beauty ? await skinOf(print) : null;
    await checkpoint();
    const crisp = await crispPrint(print, gain, skin, (ready) => onRows?.(print, ready)).catch((error) => {
      if (error instanceof Error && error.message === CANCELLED) throw error;
      console.warn("Could not clean the print, using the simple filter", error);
      return null;
    });
    console.info(`[save] ${print.width}×${print.height}: cut ${Math.round(cut - started)} ms, clean ${Math.round(performance.now() - cut)} ms`);
    if (crisp) return { image: crisp, rough: false };
    const again = await cutFullSize(input);
    return again && { image: await enhancePrint(again, gain, skin, false, true), rough: true };
  } finally {
    releaseImages();
  }
}

const NEGATIVE_MARGIN = 0.06;

/** Averages a burst once and for all, so the frames don't have to be kept. Null when none of them could be used. */
export async function mergeNegative({ original, burst, geometry, colorSpace }: MergeInput): Promise<Negative | null> {
  const bitmap = await createImageBitmap(original, { imageOrientation: "from-image" });
  const photo = { width: bitmap.width, height: bitmap.height };
  const { node } = footprint(geometry, photo);
  const corners = [node(0, 0), node(LAST, 0), node(LAST, LAST), node(0, LAST)];
  const margin = Math.round(NEGATIVE_MARGIN * Math.max(distance(corners[0], corners[2]), distance(corners[1], corners[3])));
  const [x, width] = bound(corners, "x", photo.width, margin), [y, height] = bound(corners, "y", photo.height, margin);
  const area = readArea(bitmap, x, y, width, height, colorSpace);
  bitmap.close();
  const used = await mergeBurst(area, [{ x, y }, { x: x + width, y }, { x: x + width, y: y + height }, { x, y: y + height }], photo, burst, colorSpace);
  if (!used) return null;
  const png = createPngWriter(width, height, await colourChunks(colorSpace));
  for (let row = 0; row < height; row += ROWS) await png.write(area.data.subarray(row * width * 4, Math.min(height, row + ROWS) * width * 4));
  return { blob: await png.finish(), x, y, photo };
}
