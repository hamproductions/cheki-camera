import { INK_HEIGHT, INK_WIDTH } from "./chekiModel";

const W = INK_WIDTH, H = INK_HEIGHT, N = W * H;

/**
 * How the network's answer becomes ink. It was taught how much of each pixel is covered, so its answer is the cover
 * itself. A mark only counts with a sure core: better one stroke missing than a wrong patch shining. The limits were
 * chosen on drawn prints apart from those they are judged on.
 */
export const COVER = {
  /** Where a mark ends, and where its cover is full. */
  from: 0.22, full: 0.8,
  /** Pieces this close count as one mark, since the line of a fine pen breaks into many. */
  gap: 12,
  /** What the core of a mark has to reach, and in how many pixels. */
  sure: 0.8, core: 150,
  /** The share of a mark that has to be sure. */
  share: 0.15,
  /** With less sure ink than this many pixels a print counts as unsigned, unless somebody asked for the search: what little is left then is mostly printed text. */
  least: 1800
};

export function coverInk(likelihood: Uint8Array, asked = false): Uint8Array<ArrayBuffer> {
  const alpha = new Uint8Array(N), seen = new Uint8Array(N), pixels = new Int32Array(N);
  const from = Math.ceil(COVER.from * 255), sure = Math.ceil(COVER.sure * 255), range = (COVER.full - COVER.from) * 255;
  const inside = (index: number, x: number, y: number) => x > 0 && y > 0 && x < W - 1 && y < H - 1 && likelihood[index - 1] >= from && likelihood[index + 1] >= from && likelihood[index - W] >= from && likelihood[index + W] >= from;
  let total = 0;
  for (let start = 0; start < N; start++) {
    if (seen[start] || likelihood[start] < sure) continue;
    let size = 1, core = 0;
    pixels[0] = start;
    seen[start] = 1;
    for (let next = 0; next < size; next++) {
      const index = pixels[next], x = index % W, y = (index - x) / W, reach = inside(index, x, y) ? 1 : COVER.gap;
      if (likelihood[index] >= sure) core++;
      const x0 = Math.max(0, x - reach), x1 = Math.min(W - 1, x + reach);
      for (let ny = Math.max(0, y - reach); ny <= Math.min(H - 1, y + reach); ny++) {
        for (let neighbor = ny * W + x0, end = ny * W + x1; neighbor <= end; neighbor++) {
          if (seen[neighbor] || likelihood[neighbor] < from) continue;
          seen[neighbor] = 1;
          pixels[size++] = neighbor;
        }
      }
    }
    if (core < COVER.core || core < size * COVER.share) continue;
    total += core;
    for (let i = 0; i < size; i++) alpha[pixels[i]] = Math.min(255, Math.round((likelihood[pixels[i]] - from) / range * 255));
  }
  return !asked && total < COVER.least ? new Uint8Array(N) : alpha;
}
