import { runChekiModel } from "./chekiRuntime";
import { noiseLevel } from "./clarity";
import { RGBAImage } from "./raster";
import { modelError } from "../engine/errors";

/** Largest side of a tile, and the one for a device that had no memory left for it. */
const LARGEST = 640, CAREFUL = 320;
/** What a tile sees beyond the part that is kept, so that neighbours agree where they meet. */
export const MARGIN = 32;
/** The network takes every 2×2 pixels as one with 12 channels. Packing them here is faster than inside it. */
const CELL = 2, CHANNELS = 3 * CELL * CELL;
/** It halves the packed picture three times. */
const MULTIPLE = CELL * 8;

const CHECK_EVERY = 7, MOST_MOVED = 0.08, MOST_LIVELY = 1.2, SLACK = 0.004, MOST_SHIFT = 0.025;

export type Tiles = { size: number; starts: number[] };

/** Equal tiles that just cover `length`, so that little is looked at twice. The last one may reach past the picture and then sees it mirrored. */
export function tilesOver(length: number, careful = false): Tiles {
  const both = MARGIN * 2, count = Math.max(1, Math.ceil((length - both) / ((careful ? CAREFUL : LARGEST) - both)));
  const size = Math.ceil((Math.ceil((length - both) / count) + both) / MULTIPLE) * MULTIPLE;
  return { size, starts: Array.from({ length: count }, (_, i) => i * (size - both)) };
}

export type Cleaner = "clean" | "cleanDim";

/**
 * Two networks share the work. The usual one leaves the smoothest surfaces, but takes hair, faces and fine pen lines
 * for noise once there is much of it. The other one was trained on that. Of 153 finished phone photos 5% were above this.
 */
const DIM_NOISE = 2.8;

/** The second, careful try takes the usual one: the other may be what is missing or broke down. */
export const cleanerFor = ({ data, width, height }: RGBAImage, careful: boolean): Cleaner => !careful && noiseLevel(data, width, height) > DIM_NOISE ? "cleanDim" : "clean";

/** Where a pixel of the tile sits in the packed tensor, red first; green and blue follow `colour` later. */
function packing(width: number, height: number) {
  const across = width / CELL, plane = across * (height / CELL);
  return { colour: CELL * CELL * plane, dims: [1, CHANNELS, height / CELL, across], at: (x: number, y: number) => ((y % CELL) * CELL + x % CELL) * plane + (y >> 1) * across + (x >> 1) };
}

/** Repeating the last row instead would draw its noise out into streaks, which the network takes for lines and keeps, with all the grain around them. */
const mirrored = (at: number, length: number) => at < length ? at : Math.max(0, 2 * length - 2 - at);

function readTile({ width, height, data }: RGBAImage, left: number, top: number, wide: number, high: number, { colour, at }: ReturnType<typeof packing>) {
  const tile = new Float32Array(colour * 3), columns = Int32Array.from({ length: wide }, (_, x) => mirrored(left + x, width));
  for (let y = 0; y < high; y++) {
    const row = mirrored(top + y, height) * width;
    for (let x = 0; x < wide; x++) {
      const from = (row + columns[x]) * 4, to = at(x, y);
      for (let c = 0; c < 3; c++) tile[to + c * colour] = data[from + c] / 255;
    }
  }
  return tile;
}

/** A cleaned tile looks like the noisy one, only calmer. Graphics chips have been known to answer with nonsense and no error. */
function believable(input: Float32Array, output: ArrayLike<number>) {
  let moved = 0, shift = 0, before = 0, after = 0, count = 0;
  for (let i = 0; i + 1 < input.length; i += CHECK_EVERY, count++) {
    moved += Math.abs(output[i] - input[i]);
    shift += output[i] - input[i];
    before += Math.abs(input[i + 1] - input[i]);
    after += Math.abs(output[i + 1] - output[i]);
  }
  return moved / count < MOST_MOVED && Math.abs(shift) / count < MOST_SHIFT && after / count < before / count * MOST_LIVELY + SLACK;
}

/**
 * Takes sensor noise and JPEG speckle out of one row of tiles starting at `top`, and writes it as RGB from 0 to 1 into
 * `rows`, whose first row is row `first` of the print. How the network was made: `assets/models/clean-print.md`.
 */
export async function cleanRow(cleaner: Cleaner, print: RGBAImage, top: number, high: number, rows: Float32Array, first: number, onTile: (share: number) => void, careful = false) {
  const { width, height } = print, toY = Math.min(high, height - top), { size: wide, starts } = tilesOver(width, careful), packed = packing(wide, high);
  for (const [index, left] of starts.entries()) {
    const input = readTile(print, left, top, wide, high, packed), output = await runChekiModel(cleaner, input, packed.dims, careful), toX = Math.min(wide, width - left);
    if (!believable(input, output)) throw modelError("run", `${cleaner}.onnx`, "no usable picture");
    for (let y = top && MARGIN; y < toY; y++) {
      for (let x = left && MARGIN, o = ((top + y - first) * width + left + x) * 3; x < toX; x++, o += 3) {
        const from = packed.at(x, y);
        for (let c = 0; c < 3; c++) rows[o + c] = Math.min(1, Math.max(0, output[from + c * packed.colour]));
      }
    }
    onTile((index + 1) / starts.length);
  }
}

/** A copy without its noise and otherwise as it was, for a small print that is enlarged next: enlarging draws grain as if it were detail. */
export async function cleanPrint(print: RGBAImage, careful = false, onShare: (share: number) => void = () => {}): Promise<RGBAImage> {
  const { width, height } = print, { size: high, starts: tops } = tilesOver(height, careful), cleaner = cleanerFor(print, careful);
  const rows = new Float32Array(width * height * 3), data = new Uint8ClampedArray(width * height * 4).fill(255);
  for (const [index, top] of tops.entries()) await cleanRow(cleaner, print, top, high, rows, 0, (share) => onShare((index + share) / tops.length), careful);
  for (let from = 0, to = 0; from < rows.length; from += 3, to += 4) for (let c = 0; c < 3; c++) data[to + c] = rows[from + c] * 255;
  return { width, height, data };
}
