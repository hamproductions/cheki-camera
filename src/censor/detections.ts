import type { Face } from "./types";

export type Tile = { x: number; y: number; w: number; h: number };

const TILE_SCALES = [0.5, 0.3, 0.18];
const MIN_TILE = 128;
const MAX_IOU = 0.3;
const MAX_CONTAINED = 0.6;

function offsets(length: number, side: number) {
  const count = Math.ceil((length - side) / (side / 2)) + 1;
  return Array.from({ length: count }, (_, i) => count === 1 ? 0 : Math.round((i * (length - side)) / (count - 1)));
}

export function tilesFor(width: number, height: number) {
  const tiles: Tile[] = [{ x: 0, y: 0, w: width, h: height }];
  for (const scale of TILE_SCALES) {
    const side = Math.round(Math.max(width, height) * scale);
    if (side < MIN_TILE) continue;
    const w = Math.min(side, width), h = Math.min(side, height);
    for (const y of offsets(height, h)) for (const x of offsets(width, w)) tiles.push({ x, y, w, h });
  }
  return tiles;
}

function overlaps(a: Face, b: Face) {
  const shared = Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x)) * Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y));
  const first = a.w * a.h, second = b.w * b.h;
  return shared / (first + second - shared) > MAX_IOU || shared / Math.min(first, second) > MAX_CONTAINED;
}

export function dedupeFaces(faces: Face[]) {
  const kept: Face[] = [];
  for (const face of [...faces].sort((a, b) => b.score - a.score)) {
    if (!kept.some((other) => overlaps(face, other))) kept.push(face);
  }
  return kept;
}
