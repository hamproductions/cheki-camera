import type { Face } from "./types";

export type Point = { x: number; y: number };
export type Circle = { kind: "circle"; id: number; x: number; y: number; r: number; a: number };
export type Stroke = { kind: "stroke"; erase: boolean; r: number; points: Point[] };
export type Regions = { base: boolean; items: (Circle | Stroke)[] };

const FACE_MARGIN = 1.15;
const FACE_LIFT = 0.05;
const COVERED = 0.5;

let next = 0;

export const createCircle = (x: number, y: number, r: number, a = 0): Circle => ({ kind: "circle", id: ++next, x, y, r, a });

export const circles = ({ items }: Regions) => items.filter((item): item is Circle => item.kind === "circle");

export const putCircle = (regions: Regions, circle: Circle): Regions => ({
  ...regions,
  items: regions.items.some((item) => item.kind === "circle" && item.id === circle.id)
    ? regions.items.map((item) => item.kind === "circle" && item.id === circle.id ? circle : item)
    : [...regions.items, circle]
});

export function restoreRegions(regions: Regions, from: { width: number; height: number }, width: number, height: number): Regions {
  const sx = width / from.width, sy = height / from.height;
  const items = regions.items.map((item) => item.kind === "circle"
    ? { ...item, x: item.x * sx, y: item.y * sy, r: item.r * Math.max(sx, sy), a: item.a ?? 0 }
    : { ...item, r: item.r * Math.max(sx, sy), points: item.points.map(({ x, y }) => ({ x: x * sx, y: y * sy })) });
  next = Math.max(next, ...items.flatMap((item) => item.kind === "circle" ? [item.id] : []));
  return { base: regions.base, items };
}

export const removeCircle = (regions: Regions, id: number): Regions => ({ ...regions, items: regions.items.filter((item) => item.kind !== "circle" || item.id !== id) });

export function circlesForFaces(regions: Regions, faces: Face[], width: number, height: number) {
  const existing = circles(regions);
  return faces
    .map((face) => createCircle((face.x + face.w / 2) * width, (face.y + face.h * (0.5 - FACE_LIFT)) * height, Math.hypot(face.w * width, face.h * height) * 0.5 * FACE_MARGIN))
    .filter((circle) => !existing.some((other) => Math.hypot(other.x - circle.x, other.y - circle.y) < Math.min(other.r, circle.r) * COVERED));
}

export function paintMask(context: CanvasRenderingContext2D, base: CanvasImageSource | null, regions: Regions) {
  const { width, height } = context.canvas;
  context.globalCompositeOperation = "source-over";
  context.clearRect(0, 0, width, height);
  if (base && regions.base) context.drawImage(base, 0, 0, width, height);
  context.fillStyle = context.strokeStyle = "#fff";
  context.lineCap = context.lineJoin = "round";
  for (const item of regions.items) {
    context.globalCompositeOperation = item.kind === "stroke" && item.erase ? "destination-out" : "source-over";
    context.beginPath();
    if (item.kind === "circle") {
      context.arc(item.x, item.y, item.r, 0, Math.PI * 2);
      context.fill();
      continue;
    }
    const [first, ...rest] = item.points;
    context.lineWidth = item.r * 2;
    context.moveTo(first.x, first.y);
    context.lineTo(first.x + 0.01, first.y);
    for (const point of rest) context.lineTo(point.x, point.y);
    context.stroke();
  }
  context.globalCompositeOperation = "source-over";
}

/** Whether a face circle is already hidden, judged on its middle where the face itself is. */
export function isCovered(context: CanvasRenderingContext2D, { x, y, r }: Circle) {
  const reach = Math.max(1, Math.round(r * 0.8));
  const left = Math.round(x) - reach, top = Math.round(y) - reach;
  const { data } = context.getImageData(left, top, reach * 2, reach * 2);
  let inside = 0, hidden = 0;
  for (let row = 0; row < reach * 2; row++) {
    for (let column = 0; column < reach * 2; column++) {
      const px = left + column, py = top + row;
      if (Math.hypot(column - reach, row - reach) > reach || px < 0 || py < 0 || px >= context.canvas.width || py >= context.canvas.height) continue;
      inside++;
      if (data[(row * reach * 2 + column) * 4 + 3] > 127) hidden++;
    }
  }
  return hidden >= inside * 0.99;
}

export function isMaskEmpty(context: CanvasRenderingContext2D) {
  const { data } = context.getImageData(0, 0, context.canvas.width, context.canvas.height);
  for (let i = 3; i < data.length; i += 4) if (data[i] > 127) return false;
  return true;
}
