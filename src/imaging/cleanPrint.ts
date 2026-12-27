import { runChekiModel } from "./chekiRuntime";
import { RGBAImage } from "./raster";

export const TILE = 512;
/** What a tile sees beyond the part that is kept, so that neighbours agree where they meet. */
export const MARGIN = 32;
/** The network takes every 2×2 pixels as one with 12 channels. Packing them here is faster than inside it. */
const CELL = 2, CELLS = TILE / CELL, PLANE = CELLS * CELLS;
const DIMS = [1, 3 * CELL * CELL, CELLS, CELLS];

/** Where a pixel of the tile sits in the packed tensor, red first; green and blue follow `NEXT_COLOUR` later. */
const packedAt = (x: number, y: number) => ((y % CELL) * CELL + x % CELL) * PLANE + (y >> 1) * CELLS + (x >> 1);
const NEXT_COLOUR = CELL * CELL * PLANE;

/** The last tile may reach past the picture and then repeats its edge. */
export function tileStarts(length: number) {
  const starts = [0];
  while (starts[starts.length - 1] + TILE < length) starts.push(starts[starts.length - 1] + TILE - MARGIN * 2);
  return starts;
}

function readTile({ width, height, data }: RGBAImage, left: number, top: number) {
  const tile = new Float32Array(NEXT_COLOUR * 3);
  for (let y = 0; y < TILE; y++) {
    const row = Math.min(height - 1, top + y) * width;
    for (let x = 0; x < TILE; x++) {
      const from = (row + Math.min(width - 1, left + x)) * 4, to = packedAt(x, y);
      for (let c = 0; c < 3; c++) tile[to + c * NEXT_COLOUR] = data[from + c] / 255;
    }
  }
  return tile;
}

/**
 * Takes sensor noise and JPEG speckle out of one row of tiles starting at `top`, and writes it as RGB from 0 to 1 into
 * `rows`, whose first row is row `first` of the print. How the network was made: `assets/models/clean-print.md`.
 */
export async function cleanRow(print: RGBAImage, top: number, rows: Float32Array, first: number, onTile: (share: number) => void) {
  const { width, height } = print, toY = Math.min(TILE, height - top);
  for (const [index, left] of tileStarts(width).entries()) {
    const output = await runChekiModel("clean", readTile(print, left, top), DIMS), toX = Math.min(TILE, width - left);
    let sum = 0;
    for (let y = top && MARGIN; y < toY; y++) {
      for (let x = left && MARGIN, o = ((top + y - first) * width + left + x) * 3; x < toX; x++, o += 3) {
        const from = packedAt(x, y);
        for (let c = 0; c < 3; c++) {
          const value = output[from + c * NEXT_COLOUR];
          sum += value;
          rows[o + c] = Math.min(1, Math.max(0, value));
        }
      }
    }
    if (!Number.isFinite(sum)) throw new Error("The cleaning network gave no usable picture.");
    onTile((index + 1) / tileStarts(width).length);
  }
}
