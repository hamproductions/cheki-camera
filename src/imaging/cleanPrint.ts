import { runChekiModel } from "./chekiRuntime";
import { RGBAImage } from "./raster";

/** Largest side of a tile. */
const LARGEST = 640;
/** What a tile sees beyond the part that is kept, so that neighbours agree where they meet. */
export const MARGIN = 32;
/** The network takes every 2×2 pixels as one with 12 channels. Packing them here is faster than inside it. */
const CELL = 2, CHANNELS = 3 * CELL * CELL;
/** It halves the packed picture three times. */
const MULTIPLE = CELL * 8;

export type Tiles = { size: number; starts: number[] };

/** Equal tiles that just cover `length`, so that little is looked at twice. The last one may reach a few pixels past the picture and then repeats its edge. */
export function tilesOver(length: number): Tiles {
  const both = MARGIN * 2, count = Math.max(1, Math.ceil((length - both) / (LARGEST - both)));
  const size = Math.ceil((Math.ceil((length - both) / count) + both) / MULTIPLE) * MULTIPLE;
  return { size, starts: Array.from({ length: count }, (_, i) => i * (size - both)) };
}

/** Where a pixel of the tile sits in the packed tensor, red first; green and blue follow `colour` later. */
function packing(width: number, height: number) {
  const across = width / CELL, plane = across * (height / CELL);
  return { colour: CELL * CELL * plane, dims: [1, CHANNELS, height / CELL, across], at: (x: number, y: number) => ((y % CELL) * CELL + x % CELL) * plane + (y >> 1) * across + (x >> 1) };
}

function readTile({ width, height, data }: RGBAImage, left: number, top: number, wide: number, high: number, { colour, at }: ReturnType<typeof packing>) {
  const tile = new Float32Array(colour * 3);
  for (let y = 0; y < high; y++) {
    const row = Math.min(height - 1, top + y) * width;
    for (let x = 0; x < wide; x++) {
      const from = (row + Math.min(width - 1, left + x)) * 4, to = at(x, y);
      for (let c = 0; c < 3; c++) tile[to + c * colour] = data[from + c] / 255;
    }
  }
  return tile;
}

/**
 * Takes sensor noise and JPEG speckle out of one row of tiles starting at `top`, and writes it as RGB from 0 to 1 into
 * `rows`, whose first row is row `first` of the print. How the network was made: `assets/models/clean-print.md`.
 */
export async function cleanRow(print: RGBAImage, top: number, high: number, rows: Float32Array, first: number, onTile: (share: number) => void) {
  const { width, height } = print, toY = Math.min(high, height - top), { size: wide, starts } = tilesOver(width), packed = packing(wide, high);
  for (const [index, left] of starts.entries()) {
    const output = await runChekiModel("clean", readTile(print, left, top, wide, high, packed), packed.dims), toX = Math.min(wide, width - left);
    let sum = 0;
    for (let y = top && MARGIN; y < toY; y++) {
      for (let x = left && MARGIN, o = ((top + y - first) * width + left + x) * 3; x < toX; x++, o += 3) {
        const from = packed.at(x, y);
        for (let c = 0; c < 3; c++) {
          const value = output[from + c * packed.colour];
          sum += value;
          rows[o + c] = Math.min(1, Math.max(0, value));
        }
      }
    }
    if (!Number.isFinite(sum)) throw new Error("The cleaning network gave no usable picture.");
    onTile((index + 1) / starts.length);
  }
}
