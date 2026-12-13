import { canvasBlob, createCanvas } from "../effects/canvas";
import { GEOMETRY_GRID } from "../imaging/origin";
import { censorOf, Photo, ProcessResult } from "../types";
import { carryMarks } from "./marks";

const SCENE_SIDE = 1536;
const MASK_SIDE = 1280;
const MARGIN = 0.005;
const SAME_PLACE = 0.002;
const NEW_AREA = 0.05;
const SET = 8;

type Alpha = { data: Uint8Array; width: number; height: number };

export const sameGeometry = (a: number[], b: number[]) => a.length === b.length && a.every((value, i) => Math.abs(value - b[i]) < SAME_PLACE);

async function alphaOf(blob: Blob): Promise<Alpha> {
  const bitmap = await createImageBitmap(blob);
  const { canvas, context } = createCanvas(bitmap.width, bitmap.height);
  context.drawImage(bitmap, 0, 0);
  bitmap.close();
  const pixels = context.getImageData(0, 0, canvas.width, canvas.height).data;
  const data = new Uint8Array(canvas.width * canvas.height);
  for (let i = 0; i < data.length; i++) data[i] = pixels[i * 4 + 3];
  return { data, width: canvas.width, height: canvas.height };
}

function canvasOf({ data, width, height }: Alpha) {
  const { canvas, context } = createCanvas(width, height);
  const image = context.createImageData(width, height);
  for (let i = 0; i < data.length; i++) {
    image.data[i * 4] = image.data[i * 4 + 1] = image.data[i * 4 + 2] = 255;
    image.data[i * 4 + 3] = data[i] > SET ? 255 : 0;
  }
  context.putImageData(image, 0, 0);
  return canvas;
}

const node = (geometry: number[], i: number, j: number) => {
  const o = (j * GEOMETRY_GRID + i) * 2;
  return { x: geometry[o], y: geometry[o + 1], u: i / (GEOMETRY_GRID - 1), v: j / (GEOMETRY_GRID - 1) };
};

/** The crop's border in the original photo, clockwise. */
function outline(geometry: number[]) {
  const last = GEOMETRY_GRID - 1;
  const steps = Array.from({ length: last }, (_, i) => i);
  return [
    ...steps.map((i) => node(geometry, i, 0)),
    ...steps.map((j) => node(geometry, last, j)),
    ...steps.map((i) => node(geometry, last - i, last)),
    ...steps.map((j) => node(geometry, 0, last - j))
  ];
}

type Spot = { x: number; y: number };

function distanceOutside({ x, y }: Spot, polygon: Spot[]) {
  let inside = false, nearest = Infinity;
  polygon.forEach((a, i) => {
    const b = polygon[(i + 1) % polygon.length];
    if (a.y > y !== b.y > y && x < a.x + (y - a.y) / (b.y - a.y) * (b.x - a.x)) inside = !inside;
    const dx = b.x - a.x, dy = b.y - a.y;
    const t = Math.max(0, Math.min(1, ((x - a.x) * dx + (y - a.y) * dy) / (dx * dx + dy * dy || 1)));
    nearest = Math.min(nearest, Math.hypot(x - a.x - dx * t, y - a.y - dy * t));
  });
  return inside ? 0 : nearest;
}

/** Whether the new crop shows noticeably more of the scene than the old one, which nobody has checked for faces. */
function revealsMore(from: number[], to: number[]) {
  const before = outline(from);
  const doubleArea = before.reduce((sum, a, i) => {
    const b = before[(i + 1) % before.length];
    return sum + a.x * b.y - b.x * a.y;
  }, 0);
  const reach = NEW_AREA * Math.sqrt(Math.abs(doubleArea) / 2);
  return outline(to).some((spot) => distanceOutside(spot, before) > reach);
}

/** Writes a mask drawn on a crop onto the scene (the original photo). Inside the crop's footprint the new mask wins. */
function paintScene(scene: Alpha, mask: Alpha, geometry: number[]) {
  const triangle = (a: ReturnType<typeof node>, b: ReturnType<typeof node>, c: ReturnType<typeof node>) => {
    const [ax, ay, bx, by, cx, cy] = [a.x * scene.width, a.y * scene.height, b.x * scene.width, b.y * scene.height, c.x * scene.width, c.y * scene.height];
    const area = (by - cy) * (ax - cx) + (cx - bx) * (ay - cy);
    if (!area) return;
    for (let y = Math.max(0, Math.floor(Math.min(ay, by, cy))); y <= Math.min(scene.height - 1, Math.ceil(Math.max(ay, by, cy))); y++) {
      for (let x = Math.max(0, Math.floor(Math.min(ax, bx, cx))); x <= Math.min(scene.width - 1, Math.ceil(Math.max(ax, bx, cx))); x++) {
        const px = x + 0.5, py = y + 0.5;
        const wa = ((by - cy) * (px - cx) + (cx - bx) * (py - cy)) / area;
        const wb = ((cy - ay) * (px - cx) + (ax - cx) * (py - cy)) / area;
        const wc = 1 - wa - wb;
        if (wa < -0.01 || wb < -0.01 || wc < -0.01) continue;
        const mx = Math.max(0, Math.min(mask.width - 1, Math.floor((wa * a.u + wb * b.u + wc * c.u) * mask.width)));
        const my = Math.max(0, Math.min(mask.height - 1, Math.floor((wa * a.v + wb * b.v + wc * c.v) * mask.height)));
        scene.data[y * scene.width + x] = mask.data[my * mask.width + mx] > SET ? 255 : 0;
      }
    }
  };
  for (let j = 0; j + 1 < GEOMETRY_GRID; j++) {
    for (let i = 0; i + 1 < GEOMETRY_GRID; i++) {
      triangle(node(geometry, i, j), node(geometry, i + 1, j), node(geometry, i + 1, j + 1));
      triangle(node(geometry, i, j), node(geometry, i + 1, j + 1), node(geometry, i, j + 1));
    }
  }
}

/** The scene's censored areas as they fall on a crop, grown by a hair so that resampling never uncovers an edge. */
function project(scene: Alpha, geometry: number[], width: number, height: number) {
  const flat: Alpha = { data: new Uint8Array(width * height), width, height };
  const cells = GEOMETRY_GRID - 1;
  for (let y = 0; y < height; y++) {
    const gy = (y + 0.5) / height * cells, j = Math.min(cells - 1, Math.floor(gy)), fy = gy - j;
    for (let x = 0; x < width; x++) {
      const gx = (x + 0.5) / width * cells, i = Math.min(cells - 1, Math.floor(gx)), fx = gx - i;
      const o = (j * GEOMETRY_GRID + i) * 2, below = o + GEOMETRY_GRID * 2;
      const along = (axis: number) => (geometry[o + axis] * (1 - fx) + geometry[o + 2 + axis] * fx) * (1 - fy) + (geometry[below + axis] * (1 - fx) + geometry[below + 2 + axis] * fx) * fy;
      const sx = Math.floor(along(0) * scene.width), sy = Math.floor(along(1) * scene.height);
      if (sx >= 0 && sy >= 0 && sx < scene.width && sy < scene.height) flat.data[y * width + x] = scene.data[sy * scene.width + sx];
    }
  }
  const sharp = canvasOf(flat);
  const { canvas, context } = createCanvas(width, height);
  const reach = Math.max(2, Math.round(Math.max(width, height) * MARGIN));
  for (const dx of [-reach, 0, reach]) for (const dy of [-reach, 0, reach]) context.drawImage(sharp, dx, dy);
  return canvas;
}

/**
 * Moves a photo's censor onto a new render of the same original, so every censored part of the scene stays
 * censored. The photo is held for review, which blocks the viewer and edited exports, when the crop settings
 * changed, when the new crop reveals more of the scene, or when the censor can't be mapped. A new pipeline
 * version re-rendering the same crop settings carries the censor without asking.
 */
export async function carryCensor(photo: Photo, result: ProcessResult, key: string): Promise<Partial<Photo>> {
  const censor = photo.censor;
  if (!censor) return {};
  const geometry = result.geometry;
  const from = censor.geometry ?? (censorOf(photo) ? photo.geometry : undefined);
  if (!geometry || !result.output || !from) return { censorReview: true };
  const cropEdited = !censorOf({ ...photo, renderedKey: key });
  if (sameGeometry(from, geometry)) {
    const { thumb: _, ...kept } = censor;
    return cropEdited ? { censor: { ...kept, key, geometry } } : {};
  }
  const scene: Alpha = censor.scene ? await alphaOf(censor.scene) : { data: new Uint8Array(SCENE_SIDE * SCENE_SIDE), width: SCENE_SIDE, height: SCENE_SIDE };
  const old = await alphaOf(censor.mask);
  if (!censor.carried) paintScene(scene, old, from);
  const bitmap = await createImageBitmap(result.output);
  const scale = Math.min(1, MASK_SIDE / Math.max(bitmap.width, bitmap.height));
  const mask = project(scene, geometry, Math.round(bitmap.width * scale), Math.round(bitmap.height * scale));
  bitmap.close();
  const marks = censor.marks && carryMarks(censor.marks, from, geometry, old, mask);
  return {
    censor: { mask: await canvasBlob(mask), style: censor.style, strength: censor.strength, emoji: censor.emoji, marks, key, geometry, scene: await canvasBlob(canvasOf(scene)), carried: true },
    ...((cropEdited || revealsMore(from, geometry)) && { censorReview: true })
  };
}
