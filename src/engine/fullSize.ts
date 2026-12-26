import { applyHomography, homography, Point, Quad } from "../imaging/geometry";
import { GEOMETRY_GRID } from "../imaging/origin";
import { GainGrid } from "../imaging/printEnhance";
import { enhancePrint } from "../imaging/printFilters";
import { downscale, RGBAImage, warpPatch, warpQuad } from "../imaging/raster";
import { skinMask } from "../imaging/skinMask";
import type { FullSizeInput, Size } from "../types";
import FaceDetector from "./faces";
import { encodeJpegDataUrl, releaseImages } from "./codec";

/** Safari's limit for one canvas. An 86 mm print this large has 60 px per mm. */
const MAX_PIXELS = 4096 * 4096;
/** Skin smoothing holds the whole print in memory several times. */
const MAX_BEAUTY_PIXELS = 6e6;
const FACE_SIDE = 1200;
const READ_ROWS = 1024;
const MARGIN = 3;
const FLAT = 0.25;

const LAST = GEOMETRY_GRID - 1;
const distance = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y);

/** The crop's footprint in original pixels: a grid of points, and a way to look up any place between them. */
function footprint(geometry: number[], { width, height }: Size) {
  const node = (i: number, j: number): Point => ({ x: geometry[(j * GEOMETRY_GRID + i) * 2] * width, y: geometry[(j * GEOMETRY_GRID + i) * 2 + 1] * height });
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

/** Reads one area of the photo without ever holding a canvas of the whole of it. */
function readArea(bitmap: ImageBitmap, x: number, y: number, width: number, height: number, colorSpace: PredefinedColorSpace): RGBAImage {
  const canvas = new OffscreenCanvas(width, Math.min(READ_ROWS, height));
  const context = canvas.getContext("2d", { willReadFrequently: true, colorSpace });
  if (!context) throw new Error("Canvas unavailable");
  const data = new Uint8ClampedArray(width * height * 4);
  for (let row = 0; row < height; row += READ_ROWS) {
    const rows = Math.min(READ_ROWS, height - row);
    context.fillStyle = "#ffffff";
    context.fillRect(0, 0, width, rows);
    context.drawImage(bitmap, -x, -y - row);
    data.set(context.getImageData(0, 0, width, rows).data, row * width * 4);
  }
  canvas.width = canvas.height = 0;
  return { width, height, data };
}

async function skinOf(print: RGBAImage) {
  const { image } = downscale(print, FACE_SIDE);
  const faces = await FaceDetector.detect(encodeJpegDataUrl(image)).catch((error) => {
    console.warn("Face detection failed", error);
    return [];
  });
  return faces.length ? skinMask(image, faces.map(({ frame }) => ({ x: frame.left, y: frame.top, w: frame.width, h: frame.height }))) : null;
}

/**
 * The finished crop again, straight from the original at the resolution the camera delivered: one resample, no
 * encoding. Null when the stored crop is already larger, as it is after upscaling.
 */
export async function renderFullSize({ original, geometry, size, gain, enhance, beauty, colorSpace }: FullSizeInput): Promise<ImageBitmap | null> {
  const bitmap = await createImageBitmap(original, { imageOrientation: "from-image" });
  try {
    const { node, corners, at } = footprint(geometry, bitmap);
    const across = Math.max(distance(corners[0], corners[1]), distance(corners[3], corners[2]));
    const down = Math.max(distance(corners[0], corners[3]), distance(corners[1], corners[2]));
    const natural = Math.max(across / size.width, down / size.height);
    if (natural < 0.95) return null;
    const limit = enhance && beauty ? MAX_BEAUTY_PIXELS : MAX_PIXELS;
    const scale = Math.min(natural, Math.sqrt(limit / (size.width * size.height)));
    const width = Math.round(size.width * scale), height = Math.round(size.height * scale);

    const nodes = Array.from({ length: GEOMETRY_GRID ** 2 }, (_, i) => node(i % GEOMETRY_GRID, Math.floor(i / GEOMETRY_GRID)));
    const bound = (key: "x" | "y", side: number) => {
      const values = nodes.map((point) => point[key]);
      const from = Math.max(0, Math.min(side - 1, Math.floor(Math.min(...values)) - MARGIN));
      return [from, Math.max(1, Math.min(side, Math.ceil(Math.max(...values)) + MARGIN) - from)];
    };
    const [left, areaWidth] = bound("x", bitmap.width), [top, areaHeight] = bound("y", bitmap.height);
    const area = readArea(bitmap, left, top, areaWidth, areaHeight, colorSpace);
    const local = ({ x, y }: Point) => ({ x: x - left, y: y - top });
    const quad = corners.map(local) as Quad;
    const plane = homography([{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 1, y: 1 }, { x: 0, y: 1 }], quad);
    const flat = plane && nodes.every((point, i) => distance(local(point), applyHomography(plane, { x: i % GEOMETRY_GRID / LAST, y: Math.floor(i / GEOMETRY_GRID) / LAST })) < FLAT);
    const print = flat ? warpQuad(area, quad, width, height) : warpPatch(area, width, height, (u, v) => local(at(u, v)));
    if (!print) throw new Error("Couldn't crop with these corners.");
    const finished = enhance ? await enhancePrint(print, gain, beauty ? await skinOf(print) : null) : print;
    return await createImageBitmap(new ImageData(finished.data as Uint8ClampedArray<ArrayBuffer>, width, height, { colorSpace }));
  } finally {
    bitmap.close();
    releaseImages();
  }
}
